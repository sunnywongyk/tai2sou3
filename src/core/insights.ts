import type { LedgerState } from '../types/ledger.ts';
import { financeMoney } from './money.ts';
import { computePeriodCashflowSummary, getPeriodRange, isExpenseRefundTx, isTxCountedInSummary } from './analytics.ts';
import { getPersonalExpenseHKD } from './merchantMemory.ts';
import { computeCardRebate } from './cards.ts';
import { checkPeriodLockViolation, rebuildFinanceState } from './ledger.ts';

export interface MonthlyWrapUpSummary {
  cycleKey: string;
  rangeStart: string;
  rangeEnd: string;
  txCount: number;
  incomeHKD: number;
  expenseHKD: number;
  netSavingsHKD: number;
  savingsRatePct: number;
  topCategory: string;
  topCategoryHKD: number;
  rebateEarnedHKD: number;
  milesEarned: number;
  isCycleStartWindow: boolean;
}

/**
 * Computes the previous billing cycle's financial wrap-up (savings rate, top category, card rebates & miles).
 * Designed to greet users at the start of a new billing cycle (days 1-7) with actionable feedback.
 */
export function computeMonthlyWrapUp(state: LedgerState, refDate = new Date()): MonthlyWrapUpSummary {
  const prev = computePeriodCashflowSummary(state, 'lastMonth', refDate);
  const curRange = getPeriodRange(state, 'month', refDate);
  const start = prev.range.start;
  const end = prev.range.end;

  let txCount = 0;
  let rebateEarnedHKD = 0;
  let milesEarned = 0;
  const catGross = new Map<string, number>();
  const catRefunds = new Map<string, number>();
  const txById = new Map(state.transactions.map((t) => [t.id, t]));
  const cardById = new Map(state.creditCards.map((c) => [c.id, c]));

  for (const tx of state.transactions) {
    if (!isTxCountedInSummary(state, tx)) continue;
    const d = String(tx.date || '').slice(0, 10);
    if ((start && d < start) || (end && d > end)) continue;
    txCount++;
    if (tx.type === 'expense') {
      const personalAmt = getPersonalExpenseHKD(tx);
      if (Array.isArray(tx.splits) && tx.splits.length > 0) {
        const splitSum = tx.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
        const scale = splitSum > 0 ? personalAmt / splitSum : 0;
        for (const sp of tx.splits) {
          const spAmt = financeMoney(Math.max(0, Number(sp.amountHKD || 0)) * scale);
          if (!(spAmt > 0)) continue;
          const spCat = String(sp.category || '其他').split('·')[0].trim() || '其他';
          catGross.set(spCat, financeMoney((catGross.get(spCat) || 0) + spAmt));
        }
      } else {
        const mainCat = String(tx.category || '其他').split('·')[0].trim() || '其他';
        catGross.set(mainCat, financeMoney((catGross.get(mainCat) || 0) + personalAmt));
      }
      if (Number(tx.rebateEarned || 0) > 0) {
        if (tx.rebateUnit === '飛行里數') milesEarned += Number(tx.rebateEarned);
        else rebateEarnedHKD += Number(tx.rebateEarned);
      }
    } else if (isExpenseRefundTx(tx)) {
      const refAmt = Number(tx.amountHKD || 0);
      const orig = tx.refundOfTxId ? txById.get(tx.refundOfTxId) : undefined;
      if (orig && orig.type === 'expense') {
        if (Array.isArray(orig.splits) && orig.splits.length > 0) {
          const splitSum = orig.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
          const scale = splitSum > 0 ? refAmt / splitSum : 0;
          for (const sp of orig.splits) {
            const spAmt = financeMoney(Math.max(0, Number(sp.amountHKD || 0)) * scale);
            if (!(spAmt > 0)) continue;
            const spCat = String(sp.category || '其他').split('·')[0].trim() || '其他';
            catRefunds.set(spCat, financeMoney((catRefunds.get(spCat) || 0) + spAmt));
          }
        } else {
          const origCat = String(orig.category || '其他').split('·')[0].trim() || '其他';
          catRefunds.set(origCat, financeMoney((catRefunds.get(origCat) || 0) + refAmt));
        }
      } else {
        const refCat = String(tx.category || '其他').split('·')[0].trim() || '其他';
        catRefunds.set(refCat, financeMoney((catRefunds.get(refCat) || 0) + refAmt));
      }
      // Deduct reversed rewards from card refunds so wrap-up reflects net rewards earned
      const rev = Number(tx.rewardReversal || 0);
      if (rev > 0) {
        const cardId = String(tx.accountRef || '').startsWith('card:') ? String(tx.accountRef).slice(5) : '';
        const unit = orig?.rebateUnit || cardById.get(cardId)?.rewardUnit || '現金回贈';
        if (unit === '飛行里數') milesEarned -= rev;
        else rebateEarnedHKD -= rev;
      }
    }
  }

  let topCategory = '';
  let topCategoryHKD = 0;
  for (const [cat, grossAmt] of catGross.entries()) {
    const netAmt = Math.max(0, financeMoney(grossAmt - (catRefunds.get(cat) || 0)));
    if (netAmt > topCategoryHKD) {
      topCategory = cat;
      topCategoryHKD = netAmt;
    }
  }

  const savingsRatePct =
    prev.income > 0 ? Number((((prev.income - prev.expense) / prev.income) * 100).toFixed(1)) : 0;

  let isCycleStartWindow = false;
  if (curRange.start) {
    const [sy, sm, sd] = curRange.start.split('-').map(Number);
    const startMs = new Date(sy, (sm || 1) - 1, sd || 1, 12).getTime();
    const todayMs = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate(), 12).getTime();
    const elapsedDays = Math.round((todayMs - startMs) / 86_400_000) + 1;
    isCycleStartWindow = elapsedDays >= 1 && elapsedDays <= 7;
  }

  return {
    cycleKey: `${start}_${end}`,
    rangeStart: start,
    rangeEnd: end,
    txCount,
    incomeHKD: prev.income,
    expenseHKD: prev.expense,
    netSavingsHKD: prev.net,
    savingsRatePct,
    topCategory,
    topCategoryHKD: financeMoney(topCategoryHKD),
    rebateEarnedHKD: Math.max(0, financeMoney(rebateEarnedHKD)),
    milesEarned: Math.max(0, Math.round(milesEarned)),
    isCycleStartWindow,
  };
}

export interface TaxBucketItem {
  key: 'tvc' | 'vhis' | 'charity' | 'mortgage_interest' | 'claims_pending' | 'claims_settled';
  labelZh: string;
  labelEn: string;
  totalHKD: number;
  txCount: number;
}

export type TaxYearBasis = 'calendar' | 'hk_tax';

export interface AnnualTaxAndClaimsSummary {
  year: number;
  basis: TaxYearBasis;
  rangeStart: string;
  rangeEnd: string;
  periodLabelZh: string;
  periodLabelEn: string;
  totalIncomeHKD: number;
  totalExpenseHKD: number;
  totalDividendHKD: number;
  buckets: TaxBucketItem[];
  categoryTotals: Array<{ category: string; amountHKD: number; txCount: number }>;
}

/**
 * Summarizes annual Hong Kong tax-deductible items (TVC, VHIS, Charity, Mortgage/Loan Interest)
 * plus company reimbursement / AA claims totals.
 * Supports both Calendar Year (Jan 1 - Dec 31) and HK IRD Assessment Year (Apr 1 - Mar 31, e.g. 2025/26).
 */
export function computeAnnualTaxAndClaimsSummary(
  state: LedgerState,
  year = new Date().getFullYear(),
  basis: TaxYearBasis = 'calendar'
): AnnualTaxAndClaimsSummary {
  const rangeStart = basis === 'hk_tax' ? `${year}-04-01` : `${year}-01-01`;
  const rangeEnd = basis === 'hk_tax' ? `${year + 1}-03-31` : `${year}-12-31`;
  const periodLabelZh =
    basis === 'hk_tax' ? `${year}/${String(year + 1).slice(-2)} 課稅年度` : `${year} 公曆年`;
  const periodLabelEn =
    basis === 'hk_tax' ? `HK Tax Year ${year}/${String(year + 1).slice(-2)}` : `Calendar Year ${year}`;

  let totalIncomeHKD = 0;
  let grossExpenseHKD = 0;
  let cardRefundsHKD = 0;
  let totalDividendHKD = 0;

  const bucketsMap: Record<TaxBucketItem['key'], TaxBucketItem> = {
    tvc: { key: 'tvc', labelZh: '強積金自願性供款 / 年金 (TVC/QDAP)', labelEn: 'MPF TVC / Deferred Annuity', totalHKD: 0, txCount: 0 },
    vhis: { key: 'vhis', labelZh: '自願醫保計劃保費 (VHIS)', labelEn: 'VHIS Medical Insurance', totalHKD: 0, txCount: 0 },
    charity: { key: 'charity', labelZh: '認可慈善捐款', labelEn: 'Approved Charitable Donations', totalHKD: 0, txCount: 0 },
    mortgage_interest: { key: 'mortgage_interest', labelZh: '居所貸款／按揭利息', labelEn: 'Home Loan / Mortgage Interest', totalHKD: 0, txCount: 0 },
    claims_pending: { key: 'claims_pending', labelZh: '年度待報銷／未收 AA 總額', labelEn: 'Pending Reimbursements / AA', totalHKD: 0, txCount: 0 },
    claims_settled: { key: 'claims_settled', labelZh: '年度已收回報銷／AA 總額', labelEn: 'Settled Reimbursements / AA', totalHKD: 0, txCount: 0 },
  };

  const catGross = new Map<string, { amountHKD: number; txCount: number }>();
  const catRefunds = new Map<string, number>();
  const txById = new Map(state.transactions.map((t) => [t.id, t]));

  const addCatSpend = (cat: string, amt: number, countDelta: number) => {
    const k = String(cat || '其他').split('·')[0].trim() || '其他';
    const cur = catGross.get(k) || { amountHKD: 0, txCount: 0 };
    cur.amountHKD = financeMoney(cur.amountHKD + amt);
    cur.txCount += countDelta;
    catGross.set(k, cur);
  };

  for (const tx of state.transactions) {
    const d = String(tx.date || '').slice(0, 10);
    if (!d || d < rangeStart || d > rangeEnd) continue;
    if (tx.excludeFromStats) continue;
    const includeCsv = state.generalSettings.includeCsvInSummary !== false;
    const isCsv = tx.importSource === 'CSV';
    const isFinancialValid = (!tx._nonFinancial && !tx.importSource) || (isCsv && includeCsv);
    if (!isFinancialValid) continue;

    if (tx.type === 'transfer' && Number(tx.loanInterestHKD || 0) > 0) {
      bucketsMap.mortgage_interest.totalHKD = financeMoney(
        bucketsMap.mortgage_interest.totalHKD + Number(tx.loanInterestHKD)
      );
      bucketsMap.mortgage_interest.txCount++;
    }

    if (tx.type === 'stock_dividend') {
      totalDividendHKD = financeMoney(totalDividendHKD + tx.amountHKD);
      totalIncomeHKD = financeMoney(totalIncomeHKD + tx.amountHKD);
      continue;
    }

    if (tx.type === 'income') {
      if (isExpenseRefundTx(tx)) {
        const refAmt = Number(tx.amountHKD || 0);
        cardRefundsHKD = financeMoney(cardRefundsHKD + refAmt);
        const orig = tx.refundOfTxId ? txById.get(tx.refundOfTxId) : undefined;
        if (orig && orig.type === 'expense') {
          if (Array.isArray(orig.splits) && orig.splits.length > 0) {
            const splitSum = orig.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
            const scale = splitSum > 0 ? refAmt / splitSum : 0;
            for (const sp of orig.splits) {
              const spCat = String(sp.category || '其他').split('·')[0].trim() || '其他';
              catRefunds.set(spCat, financeMoney((catRefunds.get(spCat) || 0) + financeMoney(sp.amountHKD * scale)));
            }
          } else {
            const origCat = String(orig.category || '其他').split('·')[0].trim() || '其他';
            catRefunds.set(origCat, financeMoney((catRefunds.get(origCat) || 0) + refAmt));
          }
        } else {
          const refCat = String(tx.category || '其他').split('·')[0].trim() || '其他';
          catRefunds.set(refCat, financeMoney((catRefunds.get(refCat) || 0) + refAmt));
        }
      } else {
        totalIncomeHKD = financeMoney(totalIncomeHKD + tx.amountHKD);
      }
      continue;
    }

    if (tx.type !== 'expense') continue;

    const hay = `${tx.title || ''} ${tx.category || ''} ${tx.subcategory || ''} ${tx.note || ''} ${(tx.tags || []).join(' ')}`.toLowerCase();
    const gross = Number(tx.amountHKD || 0);

    // Track claims buckets regardless of hideReimbursableFromBudget
    const peerShare = Number(tx.splitPeerShareHKD || 0);
    if (peerShare > 0) {
      const b = tx.splitSettled ? bucketsMap.claims_settled : bucketsMap.claims_pending;
      b.totalHKD = financeMoney(b.totalHKD + peerShare);
      b.txCount++;
    } else if (tx.reimbursable) {
      const b = tx.reimbursed ? bucketsMap.claims_settled : bucketsMap.claims_pending;
      b.totalHKD = financeMoney(b.totalHKD + gross);
      b.txCount++;
    }

    // Personal spend & category breakdown respect isTxCountedInSummary + split categories
    if (isTxCountedInSummary(state, tx)) {
      const personalAmt = getPersonalExpenseHKD(tx);
      grossExpenseHKD = financeMoney(grossExpenseHKD + personalAmt);
      if (Array.isArray(tx.splits) && tx.splits.length > 0) {
        const splitSum = tx.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
        const scale = splitSum > 0 ? personalAmt / splitSum : 0;
        for (const sp of tx.splits) {
          const spAmt = financeMoney(Math.max(0, Number(sp.amountHKD || 0)) * scale);
          if (spAmt > 0) addCatSpend(sp.category, spAmt, 1);
        }
      } else {
        addCatSpend(tx.category || '其他', personalAmt, 1);
      }
    }

    if (/tvc|qdap|自願性供款|扣稅年金|延期年金/.test(hay)) {
      bucketsMap.tvc.totalHKD = financeMoney(bucketsMap.tvc.totalHKD + gross);
      bucketsMap.tvc.txCount++;
    }
    if (/vhis|自願醫保/.test(hay)) {
      bucketsMap.vhis.totalHKD = financeMoney(bucketsMap.vhis.totalHKD + gross);
      bucketsMap.vhis.txCount++;
    }
    if (/捐款|慈善|charity|donation|公益金|樂施會|紅十字會|無國界醫生/.test(hay)) {
      bucketsMap.charity.totalHKD = financeMoney(bucketsMap.charity.totalHKD + gross);
      bucketsMap.charity.txCount++;
    }
  }

  const totalExpenseHKD = Math.max(0, financeMoney(grossExpenseHKD - cardRefundsHKD));
  const categoryTotals = [...catGross.entries()]
    .map(([category, v]) => ({
      category,
      amountHKD: Math.max(0, financeMoney(v.amountHKD - (catRefunds.get(category) || 0))),
      txCount: v.txCount,
    }))
    .filter((c) => c.amountHKD > 0)
    .sort((a, b) => b.amountHKD - a.amountHKD);

  return {
    year,
    basis,
    rangeStart,
    rangeEnd,
    periodLabelZh,
    periodLabelEn,
    totalIncomeHKD,
    totalExpenseHKD,
    totalDividendHKD,
    buckets: Object.values(bucketsMap),
    categoryTotals,
  };
}

export function exportAnnualTaxSummaryCsv(summary: AnnualTaxAndClaimsSummary, lang?: 'zh-HK' | 'en'): string {
  const isEn = lang === 'en';
  const esc = (v: unknown) => {
    let s = String(v ?? '');
    const isNumericLiteral = /^[+-]?\d+(?:\.\d+)?$/.test(s.trim());
    if (!isNumericLiteral && /^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = isEn
    ? [
        ['Section', 'Item', 'Count', 'Total (HKD)'].map(esc).join(','),
        ['Period', `${summary.periodLabelEn} (${summary.rangeStart} - ${summary.rangeEnd})`, '', ''].map(esc).join(','),
        ['Overview', `${summary.periodLabelEn} Total Income (incl. Dividends)`, '', summary.totalIncomeHKD.toFixed(2)].map(esc).join(','),
        ['Overview', `${summary.periodLabelEn} Personal Spend (ex-Refunds)`, '', summary.totalExpenseHKD.toFixed(2)].map(esc).join(','),
        ['Overview', `${summary.periodLabelEn} Total Dividends`, '', summary.totalDividendHKD.toFixed(2)].map(esc).join(','),
        ...summary.buckets.map((b) => ['HK Tax / Claims', b.labelEn, b.txCount, b.totalHKD.toFixed(2)].map(esc).join(',')),
        ...summary.categoryTotals.map((c) => ['Annual Spend by Category', c.category, c.txCount, c.amountHKD.toFixed(2)].map(esc).join(',')),
      ]
    : [
        ['項目類別', '名稱', '筆數', '港幣總額 (HKD)'].map(esc).join(','),
        ['報稅期間', `${summary.periodLabelZh} (${summary.rangeStart} ～ ${summary.rangeEnd})`, '', ''].map(esc).join(','),
        ['年度概覽', `${summary.periodLabelZh} 總收入（含股息）`, '', summary.totalIncomeHKD.toFixed(2)].map(esc).join(','),
        ['年度概覽', `${summary.periodLabelZh} 總個人支出（已扣退款）`, '', summary.totalExpenseHKD.toFixed(2)].map(esc).join(','),
        ['年度概覽', `${summary.periodLabelZh} 累計股息`, '', summary.totalDividendHKD.toFixed(2)].map(esc).join(','),
        ...summary.buckets.map((b) => ['香港扣稅／報銷', b.labelZh, b.txCount, b.totalHKD.toFixed(2)].map(esc).join(',')),
        ...summary.categoryTotals.map((c) => ['支出分類年度總計', c.category, c.txCount, c.amountHKD.toFixed(2)].map(esc).join(',')),
      ];
  return `\uFEFF${lines.join('\r\n')}`;
}

export interface BatchTxPatch {
  category?: string;
  addTag?: string;
  markReimbursed?: boolean;
  markReconciled?: boolean;
  /** Opt-in to mark AA splits settled without creating a repayment deposit transaction. */
  allowSilentAaSettle?: boolean;
}

export interface BatchUpdateResult {
  updated: number;
  skippedLocked: number;
  skippedAaSplits: number;
  recomputedCards: number;
}

/**
 * Applies a batch update across selected transactions while preserving accounting integrity:
 * - Enforces credit card lockedStatementDate on category mutations
 * - Recomputes card rebates/miles and rebuilds finance state when card expense categories change
 * - Protects AA split bills from silent settlement without cash deposit
 * - Increments cloudSync.unsyncedChangesCount
 */
export function batchUpdateTransactionsDetailed(
  state: LedgerState,
  txIds: Iterable<string>,
  patch: BatchTxPatch
): BatchUpdateResult {
  const idSet = new Set(txIds);
  if (idSet.size === 0) return { updated: 0, skippedLocked: 0, skippedAaSplits: 0, recomputedCards: 0 };
  const cleanTag = patch.addTag ? patch.addTag.replace(/^#+/, '').trim() : '';
  const nowIso = new Date().toISOString();
  let updated = 0;
  let skippedLocked = 0;
  let skippedAaSplits = 0;
  let recomputedCards = 0;
  let earliestRebuildDate = '';

  for (const tx of state.transactions) {
    if (!idSet.has(tx.id)) continue;
    let touched = false;

    if (patch.category && (tx.type === 'expense' || tx.type === 'income')) {
      const lockErr = checkPeriodLockViolation(state, tx);
      if (lockErr) {
        skippedLocked++;
      } else {
        const nextCat = patch.category.trim();
        if (nextCat && (tx.category !== nextCat || tx.subcategory)) {
          tx.category = nextCat;
          tx.subcategory = '';
          touched = true;
          if (tx.type === 'expense' && String(tx.accountRef || '').startsWith('card:')) {
            const card = state.creditCards.find((c) => c.id === String(tx.accountRef).slice(5));
            if (card) {
              const rw = computeCardRebate(
                card,
                tx.amountHKD,
                tx.category,
                tx.merchant || tx.title,
                tx.date,
                state.transactions,
                tx.id,
                tx.fxFeeHKD || 0
              );
              tx.rebateEarned = rw.rebate;
              tx.rebateUnit = rw.unit;
              tx.rebateRuleId = rw.ruleId;
              tx.rebateRuleName = rw.ruleName;
              tx.isPromo = rw.isPromo;
              recomputedCards++;
              if (tx._financeEngineVersion === 1 && (!earliestRebuildDate || tx.date < earliestRebuildDate)) {
                earliestRebuildDate = tx.date;
              }
            }
          }
        }
      }
    }

    if (cleanTag) {
      const nextTags = new Set(tx.tags || []);
      if (!nextTags.has(cleanTag)) {
        nextTags.add(cleanTag);
        tx.tags = Array.from(nextTags);
        if (!state.tags.includes(cleanTag)) state.tags.push(cleanTag);
        touched = true;
      }
    }

    if (patch.markReimbursed) {
      if (tx.reimbursable && !tx.reimbursed) {
        tx.reimbursed = true;
        touched = true;
      } else if (Number(tx.splitPeerShareHKD || 0) > 0 && !tx.splitSettled) {
        if (patch.allowSilentAaSettle) {
          tx.splitSettled = true;
          touched = true;
        } else {
          skippedAaSplits++;
        }
      }
    }

    if (patch.markReconciled && !tx.reconciled) {
      tx.reconciled = true;
      touched = true;
    }

    if (touched) {
      tx.updatedAt = nowIso;
      updated++;
    }
  }

  if (earliestRebuildDate) {
    rebuildFinanceState(state, earliestRebuildDate);
  }
  if (updated > 0) {
    state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
    state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + updated;
  }

  return { updated, skippedLocked, skippedAaSplits, recomputedCards };
}

export function batchUpdateTransactions(
  state: LedgerState,
  txIds: Iterable<string>,
  patch: BatchTxPatch
): number {
  return batchUpdateTransactionsDetailed(state, txIds, patch).updated;
}
