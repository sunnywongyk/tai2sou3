import type { LedgerState } from '../types/ledger.ts';
import { financeMoney } from './money.ts';
import { computePeriodCashflowSummary, getPeriodRange, isTxCountedInSummary } from './analytics.ts';
import { getPersonalExpenseHKD } from './merchantMemory.ts';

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
  const catMap = new Map<string, number>();

  for (const tx of state.transactions) {
    if (!isTxCountedInSummary(state, tx)) continue;
    const d = String(tx.date || '').slice(0, 10);
    if ((start && d < start) || (end && d > end)) continue;
    txCount++;
    if (tx.type === 'expense') {
      if (Array.isArray(tx.splits) && tx.splits.length > 0) {
        for (const sp of tx.splits) {
          catMap.set(sp.category, financeMoney((catMap.get(sp.category) || 0) + sp.amountHKD));
        }
      } else {
        const amt = getPersonalExpenseHKD(tx);
        catMap.set(tx.category || '其他', financeMoney((catMap.get(tx.category || '其他') || 0) + amt));
      }
      if (Number(tx.rebateEarned || 0) > 0) {
        if (tx.rebateUnit === '飛行里數') milesEarned += Number(tx.rebateEarned);
        else rebateEarnedHKD += Number(tx.rebateEarned);
      }
    }
  }

  let topCategory = '';
  let topCategoryHKD = 0;
  for (const [cat, amt] of catMap.entries()) {
    if (amt > topCategoryHKD) {
      topCategory = cat;
      topCategoryHKD = amt;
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
    rebateEarnedHKD: financeMoney(rebateEarnedHKD),
    milesEarned: Math.round(milesEarned),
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

export interface AnnualTaxAndClaimsSummary {
  year: number;
  totalIncomeHKD: number;
  totalExpenseHKD: number;
  totalDividendHKD: number;
  buckets: TaxBucketItem[];
  categoryTotals: Array<{ category: string; amountHKD: number; txCount: number }>;
}

/**
 * Summarizes annual Hong Kong tax-deductible items (TVC, VHIS, Charity, Mortgage/Loan Interest)
 * plus company reimbursement / AA claims totals for tax season and expense reporting.
 */
export function computeAnnualTaxAndClaimsSummary(
  state: LedgerState,
  year = new Date().getFullYear()
): AnnualTaxAndClaimsSummary {
  const prefix = `${year}-`;
  let totalIncomeHKD = 0;
  let totalExpenseHKD = 0;
  let totalDividendHKD = 0;

  const bucketsMap: Record<TaxBucketItem['key'], TaxBucketItem> = {
    tvc: { key: 'tvc', labelZh: '強積金自願性供款 / 年金 (TVC/QDAP)', labelEn: 'MPF TVC / Deferred Annuity', totalHKD: 0, txCount: 0 },
    vhis: { key: 'vhis', labelZh: '自願醫保計劃保費 (VHIS)', labelEn: 'VHIS Medical Insurance', totalHKD: 0, txCount: 0 },
    charity: { key: 'charity', labelZh: '認可慈善捐款', labelEn: 'Approved Charitable Donations', totalHKD: 0, txCount: 0 },
    mortgage_interest: { key: 'mortgage_interest', labelZh: '居所貸款／按揭利息', labelEn: 'Home Loan / Mortgage Interest', totalHKD: 0, txCount: 0 },
    claims_pending: { key: 'claims_pending', labelZh: '年度待報銷／未收 AA 總額', labelEn: 'Pending Reimbursements / AA', totalHKD: 0, txCount: 0 },
    claims_settled: { key: 'claims_settled', labelZh: '年度已收回報銷／AA 總額', labelEn: 'Settled Reimbursements / AA', totalHKD: 0, txCount: 0 },
  };

  const catTotals = new Map<string, { amountHKD: number; txCount: number }>();

  for (const tx of state.transactions) {
    if (!String(tx.date || '').startsWith(prefix)) continue;
    if (tx.excludeFromStats) continue;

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

    if (tx.type === 'income' && !String(tx.accountRef || '').startsWith('card:')) {
      totalIncomeHKD = financeMoney(totalIncomeHKD + tx.amountHKD);
      continue;
    }

    if (tx.type !== 'expense') continue;

    const hay = `${tx.title || ''} ${tx.category || ''} ${tx.subcategory || ''} ${tx.note || ''} ${(tx.tags || []).join(' ')}`.toLowerCase();
    const gross = Number(tx.amountHKD || 0);
    totalExpenseHKD = financeMoney(totalExpenseHKD + getPersonalExpenseHKD(tx));

    const curCat = catTotals.get(tx.category || '其他') || { amountHKD: 0, txCount: 0 };
    curCat.amountHKD = financeMoney(curCat.amountHKD + getPersonalExpenseHKD(tx));
    curCat.txCount++;
    catTotals.set(tx.category || '其他', curCat);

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
  }

  const categoryTotals = [...catTotals.entries()]
    .map(([category, v]) => ({ category, amountHKD: v.amountHKD, txCount: v.txCount }))
    .sort((a, b) => b.amountHKD - a.amountHKD);

  return {
    year,
    totalIncomeHKD,
    totalExpenseHKD,
    totalDividendHKD,
    buckets: Object.values(bucketsMap),
    categoryTotals,
  };
}

export function exportAnnualTaxSummaryCsv(summary: AnnualTaxAndClaimsSummary): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [
    ['項目類別', '名稱', '筆數', '港幣總額 (HKD)'].map(esc).join(','),
    ['年度概覽', `${summary.year} 年總收入（含股息）`, '', summary.totalIncomeHKD.toFixed(2)].map(esc).join(','),
    ['年度概覽', `${summary.year} 年總個人支出`, '', summary.totalExpenseHKD.toFixed(2)].map(esc).join(','),
    ['年度概覽', `${summary.year} 年累計股息`, '', summary.totalDividendHKD.toFixed(2)].map(esc).join(','),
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
}

/**
 * Applies a safe metadata batch update across selected transactions without altering cash/card balances.
 */
export function batchUpdateTransactions(
  state: LedgerState,
  txIds: Iterable<string>,
  patch: BatchTxPatch
): number {
  const idSet = new Set(txIds);
  if (idSet.size === 0) return 0;
  const cleanTag = patch.addTag ? patch.addTag.replace(/^#+/, '').trim() : '';
  const nowIso = new Date().toISOString();
  let updated = 0;

  for (const tx of state.transactions) {
    if (!idSet.has(tx.id)) continue;
    let touched = false;
    if (patch.category && (tx.type === 'expense' || tx.type === 'income')) {
      tx.category = patch.category;
      tx.subcategory = '';
      touched = true;
    }
    if (cleanTag) {
      const nextTags = new Set(tx.tags || []);
      if (!nextTags.has(cleanTag)) {
        nextTags.add(cleanTag);
        tx.tags = Array.from(nextTags);
        touched = true;
      }
    }
    if (patch.markReimbursed) {
      if (Number(tx.splitPeerShareHKD || 0) > 0 && !tx.splitSettled) {
        tx.splitSettled = true;
        touched = true;
      } else if (tx.reimbursable && !tx.reimbursed) {
        tx.reimbursed = true;
        touched = true;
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
  return updated;
}
