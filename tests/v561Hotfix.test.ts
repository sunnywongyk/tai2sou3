import { describe, expect, it } from 'vitest';
import {
  commitTransaction,
  createEmptyState,
  deleteAccountSafely,
  deleteCardSafely,
  editTransaction,
  hydrateAndMigrateState,
  rebuildFinanceState,
  registerBaseAccount,
  registerBaseCard,
  softDeleteTransaction,
  updateHoldingPrice,
} from '../src/core/ledger.ts';
import { inspectAndImportVault, mergeVaultStates } from '../src/core/cloudSync.ts';
import { computeBudgetSummary, computeCategoryBreakdown, computePeriodCashflowSummary } from '../src/core/analytics.ts';
import { processDueCardStatements, processDueSchedules } from '../src/core/recurring.ts';
import { decryptVaultPayload, encryptVaultPayload } from '../src/core/crypto.ts';
import { exportTransactionsCsv } from '../src/core/reconcile.ts';
import { computeAnnualTaxAndClaimsSummary, exportAnnualTaxSummaryCsv } from '../src/core/insights.ts';

describe('v5.6.1 Critical Audit Fixes — Financial Engine, Sync & Security', () => {
  it('#1 preserves live/manually updated stock market quotes across full reloads and backdated edits', () => {
    const state = createEmptyState();
    const broker = { id: 'acc_futu', name: '富途 USD', type: 'broker' as const, balance: 5000, currency: 'USD' };
    state.accounts.push(broker);
    registerBaseAccount(state, broker);

    const buyRes = commitTransaction(state, {
      id: 'tx_buy_nvda',
      date: '2026-03-10',
      type: 'stock',
      stockAction: 'buy',
      ticker: 'NVDA',
      stockName: 'NVIDIA',
      shares: 10,
      price: 100,
      feeOrig: 0,
      originalCurrency: 'USD',
      txFxRate: 7.78,
      amountHKD: 7780,
      accountId: 'acc_futu',
      accountRef: 'acc:acc_futu',
      title: '買入 NVDA',
      category: '股票',
      createdAt: '2026-03-10T09:00:00.000Z',
    });
    expect(buyRes.ok).toBe(true);

    // Update live stock price to $138 (newer than trade createdAt)
    const upd = updateHoldingPrice(state, 'NVDA', 'acc_futu', 138, {
      prevClose: 135,
      quoteUpdatedAt: '2026-04-01T08:00:00.000Z',
    });
    expect(upd.ok).toBe(true);
    expect(state.holdings[0].currentPrice).toBe(138);

    // Simulate full app reload (serialize -> hydrate -> full rebuildFinanceState without dirtyFromDate)
    const reloaded = hydrateAndMigrateState(JSON.stringify(state));
    rebuildFinanceState(reloaded);
    const nvda = reloaded.holdings.find((h) => h.ticker === 'NVDA');
    expect(nvda?.currentPrice).toBe(138);
    expect(nvda?.prevClose).toBe(135);
    expect(nvda?.quoteUpdatedAt).toBe('2026-04-01T08:00:00.000Z');
  });

  it('#2 prevents FX balance drift on same-currency USD stock trades, dividends, and foreign bank metadata edits', () => {
    const state = createEmptyState();
    state.fxRates.USD = 7.78;
    const broker = { id: 'acc_ibkr', name: 'IBKR USD', type: 'broker' as const, balance: 10000, currency: 'USD' };
    state.accounts.push(broker);
    registerBaseAccount(state, broker);

    // Buy $1,000 USD stock + receive $50 USD dividend + spend $100 USD from USD account
    expect(
      commitTransaction(state, {
        id: 'tx_usd_buy',
        date: '2026-03-01',
        type: 'stock',
        stockAction: 'buy',
        ticker: 'AAPL',
        shares: 5,
        price: 200,
        feeOrig: 0,
        originalCurrency: 'USD',
        txFxRate: 7.78,
        amountHKD: 7780,
        accountId: 'acc_ibkr',
        accountRef: 'acc:acc_ibkr',
        title: 'Buy AAPL',
        category: '股票',
      }).ok
    ).toBe(true);

    expect(
      commitTransaction(state, {
        id: 'tx_usd_div',
        date: '2026-03-15',
        type: 'stock_dividend',
        ticker: 'AAPL',
        originalCurrency: 'USD',
        originalAmount: 50,
        taxOrig: 0,
        txFxRate: 7.78,
        amountHKD: 389,
        accountId: 'acc_ibkr',
        accountRef: 'acc:acc_ibkr',
        title: 'AAPL Dividend',
        category: '投資',
      }).ok
    ).toBe(true);

    expect(
      commitTransaction(state, {
        id: 'tx_usd_exp',
        date: '2026-03-20',
        type: 'expense',
        title: 'Data Fee',
        category: '日常',
        originalCurrency: 'USD',
        originalAmount: 100,
        txFxRate: 7.78,
        amountHKD: 778,
        accountRef: 'acc:acc_ibkr',
      }).ok
    ).toBe(true);

    expect(state.accounts[0].balance).toBe(8950);

    // Live USD FX rate shifts sharply to 7.90, then full reload + metadata edit on USD expense
    state.fxRates.USD = 7.9;
    rebuildFinanceState(state);
    expect(state.accounts[0].balance).toBe(8950);

    const editRes = editTransaction(state, 'tx_usd_exp', { title: 'Market Data Subscription', category: '訂閱' });
    expect(editRes.ok).toBe(true);
    expect(state.accounts[0].balance).toBe(8950);
  });

  it('#3 propagates editTransaction updatedAt, hydrated budgets.updatedAt, and deleted account/card tombstones across devices', () => {
    const devA = createEmptyState();
    const acc1 = { id: 'acc_keep', name: 'HSBC', type: 'bank' as const, balance: 5000, currency: 'HKD', updatedAt: '2026-04-01T00:00:00.000Z' };
    const accUnused = { id: 'acc_unused', name: 'Old Wallet', type: 'wallet' as const, balance: 0, currency: 'HKD', updatedAt: '2026-04-01T00:00:00.000Z' };
    const cardUnused = {
      id: 'card_unused',
      name: 'Old Card',
      bank: 'Citi',
      limit: 20000,
      statementDay: 15,
      dueDay: 5,
      rewardUnit: '現金回贈' as const,
      fxFeeRate: 0.0195,
      unbilledAmount: 0,
      billedAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rules: [],
      updatedAt: '2026-04-01T00:00:00.000Z',
    };
    devA.accounts.push(acc1, accUnused);
    devA.creditCards.push(cardUnused);
    registerBaseAccount(devA, acc1);
    registerBaseAccount(devA, accUnused);
    registerBaseCard(devA, cardUnused);

    commitTransaction(devA, {
      id: 'tx_edit_sync',
      date: '2026-04-05',
      type: 'expense',
      title: 'Coffee',
      category: '飲食',
      amountHKD: 40,
      accountRef: 'acc:acc_keep',
      createdAt: '2026-04-05T08:00:00.000Z',
      updatedAt: '2026-04-05T08:00:00.000Z',
    });
    devA.budgets.monthlyTotal = 15000;
    devA.budgets.updatedAt = '2026-04-05T08:00:00.000Z';

    // Clone to Device B; Device B edits tx + updates budget; Device A deletes unused account & card
    const devB = hydrateAndMigrateState(JSON.stringify(devA));
    expect(devB.budgets.updatedAt).toBe('2026-04-05T08:00:00.000Z');

    const editRes = editTransaction(devB, 'tx_edit_sync', { title: 'Specialty Latte', amountHKD: 55 });
    expect(editRes.ok).toBe(true);
    expect(devB.transactions.find((t) => t.id === 'tx_edit_sync')?.updatedAt).not.toBe('2026-04-05T08:00:00.000Z');

    devB.budgets.monthlyTotal = 20000;
    devB.budgets.updatedAt = '2026-04-06T12:00:00.000Z';

    // Simulate round-trip hydration of Device B backup
    const devBHydrated = hydrateAndMigrateState(JSON.stringify(devB));
    expect(devBHydrated.budgets.updatedAt).toBe('2026-04-06T12:00:00.000Z');

    expect(deleteAccountSafely(devA, 'acc_unused').ok).toBe(true);
    expect(deleteCardSafely(devA, 'card_unused').ok).toBe(true);

    const { merged } = mergeVaultStates(devA, devBHydrated);
    const mergedTx = merged.transactions.find((t) => t.id === 'tx_edit_sync');
    expect(mergedTx?.title).toBe('Specialty Latte');
    expect(mergedTx?.amountHKD).toBe(55);
    expect(merged.budgets.monthlyTotal).toBe(20000);
    expect(merged.accounts.some((a) => a.id === 'acc_unused')).toBe(false);
    expect(merged.creditCards.some((c) => c.id === 'card_unused')).toBe(false);
  });

  it('#4 enforces Period Lock on softDeleteTransaction and processDueSchedules', () => {
    const state = createEmptyState();
    const card = {
      id: 'card_locked',
      name: 'HSBC VS',
      bank: 'HSBC',
      limit: 50000,
      statementDay: 15,
      dueDay: 5,
      rewardUnit: '現金回贈' as const,
      fxFeeRate: 0.0195,
      unbilledAmount: 0,
      billedAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rules: [],
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);

    commitTransaction(state, {
      id: 'tx_before_lock',
      date: '2026-03-10',
      type: 'expense',
      title: 'Locked Dinner',
      category: '飲食',
      amountHKD: 300,
      accountRef: 'card:card_locked',
    });
    card.lockedStatementDate = '2026-03-15';

    // Soft-deleting inside locked statement period must be rejected
    const delRes = softDeleteTransaction(state, 'tx_before_lock');
    expect(delRes.ok).toBe(false);
    expect(state.transactions.some((t) => t.id === 'tx_before_lock')).toBe(true);

    // Backdated recurring schedule into locked period must also be blocked
    state.recurringTransactions.push({
      id: 'rec_locked',
      title: 'Backdated Sub',
      flowType: 'expense',
      category: '訂閱',
      amountOriginal: 98,
      originalCurrency: 'HKD',
      accountRef: 'card:card_locked',
      accountName: 'HSBC VS',
      frequency: '每月',
      nextDate: '2026-03-12',
      dayOfMonth: 12,
      endMode: 'never',
      totalCount: 0,
      postedCount: 0,
      enabled: true,
    });
    const recRes = processDueSchedules(state, '2026-03-20');
    expect(recRes.posted).toBe(0);
    expect(recRes.warnings.length).toBeGreaterThan(0);
  });

  it('#5 attributes linked credit-card refunds to original expense category across budgets & breakdown', () => {
    const state = createEmptyState();
    const card = {
      id: 'card_red',
      name: 'HSBC Red',
      bank: 'HSBC',
      limit: 50000,
      statementDay: 15,
      dueDay: 5,
      rewardUnit: '現金回贈' as const,
      fxFeeRate: 0.0195,
      unbilledAmount: 0,
      billedAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rules: [],
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);
    state.budgets.monthlyTotal = 3000;
    state.budgets.categories = { 服飾: 1000 };

    commitTransaction(state, {
      id: 'tx_clothes',
      date: '2026-04-05',
      type: 'expense',
      title: 'Uniqlo Jacket',
      category: '服飾',
      amountHKD: 900,
      accountRef: 'card:card_red',
    });
    // Refund recorded under default income category "退款", linked via refundOfTxId
    commitTransaction(state, {
      id: 'tx_clothes_refund',
      date: '2026-04-08',
      type: 'income',
      title: 'Uniqlo Partial Refund',
      category: '退款',
      amountHKD: 400,
      accountRef: 'card:card_red',
      refundOfTxId: 'tx_clothes',
    });

    const refDate = new Date('2026-04-15T12:00:00');
    const summary = computePeriodCashflowSummary(state, 'month', refDate);
    const budget = computeBudgetSummary(state, refDate);
    const breakdown = computeCategoryBreakdown(state, 'all');

    expect(summary.expense).toBe(500);
    expect(budget.totalSpent).toBe(500);
    expect(budget.items.find((x) => x.category === '服飾')?.spent).toBe(500);
    expect(breakdown.total).toBe(500);
    expect(breakdown.items.find((x) => x.category === '服飾')?.amount).toBe(500);
  });

  it('#6 applies foreign card fxFeeRate on recurring schedules and catches missed previous-month statements', () => {
    const state = createEmptyState();
    state.fxRates.USD = 7.8;
    const card = {
      id: 'card_sub',
      name: 'HSBC VS',
      bank: 'HSBC',
      limit: 50000,
      statementDay: 18,
      dueDay: 10,
      rewardUnit: '現金回贈' as const,
      fxFeeRate: 0.0195,
      unbilledAmount: 0,
      billedAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rules: [],
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);

    state.recurringTransactions.push({
      id: 'rec_usd_sub',
      title: 'ChatGPT Plus',
      flowType: 'expense',
      category: '訂閱',
      amountOriginal: 20,
      originalCurrency: 'USD',
      accountRef: 'card:card_sub',
      accountName: 'HSBC VS',
      frequency: '每月',
      nextDate: '2026-02-10',
      dayOfMonth: 10,
      endMode: 'count',
      totalCount: 1,
      postedCount: 0,
      enabled: true,
    });

    const sched = processDueSchedules(state, '2026-03-05');
    expect(sched.posted).toBe(1);
    const postedTx = state.transactions.find((t) => t.recurringId === 'rec_usd_sub');
    // 20 * 7.8 = 156 HKD; 1.95% fx fee = 3.04 HKD -> total 159.04 HKD
    expect(postedTx?.fxFeeHKD).toBe(3.04);
    expect(postedTx?.amountHKD).toBe(159.04);

    // User opens app on Mar 5 (after missing Feb 18 statement day) -> Feb 18 statement must roll over!
    const closed = processDueCardStatements(state, '2026-03-05');
    expect(closed).toBe(1);
    expect(card.billedAmount).toBe(159.04);
    expect(card.unbilledAmount).toBe(0);
  });

  it('#7 blocks SVG attachments on import, neutralizes CSV formula injection, and rejects extreme PBKDF2 iterations', async () => {
    const state = createEmptyState();
    const rawBackup = JSON.stringify({
      schemaVersion: 6,
      state,
      attachments: {
        att_good: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
        att_evil_svg: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+',
      },
    });
    const imported = await inspectAndImportVault(rawBackup, null, state);
    expect(imported.attachmentCount).toBe(1);
    expect(imported.attachments.att_good).toBeTruthy();
    expect(imported.attachments.att_evil_svg).toBeUndefined();

    // CSV formula injection neutralization (preserves negative numeric literals like -50.00)
    const csv = exportTransactionsCsv([
      {
        id: 'tx_inj',
        date: '2026-04-01',
        type: 'expense',
        title: '=CMD("calc")',
        category: '+SUM(A1:A2)',
        amountHKD: 50,
        note: '@evil',
      },
    ]);
    expect(csv).toContain(`'=CMD(""calc"")`);
    expect(csv).toContain(`'+SUM(A1:A2)`);
    expect(csv).toContain(`'@evil`);
    expect(csv).toContain(',-50.00,');

    // PBKDF2 DoS bound check
    const env = await encryptVaultPayload('{"ok":true}', 'Pass1234');
    env.iterations = 99_999_999;
    await expect(decryptVaultPayload(env, 'Pass1234')).rejects.toThrow(/PBKDF2/);
  });

  it('#8 computes Hong Kong IRD Tax Assessment Year (Apr 1 - Mar 31) with splits and card refunds', () => {
    const state = createEmptyState();
    const card = {
      id: 'card_tax',
      name: 'HSBC Red',
      bank: 'HSBC',
      limit: 50000,
      statementDay: 15,
      dueDay: 5,
      rewardUnit: '現金回贈' as const,
      fxFeeRate: 0.0195,
      unbilledAmount: 0,
      billedAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rules: [],
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);

    // Inside 2025/26 HK Tax Year (2025-04-01 ~ 2026-03-31):
    // 2025-05-01 split expense (600 飲食 + 400 日常) & 2026-02-15 TVC (10,000) & 2025-05-10 refund (200)
    commitTransaction(state, {
      id: 'tx_tax_split',
      date: '2025-05-01',
      type: 'expense',
      title: 'Supermarket + Dinner',
      category: '飲食',
      amountHKD: 1000,
      accountRef: 'card:card_tax',
      splits: [
        { category: '飲食', amountHKD: 600 },
        { category: '日常', amountHKD: 400 },
      ],
    });
    commitTransaction(state, {
      id: 'tx_tax_ref',
      date: '2025-05-10',
      type: 'income',
      title: 'Partial Refund',
      category: '退款',
      amountHKD: 200,
      accountRef: 'card:card_tax',
      refundOfTxId: 'tx_tax_split',
    });
    commitTransaction(state, {
      id: 'tx_tax_tvc',
      date: '2026-02-15',
      type: 'expense',
      title: 'MPF TVC Contribution',
      category: '投資儲蓄',
      amountHKD: 10000,
      accountRef: 'card:card_tax',
    });
    // Outside 2025/26 HK Tax Year (2025-03-20 belongs to 2024/25)
    commitTransaction(state, {
      id: 'tx_prev_tax_yr',
      date: '2025-03-20',
      type: 'expense',
      title: 'Old Year TVC',
      category: '投資儲蓄',
      amountHKD: 5000,
      accountRef: 'card:card_tax',
    });

    const tax2526 = computeAnnualTaxAndClaimsSummary(state, 2025, 'hk_tax');
    expect(tax2526.rangeStart).toBe('2025-04-01');
    expect(tax2526.rangeEnd).toBe('2026-03-31');
    expect(tax2526.periodLabelZh).toBe('2025/26 課稅年度');
    expect(tax2526.buckets.find((b) => b.key === 'tvc')?.totalHKD).toBe(10000);
    // 1000 + 10000 - 200 refund = 10800
    expect(tax2526.totalExpenseHKD).toBe(10800);
    // Split categories prorated after 20% refund: 飲食 480, 日常 320
    expect(tax2526.categoryTotals.find((c) => c.category === '飲食')?.amountHKD).toBe(480);
    expect(tax2526.categoryTotals.find((c) => c.category === '日常')?.amountHKD).toBe(320);

    const taxCsv = exportAnnualTaxSummaryCsv(tax2526);
    expect(taxCsv).toContain('2025/26 課稅年度');
    expect(taxCsv).toContain('2025-04-01 ～ 2026-03-31');
  });
});
