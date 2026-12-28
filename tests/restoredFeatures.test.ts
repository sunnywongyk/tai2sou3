import { describe, expect, it } from 'vitest';
import {
  commitTransaction,
  createEmptyState,
  findDuplicateAccounts,
  hydrateAndMigrateState,
  isFeatureEnabled,
  registerBaseAccount,
  registerBaseHolding,
} from '../src/core/ledger.ts';
import { HK_CARD_CATALOG, stripBankPrefixFromCardName } from '../src/core/cards.ts';
import { computePeriodCashflowSummary } from '../src/core/analytics.ts';
import { formatLocalTimeHHMM, getActiveCurrencies, getHkPublicHolidayName } from '../src/core/money.ts';
import { filterDashboardTransactions, summarizeTransactionsSlice } from '../src/ui/views/dashboardView.ts';

describe('Restored v3.0 features & preferences (v4.6)', () => {
  it('restores all 10 major HK banks and 16 popular cards in HK_CARD_CATALOG without redundant bank prefixes', () => {
    const banks = new Set(HK_CARD_CATALOG.map((c) => c.bank));
    expect(banks.size).toBeGreaterThanOrEqual(10);
    expect(HK_CARD_CATALOG.length).toBeGreaterThanOrEqual(16);
    for (const name of [
      'Visa Signature',
      'Red 信用卡',
      'EveryMile',
      'enJoy Card',
      'Smart Card',
      'SOGO Visa Signature',
      'Cash Back',
      'Motion 信用卡',
      'Eminent Card',
      'EarnMORE 銀聯信用卡',
      'Credit',
      '銀聯雙幣白金卡',
    ]) {
      expect(HK_CARD_CATALOG.some((c) => c.name === name)).toBe(true);
    }
    // Also strips redundant bank prefixes from legacy saved card names on tiles
    expect(stripBankPrefixFromCardName('滙豐銀行 HSBC', 'HSBC Visa Signature')).toBe('Visa Signature');
    expect(stripBankPrefixFromCardName('渣打銀行 Standard Chartered', '渣打 Simply Cash Visa')).toBe('Simply Cash Visa');
    expect(stripBankPrefixFromCardName('渣打銀行 Standard Chartered', '渣打國泰 Mastercard')).toBe('國泰 Mastercard');
    expect(stripBankPrefixFromCardName('花旗銀行 Citibank', 'Citi Cash Back')).toBe('Cash Back');
    expect(stripBankPrefixFromCardName('Mox Bank', 'Mox Credit')).toBe('Credit');
  });

  it('filters dashboard transactions accurately by txTypeFilter', () => {
    const s = createEmptyState();
    s.transactions = [
      { id: 't1', date: '2026-12-20', type: 'expense', title: '午餐', category: '飲食', amountHKD: 68 },
      { id: 't2', date: '2026-12-21', type: 'expense', title: 'Netflix 月費', category: '娛樂', amountHKD: 78, recurringId: 'rec_1' },
      { id: 't3', date: '2026-12-22', type: 'transfer', title: '銀行轉帳', category: '轉帳', amountHKD: 1000 },
      { id: 't4', date: '2026-12-23', type: 'stock', stockAction: 'buy', title: '買入 2800.HK', category: '投資', amountHKD: 2000, ticker: '2800.HK' },
    ];

    s.txTypeFilter = 'all';
    expect(filterDashboardTransactions(s, '').length).toBe(4);

    s.txTypeFilter = 'expense';
    expect(filterDashboardTransactions(s, '').map((t) => t.id)).toEqual(['t1', 't2']);

    s.txTypeFilter = 'subscription';
    expect(filterDashboardTransactions(s, '').map((t) => t.id)).toEqual(['t2']);

    s.txTypeFilter = 'cashout';
    expect(filterDashboardTransactions(s, '').map((t) => t.id)).toEqual(['t3']);

    s.txTypeFilter = 'stock';
    expect(filterDashboardTransactions(s, '').map((t) => t.id)).toEqual(['t4']);
  });

  it('filters enabled currencies while always keeping HKD and forced codes', () => {
    const list = getActiveCurrencies({ HKD: false, USD: true, JPY: false, EUR: false }, ['JPY']);
    const codes = list.map((c) => c.code);
    expect(codes).toContain('HKD');
    expect(codes).toContain('USD');
    expect(codes).toContain('JPY');
    expect(codes).not.toContain('EUR');
  });

  it('hydrates featureToggles cleanly with safe defaults', () => {
    const s = createEmptyState();
    expect(isFeatureEnabled(s, 'stocks')).toBe(true);
    expect(isFeatureEnabled(s, 'budget')).toBe(true);
    expect(isFeatureEnabled(s, 'calendarHoliday')).toBe(true);

    s.featureToggles = { tags: false, notes: true, stocks: false, subscription: true, budget: true, calendarHoliday: false };
    const hydrated = hydrateAndMigrateState(JSON.stringify(s));
    expect(isFeatureEnabled(hydrated, 'stocks')).toBe(false);
    expect(isFeatureEnabled(hydrated, 'tags')).toBe(false);
    expect(isFeatureEnabled(hydrated, 'calendarHoliday')).toBe(false);
    expect(isFeatureEnabled(hydrated, 'budget')).toBe(true);
  });

  it('respects includeInvestInExpense in cashflow summaries and slice totals', () => {
    const s = createEmptyState();
    s.accounts.push({ id: 'acc_brk', name: '富途', type: 'broker', balance: 50000, currency: 'HKD' });
    registerBaseAccount(s, s.accounts[0]);
    commitTransaction(s, {
      id: 'tx_exp',
      date: '2026-12-10',
      type: 'expense',
      title: '咖啡',
      category: '飲食',
      amountHKD: 50,
      accountRef: 'acc:acc_brk',
    });
    commitTransaction(s, {
      id: 'tx_buy',
      date: '2026-12-12',
      type: 'stock',
      stockAction: 'buy',
      ticker: '2800.HK',
      shares: 100,
      price: 20,
      feeOrig: 15,
      amountHKD: 2015,
      accountId: 'acc_brk',
      title: '買入 2800.HK',
      category: '投資',
    });

    const ref = new Date(2026, 11, 20);
    s.generalSettings.includeInvestInExpense = false;
    expect(computePeriodCashflowSummary(s, 'month', ref).expense).toBe(50);
    expect(summarizeTransactionsSlice(s.transactions, false).expense).toBe(50);

    s.generalSettings.includeInvestInExpense = true;
    expect(computePeriodCashflowSummary(s, 'month', ref).expense).toBe(2065);
    expect(summarizeTransactionsSlice(s.transactions, true).expense).toBe(2065);
  });

  it('detects duplicate accounts ignoring case and whitespace with tx counts', () => {
    const s = createEmptyState();
    s.accounts.push(
      { id: 'a1', name: 'HSBC 滙豐銀行', type: 'bank', balance: 10000, currency: 'HKD' },
      { id: 'a2', name: '  hsbc   滙豐銀行 ', type: 'bank', balance: 0, currency: 'HKD' },
      { id: 'a3', name: '恒生銀行', type: 'bank', balance: 5000, currency: 'HKD' }
    );
    s.transactions.push({
      id: 'tx1',
      date: '2026-12-20',
      type: 'expense',
      title: '測試',
      category: '飲食',
      amountHKD: 50,
      accountRef: 'acc:a1',
    });

    const dups = findDuplicateAccounts(s);
    expect(dups.length).toBe(1);
    expect(dups[0].accounts.length).toBe(2);
    expect(dups[0].accounts.find((x) => x.account.id === 'a1')?.txCount).toBe(1);
    expect(dups[0].accounts.find((x) => x.account.id === 'a2')?.txCount).toBe(0);
  });

  it('updates holding shares, avgCost, currentPrice, FX rate, and stockName via holding_adjustment', () => {
    const s = createEmptyState();
    const h = {
      ticker: 'NVDA',
      name: 'NVIDIA',
      shares: 10,
      avgCost: 100,
      weightedAvgCost: 100,
      currentPrice: 120,
      currency: 'USD',
      accountId: 'acc_ibkr',
      costBasisHKD: 7800,
      costBasisFxRate: 7.8,
    };
    s.holdings.push({ ...h });
    registerBaseHolding(s, h);

    const res = commitTransaction(s, {
      id: 'tx_adj_1',
      date: '2026-12-27',
      type: 'holding_adjustment',
      stockAction: 'adjust',
      ticker: 'NVDA',
      accountId: 'acc_ibkr',
      stockName: '輝達 NVIDIA',
      targetShares: 15,
      targetAvgCost: 110,
      targetCurrentPrice: 135,
      targetFxRate: 7.79,
      targetCostBasisHKD: 12853.5,
      currency: 'USD',
      amountHKD: 0,
      title: '編輯持倉：NVDA',
      category: '持倉調整',
    });
    expect(res.ok).toBe(true);
    expect(s.holdings[0].shares).toBe(15);
    expect(s.holdings[0].weightedAvgCost).toBe(110);
    expect(s.holdings[0].currentPrice).toBe(135);
    expect(s.holdings[0].name).toBe('輝達 NVIDIA');
    expect(s.holdings[0].costBasisFxRate).toBe(7.79);
  });

  it('resolves HK public holidays and local HH:mm timestamps', () => {
    expect(getHkPublicHolidayName('2026-12-25')).toBe('聖誕節');
    expect(getHkPublicHolidayName('2026-07-01')).toBe('香港特區成立紀念日');
    expect(getHkPublicHolidayName('2026-12-27')).toBeNull();
    expect(formatLocalTimeHHMM('2026-12-27T08:15:00.000Z')).toMatch(/^\d{2}:\d{2}$/);
    expect(formatLocalTimeHHMM('invalid')).toBe('');
  });
});
