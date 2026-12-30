import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  applyFeatureTogglePreset,
  commitTransaction,
  computeNetWorthSummary,
  createEmptyState,
  DEFAULT_FEATURE_TOGGLES,
  editTransaction,
  hydrateAndMigrateState,
  isFeatureEnabled,
  registerBaseAccount,
  registerBaseCard,
  softDeleteTransaction,
} from '../src/core/ledger.ts';
import { recommendBestCards } from '../src/core/cards.ts';
import {
  computeAssetAllocation,
  computeBudgetSummary,
  computeCategoryBreakdown,
  computeMonthlyCalendarCells,
  computeRecurringBurnRate,
  computeSafeToSpend,
} from '../src/core/analytics.ts';
import { computeCashflowForecast } from '../src/core/forecast.ts';
import { LedgerStorage } from '../src/core/storage.ts';
import { getLocalDateStr } from '../src/core/money.ts';

function addDaysISO(baseISO: string, days: number): string {
  const [y, m, d] = baseISO.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

describe('Wave 1: Smart Card Advisor, Safe-to-Spend & Calendar View', () => {
  it('ranks credit cards by net benefit after FX fee and remaining cap', () => {
    const state = createEmptyState();
    const cardHighDining = {
      id: 'cc_dining',
      bank: 'HSBC',
      name: 'HSBC Red Card',
      last4: '1111',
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
      theme: 'red',
      rules: [
        {
          id: 'r1',
          name: '網購／餐飲 4%',
          category: '餐飲',
          keywords: ['Starbucks'],
          rate: 0.04,
          hkdPerMile: 0,
          cap: 200,
          capType: 'rebate' as const,
        },
      ],
    };
    const cardLowFee = {
      id: 'cc_fx',
      bank: 'Mox',
      name: 'Mox 0% FX',
      last4: '2222',
      limit: 50000,
      statementDay: 18,
      dueDay: 12,
      billedAmount: 0,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈' as const,
      baseRate: 0.02,
      hkdPerMile: 0,
      fxFeeRate: 0,
      theme: 'teal',
      rules: [],
    };
    state.creditCards.push(cardHighDining, cardLowFee);
    registerBaseCard(state, cardHighDining);
    registerBaseCard(state, cardLowFee);

    // Local HKD dining: 4% dining card wins over 2% flat card
    const localRecs = recommendBestCards(state.creditCards, state.transactions, {
      amountOrig: 500,
      currency: 'HKD',
      fxRateToHKD: 1,
      category: '餐飲',
      merchant: 'Starbucks',
      dateISO: '2026-08-10',
    });
    expect(localRecs[0].card.id).toBe('cc_dining');
    expect(localRecs[0].rewardAmount).toBe(20);
    expect(localRecs[0].netBenefitHKD).toBe(20);

    // Foreign JPY non-dining: 0% FX 2% card beats 1.95% FX 1% card
    const fxRecs = recommendBestCards(state.creditCards, state.transactions, {
      amountOrig: 10000,
      currency: 'JPY',
      fxRateToHKD: 0.052,
      category: '購物',
      merchant: 'Uniqlo Tokyo',
      dateISO: '2026-08-10',
    });
    expect(fxRecs[0].card.id).toBe('cc_fx');
    expect(fxRecs[0].fxFeeHKD).toBe(0);
    expect(fxRecs[1].fxFeeHKD).toBeGreaterThan(0);
    expect(fxRecs[0].netBenefitHKD).toBeGreaterThan(fxRecs[1].netBenefitHKD);
  });

  it('computes Safe-to-Spend daily allowance and monthly calendar cells with No-Spend Days', () => {
    const state = createEmptyState();
    const acc = { id: 'acc_1', name: 'HSBC', type: 'bank' as const, balance: 20000, currency: 'HKD', icon: 'bank' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);
    state.budgets.monthlyTotal = 6000;

    const today = getLocalDateStr();
    const [y, m] = today.split('-').map(Number);

    commitTransaction(state, {
      id: 'tx_exp_1',
      date: today,
      type: 'expense',
      title: '午餐',
      category: '餐飲',
      amountHKD: 300,
      accountRef: 'acc:acc_1',
      accountName: 'HSBC',
    });

    const safe = computeSafeToSpend(state);
    expect(safe.daysRemaining).toBeGreaterThanOrEqual(1);
    expect(safe.remainingBudgetHKD).toBe(5700);
    expect(safe.dailySafeHKD).toBeGreaterThan(0);

    const cal = computeMonthlyCalendarCells(state, y, m - 1);
    const todayCell = cal.cells.find((c) => c.inMonth && c.dateISO === today);
    expect(todayCell).toBeDefined();
    expect(todayCell?.expenseHKD).toBe(300);
    expect(todayCell?.isNoSpendDay).toBe(false);
    expect(cal.cells.length).toBeGreaterThanOrEqual(28);
  });
});

describe('Wave 2: Fixed Deposits, MPF, Split Categories & Recurring Burn Rate', () => {
  it('separates deposit and MPF from liquidHKD while including them in netWorthHKD and projecting maturing deposits', () => {
    const state = createEmptyState();
    const today = getLocalDateStr();
    const matureIn10Days = addDaysISO(today, 10);

    const bank = { id: 'a_bank', name: 'HSBC', type: 'bank' as const, balance: 10000, currency: 'HKD', icon: 'bank' };
    const dep = {
      id: 'a_dep',
      name: 'ZA 3個月定期',
      type: 'deposit' as const,
      balance: 100000,
      currency: 'HKD',
      icon: 'deposit',
      interestRateApr: 4.0,
      maturityDate: matureIn10Days,
    };
    const mpf = {
      id: 'a_mpf',
      name: '宏利強積金',
      type: 'mpf' as const,
      balance: 250000,
      currency: 'HKD',
      icon: 'mpf',
      mpfTrustee: '宏利 Manulife',
    };
    state.accounts.push(bank, dep, mpf);
    registerBaseAccount(state, bank);
    registerBaseAccount(state, dep);
    registerBaseAccount(state, mpf);

    const nw = computeNetWorthSummary(state);
    expect(nw.liquidHKD).toBe(10000);
    expect(nw.depositHKD).toBe(100000);
    expect(nw.mpfHKD).toBe(250000);
    expect(nw.netWorthHKD).toBe(360000);

    const alloc = computeAssetAllocation(nw);
    expect(alloc.totalGrossAssetsHKD).toBe(360000);
    expect(alloc.items.map((a) => a.category)).toEqual(['流動現金', '定期存款', 'MPF 強積金']);

    const fc = computeCashflowForecast(state, 30);
    expect(fc.startingLiquidHKD).toBe(10000);
    const matEv = fc.events.find((e) => e.kind === 'deposit_maturity');
    expect(matEv).toBeDefined();
    expect(matEv?.date).toBe(matureIn10Days);
    expect(matEv!.deltaHKD).toBeGreaterThan(100000);
  });

  it('allocates split-category transactions accurately across budget and category breakdown without double-counting', () => {
    const state = createEmptyState();
    const acc = { id: 'a1', name: 'Bank', type: 'bank' as const, balance: 10000, currency: 'HKD', icon: 'bank' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);
    state.budgets.monthlyTotal = 5000;
    state.budgets.categories = { 餐飲: 1000, 日用品: 500 };

    const today = getLocalDateStr();
    commitTransaction(state, {
      id: 'tx_split',
      date: today,
      type: 'expense',
      title: 'HKTVmall 一次過買餸同紙巾',
      category: '購物',
      amountHKD: 500,
      accountRef: 'acc:a1',
      accountName: 'Bank',
      splits: [
        { category: '餐飲', amountHKD: 320 },
        { category: '日用品', amountHKD: 180 },
      ],
    });

    const budget = computeBudgetSummary(state);
    expect(budget.totalSpent).toBe(500);
    expect(budget.items.find((c) => c.category === '餐飲')?.spent).toBe(320);
    expect(budget.items.find((c) => c.category === '日用品')?.spent).toBe(180);

    const breakdown = computeCategoryBreakdown(state, 'month');
    expect(breakdown.total).toBe(500);
    expect(breakdown.items.find((r) => r.category === '餐飲')?.amount).toBe(320);
    expect(breakdown.items.find((r) => r.category === '日用品')?.amount).toBe(180);
    expect(breakdown.items.find((r) => r.category === '購物')).toBeUndefined();

    // Editing splits & clearing receiptAttachmentId
    const ed = editTransaction(state, 'tx_split', {
      splits: [
        { category: '餐飲', amountHKD: 250 },
        { category: '日用品', amountHKD: 250 },
      ],
      receiptAttachmentId: null,
    });
    expect(ed.ok).toBe(true);
    expect(computeBudgetSummary(state).items.find((c) => c.category === '餐飲')?.spent).toBe(250);
  });

  it('computes monthly and annual fixed Recurring Burn Rate across schedules and installments', () => {
    const state = createEmptyState();
    state.recurringTransactions.push(
      {
        id: 'rec_1',
        title: 'Netflix',
        amount: 93,
        amountOriginal: 93,
        originalCurrency: 'HKD',
        frequency: '每月',
        nextDate: '2026-09-01',
        category: '娛樂',
        flowType: 'expense',
        type: 'expense',
        accountRef: 'acc:a1',
        accountName: 'Bank',
        endMode: 'indefinite',
        indefinite: true,
        totalCount: 0,
        postedCount: 0,
        endDate: '',
        enabled: true,
        paused: false,
      },
      {
        id: 'rec_2',
        title: '旅遊保險年費',
        amount: 1200,
        amountOriginal: 1200,
        originalCurrency: 'HKD',
        frequency: '每年',
        nextDate: '2027-01-01',
        category: '保險',
        flowType: 'expense',
        type: 'expense',
        accountRef: 'acc:a1',
        accountName: 'Bank',
        endMode: 'indefinite',
        indefinite: true,
        totalCount: 0,
        postedCount: 0,
        endDate: '',
        enabled: true,
        paused: false,
      },
      {
        id: 'rec_paused',
        title: '已暫停會籍',
        amount: 500,
        amountOriginal: 500,
        originalCurrency: 'HKD',
        frequency: '每月',
        nextDate: '2026-09-01',
        category: '娛樂',
        flowType: 'expense',
        type: 'expense',
        accountRef: 'acc:a1',
        accountName: 'Bank',
        endMode: 'indefinite',
        indefinite: true,
        totalCount: 0,
        postedCount: 0,
        endDate: '',
        enabled: true,
        paused: true,
      }
    );
    state.installmentPlans.push({
      id: 'inst_1',
      title: 'iPhone 17 Pro 12期',
      cardId: 'cc_1',
      category: '購物',
      totalAmountHKD: 12000,
      totalMonths: 12,
      postedMonths: 6,
      monthlyAmountHKD: 1000,
      nextDate: '2026-09-01',
      anchorDay: 1,
      enabled: true,
    });

    const burn = computeRecurringBurnRate(state);
    expect(burn.items.length).toBe(3);
    // 93/mo + 100/mo + 1000/mo = 1193/mo; annual = 1116 + 1200 + 6000 (6 remaining months) = 8316
    expect(burn.monthlyTotalHKD).toBe(1193);
    expect(burn.annualTotalHKD).toBe(8316);
  });
});

describe('Wave 3: 18 Modular Feature Toggles, Unsynced Counter & Receipt Attachments', () => {
  it('switches cleanly between lite, standard, and full feature presets and migrates legacy toggles', () => {
    const state = createEmptyState();
    expect(Object.keys(DEFAULT_FEATURE_TOGGLES).length).toBe(18);

    applyFeatureTogglePreset(state, 'lite');
    expect(isFeatureEnabled(state, 'budget')).toBe(true);
    expect(isFeatureEnabled(state, 'stocks')).toBe(false);
    expect(isFeatureEnabled(state, 'cardAdvisor')).toBe(false);
    expect(isFeatureEnabled(state, 'mpfAndDeposit')).toBe(false);
    expect(isFeatureEnabled(state, 'receiptPhotos')).toBe(false);

    applyFeatureTogglePreset(state, 'standard');
    expect(isFeatureEnabled(state, 'cardAdvisor')).toBe(true);
    expect(isFeatureEnabled(state, 'safeToSpend')).toBe(true);
    expect(isFeatureEnabled(state, 'calendarView')).toBe(true);
    expect(isFeatureEnabled(state, 'stocks')).toBe(false);

    applyFeatureTogglePreset(state, 'full');
    for (const key of Object.keys(DEFAULT_FEATURE_TOGGLES) as Array<keyof typeof DEFAULT_FEATURE_TOGGLES>) {
      expect(isFeatureEnabled(state, key)).toBe(true);
    }

    // Legacy state missing v5 toggles gets defaults backfilled
    const hydrated = hydrateAndMigrateState(JSON.stringify({ accounts: [], transactions: [], featureToggles: { stocks: false } }));
    expect(hydrated.appVersion).toBe('5.7.0 PWA');
    expect(hydrated.featureToggles.stocks).toBe(false);
    expect(hydrated.featureToggles.cardAdvisor).toBe(true);
    expect(hydrated.featureToggles.splitCategory).toBe(true);
  });

  it('tracks unsyncedChangesCount across commit/edit/delete and persists receipt attachments in IndexedDB v3', async () => {
    const state = createEmptyState();
    const acc = { id: 'a1', name: 'Bank', type: 'bank' as const, balance: 5000, currency: 'HKD', icon: 'bank' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    expect(state.cloudSync.unsyncedChangesCount).toBe(0);
    commitTransaction(state, {
      id: 'tx_u1',
      date: getLocalDateStr(),
      type: 'expense',
      title: 'Coffee',
      category: '餐飲',
      amountHKD: 45,
      accountRef: 'acc:a1',
      accountName: 'Bank',
      receiptAttachmentId: 'rcpt_test_1',
    });
    expect(state.cloudSync.unsyncedChangesCount).toBe(1);

    editTransaction(state, 'tx_u1', { title: 'Flat White' });
    expect(state.cloudSync.unsyncedChangesCount).toBe(2);

    softDeleteTransaction(state, 'tx_u1');
    expect(state.cloudSync.unsyncedChangesCount).toBe(3);

    const storage = new LedgerStorage();
    const saved = await storage.saveAttachment('rcpt_test_1', 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4');
    expect(saved).toBe(true);
    expect(await storage.loadAttachment('rcpt_test_1')).toBe('data:image/webp;base64,UklGRh4AAABXRUJQVlA4');
    await storage.deleteAttachment('rcpt_test_1');
    expect(await storage.loadAttachment('rcpt_test_1')).toBeNull();
    storage.closeChannel();
  });
});
