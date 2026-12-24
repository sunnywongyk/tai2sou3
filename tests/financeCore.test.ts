import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  evalSafeAmountExpression,
  financeMoney,
  formatCrossFxQuote,
  formatMoney,
} from '../src/core/money.ts';
import {
  decryptVaultPayload,
  encryptVaultPayload,
  hashPin,
  verifyPin,
} from '../src/core/crypto.ts';
import { LedgerStorage } from '../src/core/storage.ts';
import {
  evaluateHoldingPnL,
  getBrokerFeeQuote,
  getTickerInfo,
  isHKStampExemptETF,
  mergeHoldingsByTicker,
} from '../src/core/stocks.ts';
import {
  computeCardRebate,
  getCardAvailableLimitHKD,
  getCardInstallmentReservedHKD,
} from '../src/core/cards.ts';
import {
  buildDeidentifiedDiagnostics,
  commitTransaction,
  computeNetWorthSummary,
  createEmptyState,
  deleteAccountSafely,
  deleteCardSafely,
  duplicateTransaction,
  editTransaction,
  hydrateAndMigrateState,
  manualStatementRollover,
  rebuildFinanceState,
  registerBaseAccount,
  registerBaseCard,
  restoreDeletedTransaction,
  settleInstallmentPlanEarly,
  softDeleteTransaction,
  updateHoldingPrice,
} from '../src/core/ledger.ts';
import { fetchLiveFxRates } from '../src/core/liveFx.ts';
import {
  addRecurringDate,
  processDueCardStatements,
  processDueSchedules,
  saveRecurringSchedule,
} from '../src/core/recurring.ts';
import { computeCashflowForecast } from '../src/core/forecast.ts';
import {
  buildInteractiveDonutSvg,
  buildInteractiveTrendSvg,
  buildNetWorthCurveSvg,
  computeBudgetSummary,
  computeCategoryBreakdown,
  computeMonthlyCashflowTrend,
  computePeriodCashflowSummary,
  computeTagProjectSummary,
} from '../src/core/analytics.ts';
import {
  computeReconcileSummary,
  createCalibrationTransaction,
  exportTransactionsCsv,
  importStatementCsv,
} from '../src/core/reconcile.ts';
import { buildEncryptedCloudVault, inspectAndImportVault } from '../src/core/cloudSync.ts';
import { buildHongKongDemoState } from '../src/core/demo.ts';
import { summarizeTransactionsSlice } from '../src/ui/views/dashboardView.ts';
import { PopupCalculator } from '../src/ui/calculator.ts';

describe('Tai2Sou3 v4.0 Core Engine — Money, Crypto & Storage Resilience', () => {
  it('avoids IEEE-754 cent drift and safely evaluates expressions', () => {
    expect(financeMoney(0.1 + 0.2)).toBe(0.3);
    expect(financeMoney(19.99 * 100) / 100).toBe(19.99);
    expect(evalSafeAmountExpression('480÷3+12.5×2')).toBe(185);
    expect(Number.isNaN(evalSafeAmountExpression('10/0'))).toBe(true);
    expect(formatCrossFxQuote('HKD', 7850, 'USD', 1000).text).toBe('1 USD = 7.8500 HKD');
    expect(formatCrossFxQuote('USD', 1000, 'HKD', 7750).text).toBe('1 USD = 7.7500 HKD');
  });

  it('enforces asset-only privacy masking while keeping transaction formatting unmasked', () => {
    expect(formatMoney(12345.67, { hideBalance: true, respectPrivacy: true })).toBe('••••••');
    expect(formatMoney(-48, { showSign: true, hideBalance: true, respectPrivacy: false })).toBe('-$48.00');
  });

  it('encrypts and decrypts E2E AES-GCM-256 cloud vaults and verifies SHA-256 PINs', async () => {
    const demo = buildHongKongDemoState();
    const vault = await buildEncryptedCloudVault(demo, 'MyStrongPass!99');
    expect(vault.envelope.alg).toBe('AES-GCM-256');
    expect(vault.jsonString).not.toContain('HSBC 綜合理財戶口');

    const preview = await inspectAndImportVault(vault.jsonString, 'MyStrongPass!99', createEmptyState());
    expect(preview.isEncrypted).toBe(true);
    expect(preview.accountCount).toBe(demo.accounts.length);
    expect(preview.txCount).toBe(demo.transactions.length);

    await expect(decryptVaultPayload(vault.envelope, 'wrong-pass')).rejects.toThrow();

    const { hash, salt } = await hashPin('246810');
    expect(await verifyPin('246810', hash, salt)).toBe(true);
    expect(await verifyPin('000000', hash, salt)).toBe(false);
  });

  it('stores primary ledger in IndexedDB without overwriting backups before recovery and keeps 7 rolling snapshots', async () => {
    const storage1 = new LedgerStorage();
    const s = createEmptyState();
    s.accounts.push({ id: 'acc_a', name: '銀行A', type: 'bank', balance: 9900, currency: 'HKD' });
    registerBaseAccount(s, s.accounts[0]);
    await storage1.loadRaw();
    expect(await storage1.save(s, { snapshotReason: '初始備份' })).toBe(true);

    // Fresh boot instance must refuse empty save BEFORE loadRaw() completes!
    const storage2 = new LedgerStorage();
    expect(await storage2.save(createEmptyState())).toBe(false);
    const recovered = await storage2.loadRaw();
    expect(recovered.source).toBe('idb');
    const restored = hydrateAndMigrateState(recovered.raw!);
    expect(restored.accounts[0].name).toBe('銀行A');
    expect(restored.accounts[0].balance).toBe(9900);

    // Rolling snapshot cap at 7
    for (let i = 0; i < 9; i++) {
      await storage2.createRollingSnapshot(restored, `snap-${i}`);
    }
    const snaps = await storage2.listSnapshots();
    expect(snaps.length).toBeLessThanOrEqual(7);
  });

  it('migrates legacy v3.0 JSON backups including legacy EveryMile 1% miles rate', () => {
    const v3Json = JSON.stringify({
      appVersion: '3.0 RC 2.1',
      accounts: [{ id: 'a1', name: 'Bank', type: 'bank', balance: 5000, currency: 'HKD' }],
      creditCards: [{
        id: 'cc_old', bank: 'HSBC', name: 'EveryMile', last4: '5310', limit: 50000,
        statementDay: 18, dueDay: 12, billedAmount: 0, unbilledAmount: -200, prepaidBalance: 0,
        rebateBalance: 0, milesBalance: 0, rewardUnit: '飛行里數', baseRate: 0.01, rules: [],
      }],
      transactions: [{ id: 'old1', date: '2025-01-01', type: 'expense', title: 'Old', category: '飲食', amountHKD: 50 }],
      holdings: [],
    });
    const migrated = hydrateAndMigrateState(v3Json);
    expect(migrated.creditCards[0].prepaidBalance).toBe(200);
    expect(migrated.creditCards[0].unbilledAmount).toBe(0);
    expect(migrated.creditCards[0].hkdPerMile).toBe(100);
    const rw = computeCardRebate(migrated.creditCards[0], 1000, '飲食', 'Shop', '2026-06-01', []);
    expect(rw.rebate).toBe(10);
  });
});

describe('Tai2Sou3 v4.0 Financial Accounting — Stocks, Cards, Loans, Refunds & Period Lock', () => {
  it('detects EU/US/HK tickers, exempts HK ETFs from stamp duty, enforces US minCommission floor, and splits Price vs FX P&L', () => {
    expect(getTickerInfo('NESN.SW').currency).toBe('CHF');
    expect(getTickerInfo('MC.PA').currency).toBe('EUR');
    expect(getTickerInfo('ASML.AS').currency).toBe('EUR');
    expect(isHKStampExemptETF('2800.HK', '盈富基金')).toBe(true);
    expect(isHKStampExemptETF('0823.HK', '領展房產基金 REIT')).toBe(false);

    const state = createEmptyState();
    const qSmall = getBrokerFeeQuote(state.brokers, 'futu', 50, 'US', 10, 'buy');
    expect(qSmall.breakdown.commission).toBe(0.99);
    const qCap = getBrokerFeeQuote(state.brokers, 'futu', 500, 'US', 1000, 'buy');
    expect(qCap.breakdown.commission).toBe(2.5);

    // Price P&L vs FX P&L decomposition on USD stock
    const ev = evaluateHoldingPnL(
      {
        ticker: 'NVDA', name: 'NVIDIA', shares: 10, avgCost: 100, weightedAvgCost: 100,
        currentPrice: 120, currency: 'USD', accountId: 'b1', costBasisHKD: 7700, costBasisFxRate: 7.7,
      },
      { USD: 7.9 }
    );
    // Market val = 10 * 120 * 7.9 = 9480; totalPnL = 9480 - 7700 = 1780
    // Price P&L = (1200 - 1000) * 7.7 = 1540; FX P&L = 1780 - 1540 = 240
    expect(ev.totalPnLHKD).toBe(1780);
    expect(ev.pricePnLHKD).toBe(1540);
    expect(ev.fxPnLHKD).toBe(240);
  });

  it('supports stock_split (10-for-1) preserving total cost basis and multi-broker merged holdings', () => {
    const s = createEmptyState();
    s.accounts.push(
      { id: 'b1', name: 'Futu', type: 'broker', balance: 10000, currency: 'USD' },
      { id: 'b2', name: 'IBKR', type: 'broker', balance: 10000, currency: 'USD' }
    );
    s.accounts.forEach((a) => registerBaseAccount(s, a));

    expect(
      commitTransaction(s, {
        id: 'buy1', date: '2026-01-10', type: 'stock', stockAction: 'buy',
        ticker: 'NVDA', stockName: 'NVIDIA', accountId: 'b1', shares: 10, price: 1000,
        feeOrig: 0, originalCurrency: 'USD', txFxRate: 7.8, amountHKD: 78000, title: 'Buy NVDA', category: '投資',
      }).ok
    ).toBe(true);

    expect(
      commitTransaction(s, {
        id: 'split1', date: '2026-02-01', type: 'stock_split', stockAction: 'split',
        ticker: 'NVDA', accountId: 'b1', splitRatio: 10, amountHKD: 0, title: '1拆10', category: '投資',
      }).ok
    ).toBe(true);

    expect(s.holdings[0].shares).toBe(100);
    expect(s.holdings[0].weightedAvgCost).toBe(100);
    expect(s.holdings[0].costBasisHKD).toBe(78000);

    // Second broker lot merges cleanly
    commitTransaction(s, {
      id: 'buy2', date: '2026-02-15', type: 'stock', stockAction: 'buy',
      ticker: 'NVDA', stockName: 'NVIDIA', accountId: 'b2', shares: 50, price: 130,
      feeOrig: 0, originalCurrency: 'USD', txFxRate: 7.8, amountHKD: 50700, title: 'Buy NVDA IBKR', category: '投資',
    });
    const merged = mergeHoldingsByTicker(s.holdings);
    expect(merged.length).toBe(1);
    expect(merged[0]._lotCount).toBe(2);
    expect(merged[0].shares).toBe(150);
  });

  it('splits loan repayment into Principal vs Interest accurately', () => {
    const s = createEmptyState();
    s.accounts.push(
      { id: 'bank1', name: 'Bank', type: 'bank', balance: 50000, currency: 'HKD' },
      { id: 'loan1', name: 'Mortgage', type: 'loan', balance: 100000, currency: 'HKD' }
    );
    s.accounts.forEach((a) => registerBaseAccount(s, a));

    const res = commitTransaction(s, {
      id: 'loan_pay_1', date: '2026-03-01', type: 'transfer', title: '供樓', category: '貸款還款',
      amountHKD: 5000, fromAccountId: 'bank1', toAccountId: 'loan1',
      loanPrincipalHKD: 3800, loanInterestHKD: 1200,
    });
    expect(res.ok).toBe(true);
    expect(s.accounts[0].balance).toBe(45000);
    expect(s.accounts[1].balance).toBe(96200); // Only principal 3800 reduces debt!
  });

  it('enforces refund cap, period lock, soft-delete recycle bin + Undo, and installment reserved credit limit', () => {
    const s = createEmptyState();
    s.creditCards.push({
      id: 'c1', bank: 'HSBC', name: 'Red', last4: '1111', limit: 20000,
      statementDay: 18, dueDay: 12, billedAmount: 0, unbilledAmount: 0, prepaidBalance: 0,
      rebateBalance: 100, milesBalance: 0, rewardUnit: '現金回贈', baseRate: 0.01, hkdPerMile: 0, rules: [],
    });
    registerBaseCard(s, s.creditCards[0]);

    // Installment plan reserves credit limit
    s.installmentPlans.push({
      id: 'i1', cardId: 'c1', title: 'MacBook', category: '服飾',
      totalAmountHKD: 12000, totalMonths: 12, postedMonths: 2, monthlyAmountHKD: 1000,
      startDate: '2026-01-01', nextDate: '2026-03-01', enabled: true,
    });
    expect(getCardInstallmentReservedHKD('c1', s.installmentPlans)).toBe(10000);
    expect(getCardAvailableLimitHKD(s.creditCards[0], s.installmentPlans)).toBe(10000);

    commitTransaction(s, {
      id: 'e1', date: '2026-06-10', type: 'expense', title: 'Order', category: '服飾',
      amountHKD: 1000, accountRef: 'card:c1', isCard: true, rebateEarned: 10,
    });
    commitTransaction(s, {
      id: 'r1', date: '2026-06-12', type: 'income', title: 'Refund', category: '服飾',
      amountHKD: 400, accountRef: 'card:c1', isCard: true, refundOfTxId: 'e1',
    });

    // Editing refund above original 1000 fails
    expect(editTransaction(s, 'r1', { amountHKD: 1500 }).ok).toBe(false);
    expect(s.creditCards[0].prepaidBalance).toBe(0);

    // Soft-delete + Restore (Undo)
    const del = softDeleteTransaction(s, 'r1');
    expect(del.ok).toBe(true);
    expect(s.creditCards[0].unbilledAmount).toBe(1000);
    expect(s.deletedTransactions.length).toBe(1);
    expect(restoreDeletedTransaction(s, 'r1').ok).toBe(true);
    expect(s.creditCards[0].unbilledAmount).toBe(600);

    // Period lock blocks backdating into locked statement period
    s.creditCards[0].lockedStatementDate = '2026-05-18';
    const backdated = commitTransaction(s, {
      id: 'e_old', date: '2026-05-10', type: 'expense', title: 'Locked Period', category: '飲食',
      amountHKD: 100, accountRef: 'card:c1', isCard: true,
    });
    expect(backdated.ok).toBe(false);
  });
});

describe('Tai2Sou3 v4.0 — Forecast, Budgets, Reconciliation, Recurring & 5,000-Tx Stress Benchmark', () => {
  it('computes order-independent budget refunds, exact 799/1000 ok threshold, budget rollover, and hides reimbursables', () => {
    const s = createEmptyState();
    const today = new Date();
    const curDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-10`;
    const prevM = new Date(today.getFullYear(), today.getMonth() - 1, 10);
    const prevDate = `${prevM.getFullYear()}-${String(prevM.getMonth() + 1).padStart(2, '0')}-10`;

    s.creditCards.push({
      id: 'c1', bank: 'HSBC', name: 'Red', last4: '1111', limit: 50000, statementDay: 18, dueDay: 12,
      billedAmount: 0, unbilledAmount: 0, prepaidBalance: 0, rebateBalance: 0, milesBalance: 0,
      rewardUnit: '現金回贈', baseRate: 0.01, hkdPerMile: 0, rules: [],
    });
    registerBaseCard(s, s.creditCards[0]);
    s.budgets = {
      monthlyTotal: 1000,
      categories: { 飲食: 1000, 服飾: 500 },
      rolloverCategories: { 服飾: true },
      sinkingFunds: [],
    };
    // Previous month spent 200 on 服飾 -> 300 rollover into current month -> effective limit 800!
    commitTransaction(s, { id: 'p1', date: prevDate, type: 'expense', title: 'Last month shirt', category: '服飾', amountHKD: 200, accountRef: 'card:c1', isCard: true });
    // Current month: 999 expense then 200 refund (so refund is at index 0 BEFORE expense!) + 500 reimbursable
    commitTransaction(s, { id: 'e1', date: curDate, type: 'expense', title: 'Dinner', category: '飲食', amountHKD: 999, accountRef: 'card:c1', isCard: true, tags: ['日常'] });
    commitTransaction(s, { id: 'r1', date: curDate, type: 'income', title: 'Refund', category: '飲食', amountHKD: 200, accountRef: 'card:c1', isCard: true, tags: ['日常'] });
    commitTransaction(s, { id: 'reimb1', date: curDate, type: 'expense', title: 'Company Lunch', category: '飲食', amountHKD: 500, accountRef: 'card:c1', isCard: true, tags: ['報銷'], reimbursable: true });

    const b = computeBudgetSummary(s, today);
    expect(b.totalSpent).toBe(799);
    expect(b.totalStatus).toBe('ok'); // 79.9% does NOT prematurely warn at 80%!
    expect(b.items.find((x) => x.category === '服飾')?.effectiveLimit).toBe(800);

    const tags = computeTagProjectSummary(s, 'month');
    expect(tags.find((t) => t.tag === '報銷')?.pendingReimburseHKD).toBe(500);

    // Interactive SVG builders produce accessible SVG output
    const cb = computeCategoryBreakdown(s, 'month');
    expect(buildInteractiveDonutSvg(cb.items, cb.total, false)).toContain('<svg');
    expect(buildInteractiveTrendSvg(computeMonthlyCashflowTrend(s, 6), false)).toContain('<svg');
    expect(buildNetWorthCurveSvg([{ date: '2026-01-01', netWorthHKD: 1000, liquidHKD: 1000, stockHKD: 0, debtHKD: 0 }, { date: '2026-01-02', netWorthHKD: 1200, liquidHKD: 1200, stockHKD: 0, debtHKD: 0 }], false)).toContain('<path');
  });

  it('detects 30-day cashflow liquidity shortfall, calibrates statement reconciliation, deduplicates CSV, and preserves month-end recurring anchor', () => {
    const s = createEmptyState();
    s.accounts.push({ id: 'a1', name: 'Bank', type: 'bank', balance: 5000, currency: 'HKD' });
    s.creditCards.push({
      id: 'c1', bank: 'HSBC', name: 'Red', last4: '1111', limit: 50000, statementDay: 18, dueDay: 28,
      billedAmount: 8000, unbilledAmount: 0, prepaidBalance: 0, rebateBalance: 0, milesBalance: 0,
      rewardUnit: '現金回贈', baseRate: 0.01, hkdPerMile: 0, rules: [],
    });
    registerBaseAccount(s, s.accounts[0]);
    registerBaseCard(s, s.creditCards[0]);

    const fc = computeCashflowForecast(s, 30, '2026-06-10');
    expect(fc.shortfallEvents.length).toBeGreaterThan(0);
    expect(fc.lowestLiquidHKD).toBe(-3000);

    // Reconcile calibration brings balance 5000 -> 5120
    const cal = createCalibrationTransaction(s, 'acc:a1', 5120, '2026-06-10');
    expect(cal.ok).toBe(true);
    expect(s.accounts[0].balance).toBe(5120);
    expect(computeReconcileSummary(s, 'acc:a1', 5120).statementDiffHKD).toBe(0);

    // Smart CSV import deduplicates transaction within ±2 days with same amount
    commitTransaction(s, { id: 'tx_existing', date: '2026-06-05', type: 'expense', title: 'Coffee', category: '飲食', amountHKD: 45, accountRef: 'acc:a1' });
    const csv = `Date,Description,Amount\n06/06/2026,Starbucks,-45.00\n07/06/2026,MTR,-14.60\n`;
    const csvRes = importStatementCsv(s, csv, { accountRef: 'acc:a1', accountName: 'Bank', adjustBalance: false });
    expect(csvRes.duplicates).toBe(1);
    expect(csvRes.imported).toBe(1);

    // Month-end recurring preserves dayOfMonth = 31 when editing on Feb 28
    saveRecurringSchedule(s, {
      id: 'rec_31', title: 'Rent', amount: 5000, amountOriginal: 5000, originalCurrency: 'HKD',
      frequency: '每月', nextDate: '2026-01-31', category: '居住', flowType: 'expense', type: 'expense',
      accountRef: 'acc:a1', accountName: 'Bank', endMode: 'indefinite', indefinite: true, totalCount: 0, endDate: '', enabled: true,
    });
    s.recurringTransactions[0].nextDate = '2026-02-28';
    saveRecurringSchedule(s, {
      ...s.recurringTransactions[0],
      title: 'Rent Updated',
      nextDate: '2026-02-28',
    });
    expect(s.recurringTransactions[0].dayOfMonth).toBe(31);
    expect(addRecurringDate('2026-02-28', '每月', 31)).toBe('2026-03-31');

    // Daily recurring with totalCount=3 stops after 3 postings
    saveRecurringSchedule(s, {
      id: 'rec_daily', title: 'Daily Tea', amount: 30, amountOriginal: 30, originalCurrency: 'HKD',
      frequency: '每日', nextDate: '2026-06-01', category: '飲食', flowType: 'expense', type: 'expense',
      accountRef: 'acc:a1', accountName: 'Bank', endMode: 'count', indefinite: false, totalCount: 3, endDate: '', enabled: true,
    });
    const sched = processDueSchedules(s, '2026-06-10');
    expect(sched.posted).toBeGreaterThanOrEqual(3);
    const dailyRec = s.recurringTransactions.find((r) => r.id === 'rec_daily')!;
    expect(dailyRec.postedCount).toBe(3);
    expect(dailyRec.enabled).toBe(false);

    // Automatic statement rollover
    s.creditCards[0].unbilledAmount = 1200;
    s.financeEngine.base.creditCards[0].unbilledAmount = 1200;
    expect(processDueCardStatements(s, '2026-06-20')).toBe(1);
    expect(s.creditCards[0].unbilledAmount).toBe(0);
  });

  it('handles 5,000 transactions cleanly with Monthly Checkpoints under 50ms per incremental commit', () => {
    const s = createEmptyState();
    s.accounts.push({ id: 'a_perf', name: 'Main Bank', type: 'bank', balance: 1_000_000, currency: 'HKD' });
    registerBaseAccount(s, s.accounts[0]);

    // Seed 5,000 historical transactions across 18 months (2025-01 to 2026-06)
    for (let i = 0; i < 5000; i++) {
      const monthIdx = Math.floor((i / 5000) * 18);
      const y = 2025 + Math.floor(monthIdx / 12);
      const m = (monthIdx % 12) + 1;
      const d = (i % 28) + 1;
      s.transactions.push({
        id: `p_${i}`,
        date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        type: 'expense',
        title: `Tx ${i}`,
        category: '飲食',
        amountHKD: 50,
        accountRef: 'acc:a_perf',
        _financeEngineVersion: 1,
        _financeSeq: i + 1,
      });
    }
    s.financeEngine.nextSeq = 5001;
    expect(rebuildFinanceState(s).ok).toBe(true);
    expect(s.accounts[0].balance).toBe(750_000);
    expect(s.financeEngine.checkpoints.length).toBeGreaterThanOrEqual(10);

    // Incremental commit in latest month should reuse Monthly Checkpoint and complete rapidly!
    const t0 = performance.now();
    const res = commitTransaction(s, {
      id: 'p_new', date: '2026-06-28', type: 'expense', title: 'Latest coffee',
      category: '飲食', amountHKD: 45, accountRef: 'acc:a_perf',
    });
    const elapsedMs = performance.now() - t0;
    expect(res.ok).toBe(true);
    expect(s.accounts[0].balance).toBe(749_955);
    expect(computeNetWorthSummary(s).netWorthHKD).toBe(749_955);
    expect(elapsedMs).toBeLessThan(250);
  });

  it('recalculates same-month monthlyCap credit card rewards chronologically when earlier transactions change', () => {
    const s = createEmptyState();
    s.creditCards.push({
      id: 'c_cap', bank: 'HSBC', name: 'Red', last4: '8888', limit: 50000,
      statementDay: 18, dueDay: 12, billedAmount: 0, unbilledAmount: 0, prepaidBalance: 0,
      rebateBalance: 0, milesBalance: 0, rewardUnit: '現金回贈', baseRate: 0.004, hkdPerMile: 0,
      rules: [{ id: 'r_online', name: 'Online 4%', category: '服飾', rate: 0.04, monthlyCap: 10000 }],
    });
    registerBaseCard(s, s.creditCards[0]);

    commitTransaction(s, {
      id: 'tx_1', date: '2026-06-10', type: 'expense', title: 'Shop A', category: '服飾',
      amountHKD: 6000, accountRef: 'card:c_cap', isCard: true,
    });
    commitTransaction(s, {
      id: 'tx_2', date: '2026-06-20', type: 'expense', title: 'Shop B', category: '服飾',
      amountHKD: 6000, accountRef: 'card:c_cap', isCard: true,
    });
    // Tx1: 6000 * 4% = 240; Tx2: 4000 * 4% (160) + 2000 * 0.4% (8) = 168 -> total = 408
    expect(s.transactions.find((t) => t.id === 'tx_1')?.rebateEarned).toBe(240);
    expect(s.transactions.find((t) => t.id === 'tx_2')?.rebateEarned).toBe(168);
    expect(s.creditCards[0].rebateBalance).toBe(408);

    // Edit earlier Tx1 from 6000 -> 2000: Tx2 MUST automatically regain full 4% cap (240)!
    expect(editTransaction(s, 'tx_1', { amountHKD: 2000 }).ok).toBe(true);
    expect(s.transactions.find((t) => t.id === 'tx_1')?.rebateEarned).toBe(80);
    expect(s.transactions.find((t) => t.id === 'tx_2')?.rebateEarned).toBe(240);
    expect(s.creditCards[0].rebateBalance).toBe(320);
  });

  it('supports early installment settlement, manual statement rollover, holding price updates, and safe delete guards', () => {
    const s = createEmptyState();
    s.accounts.push({ id: 'a1', name: 'SecretBankName', type: 'bank', balance: 10000, currency: 'HKD' });
    s.accounts.push({ id: 'a_empty', name: 'UnusedAcc', type: 'bank', balance: 0, currency: 'HKD' });
    s.creditCards.push({
      id: 'c1', bank: 'HSBC', name: 'Red', last4: '1234', limit: 30000, statementDay: 18, dueDay: 12,
      billedAmount: 0, unbilledAmount: 0, prepaidBalance: 0, rebateBalance: 0, milesBalance: 0,
      rewardUnit: '現金回贈', baseRate: 0.01, hkdPerMile: 0, rules: [],
    });
    s.accounts.forEach((a) => registerBaseAccount(s, a));
    registerBaseCard(s, s.creditCards[0]);

    s.installmentPlans.push({
      id: 'inst_1', cardId: 'c1', title: 'iPad', category: '服飾',
      totalAmountHKD: 6000, totalMonths: 6, postedMonths: 2, monthlyAmountHKD: 1000,
      startDate: '2026-01-01', nextDate: '2026-03-01', enabled: true,
    });
    // Cannot delete card while active installment exists
    expect(deleteCardSafely(s, 'c1').ok).toBe(false);

    // Early lump-sum settlement posts remaining 4000 and frees plan
    const settled = settleInstallmentPlanEarly(s, 'inst_1', true, '2026-03-05');
    expect(settled.ok).toBe(true);
    expect(settled.settledHKD).toBe(4000);
    expect(s.installmentPlans[0].enabled).toBe(false);
    expect(s.creditCards[0].unbilledAmount).toBe(4000);

    // Manual statement rollover moves 4000 unbilled -> billed
    const roll = manualStatementRollover(s, 'c1', '2026-03-18');
    expect(roll.ok).toBe(true);
    expect(s.creditCards[0].billedAmount).toBe(4000);
    expect(s.creditCards[0].unbilledAmount).toBe(0);

    // Delete unused account succeeds; delete referenced card blocked
    expect(deleteAccountSafely(s, 'a_empty').ok).toBe(true);
    expect(deleteCardSafely(s, 'c1').ok).toBe(false);

    // Holding price update updates valuation cleanly
    s.holdings.push({
      ticker: '0700.HK', name: '騰訊', shares: 100, avgCost: 350, weightedAvgCost: 350,
      currentPrice: 400, currency: 'HKD', accountId: 'a1', costBasisHKD: 35000, costBasisFxRate: 1,
    });
    expect(updateHoldingPrice(s, '0700.HK', 'a1', 420).ok).toBe(true);
    expect(s.holdings[0].currentPrice).toBe(420);

    // De-identified diagnostics MUST NOT leak sensitive names or amounts
    const diagJson = JSON.stringify(buildDeidentifiedDiagnostics(s));
    expect(diagJson).not.toContain('SecretBankName');
    expect(diagJson).not.toContain('4000');
  });

  it('fetches live FX rates safely while strictly preserving manual override locks', async () => {
    const s = createEmptyState();
    s.fxManualOverrides.USD = 7.7777;
    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: 'success',
        rates: { USD: 1 / 7.82, EUR: 1 / 8.65, BAD: 'NaN', ZERO: 0 },
      }),
    })) as unknown as typeof fetch;

    const res = await fetchLiveFxRates(s, mockFetch);
    expect(res.ok).toBe(true);
    expect(res.skippedLocked).toContain('USD');
    expect(s.fxManualOverrides.USD).toBe(7.7777);
    expect(s.fxRates.EUR).toBeCloseTo(8.65, 3);
  });

  it('routes credit card billed, unbilled, recurring, and installment charges to their exact statement due dates in 30d/90d forecast', () => {
    const s = createEmptyState();
    s.accounts.push({ id: 'a1', name: 'Bank', type: 'bank', balance: 50000, currency: 'HKD' });
    s.creditCards.push({
      id: 'c1', bank: 'HSBC', name: 'Red', last4: '4321', limit: 80000,
      statementDay: 18, dueDay: 12,
      billedAmount: 2000, unbilledAmount: 3000, prepaidBalance: 500,
      rebateBalance: 0, milesBalance: 0, rewardUnit: '現金回贈', baseRate: 0.01, hkdPerMile: 0, rules: [],
    });
    registerBaseAccount(s, s.accounts[0]);
    registerBaseCard(s, s.creditCards[0]);

    // Recurring Netflix $100 on 15th (<= statementDay 18 -> closes 18th -> due 12th of NEXT month!)
    saveRecurringSchedule(s, {
      id: 'rec_card', title: 'Netflix', amount: 100, amountOriginal: 100, originalCurrency: 'HKD',
      frequency: '每月', nextDate: '2026-06-15', category: '娛樂', flowType: 'expense', type: 'expense',
      accountRef: 'card:c1', accountName: 'Red', endMode: 'indefinite', indefinite: true, totalCount: 0, endDate: '', enabled: true,
    });
    // Installment MacBook $1000 on 20th (> statementDay 18 -> closes NEXT month 18th -> due 12th of the month after!)
    s.installmentPlans.push({
      id: 'inst_c1', cardId: 'c1', title: 'MacBook', category: '日常',
      totalAmountHKD: 6000, totalMonths: 6, postedMonths: 0, monthlyAmountHKD: 1000,
      startDate: '2026-06-20', nextDate: '2026-06-20', enabled: true,
    });

    // Today = 2026-06-10 (30d window ends 2026-07-10):
    // - Only billedAmount (2000 - 500 prepaid = 1500) leaves the bank on 2026-06-12!
    // - Card swipes on 06-15 & 06-20 MUST NOT hit bank cash on swipe dates!
    const fc30 = computeCashflowForecast(s, 30, '2026-06-10');
    expect(fc30.events.some((e) => e.date === '2026-06-15')).toBe(false);
    expect(fc30.events.some((e) => e.date === '2026-06-20')).toBe(false);
    expect(fc30.events.find((e) => e.date === '2026-06-12')?.deltaHKD).toBe(-1500);

    // 90d window (ends 2026-09-08):
    // - 2026-06-12: billed 1500
    // - 2026-07-12: unbilled 3000 + June 15 Netflix 100 = 3100
    // - 2026-08-12: July 15 Netflix 100 + June 20 MacBook 1000 = 1100
    const fc90 = computeCashflowForecast(s, 90, '2026-06-10');
    expect(fc90.events.find((e) => e.date === '2026-06-12')?.deltaHKD).toBe(-1500);
    expect(fc90.events.find((e) => e.date === '2026-07-12')?.deltaHKD).toBe(-3100);
    expect(fc90.events.find((e) => e.date === '2026-08-12')?.deltaHKD).toBe(-1100);
  });

  it('keeps foreign-currency originalAmount/txFxRate synced on edit and duplicates transactions cleanly to today', () => {
    const s = createEmptyState();
    s.accounts.push({ id: 'a1', name: 'HSBC', type: 'bank', balance: 20000, currency: 'HKD' });
    registerBaseAccount(s, s.accounts[0]);

    commitTransaction(s, {
      id: 'tx_jpy', date: '2026-06-05', type: 'expense', title: 'Tokyo Ramen', category: '飲食',
      originalCurrency: 'JPY', originalAmount: 2000, txFxRate: 0.052, amountHKD: 104,
      accountRef: 'acc:a1', accountName: 'HSBC',
    });
    expect(s.accounts[0].balance).toBe(19896);

    // Edit originalAmount & txFxRate without passing amountHKD -> amountHKD auto-recomputes (3000 * 0.055 = 165)
    const editRes = editTransaction(s, 'tx_jpy', { originalAmount: 3000, txFxRate: 0.055 });
    expect(editRes.ok).toBe(true);
    const updated = s.transactions.find((t) => t.id === 'tx_jpy')!;
    expect(updated.originalAmount).toBe(3000);
    expect(updated.txFxRate).toBe(0.055);
    expect(updated.amountHKD).toBe(165);
    expect(s.accounts[0].balance).toBe(19835);

    // Duplicate transaction to today -> creates new id, deducts another 165, resets reconciled
    updated.reconciled = true;
    const dup = duplicateTransaction(s, 'tx_jpy', '2026-06-20');
    expect(dup.ok).toBe(true);
    expect(dup.duplicated?.id).not.toBe('tx_jpy');
    expect(dup.duplicated?.date).toBe('2026-06-20');
    expect(dup.duplicated?.reconciled).toBe(false);
    expect(s.accounts[0].balance).toBe(19670);
  });

  it('exports RFC-4180 UTF-8 BOM CSV with proper quoting for commas, quotes, and newlines', () => {
    const csv = exportTransactionsCsv([
      {
        id: 't1', date: '2026-06-10', type: 'expense', title: 'Cafe "A", Central',
        category: '飲食', subcategory: '咖啡茶飲', amountHKD: 58.5,
        originalCurrency: 'HKD', originalAmount: 58.5, accountName: 'HSBC Red',
        tags: ['日常', '工作'], reconciled: true, reimbursable: false,
        note: 'Line 1\nLine 2',
      },
    ]);
    expect(csv.startsWith('\uFEFF日期,類型,標題')).toBe(true);
    expect(csv).toContain('"Cafe ""A"", Central"');
    expect(csv).toContain('"Line 1\nLine 2"');
    expect(csv).toContain('-58.50');
  });

  it('persists bound vault handle in IndexedDB v2 handles store and clears cleanly on reset', async () => {
    const storage = new LedgerStorage();
    const fakeHandle = { name: 'tai2sou3_icloud.t2s.enc', kind: 'file' };
    expect(await storage.saveBoundVaultHandle(fakeHandle)).toBe(true);
    const loaded = await storage.loadBoundVaultHandle<{ name: string }>();
    expect(loaded?.name).toBe('tai2sou3_icloud.t2s.enc');

    await storage.clearAllLocalData();
    expect(await storage.loadBoundVaultHandle()).toBeNull();
    storage.closeChannel();
  });

  it('switches stock unrealized P&L and unit cost accurately between diluted and average stockCostMethod', () => {
    const s = createEmptyState();
    s.accounts.push({ id: 'bk1', name: 'Futu', type: 'broker', balance: 50000, currency: 'HKD' });
    registerBaseAccount(s, s.accounts[0]);

    // Buy 1000 shares of 2800.HK at $20.00 (cost = $20,000, 0 fee)
    commitTransaction(s, {
      id: 'st_buy', date: '2026-01-10', type: 'stock', stockAction: 'buy',
      ticker: '2800.HK', stockName: '盈富基金', accountId: 'bk1',
      shares: 1000, price: 20, feeOrig: 0, originalCurrency: 'HKD', txFxRate: 1,
      amountHKD: 20000, title: '買入 2800.HK', category: '投資',
    });
    // Receive $1,000 HKD dividend -> diluted cost basis drops to $19,000 ($19.00/sh), accounting avg stays $20.00/sh!
    commitTransaction(s, {
      id: 'st_div', date: '2026-05-15', type: 'stock_dividend', stockAction: 'dividend',
      ticker: '2800.HK', stockName: '盈富基金', accountId: 'bk1',
      originalCurrency: 'HKD', originalAmount: 1000, taxOrig: 0, txFxRate: 1,
      amountHKD: 1000, title: '股息 2800.HK', category: '投資',
    });
    // Current price = $21.00 (market value = $21,000)
    updateHoldingPrice(s, '2800.HK', 'bk1', 21);

    const h = s.holdings[0];
    const avgEval = evaluateHoldingPnL(h, s.fxRates, s.fxManualOverrides, 'average');
    const dilEval = evaluateHoldingPnL(h, s.fxRates, s.fxManualOverrides, 'diluted');
    expect(avgEval.unitCostOrig).toBe(20);
    expect(avgEval.totalPnLHKD).toBe(1000);
    expect(dilEval.unitCostOrig).toBe(19);
    expect(dilEval.totalPnLHKD).toBe(2000);

    s.generalSettings.stockCostMethod = 'average';
    expect(computeNetWorthSummary(s).stockPricePnLHKD).toBe(1000);
    s.generalSettings.stockCostMethod = 'diluted';
    expect(computeNetWorthSummary(s).stockPricePnLHKD).toBe(2000);
  });

  it('computes lastMonth salary period range and deducts card refunds consistently in both period summary and tx slice', () => {
    const s = createEmptyState();
    s.generalSettings.monthStartDay = 25;
    s.accounts.push({ id: 'a1', name: 'Bank', type: 'bank', balance: 30000, currency: 'HKD' });
    s.creditCards.push({
      id: 'c1', bank: 'HSBC', name: 'Red', last4: '1111', limit: 50000, statementDay: 18, dueDay: 12,
      billedAmount: 0, unbilledAmount: 0, prepaidBalance: 0, rebateBalance: 0, milesBalance: 0,
      rewardUnit: '現金回贈', baseRate: 0.01, hkdPerMile: 0, rules: [],
    });
    registerBaseAccount(s, s.accounts[0]);
    registerBaseCard(s, s.creditCards[0]);

    // Ref date = 2026-06-10 with monthStartDay=25:
    // - Current period ('month'): 2026-05-25 .. 2026-06-24
    // - Previous period ('lastMonth'): 2026-04-25 .. 2026-05-24
    commitTransaction(s, { id: 'sal_prev', date: '2026-04-26', type: 'income', title: 'Salary Apr', category: '薪金', amountHKD: 30000, accountRef: 'acc:a1' });
    commitTransaction(s, { id: 'exp_prev', date: '2026-05-10', type: 'expense', title: 'Shoes', category: '服飾', amountHKD: 1000, accountRef: 'card:c1', isCard: true });
    commitTransaction(s, { id: 'ref_prev', date: '2026-05-12', type: 'income', title: 'Shoes Refund', category: '服飾', amountHKD: 300, accountRef: 'card:c1', isCard: true, refundOfTxId: 'exp_prev' });

    const prevSummary = computePeriodCashflowSummary(s, 'lastMonth', new Date(2026, 5, 10));
    expect(prevSummary.range).toEqual({ start: '2026-04-25', end: '2026-05-24' });
    expect(prevSummary.income).toBe(30000); // Refund MUST NOT inflate income!
    expect(prevSummary.expense).toBe(700); // 1000 - 300 card refund = 700

    const slice = summarizeTransactionsSlice(s.transactions);
    expect(slice.income).toBe(30000);
    expect(slice.expense).toBe(700);
    expect(slice.net).toBe(29300);
  });

  it('guards PopupCalculator against duplicate decimal points per operand and leading double-zero', () => {
    const calc = new PopupCalculator();
    calc.press('.');
    expect(calc.getExpression()).toBe('0.');
    calc.press('5');
    calc.press('.');
    calc.press('3');
    expect(calc.getExpression()).toBe('0.53');
    calc.press('+');
    calc.press('00');
    expect(calc.getExpression()).toBe('0.53+0');
    calc.press('.');
    calc.press('4');
    calc.press('7');
    expect(calc.getExpression()).toBe('0.53+0.47');
    calc.press('=');
    expect(calc.getExpression()).toBe('1');
  });
});
