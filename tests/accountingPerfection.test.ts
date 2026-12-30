import { describe, expect, it } from 'vitest';
import {
  commitTransaction,
  computeNetWorthSummary,
  createEmptyState,
  duplicateTransaction,
  editTransaction,
  rebuildFinanceState,
  renameMainCategory,
  settleMaturedDeposit,
} from '../src/core/ledger.ts';
import { computeCardRebate, recommendBestCards } from '../src/core/cards.ts';
import {
  DEFAULT_BROKERS,
  evaluateHoldingPnL,
  getBrokerFeeQuote,
  mergeHoldingsByTicker,
} from '../src/core/stocks.ts';
import {
  computeBudgetSummary,
  computeCategoryBreakdown,
  computeMonthlyCalendarCells,
  computeMonthlyCashflowTrend,
  computePeriodCashflowSummary,
  computeRecurringBurnRate,
  computeTagProjectSummary,
} from '../src/core/analytics.ts';
import { computeCashflowForecast } from '../src/core/forecast.ts';
import { computeAnnualTaxAndClaimsSummary, computeMonthlyWrapUp } from '../src/core/insights.ts';
import { createCalibrationTransaction } from '../src/core/reconcile.ts';
import { processDueCardStatements, saveRecurringSchedule } from '../src/core/recurring.ts';
import { evalSafeAmountExpression, parseFormAmount } from '../src/core/money.ts';
import type { CreditCard, LedgerState } from '../src/types/ledger.ts';

function createRichAccountingState(): LedgerState {
  const s = createEmptyState();
  s.onboardingCompleted = true;
  s.fxRates = { HKD: 1, USD: 7.8, JPY: 0.052, EUR: 8.5 };
  s.accounts.push(
    {
      id: 'acc_hsbc',
      name: 'HSBC Multi',
      type: 'bank',
      currency: 'HKD',
      balance: 100000,
      currencyBalances: { HKD: 100000, USD: 5000 },
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'acc_dep_usd',
      name: 'USD Time Deposit',
      type: 'deposit',
      currency: 'USD',
      balance: 10000,
      interestRateApr: 4.5,
      maturityDate: '2026-03-15',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'acc_loan_old',
      name: 'Old Loan',
      type: 'loan',
      currency: 'HKD',
      balance: 50000,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'acc_loan_new',
      name: 'New Low-APR Loan',
      type: 'loan',
      currency: 'HKD',
      balance: 0,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'acc_broker',
      name: 'Futu Multi',
      type: 'broker',
      currency: 'HKD',
      balance: 100000,
      currencyBalances: { HKD: 100000, USD: 20000 },
      brokerId: 'futu',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'acc_mpf',
      name: 'Manulife MPF',
      type: 'mpf',
      currency: 'HKD',
      balance: 200000,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
  );

  const card: CreditCard = {
    id: 'card_red',
    name: 'HSBC Red',
    bank: 'HSBC',
    limit: 80000,
    statementDay: 31,
    dueDay: 30,
    billedAmount: 0,
    unbilledAmount: 0,
    prepaidBalance: 0,
    rebateBalance: 0,
    milesBalance: 0,
    rewardUnit: '現金回贈',
    baseRate: 0.01,
    fxFeeRate: 0.0195,
    rules: [
      {
        id: 'r_dining_cap',
        name: 'Dining 6% Cap 2000',
        category: '飲食',
        rate: 0.06,
        monthlyCap: 2000,
        isPromo: true,
      },
      {
        id: 'r_non_promo',
        name: 'Base Plus 2%',
        category: '交通',
        rate: 0.02,
        isPromo: false,
      },
    ],
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  s.creditCards.push(card);

  s.financeEngine.base = {
    accounts: s.accounts.map((a) => ({
      id: a.id,
      balance: a.balance,
      currencyBalances: a.currencyBalances ? { ...a.currencyBalances } : undefined,
    })),
    creditCards: s.creditCards.map((c) => ({
      id: c.id,
      billedAmount: c.billedAmount,
      unbilledAmount: c.unbilledAmount,
      prepaidBalance: c.prepaidBalance,
      rebateBalance: c.rebateBalance,
      milesBalance: c.milesBalance,
    })),
    holdings: [],
  };
  return s;
}

describe('Core Accounting Perfection & Mathematical Invariants (F1-F14)', () => {
  it('F1: holding_adjustment resets dilutedCostBasisHKD (no phantom loss) & mergeHoldingsByTicker preserves dilutedCostBasisHKD', () => {
    const s = createRichAccountingState();
    // Buy 100 shares @ $100 USD ($78,000 HKD)
    commitTransaction(s, {
      id: 'tx_buy_1',
      date: '2026-02-01',
      type: 'stock',
      stockAction: 'buy',
      ticker: 'AAPL',
      shares: 100,
      price: 100,
      feeOrig: 0,
      title: 'Buy AAPL',
      category: '股票',
      amountHKD: 78000,
      originalCurrency: 'USD',
      originalAmount: 10000,
      txFxRate: 7.8,
      accountId: 'acc_broker',
      accountRef: 'acc:acc_broker',
      accountName: 'Futu Multi',
      accountCurrency: 'USD',
    });
    // Adjust holding down to 10 shares @ $100 USD ($7,800 HKD)
    commitTransaction(s, {
      id: 'tx_adj_1',
      date: '2026-02-05',
      type: 'holding_adjustment',
      ticker: 'AAPL',
      accountId: 'acc_broker',
      targetShares: 10,
      targetAvgCost: 100,
      targetCurrentPrice: 100,
      targetFxRate: 7.8,
      currency: 'USD',
      title: 'Adjust AAPL',
      category: '持倉調整',
      amountHKD: 0,
    });

    const h = s.holdings.find((x) => x.ticker === 'AAPL')!;
    expect(h.costBasisHKD).toBe(7800);
    expect(h.dilutedCostBasisHKD).toBe(7800);

    // Diluted PnL must be $0 (NOT -$70,200 phantom loss!)
    const evDiluted = evaluateHoldingPnL(h, s.fxRates, s.fxManualOverrides, 'diluted');
    expect(evDiluted.totalPnLHKD).toBe(0);
    expect(evDiluted.pricePnLHKD + evDiluted.fxPnLHKD).toBe(evDiluted.totalPnLHKD);

    // Merging a lot with dilutedCostBasisHKD and a lot without it must coalesce costBasisHKD cleanly
    const merged = mergeHoldingsByTicker([
      h,
      { ...h, accountId: 'acc_other', shares: 10, costBasisHKD: 8000, dilutedCostBasisHKD: undefined },
    ]);
    expect(merged[0].dilutedCostBasisHKD).toBe(15800);
  });

  it('F2: bank-account linked refunds offset expense across cashflow, budget, breakdown, trend, calendar, tags & annual tax (never inflate income)', () => {
    const s = createRichAccountingState();
    s.budgets.monthlyTotal = 5000;
    s.budgets.categories = { 購物: 3000 };

    commitTransaction(s, {
      id: 'tx_bank_buy',
      date: '2026-02-10',
      type: 'expense',
      title: 'Uniqlo Online',
      category: '購物',
      amountHKD: 1200,
      grossAmountHKD: 1200,
      originalCurrency: 'HKD',
      originalAmount: 1200,
      accountRef: 'acc:acc_hsbc',
      accountName: 'HSBC Multi',
      tags: ['Wardrobe'],
    });
    // Linked refund back to bank account (acc:acc_hsbc, NOT card:*)
    commitTransaction(s, {
      id: 'tx_bank_refund',
      date: '2026-02-12',
      type: 'income',
      title: 'Uniqlo Return Refund',
      category: '退款',
      amountHKD: 400,
      grossAmountHKD: 400,
      originalCurrency: 'HKD',
      originalAmount: 400,
      accountRef: 'acc:acc_hsbc',
      accountName: 'HSBC Multi',
      refundOfTxId: 'tx_bank_buy',
      tags: ['Wardrobe'],
    });

    const refDate = new Date(2026, 1, 20);
    const cf = computePeriodCashflowSummary(s, 'month', refDate);
    expect(cf.income).toBe(0); // Refund MUST NOT inflate income
    expect(cf.expense).toBe(800); // 1200 - 400

    const budget = computeBudgetSummary(s, refDate);
    expect(budget.totalSpent).toBe(800);
    expect(budget.items.find((i) => i.category === '購物')?.spent).toBe(800);

    const trend = computeMonthlyCashflowTrend(s, 1, refDate);
    expect(trend[0].income).toBe(0);
    expect(trend[0].expense).toBe(800);

    const tax = computeAnnualTaxAndClaimsSummary(s, 2026, 'calendar');
    expect(tax.totalIncomeHKD).toBe(0);
    expect(tax.totalExpenseHKD).toBe(800);
    expect(tax.categoryTotals.find((c) => c.category === '購物')?.amountHKD).toBe(800);

    const cal = computeMonthlyCalendarCells(s, 2026, 1, '2026-02-20');
    expect(cal.cells.find((c) => c.dateISO === '2026-02-12')?.incomeHKD).toBe(0);

    const tags = computeTagProjectSummary(s, 'all');
    expect(tags.find((t) => t.tag === 'Wardrobe')?.expense).toBe(800);
    expect(tags.find((t) => t.tag === 'Wardrobe')?.income).toBe(0);

    const breakdown = computeCategoryBreakdown(s, 'all');
    expect(breakdown.items.find((i) => i.category === '購物')?.amount).toBe(800);
  });

  it('F3 + F4 + Net Worth Conservation: cashout consumes prepaidBalance & Loan->Loan refinancing preserves net worth', () => {
    const s = createRichAccountingState();
    const initialNW = computeNetWorthSummary(s).netWorthHKD;

    // 1. Overpay card by $500 -> prepaidBalance = $500, NW unchanged
    commitTransaction(s, {
      id: 'tx_prepay',
      date: '2026-02-01',
      type: 'repay',
      title: 'Overpay Card',
      category: '卡數還款',
      amountHKD: 500,
      fromAccountId: 'acc_hsbc',
      cardId: 'card_red',
      accountRef: 'acc:acc_hsbc',
    });
    expect(s.creditCards[0].prepaidBalance).toBe(500);
    expect(computeNetWorthSummary(s).netWorthHKD).toBe(initialNW);

    // 2. Cashout $1,000 ($20 fee, $980 net cash): MUST consume $500 prepaid first -> prepaid = 0, unbilled = 500, NW drops by exact -$20 fee!
    commitTransaction(s, {
      id: 'tx_cashout',
      date: '2026-02-02',
      type: 'cashout',
      title: 'Card Cashout',
      category: '套現',
      amountHKD: 1000,
      feeHKD: 20,
      netCashAmt: 980,
      cardId: 'card_red',
      destinationAccountId: 'acc_hsbc',
      accountRef: 'card:card_red',
    });
    expect(s.creditCards[0].prepaidBalance).toBe(0);
    expect(s.creditCards[0].unbilledAmount).toBe(500);
    expect(computeNetWorthSummary(s).netWorthHKD).toBe(initialNW - 20);

    // 3. Loan -> Loan refinancing ($20,000 principal, $0 interest): new loan increases +$20k, old loan decreases -$20k, NW unchanged!
    const nwBeforeRefi = computeNetWorthSummary(s).netWorthHKD;
    const refiRes = commitTransaction(s, {
      id: 'tx_refi',
      date: '2026-02-03',
      type: 'transfer',
      title: 'Refinance Old Loan',
      category: '貸款還款',
      amountHKD: 20000,
      fromAccountId: 'acc_loan_new',
      toAccountId: 'acc_loan_old',
      loanPrincipalHKD: 20000,
      loanInterestHKD: 0,
      accountRef: 'acc:acc_loan_new',
    });
    expect(refiRes.ok).toBe(true);
    expect(s.accounts.find((a) => a.id === 'acc_loan_new')?.balance).toBe(20000);
    expect(s.accounts.find((a) => a.id === 'acc_loan_old')?.balance).toBe(30000);
    expect(computeNetWorthSummary(s).netWorthHKD).toBe(nwBeforeRefi);
  });

  it('F5: renameMainCategory propagates to credit card reward rules & installment plans', () => {
    const s = createRichAccountingState();
    s.installmentPlans.push({
      id: 'inst_1',
      title: 'Dining Club',
      cardId: 'card_red',
      category: '飲食',
      totalAmountHKD: 6000,
      totalMonths: 6,
      monthlyAmountHKD: 1000,
      postedMonths: 0,
      startDate: '2026-02-01',
      nextDate: '2026-02-01',
      enabled: true,
    });
    const res = renameMainCategory(s, 'expense', '飲食', '餐飲美食');
    expect(res.ok).toBe(true);
    expect(s.creditCards[0].rules[0].category).toBe('餐飲美食');
    expect(s.installmentPlans[0].category).toBe('餐飲美食');

    // New spend under renamed category still earns 6% bonus!
    const rw = computeCardRebate(s.creditCards[0], 1000, '餐飲美食', 'Bistro', '2026-02-10', s.transactions);
    expect(rw.rebate).toBe(60);
  });

  it('F6 + F7: card calibration earns zero reward & never eats monthlyCap; linked refund restores monthlyCap quota; explicit isPromo=false respected', () => {
    const s = createRichAccountingState();
    // 1. Calibration adjustment on card (+$1,500 statement debt diff): MUST earn 0 rebate & 0 cap usage
    const cal = createCalibrationTransaction(s, 'card:card_red', 1500, '2026-02-05');
    expect(cal.ok).toBe(true);
    expect(s.creditCards[0].rebateBalance).toBe(0);
    expect(s.transactions[0].rebateEarned).toBe(0);

    // 2. Dining spend $2,000 hits monthlyCap ($2,000) -> earns 6% = $120
    commitTransaction(s, {
      id: 'tx_dine_1',
      date: '2026-02-06',
      type: 'expense',
      title: 'Omakase',
      category: '飲食',
      amountHKD: 2000,
      grossAmountHKD: 2000,
      originalCurrency: 'HKD',
      originalAmount: 2000,
      accountRef: 'card:card_red',
      accountName: 'HSBC Red',
      isCard: true,
    });
    expect(s.creditCards[0].rebateBalance).toBe(120);

    // 3. Full linked refund $2,000 reverses $120 rebate AND restores full $2,000 monthlyCap quota!
    commitTransaction(s, {
      id: 'tx_dine_ref',
      date: '2026-02-07',
      type: 'income',
      title: 'Omakase Refund',
      category: '退款',
      amountHKD: 2000,
      grossAmountHKD: 2000,
      originalCurrency: 'HKD',
      originalAmount: 2000,
      accountRef: 'card:card_red',
      accountName: 'HSBC Red',
      isCard: true,
      refundOfTxId: 'tx_dine_1',
    });
    expect(s.creditCards[0].rebateBalance).toBe(0);

    // 4. Subsequent $2,000 dining spend gets FULL 6% ($120) again because refund freed the cap!
    const nextRw = computeCardRebate(s.creditCards[0], 2000, '飲食', 'Sushi', '2026-02-10', s.transactions);
    expect(nextRw.rebate).toBe(120);
    const rec = recommendBestCards(s.creditCards, s.transactions, {
      amountOrig: 2000,
      currency: 'HKD',
      fxRateToHKD: 1,
      category: '飲食',
      dateISO: '2026-02-10',
    });
    expect(rec[0].capNote).toContain('2000');

    // 5. Explicit isPromo=false on rule must NOT be forced to true
    const nonPromo = computeCardRebate(s.creditCards[0], 500, '交通', 'MTR', '2026-02-10', s.transactions);
    expect(nonPromo.rebate).toBe(10);
    expect(nonPromo.isPromo).toBe(false);
  });

  it('F8 + F9: Monthly Wrap-Up deducts refund & rewardReversal; Calendar honors isTxCountedInSummary; Burn Rate uses getCurrencyRate & exact annuals', () => {
    const s = createRichAccountingState();
    s.generalSettings.hideReimbursableFromBudget = true;

    // Last month (Jan 2026) spend + partial refund + reward reversal
    commitTransaction(s, {
      id: 'tx_jan_dine',
      date: '2026-01-10',
      type: 'expense',
      title: 'Hotel Buffet',
      category: '飲食',
      amountHKD: 1000,
      grossAmountHKD: 1000,
      originalCurrency: 'HKD',
      originalAmount: 1000,
      accountRef: 'card:card_red',
      accountName: 'HSBC Red',
      isCard: true,
    });
    commitTransaction(s, {
      id: 'tx_jan_ref',
      date: '2026-01-12',
      type: 'income',
      title: 'Hotel Partial Refund',
      category: '退款',
      amountHKD: 500,
      grossAmountHKD: 500,
      originalCurrency: 'HKD',
      originalAmount: 500,
      accountRef: 'card:card_red',
      accountName: 'HSBC Red',
      isCard: true,
      refundOfTxId: 'tx_jan_dine',
    });
    // Reimbursable company claim in Feb (hidden from personal spend/calendar)
    commitTransaction(s, {
      id: 'tx_feb_claim',
      date: '2026-02-15',
      type: 'expense',
      title: 'Client Taxi',
      category: '交通',
      amountHKD: 250,
      grossAmountHKD: 250,
      originalCurrency: 'HKD',
      originalAmount: 250,
      accountRef: 'acc:acc_hsbc',
      accountName: 'HSBC Multi',
      reimbursable: true,
      tags: ['BizTrip'],
    });
    // Excluded calibration with tag must NOT pollute tag summary
    commitTransaction(s, {
      id: 'tx_tag_excl',
      date: '2026-02-16',
      type: 'expense',
      title: 'Excluded Adj',
      category: '其他',
      amountHKD: 9999,
      grossAmountHKD: 9999,
      originalCurrency: 'HKD',
      originalAmount: 9999,
      accountRef: 'acc:acc_hsbc',
      accountName: 'HSBC Multi',
      excludeFromStats: true,
      tags: ['BizTrip'],
    });

    const wrap = computeMonthlyWrapUp(s, new Date(2026, 1, 3));
    expect(wrap.topCategory).toBe('飲食');
    expect(wrap.topCategoryHKD).toBe(500); // 1000 - 500 refund
    expect(wrap.rebateEarnedHKD).toBe(30); // $60 earned - $30 reversed

    const cal = computeMonthlyCalendarCells(s, 2026, 1, '2026-02-20');
    // Reimbursable hidden from budget -> Feb 15 personal spend = 0 (No-Spend Day!)
    expect(cal.cells.find((c) => c.dateISO === '2026-02-15')?.expenseHKD).toBe(0);

    const tags = computeTagProjectSummary(s, 'all');
    expect(tags.find((t) => t.tag === 'BizTrip')?.expense).toBe(250); // Excluded $9999 NOT counted

    // Recurring burn rate: USD currency missing from fxRates falls back to DEFAULT_FX_RATES (not 1:1!)
    s.fxRates = { HKD: 1 };
    saveRecurringSchedule(s, {
      id: 'rec_usd_annual',
      title: 'Annual Cloud USD',
      flowType: 'expense',
      category: '訂閱',
      amountOriginal: 100,
      originalCurrency: 'USD',
      accountRef: 'card:card_red',
      accountName: 'HSBC Red',
      frequency: '每年',
      nextDate: '2026-04-01',
      endMode: 'never',
      totalCount: 0,
      endDate: '',
      enabled: true,
    });
    const burn = computeRecurringBurnRate(s);
    // DEFAULT_FX_RATES.USD = 7.785 -> exact annual = 778.50 (zero double-rounding drift!)
    expect(burn.annualTotalHKD).toBe(778.5);
  });

  it('F10 + F11 + F12 + F13 + F14: forecast fxFee/residual/non-liquid, HK stamp IEEE 754, atomic multi-ccy deposit, idempotent statement close & high-precision expr', () => {
    // F11a: HK stamp duty exact IEEE 754 edge case: 1.1 * 10000 = 11000.000000000002 -> stamp MUST be $11 (NOT $12!)
    const stampQuote = getBrokerFeeQuote(DEFAULT_BROKERS, 'futu', 1.1 * 10000, 'HK', 10000, 'buy');
    expect(stampQuote.breakdown.stampDuty).toBe(11);

    // F14: High-precision expression parsing for FX rates & penny stock prices
    expect(evalSafeAmountExpression('1/7.8', 6)).toBe(0.128205);
    expect(parseFormAmount('0.0025 + 0.001', 0, { precision: 6 })).toBe(0.0035);

    const s = createRichAccountingState();

    // F11b + F11c: Editing stock trade syncs originalAmount & selling penny stock with fee > gross deducts exact net cash
    commitTransaction(s, {
      id: 'tx_penny_buy',
      date: '2026-02-01',
      type: 'stock',
      stockAction: 'buy',
      ticker: '0005.HK',
      shares: 100,
      price: 1,
      feeOrig: 0,
      title: 'Buy Penny',
      category: '股票',
      amountHKD: 100,
      originalCurrency: 'HKD',
      originalAmount: 100,
      txFxRate: 1,
      accountId: 'acc_broker',
      accountRef: 'acc:acc_broker',
      accountCurrency: 'HKD',
    });
    editTransaction(s, 'tx_penny_buy', { shares: 50, price: 0.1, feeOrig: 0 });
    expect(s.transactions.find((t) => t.id === 'tx_penny_buy')?.originalAmount).toBe(5);

    const brokerBeforeSell = s.accounts.find((a) => a.id === 'acc_broker')!.currencyBalances!.HKD;
    commitTransaction(s, {
      id: 'tx_penny_sell',
      date: '2026-02-02',
      type: 'stock',
      stockAction: 'sell',
      ticker: '0005.HK',
      shares: 50,
      price: 0.1, // gross = $5, fee = $15 -> net cash = -$10!
      feeOrig: 15,
      title: 'Sell Penny',
      category: '股票',
      amountHKD: 0,
      originalCurrency: 'HKD',
      originalAmount: 0,
      txFxRate: 1,
      accountId: 'acc_broker',
      accountRef: 'acc:acc_broker',
      accountCurrency: 'HKD',
    });
    expect(s.accounts.find((a) => a.id === 'acc_broker')!.currencyBalances!.HKD).toBe(brokerBeforeSell - 10);
    expect(s.realizedStockPnL).toBe(-15); // Bought for $5, sold for $5 - $15 fee = -$15 exact loss!

    // F12a: USD Time Deposit settles cleanly into HSBC Multi's USD pocket (exact $10,000 + $112.50 = $15,112.50 USD, zero FX drift!)
    const settleRes = settleMaturedDeposit(s, {
      depositAccountId: 'acc_dep_usd',
      destinationAccountId: 'acc_hsbc',
      interestOrig: 112.5,
      dateISO: '2026-03-15',
    });
    expect(settleRes.ok).toBe(true);
    expect(s.accounts.find((a) => a.id === 'acc_hsbc')?.currencyBalances?.USD).toBe(15112.5);
    expect(s.accounts.find((a) => a.id === 'acc_dep_usd')?.balance).toBe(0);

    // F12b: duplicateTransaction resets splitSettled & one-time rebateOffset
    commitTransaction(s, {
      id: 'tx_aa_orig',
      date: '2026-02-10',
      type: 'expense',
      title: 'Group Dinner',
      category: '飲食',
      amountHKD: 400,
      grossAmountHKD: 400,
      originalCurrency: 'HKD',
      originalAmount: 400,
      accountRef: 'acc:acc_hsbc',
      splitPeerShareHKD: 200,
      splitSettled: true,
    });
    const dup = duplicateTransaction(s, 'tx_aa_orig', '2026-02-11');
    expect(dup.ok).toBe(true);
    expect(dup.duplicated?.splitSettled).toBe(false);

    // F10: Cashflow forecast includes card fxFee on foreign recurring, exact final installment residual, and ignores MPF recurring
    saveRecurringSchedule(s, {
      id: 'rec_card_usd',
      title: 'Netflix USD',
      flowType: 'expense',
      category: '訂閱',
      amountOriginal: 100,
      originalCurrency: 'USD',
      accountRef: 'card:card_red',
      accountName: 'HSBC Red',
      frequency: '每月',
      nextDate: '2026-03-05',
      endMode: 'count',
      totalCount: 1,
      endDate: '',
      enabled: true,
    });
    saveRecurringSchedule(s, {
      id: 'rec_mpf',
      title: 'MPF Contribution',
      flowType: 'income',
      category: '其他',
      amountOriginal: 3000,
      originalCurrency: 'HKD',
      accountRef: 'acc:acc_mpf',
      accountName: 'Manulife MPF',
      frequency: '每月',
      nextDate: '2026-03-10',
      endMode: 'never',
      totalCount: 0,
      endDate: '',
      enabled: true,
    });
    s.installmentPlans.push({
      id: 'inst_residual',
      title: 'iPhone',
      cardId: 'card_red',
      category: '購物',
      totalAmountHKD: 1000,
      totalMonths: 3,
      monthlyAmountHKD: 333.33,
      postedMonths: 2, // Last slice must be 1000 - 666.66 = 333.34!
      startDate: '2026-01-05',
      nextDate: '2026-03-05',
      enabled: true,
    });
    const fc = computeCashflowForecast(s, 60, '2026-03-01');
    // MPF recurring must NOT appear in liquid cashflow events
    expect(fc.events.some((e) => e.label === 'MPF Contribution')).toBe(false);
    // Card due on 2026-04-30 should include USD 100 * 7.8 * 1.0195 = 795.21 + 333.34 = 1128.55
    const cardEvent = fc.events.find((e) => e.kind === 'card_due' && e.date === '2026-04-30');
    expect(cardEvent?.deltaHKD).toBe(-1128.55);

    // F13: processDueCardStatements uses deterministic ID and detects cashout unbilled activity
    const s2 = createRichAccountingState();
    commitTransaction(s2, {
      id: 'tx_co_jan',
      date: '2026-01-20',
      type: 'cashout',
      title: 'Jan Cashout',
      category: '套現',
      amountHKD: 5000,
      feeHKD: 0,
      netCashAmt: 5000,
      cardId: 'card_red',
      destinationAccountId: 'acc_hsbc',
      accountRef: 'card:card_red',
    });
    const closed = processDueCardStatements(s2, '2026-02-05');
    expect(closed).toBe(1);
    const stmtTx = s2.transactions.find((t) => t.type === 'statement_close');
    expect(stmtTx?.id).toBe('txstmt_card_red_2026-01-31');
    expect(s2.creditCards[0].billedAmount).toBe(5000);
    expect(s2.creditCards[0].unbilledAmount).toBe(0);

    // Checkpoint vs full-replay equivalence check
    const snapIncremental = computeNetWorthSummary(s);
    s.financeEngine.checkpoints = [];
    expect(rebuildFinanceState(s).ok).toBe(true);
    expect(computeNetWorthSummary(s)).toEqual(snapIncremental);
  });
});
