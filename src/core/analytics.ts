import type { LedgerState, SummaryPeriod, Transaction } from '../types/ledger.ts';
import {
  type AppLanguage,
  displayAssetBucket,
  displayCategory,
  displayMonthLabel,
  displayShortMonth,
  resolveLanguage,
  tr,
} from './i18n.ts';
import { escapeHtml, financeMoney, getCurrencyRate, getLocalDateStr } from './money.ts';
import { getPersonalExpenseHKD } from './merchantMemory.ts';

export const ANALYTICS_PALETTE = [
  '#10b981', '#4f46e5', '#f59e0b', '#e11d48', '#0284c7',
  '#059669', '#ea580c', '#8b5cf6', '#db2777', '#64748b',
];

/**
 * Canonical predicate for expense refunds across both credit cards (card:* income)
 * and bank/wallet accounts (income linked to an original expense via refundOfTxId).
 */
export function isExpenseRefundTx(tx: Transaction): boolean {
  return tx.type === 'income' && (String(tx.accountRef || '').startsWith('card:') || Boolean(tx.refundOfTxId));
}

export function isTxCountedInSummary(state: LedgerState, tx: Transaction): boolean {
  if (tx.excludeFromStats) return false;
  const includeCsv = state.generalSettings.includeCsvInSummary !== false;
  const isCsv = tx.importSource === 'CSV';
  if (!((!tx._nonFinancial && !tx.importSource) || (isCsv && includeCsv))) return false;
  // Optionally exclude full-reimbursable company claims from personal spend & budget (keep AA split bills since their own share IS personal spend)
  if (
    state.generalSettings.hideReimbursableFromBudget &&
    tx.type === 'expense' &&
    tx.reimbursable &&
    !(Number(tx.splitPeerShareHKD || 0) > 0)
  ) {
    return false;
  }
  return true;
}

export function getPeriodLabel(period: SummaryPeriod, lang?: AppLanguage): string {
  const l = resolveLanguage(lang);
  switch (period) {
    case 'lastMonth':
      return tr(l, '上月', 'Last Mo');
    case 'quarter':
      return tr(l, '近季', 'Quarter');
    case 'year':
      return tr(l, '本年', 'Year');
    case 'all':
      return tr(l, '全部', 'All');
    default:
      return tr(l, '本月', 'Month');
  }
}

export function getPeriodRange(state: LedgerState, period: SummaryPeriod, refDate = new Date()): { start: string; end: string } {
  const startDay = Math.min(31, Math.max(1, Number(state.generalSettings.monthStartDay || 1)));
  const makeDate = (y: number, mZero: number, day: number) =>
    new Date(y, mZero, Math.min(day, new Date(y, mZero + 1, 0).getDate()));

  let curYear = refDate.getFullYear();
  let curMonth = refDate.getMonth();
  if (refDate.getDate() < startDay) curMonth -= 1;

  if (period === 'all') return { start: '', end: '' };
  if (period === 'year') {
    const s = new Date(refDate.getFullYear(), 0, 1);
    const e = new Date(refDate.getFullYear(), 11, 31);
    return { start: getLocalDateStr(s), end: getLocalDateStr(e) };
  }
  if (period === 'lastMonth') {
    const s = makeDate(curYear, curMonth - 1, startDay);
    const n = makeDate(curYear, curMonth, startDay);
    const e = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
    return { start: getLocalDateStr(s), end: getLocalDateStr(e) };
  }
  if (period === 'quarter') {
    const s = makeDate(curYear, curMonth - 2, startDay);
    const n = makeDate(curYear, curMonth + 1, startDay);
    const e = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
    return { start: getLocalDateStr(s), end: getLocalDateStr(e) };
  }
  const s = makeDate(curYear, curMonth, startDay);
  const n = makeDate(curYear, curMonth + 1, startDay);
  const e = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
  return { start: getLocalDateStr(s), end: getLocalDateStr(e) };
}

/**
 * Computes period income/expense/net consistently with budget & trend rules:
 * credit-card refunds and bank-linked refunds offset expenses rather than inflating income.
 */
export function computePeriodCashflowSummary(
  state: LedgerState,
  period: SummaryPeriod = state.summaryPeriod,
  refDate = new Date()
): { range: { start: string; end: string }; periodLabel: string; income: number; expense: number; net: number } {
  const range = getPeriodRange(state, period, refDate);
  let income = 0;
  let expense = 0;
  let expenseRefunds = 0;
  for (const tx of state.transactions) {
    if (!isTxCountedInSummary(state, tx)) continue;
    const d = String(tx.date || '').slice(0, 10);
    if (range.start && d < range.start) continue;
    if (range.end && d > range.end) continue;
    const amt = Number(tx.amountHKD || 0);
    if (isExpenseRefundTx(tx)) {
      expenseRefunds += amt;
    } else if (tx.type === 'income' || tx.type === 'stock_dividend') {
      income += amt;
    } else if (tx.type === 'expense') {
      expense += getPersonalExpenseHKD(tx);
    } else if (state.generalSettings.includeInvestInExpense && tx.type === 'stock' && tx.stockAction === 'buy') {
      expense += amt;
    }
  }
  const netExp = Math.max(0, financeMoney(expense - expenseRefunds));
  const netInc = financeMoney(income);
  return {
    range,
    periodLabel: getPeriodLabel(period, state.generalSettings?.language),
    income: netInc,
    expense: netExp,
    net: financeMoney(netInc - netExp),
  };
}

export interface BudgetItemSummary {
  category: string;
  baseLimit: number;
  rolloverAdded: number;
  effectiveLimit: number;
  spent: number;
  remaining: number;
  pct: number;
  status: 'ok' | 'warn' | 'over';
}

export interface BudgetSummary {
  range: { start: string; end: string };
  totalBudget: number;
  totalSpent: number;
  totalRemaining: number;
  totalPct: number;
  totalStatus: 'none' | 'ok' | 'warn' | 'over';
  overBudgetCount: number;
  nearLimitCount: number;
  items: BudgetItemSummary[];
}

export function computeBudgetSummary(state: LedgerState, refDate = new Date()): BudgetSummary {
  const range = getPeriodRange(state, 'month', refDate);
  // Safe previous billing month range (avoids Mar 31 -> Mar 3 JS Date rollover bug)
  const prevRange = getPeriodRange(state, 'lastMonth', refDate);

  const catGross: Record<string, number> = {};
  const catRefunds: Record<string, number> = {};
  const prevCatGross: Record<string, number> = {};
  const prevCatRefunds: Record<string, number> = {};
  let grossTotal = 0;
  let totalRefunds = 0;

  const addExpenseToMap = (map: Record<string, number>, tx: Transaction, totalExpAmt: number) => {
    if (Array.isArray(tx.splits) && tx.splits.length > 0) {
      const splitSum = tx.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
      const scale = splitSum > 0 ? totalExpAmt / splitSum : 0;
      for (const sp of tx.splits) {
        const spAmt = financeMoney(Math.max(0, Number(sp.amountHKD || 0)) * scale);
        if (!(spAmt > 0)) continue;
        const cat = String(sp.category || '其他').split('·')[0].trim() || '其他';
        map[cat] = financeMoney((map[cat] || 0) + spAmt);
      }
      return;
    }
    const mainCat = String(tx.category || '其他').split('·')[0].trim() || '其他';
    map[mainCat] = financeMoney((map[mainCat] || 0) + totalExpAmt);
  };

  const txById = new Map(state.transactions.map((t) => [t.id, t]));
  const addRefundToMap = (map: Record<string, number>, refundTx: Transaction, refundAmt: number) => {
    const orig = refundTx.refundOfTxId ? txById.get(refundTx.refundOfTxId) : undefined;
    if (orig && orig.type === 'expense') {
      if (Array.isArray(orig.splits) && orig.splits.length > 0) {
        const splitSum = orig.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
        const scale = splitSum > 0 ? refundAmt / splitSum : 0;
        for (const sp of orig.splits) {
          const spAmt = financeMoney(Math.max(0, Number(sp.amountHKD || 0)) * scale);
          if (!(spAmt > 0)) continue;
          const cat = String(sp.category || '其他').split('·')[0].trim() || '其他';
          map[cat] = financeMoney((map[cat] || 0) + spAmt);
        }
        return;
      }
      const origCat = String(orig.category || '其他').split('·')[0].trim() || '其他';
      map[origCat] = financeMoney((map[origCat] || 0) + refundAmt);
      return;
    }
    const fallbackCat = String(refundTx.category || '其他').split('·')[0].trim() || '其他';
    map[fallbackCat] = financeMoney((map[fallbackCat] || 0) + refundAmt);
  };

  for (const tx of state.transactions) {
    if (!isTxCountedInSummary(state, tx)) continue;
    const d = String(tx.date || '').slice(0, 10);
    const amt = Number(tx.amountHKD || 0);
    const expAmt = tx.type === 'expense' ? getPersonalExpenseHKD(tx) : amt;
    const isRefund = isExpenseRefundTx(tx);

    if ((!range.start || d >= range.start) && (!range.end || d <= range.end)) {
      if (tx.type === 'expense') {
        grossTotal += expAmt;
        addExpenseToMap(catGross, tx, expAmt);
      } else if (isRefund) {
        totalRefunds += amt;
        addRefundToMap(catRefunds, tx, amt);
      }
    } else if ((!prevRange.start || d >= prevRange.start) && (!prevRange.end || d <= prevRange.end)) {
      if (tx.type === 'expense') {
        addExpenseToMap(prevCatGross, tx, expAmt);
      } else if (isRefund) {
        addRefundToMap(prevCatRefunds, tx, amt);
      }
    }
  }

  const totalSpent = Math.max(0, financeMoney(grossTotal - totalRefunds));
  const totalBudget = Math.max(0, Number(state.budgets.monthlyTotal || 0));
  const totalRatio = totalBudget > 0 ? totalSpent / totalBudget : 0;
  const totalPct = totalBudget > 0 ? Number((totalRatio * 100).toFixed(1)) : 0;

  const items: BudgetItemSummary[] = Object.entries(state.budgets.categories || {})
    .filter(([, lim]) => Number(lim) > 0)
    .map(([category, limit]) => {
      const baseLimit = financeMoney(limit);
      let rolloverAdded = 0;
      if (state.budgets.rolloverCategories?.[category]) {
        const prevSpent = Math.max(0, financeMoney((prevCatGross[category] || 0) - (prevCatRefunds[category] || 0)));
        rolloverAdded = Math.max(0, financeMoney(baseLimit - prevSpent));
      }
      const effectiveLimit = financeMoney(baseLimit + rolloverAdded);
      const spent = Math.max(0, financeMoney((catGross[category] || 0) - (catRefunds[category] || 0)));
      const ratio = effectiveLimit > 0 ? spent / effectiveLimit : 0;
      const pct = effectiveLimit > 0 ? Number((ratio * 100).toFixed(1)) : 0;
      const status: BudgetItemSummary['status'] = ratio >= 1 ? 'over' : ratio >= 0.8 ? 'warn' : 'ok';
      return {
        category,
        baseLimit,
        rolloverAdded,
        effectiveLimit,
        spent,
        remaining: financeMoney(effectiveLimit - spent),
        pct,
        status,
      };
    })
    .sort((a, b) => b.pct - a.pct);

  return {
    range,
    totalBudget,
    totalSpent,
    totalRemaining: financeMoney(totalBudget - totalSpent),
    totalPct,
    totalStatus: totalBudget > 0 ? (totalRatio >= 1 ? 'over' : totalRatio >= 0.8 ? 'warn' : 'ok') : 'none',
    overBudgetCount: items.filter((x) => x.status === 'over').length,
    nearLimitCount: items.filter((x) => x.status === 'warn').length,
    items,
  };
}

export interface CategorySlice {
  category: string;
  amount: number;
  pct: number;
  color: string;
}

export function computeCategoryBreakdown(state: LedgerState, period: SummaryPeriod = state.summaryPeriod): {
  range: { start: string; end: string };
  total: number;
  items: CategorySlice[];
} {
  const range = getPeriodRange(state, period);
  const grossMap: Record<string, number> = {};
  const refundMap: Record<string, number> = {};
  const txById = new Map(state.transactions.map((t) => [t.id, t]));

  for (const tx of state.transactions) {
    if (!isTxCountedInSummary(state, tx)) continue;
    const d = String(tx.date || '').slice(0, 10);
    if (range.start && d < range.start) continue;
    if (range.end && d > range.end) continue;
    const cat = String(tx.category || '其他').split('·')[0].trim() || '其他';
    const amt = Number(tx.amountHKD || 0);
    if (tx.type === 'expense') {
      const expAmt = getPersonalExpenseHKD(tx);
      if (Array.isArray(tx.splits) && tx.splits.length > 0) {
        const splitSum = tx.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
        const scale = splitSum > 0 ? expAmt / splitSum : 0;
        for (const sp of tx.splits) {
          const spAmt = financeMoney(Math.max(0, Number(sp.amountHKD || 0)) * scale);
          if (!(spAmt > 0)) continue;
          const spCat = String(sp.category || '其他').split('·')[0].trim() || '其他';
          grossMap[spCat] = financeMoney((grossMap[spCat] || 0) + spAmt);
        }
      } else {
        grossMap[cat] = financeMoney((grossMap[cat] || 0) + expAmt);
      }
    } else if (isExpenseRefundTx(tx)) {
      const orig = tx.refundOfTxId ? txById.get(tx.refundOfTxId) : undefined;
      if (orig && orig.type === 'expense') {
        if (Array.isArray(orig.splits) && orig.splits.length > 0) {
          const splitSum = orig.splits.reduce((s, sp) => s + Math.max(0, Number(sp.amountHKD || 0)), 0);
          const scale = splitSum > 0 ? amt / splitSum : 0;
          for (const sp of orig.splits) {
            const spAmt = financeMoney(Math.max(0, Number(sp.amountHKD || 0)) * scale);
            if (!(spAmt > 0)) continue;
            const spCat = String(sp.category || '其他').split('·')[0].trim() || '其他';
            refundMap[spCat] = financeMoney((refundMap[spCat] || 0) + spAmt);
          }
        } else {
          const origCat = String(orig.category || '其他').split('·')[0].trim() || '其他';
          refundMap[origCat] = financeMoney((refundMap[origCat] || 0) + amt);
        }
      } else {
        refundMap[cat] = financeMoney((refundMap[cat] || 0) + amt);
      }
    }
  }

  let total = 0;
  const entries: Array<[string, number]> = [];
  for (const cat of Object.keys(grossMap)) {
    const net = Math.max(0, financeMoney((grossMap[cat] || 0) - (refundMap[cat] || 0)));
    if (net > 0) {
      entries.push([cat, net]);
      total += net;
    }
  }
  total = financeMoney(total);
  const items = entries
    .sort((a, b) => b[1] - a[1])
    .map(([category, amount], idx) => ({
      category,
      amount,
      pct: total > 0 ? Number(((amount / total) * 100).toFixed(1)) : 0,
      color: ANALYTICS_PALETTE[idx % ANALYTICS_PALETTE.length],
    }));
  return { range, total, items };
}

export interface MonthlyTrendBucket {
  label: string;
  start: string;
  end: string;
  income: number;
  expense: number;
  net: number;
  savingsRate: number;
}

export function computeMonthlyCashflowTrend(state: LedgerState, months = 6, now = new Date()): MonthlyTrendBucket[] {
  const startDay = Math.min(31, Math.max(1, Number(state.generalSettings.monthStartDay || 1)));
  const makeDate = (y: number, mZero: number, day: number) =>
    new Date(y, mZero, Math.min(day, new Date(y, mZero + 1, 0).getDate()));
  let curYear = now.getFullYear();
  let curMonth = now.getMonth();
  if (now.getDate() < startDay) curMonth -= 1;

  const buckets: MonthlyTrendBucket[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const sDate = makeDate(curYear, curMonth - i, startDay);
    const nDate = makeDate(curYear, curMonth - i + 1, startDay);
    const eDate = new Date(nDate.getFullYear(), nDate.getMonth(), nDate.getDate() - 1);
    const start = getLocalDateStr(sDate);
    const end = getLocalDateStr(eDate);
    const label = displayShortMonth(sDate.getMonth() + 1, state.generalSettings?.language);

    let income = 0;
    let expense = 0;
    let expenseRefunds = 0;
    for (const tx of state.transactions) {
      if (!isTxCountedInSummary(state, tx)) continue;
      const d = String(tx.date || '').slice(0, 10);
      if (d < start || d > end) continue;
      if (isExpenseRefundTx(tx)) {
        expenseRefunds += Number(tx.amountHKD || 0);
      } else if (tx.type === 'income' || tx.type === 'stock_dividend') {
        income += Number(tx.amountHKD || 0);
      } else if (tx.type === 'expense') {
        expense += getPersonalExpenseHKD(tx);
      } else if (state.generalSettings.includeInvestInExpense && tx.type === 'stock' && tx.stockAction === 'buy') {
        expense += Number(tx.amountHKD || 0);
      }
    }
    expense = Math.max(0, financeMoney(expense - expenseRefunds));
    income = financeMoney(income);
    const net = financeMoney(income - expense);
    const savingsRate = income > 0 ? Math.round((net / income) * 100) : 0;
    buckets.push({ label, start, end, income, expense, net, savingsRate });
  }
  return buckets;
}

export interface TagSummaryItem {
  tag: string;
  expense: number;
  income: number;
  net: number;
  count: number;
  pendingReimburseHKD: number;
}

export function computeTagProjectSummary(state: LedgerState, period: SummaryPeriod = state.summaryPeriod): TagSummaryItem[] {
  const range = getPeriodRange(state, period);
  const map: Record<string, { grossExpense: number; cardRefunds: number; income: number; count: number; pendingReimburseHKD: number }> = {};

  for (const tx of state.transactions) {
    if (tx.excludeFromStats) continue;
    // Include reimbursable items in tag summary even if hidden from personal budget, but still enforce nonFinancial/CSV rules
    const includeCsv = state.generalSettings.includeCsvInSummary !== false;
    const isCsv = tx.importSource === 'CSV';
    if (!((!tx._nonFinancial && !tx.importSource) || (isCsv && includeCsv))) continue;
    if (!Array.isArray(tx.tags) || tx.tags.length === 0) continue;
    const d = String(tx.date || '').slice(0, 10);
    if (range.start && d < range.start) continue;
    if (range.end && d > range.end) continue;
    const amt = Number(tx.amountHKD || 0);
    const isRefund = isExpenseRefundTx(tx);

    for (const raw of tx.tags) {
      const tag = String(raw || '').trim();
      if (!tag) continue;
      if (!map[tag]) map[tag] = { grossExpense: 0, cardRefunds: 0, income: 0, count: 0, pendingReimburseHKD: 0 };
      map[tag].count += 1;
      if (tx.type === 'expense') {
        map[tag].grossExpense = financeMoney(map[tag].grossExpense + amt);
        const peer = Number(tx.splitPeerShareHKD || 0);
        if (peer > 0 && !tx.splitSettled) {
          map[tag].pendingReimburseHKD = financeMoney(map[tag].pendingReimburseHKD + peer);
        } else if (tx.reimbursable && !tx.reimbursed) {
          map[tag].pendingReimburseHKD = financeMoney(map[tag].pendingReimburseHKD + amt);
        }
      } else if (isRefund) {
        map[tag].cardRefunds = financeMoney(map[tag].cardRefunds + amt);
      } else if (tx.type === 'income' || tx.type === 'stock_dividend') {
        map[tag].income = financeMoney(map[tag].income + amt);
      }
    }
  }

  return Object.entries(map)
    .map(([tag, v]) => {
      const expense = Math.max(0, financeMoney(v.grossExpense - v.cardRefunds));
      return {
        tag,
        expense,
        income: v.income,
        net: financeMoney(v.income - expense),
        count: v.count,
        pendingReimburseHKD: v.pendingReimburseHKD,
      };
    })
    .sort((a, b) => b.expense + b.income - (a.expense + a.income));
}

export function buildInteractiveDonutSvg(
  items: CategorySlice[],
  total: number,
  hideBalance: boolean,
  lang?: AppLanguage,
  centerLabelOverride?: string
): string {
  const l = resolveLanguage(lang);
  if (!items.length || total <= 0) {
    return `<div class="empty-inline">${tr(l, '所選週期暫無支出紀錄', 'No data in the selected period')}</div>`;
  }
  const r = 52;
  const cx = 70;
  const cy = 70;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  const slices = items
    .slice(0, 8)
    .map((it) => {
      const dash = (it.amount / total) * circ;
      const dispCat = displayAssetBucket(displayCategory(it.category, l), l);
      const tip = `${dispCat}${l === 'en' ? ': ' : '：'}${hideBalance ? '••••••' : `$${it.amount.toLocaleString('en-HK', { minimumFractionDigits: 2 })}`} (${it.pct}%)`;
      const seg = `<circle class="svg-interactive" cx="${cx}" cy="${cy}" r="${r}" fill="transparent" stroke="${it.color}" stroke-width="18" stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" data-tooltip="${escapeHtml(tip)}" tabindex="0" role="img" aria-label="${escapeHtml(tip)}"><title>${escapeHtml(tip)}</title></circle>`;
      offset += dash;
      return seg;
    })
    .join('');

  const centerText = hideBalance ? '••••' : `$${total.toLocaleString('en-HK', { maximumFractionDigits: 0 })}`;
  const centerTitle = centerLabelOverride || tr(l, '總支出', 'Total');
  return `
    <div class="chart-donut-wrap">
      <svg viewBox="0 0 140 140" class="chart-donut-svg" role="img" aria-label="${tr(l, '支出分類圓餅圖', 'Breakdown Donut Chart')}">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="transparent" stroke="var(--border-subtle)" stroke-width="18" />
        ${slices}
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="var(--text-muted)" font-size="9" font-weight="600">${escapeHtml(centerTitle)}</text>
        <text x="${cx}" y="${cy + 12}" text-anchor="middle" fill="var(--text-primary)" font-size="13" font-weight="800" class="tabular-nums">${escapeHtml(centerText)}</text>
      </svg>
      <div class="chart-legend">
        ${items
          .slice(0, 6)
          .map(
            (it) => `
          <div class="chart-legend-row">
            <span class="chart-dot" style="background:${it.color}"></span>
            <span class="chart-legend-name">${escapeHtml(displayAssetBucket(displayCategory(it.category, l), l))}</span>
            <span class="chart-legend-val tabular-nums">${hideBalance ? '••••' : `$${it.amount.toLocaleString('en-HK', { maximumFractionDigits: 0 })}`} <small>(${it.pct}%)</small></span>
          </div>`
          )
          .join('')}
      </div>
    </div>
  `;
}

function formatAxisCompact(val: number, hideBalance: boolean): string {
  if (hideBalance) return '•••';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs / 1_000)}k`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  return `${sign}$${Math.round(abs)}`;
}

export function buildInteractiveTrendSvg(
  buckets: MonthlyTrendBucket[],
  hideBalance: boolean,
  lang?: AppLanguage
): string {
  const l = resolveLanguage(lang);
  const maxVal = Math.max(100, ...buckets.map((b) => Math.max(b.income, b.expense)));
  const w = 340;
  const h = 162;
  const padL = 44;
  const padR = 8;
  const padB = 24;
  const padT = 14;
  const chartW = w - padL - padR;
  const chartH = h - padB - padT;
  const groupW = chartW / Math.max(1, buckets.length);

  const yTicks = [1, 0.5, 0]
    .map((ratio) => {
      const y = padT + chartH * (1 - ratio);
      const v = maxVal * ratio;
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border-subtle)" stroke-dasharray="${ratio === 0 ? '' : '3 3'}" stroke-width="1" />
        <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-tertiary)" font-size="9" font-weight="600">${escapeHtml(formatAxisCompact(v, hideBalance))}</text>
      `;
    })
    .join('');

  const bars = buckets
    .map((b, i) => {
      const gx = padL + i * groupW + groupW * 0.16;
      const bw = Math.max(6, groupW * 0.29);
      const incRawH = (b.income / maxVal) * chartH;
      const expRawH = (b.expense / maxVal) * chartH;
      const incH = b.income > 0 ? Math.max(4, incRawH) : 1.5;
      const expH = b.expense > 0 ? Math.max(4, expRawH) : 1.5;
      const tip =
        l === 'en'
          ? `${b.label} | Income ${hideBalance ? '••••' : '$' + b.income.toFixed(0)} · Spend ${hideBalance ? '••••' : '$' + b.expense.toFixed(0)} · Savings ${b.savingsRate}%`
          : `${b.label}｜收入 ${hideBalance ? '••••' : '$' + b.income.toFixed(0)} · 支出 ${hideBalance ? '••••' : '$' + b.expense.toFixed(0)} · 儲蓄率 ${b.savingsRate}%`;
      return `
        <g class="svg-interactive" data-tooltip="${escapeHtml(tip)}" tabindex="0" role="img" aria-label="${escapeHtml(tip)}">
          <title>${escapeHtml(tip)}</title>
          <rect x="${gx.toFixed(1)}" y="${(padT + chartH - incH).toFixed(1)}" width="${bw.toFixed(1)}" height="${incH.toFixed(1)}" rx="3.5" fill="var(--accent-primary)" />
          <rect x="${(gx + bw + 3).toFixed(1)}" y="${(padT + chartH - expH).toFixed(1)}" width="${bw.toFixed(1)}" height="${expH.toFixed(1)}" rx="3.5" fill="var(--danger)" />
          <text x="${(gx + bw + 1.5).toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="var(--text-muted)" font-size="9.5" font-weight="600">${escapeHtml(b.label)}</text>
        </g>
      `;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" class="chart-wide-svg" role="img" aria-label="${tr(l, '近六個月收支趨勢柱狀圖', '6-Month Cashflow Bar Chart')}">${yTicks}${bars}</svg>`;
}

export function buildNetWorthCurveSvg(
  points: LedgerState['netWorthHistory'],
  hideBalance: boolean,
  lang?: AppLanguage
): string {
  const l = resolveLanguage(lang);
  if (points.length < 2) {
    return `<div class="empty-inline">${tr(l, '持續記帳 2 日或以上後，此處將自動繪製淨資產歷史走勢曲線', 'Record for 2+ days to unlock your historical net worth trend chart.')}</div>`;
  }
  const recent = points.slice(-30);
  const vals = recent.map((p) => p.netWorthHKD);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);
  const w = 340;
  const h = 152;
  const padL = 48;
  const padR = 12;
  const padT = 14;
  const padB = 24;
  const chartW = w - padL - padR;
  const chartH = h - padT - padB;

  const yTicks = [1, 0.5, 0]
    .map((ratio) => {
      const y = padT + chartH * (1 - ratio);
      const v = minV + span * ratio;
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border-subtle)" stroke-dasharray="${ratio === 0 ? '' : '3 3'}" stroke-width="1" />
        <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--text-tertiary)" font-size="9" font-weight="600">${escapeHtml(formatAxisCompact(v, hideBalance))}</text>
      `;
    })
    .join('');

  const coords = recent.map((p, idx) => {
    const x = padL + (idx / (recent.length - 1)) * chartW;
    const y = padT + (1 - (p.netWorthHKD - minV) / span) * chartH;
    return { x, y, p };
  });

  const pathD = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaD = `${pathD} L ${coords[coords.length - 1].x.toFixed(1)} ${(h - padB).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(h - padB).toFixed(1)} Z`;

  const xLabelIndices = Array.from(new Set([0, Math.floor((recent.length - 1) / 2), recent.length - 1]));
  const xLabels = xLabelIndices
    .map((idx) => {
      const c = coords[idx];
      const anchor = idx === 0 ? 'start' : idx === recent.length - 1 ? 'end' : 'middle';
      return `<text x="${c.x.toFixed(1)}" y="${h - 6}" text-anchor="${anchor}" fill="var(--text-muted)" font-size="9" font-weight="600">${escapeHtml(c.p.date.slice(5))}</text>`;
    })
    .join('');

  const dots = coords
    .map(({ x, y, p }) => {
      const tip =
        l === 'en'
          ? `${p.date} | Net Worth ${hideBalance ? '••••••' : `$${p.netWorthHKD.toLocaleString('en-HK', { minimumFractionDigits: 2 })}`}`
          : `${p.date}｜總淨值 ${hideBalance ? '••••••' : `$${p.netWorthHKD.toLocaleString('en-HK', { minimumFractionDigits: 2 })}`}`;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="var(--accent-primary)" class="svg-interactive" data-tooltip="${escapeHtml(tip)}"><title>${escapeHtml(tip)}</title></circle>`;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" class="chart-wide-svg" role="img" aria-label="${tr(l, '淨資產歷史走勢曲線', 'Historical Net Worth Chart')}">
      ${yTicks}
      <path d="${areaD}" fill="var(--accent-soft)" opacity="0.55" />
      <path d="${pathD}" fill="none" stroke="var(--accent-primary)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
      ${dots}
      ${xLabels}
    </svg>
  `;
}

export interface SafeToSpendSummary {
  daysRemaining: number;
  dailySafeHKD: number;
  basis: 'budget' | 'none';
  remainingBudgetHKD: number;
  noSpendDaysThisCycle: number;
  elapsedDaysThisCycle: number;
  cycleStart: string;
  cycleEnd: string;
}

/**
 * Computes Copilot-style "Safe-to-Spend Daily" allowance until next payday (monthStartDay)
 * plus the count of zero-expense "No-Spend Days" in the current billing cycle.
 */
export function computeSafeToSpend(state: LedgerState, refDate = new Date()): SafeToSpendSummary {
  const budget = computeBudgetSummary(state, refDate);
  const todayISO = getLocalDateStr(refDate);
  const endISO = budget.range.end || todayISO;
  const startISO = budget.range.start || todayISO;

  const toLocalNoon = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, 12);
  };
  const todayMs = toLocalNoon(todayISO).getTime();
  const endMs = toLocalNoon(endISO).getTime();
  const startMs = toLocalNoon(startISO).getTime();

  const daysRemaining = Math.max(1, Math.round((endMs - todayMs) / 86_400_000) + 1);
  const elapsedDaysThisCycle = Math.max(1, Math.round((Math.min(todayMs, endMs) - startMs) / 86_400_000) + 1);

  const spendDays = new Set<string>();
  for (const tx of state.transactions) {
    if (!isTxCountedInSummary(state, tx) || tx.type !== 'expense') continue;
    const d = String(tx.date || '').slice(0, 10);
    if (d >= startISO && d <= todayISO && getPersonalExpenseHKD(tx) > 0) {
      spendDays.add(d);
    }
  }
  const noSpendDaysThisCycle = Math.max(0, elapsedDaysThisCycle - spendDays.size);

  if (budget.totalBudget > 0) {
    const rem = financeMoney(budget.totalRemaining);
    return {
      daysRemaining,
      dailySafeHKD: rem > 0 ? financeMoney(rem / daysRemaining) : 0,
      basis: 'budget',
      remainingBudgetHKD: rem,
      noSpendDaysThisCycle,
      elapsedDaysThisCycle,
      cycleStart: startISO,
      cycleEnd: endISO,
    };
  }
  return {
    daysRemaining,
    dailySafeHKD: 0,
    basis: 'none',
    remainingBudgetHKD: 0,
    noSpendDaysThisCycle,
    elapsedDaysThisCycle,
    cycleStart: startISO,
    cycleEnd: endISO,
  };
}

export interface CalendarDayCell {
  dateISO: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isFuture: boolean;
  incomeHKD: number;
  expenseHKD: number;
  txCount: number;
  isNoSpendDay: boolean;
}

export function computeMonthlyCalendarCells(
  state: LedgerState,
  year: number,
  monthZero: number,
  todayISO = getLocalDateStr()
): {
  year: number;
  monthZero: number;
  monthLabel: string;
  noSpendDaysCount: number;
  cells: CalendarDayCell[];
} {
  const firstOfMonth = new Date(year, monthZero, 1);
  const daysInMonth = new Date(year, monthZero + 1, 0).getDate();
  const startWeekday = firstOfMonth.getDay(); // 0=Sun..6=Sat
  const monthPrefix = `${year}-${String(monthZero + 1).padStart(2, '0')}`;

  const dayMap = new Map<string, { inc: number; exp: number; refund: number; count: number }>();
  for (const tx of state.transactions) {
    const d = String(tx.date || '').slice(0, 10);
    if (!d.startsWith(monthPrefix)) continue;
    const cur = dayMap.get(d) || { inc: 0, exp: 0, refund: 0, count: 0 };
    cur.count += 1;
    if (isTxCountedInSummary(state, tx)) {
      const amt = Number(tx.amountHKD || 0);
      if (isExpenseRefundTx(tx)) cur.refund += amt;
      else if (tx.type === 'income' || tx.type === 'stock_dividend') cur.inc += amt;
      else if (tx.type === 'expense') cur.exp += getPersonalExpenseHKD(tx);
    }
    dayMap.set(d, cur);
  }

  const cells: CalendarDayCell[] = [];
  // Leading blanks
  for (let i = 0; i < startWeekday; i++) {
    cells.push({
      dateISO: '',
      day: 0,
      inMonth: false,
      isToday: false,
      isFuture: false,
      incomeHKD: 0,
      expenseHKD: 0,
      txCount: 0,
      isNoSpendDay: false,
    });
  }

  let noSpendDaysCount = 0;
  for (let day = 1; day <= daysInMonth; day++) {
    const dateISO = `${monthPrefix}-${String(day).padStart(2, '0')}`;
    const rec = dayMap.get(dateISO);
    const inc = financeMoney(rec?.inc || 0);
    const exp = Math.max(0, financeMoney((rec?.exp || 0) - (rec?.refund || 0)));
    const isFuture = dateISO > todayISO;
    const isNoSpendDay = !isFuture && exp === 0;
    if (isNoSpendDay) noSpendDaysCount += 1;
    cells.push({
      dateISO,
      day,
      inMonth: true,
      isToday: dateISO === todayISO,
      isFuture,
      incomeHKD: inc,
      expenseHKD: exp,
      txCount: rec?.count || 0,
      isNoSpendDay,
    });
  }

  return {
    year,
    monthZero,
    monthLabel: displayMonthLabel(year, monthZero, state.generalSettings?.language),
    noSpendDaysCount,
    cells,
  };
}

export interface RecurringBurnItem {
  id: string;
  title: string;
  frequency: string;
  kind: 'recurring' | 'installment';
  monthlyEquivalentHKD: number;
  annualEquivalentHKD: number;
  category: string;
}

export function computeRecurringBurnRate(state: LedgerState): {
  monthlyTotalHKD: number;
  annualTotalHKD: number;
  items: RecurringBurnItem[];
} {
  const lang = resolveLanguage(state.generalSettings?.language);
  const items: RecurringBurnItem[] = [];
  for (const r of state.recurringTransactions) {
    if (!r.enabled || r.paused || r.flowType !== 'expense') continue;
    const ccy = String(r.originalCurrency || 'HKD').trim().toUpperCase();
    const fx = ccy === 'HKD' ? 1 : getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides) || 1;
    const perOccHKD = financeMoney(Number(r.amountOriginal || r.amount || 0) * fx);
    const annual =
      r.frequency === '每日'
        ? financeMoney(perOccHKD * 365)
        : r.frequency === '每週'
        ? financeMoney(perOccHKD * 52)
        : r.frequency === '每年'
        ? perOccHKD
        : financeMoney(perOccHKD * 12);
    const monthly = r.frequency === '每月' ? perOccHKD : financeMoney(annual / 12);
    items.push({
      id: r.id,
      title: r.title,
      frequency: r.frequency,
      kind: 'recurring',
      monthlyEquivalentHKD: monthly,
      annualEquivalentHKD: annual,
      category: r.category || '其他',
    });
  }
  for (const p of state.installmentPlans) {
    if (!p.enabled || p.postedMonths >= p.totalMonths) continue;
    const remMonths = Math.max(0, p.totalMonths - p.postedMonths);
    const monthly = financeMoney(p.monthlyAmountHKD);
    const remainingTotal = Math.max(0, financeMoney(p.totalAmountHKD - financeMoney(monthly * p.postedMonths)));
    const annual = remMonths <= 12 ? remainingTotal : financeMoney(monthly * 12);
    items.push({
      id: p.id,
      title: lang === 'en' ? `${p.title} (${remMonths} mo left)` : `${p.title}（餘 ${remMonths} 期）`,
      frequency: '免息分期',
      kind: 'installment',
      monthlyEquivalentHKD: monthly,
      annualEquivalentHKD: annual,
      category: p.category || '分期',
    });
  }
  items.sort((a, b) => b.monthlyEquivalentHKD - a.monthlyEquivalentHKD);
  const monthlyTotalHKD = financeMoney(items.reduce((s, x) => s + x.monthlyEquivalentHKD, 0));
  const annualTotalHKD = financeMoney(items.reduce((s, x) => s + x.annualEquivalentHKD, 0));
  return { monthlyTotalHKD, annualTotalHKD, items };
}

export function computeAssetAllocation(
  nw: {
    liquidHKD: number;
    depositHKD: number;
    mpfHKD: number;
    stockHKD: number;
  },
  lang?: AppLanguage
): { totalGrossAssetsHKD: number; items: CategorySlice[] } {
  const l = resolveLanguage(lang);
  const raw: Array<[string, number, string]> = [
    [tr(l, '流動現金', 'Liquid Cash'), Math.max(0, financeMoney(nw.liquidHKD)), '#10b981'],
    [tr(l, '定期存款', 'Time Deposits'), Math.max(0, financeMoney(nw.depositHKD)), '#0284c7'],
    [tr(l, '港美歐股票', 'Equities'), Math.max(0, financeMoney(nw.stockHKD)), '#4f46e5'],
    [tr(l, 'MPF 強積金', 'MPF'), Math.max(0, financeMoney(nw.mpfHKD)), '#f59e0b'],
  ];
  const nonZero = raw.filter(([, amt]) => amt > 0);
  const totalGrossAssetsHKD = financeMoney(nonZero.reduce((s, [, amt]) => s + amt, 0));
  const items: CategorySlice[] = nonZero.map(([category, amount, color]) => ({
    category,
    amount,
    pct: totalGrossAssetsHKD > 0 ? Number(((amount / totalGrossAssetsHKD) * 100).toFixed(1)) : 0,
    color,
  }));
  return { totalGrossAssetsHKD, items };
}

