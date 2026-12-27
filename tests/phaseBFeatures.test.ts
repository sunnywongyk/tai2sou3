import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  commitTransaction,
  createEmptyState,
  registerBaseAccount,
  registerBaseCard,
  softDeleteTransaction,
} from '../src/core/ledger.ts';
import {
  buildMerchantMemory,
  findMerchantMemory,
  getPersonalExpenseHKD,
  settleSplitBillPeerShare,
} from '../src/core/merchantMemory.ts';
import { computeBudgetSummary, computePeriodCashflowSummary } from '../src/core/analytics.ts';
import { mergeVaultStates } from '../src/core/cloudSync.ts';
import { fetchLiveFxRates } from '../src/core/liveFx.ts';
import { buildCardDueIcsContent } from '../src/platform/bridge.ts';
import { resolveLanguage, t } from '../src/core/i18n.ts';
import {
  HK_ACCOUNT_PRESET_GROUPS,
  addInitialHoldingsToBrokerAccount,
  findAccountPresetById,
  lookupCommonStockName,
} from '../src/core/accountCatalog.ts';

describe('Phase B — Merchant Smart Memory, AA Split Bill, 3-Way Merge, Dual FX & ICS', () => {
  it('learns merchant category, subcategory, and payment source from transaction history', () => {
    const state = createEmptyState();
    const acc = { id: 'acc_oct', name: '八達通', type: 'wallet' as const, balance: 500, currency: 'HKD' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    commitTransaction(state, {
      id: 'tx1',
      date: '2026-03-01',
      type: 'expense',
      title: '大家樂',
      merchant: '大家樂',
      category: '飲食',
      subcategory: '午餐',
      amountHKD: 54,
      accountRef: 'acc:acc_oct',
    });
    commitTransaction(state, {
      id: 'tx2',
      date: '2026-03-05',
      type: 'expense',
      title: '大家樂',
      merchant: '大家樂',
      category: '飲食',
      subcategory: '早餐',
      amountHKD: 38,
      accountRef: 'acc:acc_oct',
    });

    const mem = buildMerchantMemory(state, 'expense');
    const hit = findMerchantMemory(mem, '大家樂');
    expect(hit).toBeDefined();
    expect(hit!.count).toBe(2);
    expect(hit!.category).toBe('飲食');
    expect(hit!.subcategory).toBe('早餐'); // newest entry wins
    expect(hit!.accountRef).toBe('acc:acc_oct');
  });

  it('tracks AA split bill full card bill while counting only personal share in budget, then settles via PayMe/FPS without inflating income', () => {
    const state = createEmptyState();
    const bank = { id: 'acc_hsbc', name: 'HSBC PayMe', type: 'bank' as const, balance: 2000, currency: 'HKD' };
    state.accounts.push(bank);
    registerBaseAccount(state, bank);

    const card = {
      id: 'cc_red',
      bank: 'HSBC',
      name: 'HSBC Red',
      last4: '8821',
      limit: 50000,
      statementDay: 18,
      dueDay: 12,
      billedAmount: 0,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈' as const,
      baseRate: 0.01,
      hkdPerMile: 5,
      rules: [],
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);
    state.budgets.monthlyTotal = 3000;

    // Total dinner $1,200 on HSBC Red, own share $300, friends owe $900
    commitTransaction(state, {
      id: 'tx_aa_dinner',
      date: '2026-03-12',
      type: 'expense',
      title: '打邊爐聚餐',
      category: '飲食',
      amountHKD: 1200,
      grossAmountHKD: 1200,
      accountRef: 'card:cc_red',
      isCard: true,
      reimbursable: true,
      splitTotalHKD: 1200,
      splitPeerShareHKD: 900,
      splitSettled: false,
      tags: ['AA分帳'],
    });

    // Card owes full $1,200, personal spend in budget is $300!
    expect(state.creditCards[0].unbilledAmount).toBe(1200);
    expect(getPersonalExpenseHKD(state.transactions[0])).toBe(300);
    const budget = computeBudgetSummary(state, new Date(2026, 2, 15));
    expect(budget.totalSpent).toBe(300);

    // Friends pay back $900 via PayMe/FPS
    const settleRes = settleSplitBillPeerShare(state, 'tx_aa_dinner', 'acc_hsbc', '2026-03-13');
    expect(settleRes.ok).toBe(true);
    expect(settleRes.settledAmountHKD).toBe(900);
    expect(state.accounts[0].balance).toBe(2900);

    // Income stats must NOT be inflated by $900 friend repayment!
    const period = computePeriodCashflowSummary(state, 'month', new Date(2026, 2, 15));
    expect(period.income).toBe(0);
    expect(period.expense).toBe(300);
  });

  it('merges two devices without data loss and honors delete tombstones cleanly', () => {
    const base = createEmptyState();
    const acc = { id: 'acc_main', name: 'HSBC', type: 'bank' as const, balance: 10000, currency: 'HKD' };
    base.accounts.push(acc);
    registerBaseAccount(base, acc);

    // Shared transaction created earlier
    commitTransaction(base, {
      id: 'tx_shared',
      date: '2026-03-01',
      type: 'expense',
      title: 'Shared Rent',
      category: '居住',
      amountHKD: 2000,
      accountRef: 'acc:acc_main',
      updatedAt: '2026-03-01T10:00:00.000Z',
    });

    // Clone to Phone & Mac
    const phone = JSON.parse(JSON.stringify(base));
    const mac = JSON.parse(JSON.stringify(base));

    // Phone adds lunch (-$100) and deletes tx_shared
    commitTransaction(phone, {
      id: 'tx_phone_lunch',
      date: '2026-03-02',
      type: 'expense',
      title: 'Phone Lunch',
      category: '飲食',
      amountHKD: 100,
      accountRef: 'acc:acc_main',
      updatedAt: '2026-03-02T12:00:00.000Z',
    });
    softDeleteTransaction(phone, 'tx_shared');

    // Mac adds dinner (-$250) independently
    commitTransaction(mac, {
      id: 'tx_mac_dinner',
      date: '2026-03-02',
      type: 'expense',
      title: 'Mac Dinner',
      category: '飲食',
      amountHKD: 250,
      accountRef: 'acc:acc_main',
      updatedAt: '2026-03-02T19:00:00.000Z',
    });

    // Merge Phone vault into Mac
    const res = mergeVaultStates(mac, phone);
    expect(res.addedTx).toBe(1);
    const ids = res.merged.transactions.map((t) => t.id);
    expect(ids).toContain('tx_phone_lunch');
    expect(ids).toContain('tx_mac_dinner');
    expect(ids).not.toContain('tx_shared'); // delete tombstone respected!
    expect(res.merged.accounts[0].balance).toBe(10000 - 100 - 250);
  });

  it('falls back to secondary FX provider when primary fails and builds valid RFC-5545 .ics due reminder', async () => {
    const state = createEmptyState();
    let calls = 0;
    const mockFetch: typeof fetch = async (url) => {
      calls++;
      if (String(url).includes('open.er-api.com')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(JSON.stringify({ hkd: { usd: 0.128, jpy: 19.5 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const fxRes = await fetchLiveFxRates(state, mockFetch);
    expect(calls).toBe(2);
    expect(fxRes.ok).toBe(true);
    expect(state.fxRates.USD).toBeCloseTo(1 / 0.128, 3);

    const ics = buildCardDueIcsContent('HSBC Red', '2026-04-12', 2450, 12);
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=12');
    expect(ics).toContain('TRIGGER:-P1D');
    expect(ics).toContain('HSBC Red');
  });

  it('resolves bilingual zh-HK and en translations with safe zh-HK fallback', () => {
    expect(resolveLanguage(undefined)).toBe('zh-HK');
    expect(resolveLanguage('en')).toBe('en');
    expect(t('zh-HK', 'netWorthLabel')).toBe('總資產淨值 (HKD)');
    expect(t('en', 'netWorthLabel')).toBe('Total Net Worth (HKD)');
  });

  it('provides full HKICL bank, virtual bank, e-wallet & broker presets and registers initial broker holdings without deducting cash', () => {
    expect(HK_ACCOUNT_PRESET_GROUPS.length).toBeGreaterThanOrEqual(5);
    expect(findAccountPresetById('bank_004')?.name).toContain('HSBC');
    expect(findAccountPresetById('vbank_387')?.name).toContain('ZA Bank');
    expect(findAccountPresetById('ew_payme')?.type).toBe('wallet');
    expect(findAccountPresetById('brk_ibkr')?.brokerId).toBe('ibkr');
    expect(lookupCommonStockName('2800')).toBe('盈富基金');

    const state = createEmptyState();
    state.fxRates.USD = 7.82;
    const brokerAcc = {
      id: 'acc_futu_1',
      name: '富途證券 Futu',
      type: 'broker' as const,
      balance: 10000,
      currency: 'HKD',
      brokerId: 'futu',
    };
    state.accounts.push(brokerAcc);
    registerBaseAccount(state, brokerAcc);

    const res = addInitialHoldingsToBrokerAccount(state, brokerAcc.id, [
      { ticker: '2800', shares: 1000, avgCost: 20, currentPrice: 22 },
      { ticker: 'NVDA', shares: 10, avgCost: 100, currentPrice: 120 },
      { ticker: '2800.HK', shares: 500, avgCost: 21 }, // duplicate ticker on same account should be skipped
    ]);
    expect(res.added).toBe(2);
    expect(res.skipped).toBe(1);
    // Cash balance must remain untouched (no fake buy deduction) and zero fake buy transactions created
    expect(state.accounts[0].balance).toBe(10000);
    expect(state.transactions.length).toBe(0);
    expect(state.holdings.length).toBe(2);
    const nvda = state.holdings.find((h) => h.ticker === 'NVDA')!;
    expect(nvda.currency).toBe('USD');
    expect(nvda.name).toContain('NVIDIA');
    expect(nvda.costBasisHKD).toBe(7820);
  });
});
