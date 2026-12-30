import { describe, expect, it } from 'vitest';
import {
  checkPeriodLockViolation,
  commitTransaction,
  createEmptyState,
  editTransaction,
  recalibrateNetWorthHistory,
  restoreDeletedTransaction,
  softDeleteTransaction,
  updateHoldingPrice,
} from '../src/core/ledger.ts';
import { batchUpdateTransactionsDetailed } from '../src/core/insights.ts';
import { localizeToastForEnglish } from '../src/core/i18n.ts';
import { processDueSchedules, saveRecurringSchedule } from '../src/core/recurring.ts';
import { mergeVaultStates } from '../src/core/cloudSync.ts';
import { computeReconcileSummary, exportTransactionsCsv } from '../src/core/reconcile.ts';
import { decryptVaultPayload, encryptVaultPayload, sha256Hex } from '../src/core/crypto.ts';
import {
  clearStockQuoteCache,
  fetchLiveStockQuotes,
  parseYahooChartPayload,
  toYahooQuoteSymbol,
} from '../src/core/liveQuotes.ts';
import { deepClone } from '../src/core/money.ts';
import type { CreditCard, LedgerState } from '../src/types/ledger.ts';

function seedState(): LedgerState {
  const s = createEmptyState();
  s.onboardingCompleted = true;
  s.fxRates = { HKD: 1, USD: 7.8, CHF: 8.8, JPY: 0.052 };
  s.accounts.push(
    {
      id: 'acc_bank',
      name: 'HSBC Multi',
      type: 'bank',
      currency: 'HKD',
      balance: 20000,
      currencyBalances: { HKD: 20000, USD: 1000 },
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'acc_loan',
      name: 'Tax Loan',
      type: 'loan',
      currency: 'HKD',
      balance: 50000,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'acc_broker',
      name: 'IBKR',
      type: 'broker',
      currency: 'USD',
      balance: 50000,
      currencyBalances: { USD: 50000, HKD: 10000 },
      brokerId: 'ibkr',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
  );
  const card: CreditCard = {
    id: 'card_1',
    name: 'Red Card',
    bank: 'HSBC',
    limit: 50000,
    statementDay: 15,
    dueDay: 5,
    billedAmount: 0,
    unbilledAmount: 0,
    prepaidBalance: 0,
    rebateBalance: 0,
    milesBalance: 0,
    rewardMode: 'cash',
    baseRate: 0.01,
    fxFeeRate: 0.0195,
    rules: [
      {
        id: 'rule_dining',
        name: 'Dining 6%',
        category: '飲食',
        rate: 0.06,
      },
      {
        id: 'rule_starbucks',
        name: 'Starbucks 10%',
        merchantKeywords: ['starbucks'],
        rate: 0.1,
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

describe('Pack J1: High-severity accounting, period lock & edit integrity fixes', () => {
  it('H1: blocks period-lock bypass on repay/cashout/rebate_redeem, date/source edits, and Recycle Bin restore + localizes error to English', () => {
    const s = seedState();
    const res1 = commitTransaction(s, {
      id: 'tx_card_jan',
      date: '2026-01-10',
      type: 'expense',
      title: 'Lunch',
      category: '飲食',
      amountHKD: 1000,
      grossAmountHKD: 1000,
      originalCurrency: 'HKD',
      originalAmount: 1000,
      accountRef: 'card:card_1',
      accountName: 'Red Card',
      isCard: true,
    });
    expect(res1.ok).toBe(true);

    const resDelTarget = commitTransaction(s, {
      id: 'tx_card_deleted_before_lock',
      date: '2026-01-12',
      type: 'expense',
      title: 'Coffee',
      category: '飲食',
      amountHKD: 50,
      grossAmountHKD: 50,
      originalCurrency: 'HKD',
      originalAmount: 50,
      accountRef: 'card:card_1',
      accountName: 'Red Card',
      isCard: true,
    });
    expect(resDelTarget.ok).toBe(true);
    expect(softDeleteTransaction(s, 'tx_card_deleted_before_lock').ok).toBe(true);

    // Lock statement up to 2026-01-15
    s.creditCards[0].lockedStatementDate = '2026-01-15';

    // 1. Repay, cashout, and rebate_redeem on locked card must be blocked
    const repayLock = checkPeriodLockViolation(s, {
      date: '2026-01-14',
      type: 'repay',
      accountRef: 'acc:acc_bank',
      cardId: 'card_1',
    });
    expect(repayLock).toBeTruthy();
    expect(localizeToastForEnglish(repayLock!)).toContain('Statement for card "Red Card" on or before 2026-01-15 is locked');

    const cashoutLock = checkPeriodLockViolation(s, {
      date: '2026-01-14',
      type: 'cashout',
      accountRef: 'card:card_1',
      cardId: 'card_1',
    });
    expect(cashoutLock).toBeTruthy();

    const redeemLock = checkPeriodLockViolation(s, {
      date: '2026-01-14',
      type: 'rebate_redeem',
      accountRef: 'card:card_1',
    });
    expect(redeemLock).toBeTruthy();

    // 2. Moving a locked tx to a future date or switching accountRef to bank must be blocked
    const moveDateRes = editTransaction(s, 'tx_card_jan', { date: '2026-02-20' });
    expect(moveDateRes.ok).toBe(false);
    expect(moveDateRes.error).toContain('已鎖定對帳');

    const switchAccRes = editTransaction(s, 'tx_card_jan', { accountRef: 'acc:acc_bank' });
    expect(switchAccRes.ok).toBe(false);
    expect(switchAccRes.error).toContain('已鎖定對帳');

    // 3. Restoring a soft-deleted tx inside the locked period must be blocked
    const restoreLocked = restoreDeletedTransaction(s, 'tx_card_deleted_before_lock');
    expect(restoreLocked.ok).toBe(false);
    expect(restoreLocked.error).toContain('已鎖定對帳');

    // Unlock and verify restore succeeds & increments unsyncedChangesCount
    s.creditCards[0].lockedStatementDate = '';
    const beforeSync = s.cloudSync.unsyncedChangesCount;
    const restoreOk = restoreDeletedTransaction(s, 'tx_card_deleted_before_lock');
    expect(restoreOk.ok).toBe(true);
    expect(s.cloudSync.unsyncedChangesCount).toBe(beforeSync + 1);
  });

  it('H2: batchUpdateTransactionsDetailed enforces period locks, recomputes card rebates, rebuilds card balance, tracks unsynced count, and guards AA splits', () => {
    const s = seedState();
    commitTransaction(s, {
      id: 'tx_locked',
      date: '2026-01-10',
      type: 'expense',
      title: 'Locked Shop',
      category: '其他',
      amountHKD: 500,
      grossAmountHKD: 500,
      originalCurrency: 'HKD',
      originalAmount: 500,
      accountRef: 'card:card_1',
      accountName: 'Red Card',
      isCard: true,
      rebateEarned: 5,
      rebateUnit: 'HKD',
    });
    commitTransaction(s, {
      id: 'tx_open',
      date: '2026-02-10',
      type: 'expense',
      title: 'Open Bistro',
      category: '其他',
      amountHKD: 1000,
      grossAmountHKD: 1000,
      originalCurrency: 'HKD',
      originalAmount: 1000,
      accountRef: 'card:card_1',
      accountName: 'Red Card',
      isCard: true,
      rebateEarned: 10,
      rebateUnit: 'HKD',
    });
    commitTransaction(s, {
      id: 'tx_aa',
      date: '2026-02-12',
      type: 'expense',
      title: 'Group Hotpot',
      category: '飲食',
      amountHKD: 600,
      grossAmountHKD: 600,
      originalCurrency: 'HKD',
      originalAmount: 600,
      accountRef: 'acc:acc_bank',
      accountName: 'HSBC Multi',
      splitPeerShareHKD: 300,
      splitSettled: false,
    });
    s.creditCards[0].lockedStatementDate = '2026-01-15';
    s.cloudSync.unsyncedChangesCount = 0;

    // Batch change category to 飲食 (6% rule): tx_locked skipped, tx_open jumps from $10 to $60 rebate!
    const res = batchUpdateTransactionsDetailed(s, ['tx_locked', 'tx_open'], { category: '飲食' });
    expect(res.updated).toBe(1);
    expect(res.skippedLocked).toBe(1);
    expect(res.recomputedCards).toBe(1);
    expect(s.transactions.find((t) => t.id === 'tx_locked')?.category).toBe('其他');
    const openTx = s.transactions.find((t) => t.id === 'tx_open');
    expect(openTx?.category).toBe('飲食');
    expect(openTx?.rebateEarned).toBe(60);
    // Card rebateBalance must reflect rebuild ($5 locked + $60 open = $65)
    expect(s.creditCards[0].rebateBalance).toBe(65);
    expect(s.cloudSync.unsyncedChangesCount).toBe(1);

    // Batch markReimbursed should NOT silently settle AA splits without cash deposit
    const aaRes = batchUpdateTransactionsDetailed(s, ['tx_aa'], { markReimbursed: true });
    expect(aaRes.updated).toBe(0);
    expect(aaRes.skippedAaSplits).toBe(1);
    expect(s.transactions.find((t) => t.id === 'tx_aa')?.splitSettled).toBe(false);
  });

  it('H3: editing card expense title updates tx.merchant for merchant rules, and switching to bank clears promo badges', () => {
    const s = seedState();
    commitTransaction(s, {
      id: 'tx_sb',
      date: '2026-02-15',
      type: 'expense',
      title: 'Starbuck',
      merchant: 'Starbuck',
      category: '其他',
      amountHKD: 100,
      grossAmountHKD: 100,
      originalCurrency: 'HKD',
      originalAmount: 100,
      accountRef: 'card:card_1',
      accountName: 'Red Card',
      isCard: true,
      rebateEarned: 1,
      rebateUnit: 'HKD',
    });

    // Fix typo to Starbucks -> 10% merchant rule triggers!
    const editTitle = editTransaction(s, 'tx_sb', { title: 'Starbucks IFC' });
    expect(editTitle.ok).toBe(true);
    const tx = s.transactions.find((t) => t.id === 'tx_sb')!;
    expect(tx.merchant).toBe('Starbucks IFC');
    expect(tx.rebateEarned).toBe(10);
    expect(tx.rebateRuleName).toBe('Starbucks 10%');

    // Switch to bank account -> clears stale promo badge metadata
    const toBank = editTransaction(s, 'tx_sb', { accountRef: 'acc:acc_bank' });
    expect(toBank.ok).toBe(true);
    expect(tx.rebateEarned).toBe(0);
    expect(tx.rebateRuleId).toBeNull();
    expect(tx.rebateRuleName).toBeUndefined();
    expect(tx.rebateUnit).toBeUndefined();
    expect(tx.isPromo).toBe(false);
  });

  it('H4: recalibrateNetWorthHistory preserves live stock currentPrice on today point', () => {
    const s = seedState();
    commitTransaction(s, {
      id: 'tx_buy_aapl',
      date: '2026-02-01',
      type: 'stock',
      stockAction: 'buy',
      ticker: 'AAPL',
      shares: 10,
      price: 150,
      feeOrig: 0,
      title: 'Buy AAPL',
      category: '股票',
      amountHKD: 150 * 10 * 7.8,
      grossAmountHKD: 150 * 10 * 7.8,
      originalCurrency: 'USD',
      originalAmount: 1500,
      txFxRate: 7.8,
      accountId: 'acc_broker',
      accountRef: 'acc:acc_broker',
      accountName: 'IBKR',
      accountCurrency: 'USD',
      accountAmount: 1500,
    });
    const upd = updateHoldingPrice(s, 'AAPL', 'acc_broker', 230);
    expect(upd.ok).toBe(true);

    const cal = recalibrateNetWorthHistory(s, '2026-02-20');
    expect(cal.points).toBeGreaterThanOrEqual(1);
    const todayPt = s.netWorthHistory.find((p) => p.date === '2026-02-20');
    // Stock value at live price $230 * 10 * 7.8 = 17,940 HKD (not cost basis 11,700 HKD)
    expect(todayPt?.stockHKD).toBe(17940);
  });

  it('H5: editing loan repayment rejects interest greater than total repayment amount', () => {
    const s = seedState();
    commitTransaction(s, {
      id: 'tx_loan_repay',
      date: '2026-02-10',
      type: 'transfer',
      title: 'Loan Repay',
      category: '貸款還款',
      amountHKD: 5000,
      grossAmountHKD: 5000,
      originalCurrency: 'HKD',
      originalAmount: 5000,
      fromAccountId: 'acc_bank',
      toAccountId: 'acc_loan',
      fromCurrency: 'HKD',
      toCurrency: 'HKD',
      loanPrincipalHKD: 4000,
      loanInterestHKD: 1000,
      accountRef: 'acc:acc_bank',
      accountName: 'HSBC Multi',
    });

    const bad = editTransaction(s, 'tx_loan_repay', { amountHKD: 500 });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('貸款利息不可大於還款總額');
    expect(localizeToastForEnglish(bad.error!)).toContain('Loan interest cannot exceed total repayment');
  });
});

describe('Pack J2 & J3: Cloud merge idempotency, multi-currency reconcile, crypto hygiene, i18n CSV & quote fallback', () => {
  it('M1 + M3: deterministic recurring/installment IDs prevent duplicates across two offline devices + deducts matching USD pocket', () => {
    const base = seedState();
    const saved = saveRecurringSchedule(base, {
      id: 'rec_netflix',
      title: 'Netflix USD',
      flowType: 'expense',
      category: '訂閱',
      amountOriginal: 20,
      originalCurrency: 'USD',
      accountRef: 'acc:acc_bank',
      accountName: 'HSBC Multi',
      frequency: '每月',
      nextDate: '2026-03-01',
      endMode: 'never',
      totalCount: 0,
      endDate: '',
      enabled: true,
    });
    expect(saved.ok).toBe(true);

    base.installmentPlans.push({
      id: 'inst_mac',
      title: 'MacBook Pro',
      cardId: 'card_1',
      category: '購物',
      totalAmountHKD: 12000,
      totalMonths: 12,
      monthlyAmountHKD: 1000,
      postedMonths: 0,
      startDate: '2026-03-01',
      nextDate: '2026-03-01',
      enabled: true,
    });

    // Simulate two offline devices both opening on 2026-03-01 before syncing
    const devA = deepClone(base);
    const devB = deepClone(base);
    devB.fxManualOverrides = { JPY: 0.055 };
    devB.fxUpdatedAt = '2026-03-01T12:00:00.000Z';
    devB.brokers.push({
      id: 'broker_custom',
      name: 'Custom Broker',
      hk: { commissionRate: 0.001, minCommission: 10, platformFee: 0 },
      us: { perShare: 0.005, minCommission: 1, maxRate: 0.01, platformFee: 0 },
      fxFeeRate: 0,
    });
    devB.netWorthHistory.push({
      date: '2026-02-28',
      netWorthHKD: 123456,
      liquidHKD: 20000,
      depositHKD: 0,
      mpfHKD: 0,
      stockHKD: 0,
      debtHKD: 0,
    });

    const postA = processDueSchedules(devA, '2026-03-01');
    const postB = processDueSchedules(devB, '2026-03-01');
    expect(postA.posted).toBe(2);
    expect(postB.posted).toBe(2);

    // M3: USD recurring charge deducted USD pocket directly ($1000 -> $980), HKD pocket untouched ($20000)
    const bankA = devA.accounts.find((a) => a.id === 'acc_bank')!;
    expect(bankA.currencyBalances?.USD).toBe(980);
    expect(bankA.currencyBalances?.HKD).toBe(20000);

    // M1: Smart merge must deduplicate both recurring and installment transactions!
    const { merged } = mergeVaultStates(devA, devB);
    const recTxs = merged.transactions.filter((t) => t.recurringId === 'rec_netflix');
    const instTxs = merged.transactions.filter((t) => t.installmentId === 'inst_mac');
    expect(recTxs.length).toBe(1);
    expect(instTxs.length).toBe(1);
    expect(merged.fxManualOverrides.JPY).toBe(0.055);
    expect(merged.brokers.some((b) => b.id === 'broker_custom')).toBe(true);
    expect(merged.netWorthHistory.some((pt) => pt.date === '2026-02-28')).toBe(true);
  });

  it('M2: computeReconcileSummary calculates exact native-currency pocket delta including transfers and ignores other pockets', () => {
    const s = seedState();
    // Unreconciled HKD expense on HSBC Multi (should NOT pollute USD pocket summary)
    commitTransaction(s, {
      id: 'tx_hkd_exp',
      date: '2026-02-05',
      type: 'expense',
      title: 'HKD Dinner',
      category: '飲食',
      amountHKD: 780,
      grossAmountHKD: 780,
      originalCurrency: 'HKD',
      originalAmount: 780,
      accountRef: 'acc:acc_bank',
      accountName: 'HSBC Multi',
      accountCurrency: 'HKD',
      accountAmount: 780,
    });
    // Unreconciled USD expense on HSBC Multi (-$50 USD)
    commitTransaction(s, {
      id: 'tx_usd_exp',
      date: '2026-02-06',
      type: 'expense',
      title: 'AWS USD',
      category: '訂閱',
      amountHKD: 390,
      grossAmountHKD: 390,
      originalCurrency: 'USD',
      originalAmount: 50,
      txFxRate: 7.8,
      accountRef: 'acc:acc_bank',
      accountName: 'HSBC Multi',
      accountCurrency: 'USD',
      accountAmount: 50,
    });
    // Unreconciled USD transfer INTO HSBC Multi (+$200 USD from IBKR)
    commitTransaction(s, {
      id: 'tx_usd_in',
      date: '2026-02-07',
      type: 'transfer',
      title: 'IBKR to HSBC USD',
      category: '內部轉帳',
      amountHKD: 1560,
      grossAmountHKD: 1560,
      originalCurrency: 'USD',
      originalAmount: 200,
      txFxRate: 7.8,
      fromAccountId: 'acc_broker',
      toAccountId: 'acc_bank',
      fromCurrency: 'USD',
      toCurrency: 'USD',
      fromAmount: 200,
      toAmount: 200,
      accountRef: 'acc:acc_broker',
      accountName: 'IBKR',
    });

    const usdSummary = computeReconcileSummary(s, 'acc:acc_bank', 1150, 'USD');
    expect(usdSummary.currency).toBe('USD');
    expect(usdSummary.bookBalanceHKD).toBe(1150); // 1000 - 50 + 200
    expect(usdSummary.unreconciledCount).toBe(2);
    expect(usdSummary.unreconciledDeltaHKD).toBe(150); // +200 - 50 in native USD (NOT HKD!)
    expect(usdSummary.statementDiffHKD).toBe(0);
  });

  it('L1: encryptVaultPayload hashes ciphertext (no plaintext fingerprint leak) and keeps legacy v1 decryption compatibility', async () => {
    const plain = JSON.stringify({ hello: 'lookup$', amount: 999 });
    const env1 = await encryptVaultPayload(plain, 'StrongPass!2026');
    const env2 = await encryptVaultPayload(plain, 'StrongPass!2026');

    expect(env1.hashScope).toBe('ciphertext');
    // Two encryptions of identical plaintext must NOT produce the same outer sha256!
    expect(env1.sha256).not.toBe(env2.sha256);
    const plainHash = await sha256Hex(plain);
    expect(env1.sha256).not.toBe(plainHash);

    expect(await decryptVaultPayload(env1, 'StrongPass!2026')).toBe(plain);
    await expect(decryptVaultPayload({ ...env1, sha256: '0'.repeat(64) }, 'StrongPass!2026')).rejects.toThrow('SHA-256');

    // Legacy envelope (without hashScope, using plaintext sha256) still decrypts seamlessly
    const legacyEnv = { ...env1, sha256: plainHash };
    delete (legacyEnv as { hashScope?: string }).hashScope;
    expect(await decryptVaultPayload(legacyEnv, 'StrongPass!2026')).toBe(plain);
  });

  it('L2: exportTransactionsCsv supports English headers/labels and keeps CSV formula injection protection', () => {
    const csvEn = exportTransactionsCsv(
      [
        {
          id: 'tx1',
          date: '2026-02-20',
          type: 'expense',
          title: '=CMD|calc',
          category: '飲食',
          subcategory: '午餐',
          amountHKD: 88,
          grossAmountHKD: 88,
          originalCurrency: 'HKD',
          originalAmount: 88,
          accountRef: 'acc:acc_bank',
          accountName: 'HSBC',
          reconciled: true,
          reimbursable: true,
          reimbursed: false,
        },
      ],
      'en'
    );
    expect(csvEn).toContain('Date,Type,Title / Merchant,Category,Subcategory');
    expect(csvEn).toContain("'=CMD|calc");
    expect(csvEn).toContain(',Dining,Lunch,');
    expect(csvEn).toContain(',Yes,Pending,');
  });

  it('L3: fetchLiveStockQuotes falls back to Yahoo Chart v8 for European stocks (.SW) and primary outage', async () => {
    clearStockQuoteCache();
    expect(toYahooQuoteSymbol('00700.HK')).toBe('0700.HK');
    expect(toYahooQuoteSymbol('NESN.SW')).toBe('NESN.SW');
    expect(toYahooQuoteSymbol('BRK.B')).toBe('BRK-B');

    const parsedDirect = parseYahooChartPayload('NESN.SW', {
      chart: { result: [{ meta: { regularMarketPrice: 89.45, chartPreviousClose: 88.1, currency: 'CHF', shortName: 'NESTLE N' } }] },
    });
    expect(parsedDirect?.price).toBe(89.45);
    expect(parsedDirect?.currency).toBe('CHF');
    expect(parsedDirect?.source).toBe('yahoo-chart-v8');

    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('qt.gtimg.cn')) {
        return new Response('server error', { status: 503 });
      }
      if (s.includes('NESN.SW')) {
        return new Response(
          JSON.stringify({
            chart: { result: [{ meta: { regularMarketPrice: 91.2, chartPreviousClose: 90.0, currency: 'CHF', shortName: 'Nestle SA' } }] },
          }),
          { status: 200 }
        );
      }
      if (s.includes('AAPL')) {
        return new Response(
          JSON.stringify({
            chart: { result: [{ meta: { regularMarketPrice: 235.5, chartPreviousClose: 232.0, currency: 'USD', shortName: 'Apple Inc.' } }] },
          }),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const res = await fetchLiveStockQuotes(['AAPL', 'NESN.SW'], mockFetch, { bypassCache: true });
    expect(res.quotes.get('AAPL')?.price).toBe(235.5);
    expect(res.quotes.get('AAPL')?.source).toBe('yahoo-chart-v8');
    expect(res.quotes.get('NESN.SW')?.price).toBe(91.2);
    expect(res.quotes.get('NESN.SW')?.currency).toBe('CHF');
    expect(res.failed).toEqual([]);
    expect(res.unsupported).toEqual([]);
  });
});
