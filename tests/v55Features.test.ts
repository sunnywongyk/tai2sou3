import { describe, expect, it } from 'vitest';
import { evalSafeAmountExpression, parseFormAmount } from '../src/core/money.ts';
import {
  commitTransaction,
  createEmptyState,
  registerBaseAccount,
  registerBaseCard,
  registerBaseHolding,
  updateHoldingPrice,
} from '../src/core/ledger.ts';
import { createCalibrationTransaction, importStatementCsv } from '../src/core/reconcile.ts';
import { computeNextDueDateISO } from '../src/core/cards.ts';
import { mergeVaultStates } from '../src/core/cloudSync.ts';
import { normalizeStockNameToTraditionalHK } from '../src/core/liveQuotes.ts';
import { syncPublicCatalogRules } from '../src/core/remoteCatalog.ts';
import { collectReferencedAttachmentIds } from '../src/core/storage.ts';
import { localizeTextForEnglish } from '../src/core/i18n.ts';
import { buildNativeWidgetSnapshot } from '../src/platform/bridge.ts';

describe('LookUp$ v5.5 Pack D → Pack F Features', () => {
  it('evaluates signed expressions and parses negative form amounts safely', () => {
    expect(evalSafeAmountExpression('-150')).toBe(-150);
    expect(evalSafeAmountExpression('−200+50')).toBe(-150);
    expect(evalSafeAmountExpression('100+50*2')).toBe(200);
    expect(parseFormAmount('-500.25', 0, { allowNegative: true })).toBe(-500.25);
    expect(parseFormAmount('-500.25', 0)).toBe(0);
    expect(parseFormAmount('120+80', 0)).toBe(200);
    expect(parseFormAmount('abc', 42)).toBe(42);
  });

  it('calibrates loan account debt accurately while still blocking ordinary loan expenses', () => {
    const state = createEmptyState();
    const loanAcc = {
      id: 'acc_loan_1',
      name: '按揭貸款',
      type: 'loan' as const,
      balance: 100000,
      currency: 'HKD',
      icon: 'loan',
    };
    state.accounts.push(loanAcc);
    registerBaseAccount(state, loanAcc);

    // Ordinary expense directly on loan remains blocked
    const blocked = commitTransaction(state, {
      id: 'tx_bad_loan',
      date: '2026-12-20',
      type: 'expense',
      title: '直接記在貸款的消費',
      category: '飲食',
      amountHKD: 500,
      accountRef: 'acc:acc_loan_1',
      accountName: '按揭貸款',
    });
    expect(blocked.ok).toBe(false);

    // Increase loan debt via calibration (e.g. accrued interest)
    const up = createCalibrationTransaction(state, 'acc:acc_loan_1', 102500, '2026-12-21');
    expect(up.ok).toBe(true);
    expect(state.accounts[0].balance).toBe(102500);

    // Decrease loan debt via calibration
    const down = createCalibrationTransaction(state, 'acc:acc_loan_1', 98000, '2026-12-22');
    expect(down.ok).toBe(true);
    expect(state.accounts[0].balance).toBe(98000);
  });

  it('clamps statementDay and dueDay up to 31 safely on short months like February', () => {
    const card = {
      id: 'cc_31',
      bank: 'HSBC',
      name: 'HSBC Red 信用卡',
      last4: '1234',
      limit: 50000,
      statementDay: 31,
      dueDay: 31,
      billedAmount: 1000,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈' as const,
      baseRate: 0.01,
      hkdPerMile: 0,
      fxFeeRate: 0.0195,
      theme: 'card-red',
      rules: [],
    };
    expect(computeNextDueDateISO(card, '2026-02-10')).toBe('2026-02-28');
    expect(computeNextDueDateISO(card, '2026-04-10')).toBe('2026-04-30');
    expect(computeNextDueDateISO(card, '2026-05-10')).toBe('2026-05-31');
  });

  it('merges existing account notes, card rules, and holding quotes using LWW updatedAt timestamps', () => {
    const local = createEmptyState();
    const acc = {
      id: 'acc_1',
      name: 'HSBC',
      note: '舊備註',
      type: 'bank' as const,
      balance: 10000,
      currency: 'HKD',
      icon: 'bank',
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    local.accounts.push(acc);
    registerBaseAccount(local, acc);

    const card = {
      id: 'cc_1',
      bank: 'HSBC',
      name: 'HSBC Red 信用卡',
      last4: '8888',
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
      hkdPerMile: 0,
      fxFeeRate: 0.0195,
      theme: 'card-red',
      rules: [],
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    local.creditCards.push(card);
    registerBaseCard(local, card);

    const holding = {
      ticker: '0700.HK',
      name: '騰訊控股',
      shares: 100,
      avgCost: 350,
      weightedAvgCost: 350,
      currentPrice: 400,
      currency: 'HKD',
      accountId: 'acc_1',
      costBasisHKD: 35000,
      costBasisFxRate: 1,
      quoteUpdatedAt: '2026-12-01T10:00:00.000Z',
    };
    local.holdings.push(holding);
    registerBaseHolding(local, holding);

    const incoming = structuredClone(local);
    incoming.accounts[0].note = '新分機更新備註';
    incoming.accounts[0].updatedAt = '2026-12-20T10:00:00.000Z';
    incoming.creditCards[0].theme = 'card-midnight';
    incoming.creditCards[0].rules = [{ id: 'rule_new', name: '網上簽帳 4%', rate: 0.04, monthlyCap: 10000 }];
    incoming.creditCards[0].updatedAt = '2026-12-20T10:00:00.000Z';
    updateHoldingPrice(incoming, '0700.HK', 'acc_1', 428.5, {
      prevClose: 420,
      quoteUpdatedAt: '2026-12-20T10:00:00.000Z',
    });

    const res = mergeVaultStates(local, incoming);
    expect(res.merged.accounts[0].note).toBe('新分機更新備註');
    expect(res.merged.creditCards[0].theme).toBe('card-midnight');
    expect(res.merged.creditCards[0].rules.length).toBe(1);
    expect(res.merged.holdings[0].currentPrice).toBe(428.5);
    expect(res.merged.holdings[0].prevClose).toBe(420);
  });

  it('normalizes Simplified Chinese stock names to Hong Kong Traditional Chinese', () => {
    expect(normalizeStockNameToTraditionalHK('腾讯控股')).toBe('騰訊控股');
    expect(normalizeStockNameToTraditionalHK('汇丰银行')).toBe('滙豐銀行');
    expect(normalizeStockNameToTraditionalHK('标普500')).toBe('標普500');
  });

  it('syncs public HK catalog rules without erasing user custom cards or custom brokers', async () => {
    const state = createEmptyState();
    state.brokers.push({
      id: 'brk_custom',
      name: '自訂券商',
      platformFee: 9,
      minComm: 0,
      commRate: 0,
      stampRate: 0.001,
      levyRate: 0.000085,
      isDefault: false,
    });
    state.creditCards.push({
      id: 'cc_hsbc_red',
      bank: 'HSBC',
      name: 'HSBC Red 信用卡',
      last4: '1111',
      limit: 50000,
      statementDay: 18,
      dueDay: 12,
      billedAmount: 0,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈',
      baseRate: 0.01,
      hkdPerMile: 0,
      fxFeeRate: 0.0195,
      theme: 'card-red',
      rules: [{ id: 'rule_user', name: '我的自訂規則', rate: 0.02 }],
    });

    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        schemaVersion: 1,
        version: '2026.12.v2',
        brokers: [{ id: 'futu', platformFee: 18 }],
        cardTemplates: [
          {
            name: 'HSBC Red 信用卡',
            fxFeeRate: 0.0195,
            baseRate: 0.01,
            rules: [{ name: '網上簽帳 4%', category: '購物', rate: 0.04, monthlyCap: 10000, isPromo: true }],
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const res = await syncPublicCatalogRules(state, './rules/hk_catalog_v1.json', mockFetch);
    expect(res.ok).toBe(true);
    expect(res.version).toBe('2026.12.v2');
    expect(res.updatedBrokers).toBe(1);
    expect(res.updatedCards).toBe(1);
    expect(state.brokers.find((b) => b.id === 'futu')?.platformFee).toBe(18);
    expect(state.brokers.find((b) => b.id === 'brk_custom')?.platformFee).toBe(9);
    expect(state.creditCards[0].rules.some((r) => r.name === '我的自訂規則')).toBe(true);
    expect(state.creditCards[0].rules.some((r) => r.name === '網上簽帳 4%')).toBe(true);
  });

  it('imports HK bank CSV with UTF-8 BOM, DD MMM YYYY dates, and DR/CR/parenthesis amounts', () => {
    const state = createEmptyState();
    const csv = [
      '\uFEFFTransaction Date,Description,Amount',
      '25 Dec 2026,PARKnSHOP HK,128.50 DR',
      '26 Dec 2026,Salary Credit,35000.00 CR',
      '27-12-2026,MTR Fare,(18.40)',
    ].join('\n');

    const res = importStatementCsv(state, csv, { preset: 'hsbc' });
    expect(res.imported).toBe(3);
    expect(res.skipped).toBe(0);
    expect(state.transactions.some((t) => t.date === '2026-12-25' && t.type === 'expense' && t.amountHKD === 128.5)).toBe(true);
    expect(state.transactions.some((t) => t.date === '2026-12-26' && t.type === 'income' && t.amountHKD === 35000)).toBe(true);
    expect(state.transactions.some((t) => t.date === '2026-12-27' && t.type === 'expense' && t.amountHKD === 18.4)).toBe(true);
  });

  it('collects referenced attachments, translates English Analytics/Dashboard phrases, and builds widget snapshot', () => {
    const state = createEmptyState();
    state.budgets.monthlyTotal = 15000;
    const bankAcc = {
      id: 'acc_w1',
      name: 'HSBC',
      type: 'bank' as const,
      balance: 80000,
      currency: 'HKD',
      icon: 'bank',
    };
    state.accounts.push(bankAcc);
    registerBaseAccount(state, bankAcc);
    state.transactions.push({
      id: 'tx_att1',
      date: '2026-12-27',
      type: 'expense',
      title: 'Lunch',
      category: '飲食',
      amountHKD: 100,
      receiptAttachmentId: 'att_live_1',
    });
    state.deletedTransactions.push({
      id: 'tx_att2',
      date: '2026-12-20',
      type: 'expense',
      title: 'Old',
      category: '飲食',
      amountHKD: 50,
      receiptAttachmentId: 'att_trash_2',
      deletedAt: '2026-12-21T00:00:00.000Z',
    });

    const refs = collectReferencedAttachmentIds(state);
    expect(refs.has('att_live_1')).toBe(true);
    expect(refs.has('att_trash_2')).toBe(true);
    expect(refs.size).toBe(2);

    expect(localizeTextForEnglish('預算與預測')).toBe('Budget & Forecast');
    expect(localizeTextForEnglish('同步香港卡／券商範本')).toBe('Sync HK Card / Broker Rules');

    const snap = buildNativeWidgetSnapshot(state, new Date('2026-12-27T10:00:00Z'));
    expect(snap.netWorthHKD).toBe(80000);
    expect(snap.safeToSpendTodayHKD).toBeGreaterThan(0);
    expect(snap.hideBalance).toBe(false);
  });
});
