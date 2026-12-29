import type { LedgerState, SummaryPeriod, Transaction } from '../../types/ledger.ts';
import type { StorageHealthReport } from '../../core/storage.ts';
import { computeNetWorthSummary, isFeatureEnabled } from '../../core/ledger.ts';
import { computeCashflowForecast } from '../../core/forecast.ts';
import {
  computeBudgetSummary,
  computeMonthlyCalendarCells,
  computePeriodCashflowSummary,
  computeSafeToSpend,
  getPeriodRange,
} from '../../core/analytics.ts';
import { displayCardName, displayCategory, displaySubcategory, resolveLanguage, t, tr } from '../../core/i18n.ts';
import { getPersonalExpenseHKD } from '../../core/merchantMemory.ts';
import {
  escapeHtml,
  financeMoney,
  formatDateDisplay,
  formatLocalTimeHHMM,
  formatMoney,
  getHkPublicHolidayName,
} from '../../core/money.ts';
import { computeMonthlyWrapUp } from '../../core/insights.ts';
import { svgIcon } from '../icons.ts';

function isSubscriptionTx(tx: Transaction): boolean {
  if (tx.recurringId || tx.installmentId) return true;
  const hay = `${tx.title || ''} ${tx.category || ''} ${tx.subcategory || ''} ${(tx.tags || []).join(' ')}`.toLowerCase();
  return /訂閱|月費|年費|定期|分期|netflix|spotify|icloud|youtube|apple one|chatgpt|disney/.test(hay);
}

export type SmartTxFilter = 'all' | 'pendingClaims' | 'withReceipt' | 'large500';

export interface DashboardExtraFilters {
  dateFrom?: string;
  dateTo?: string;
  minAmount?: number | null;
  maxAmount?: number | null;
}

export function filterDashboardTransactions(
  state: LedgerState,
  searchQuery: string,
  periodSync = false,
  selectedDateISO = '',
  smartFilter: SmartTxFilter = 'all',
  extra?: DashboardExtraFilters
): Transaction[] {
  const q = searchQuery.trim().toLowerCase();
  const range = periodSync ? getPeriodRange(state, state.summaryPeriod) : null;
  const typeFilter = state.txTypeFilter || 'all';
  const dateFrom = extra?.dateFrom?.trim() || '';
  const dateTo = extra?.dateTo?.trim() || '';
  const minAmt = extra?.minAmount != null && Number.isFinite(extra.minAmount) ? extra.minAmount : null;
  const maxAmt = extra?.maxAmount != null && Number.isFinite(extra.maxAmount) ? extra.maxAmount : null;

  return state.transactions.filter((tx) => {
    const d = String(tx.date || '').slice(0, 10);
    if (selectedDateISO && d !== selectedDateISO) return false;
    if (range) {
      if (range.start && d < range.start) return false;
      if (range.end && d > range.end) return false;
    }
    if (dateFrom && d < dateFrom) return false;
    if (dateTo && d > dateTo) return false;
    if (minAmt != null && Number(tx.amountHKD || 0) < minAmt) return false;
    if (maxAmt != null && Number(tx.amountHKD || 0) > maxAmt) return false;
    if (smartFilter === 'pendingClaims') {
      const pendingReimb = Boolean(tx.reimbursable && !tx.reimbursed);
      const pendingAA = Number(tx.splitPeerShareHKD || 0) > 0 && !tx.splitSettled;
      if (!pendingReimb && !pendingAA) return false;
    } else if (smartFilter === 'withReceipt') {
      if (!tx.receiptAttachmentId) return false;
    } else if (smartFilter === 'large500') {
      if (tx.type !== 'expense' || Number(tx.amountHKD || 0) < 500) return false;
    }
    if (typeFilter === 'expense' && tx.type !== 'expense' && tx.type !== 'income') return false;
    if (typeFilter === 'subscription' && !isSubscriptionTx(tx)) return false;
    if (
      typeFilter === 'cashout' &&
      !['transfer', 'repay', 'cashout', 'rebate_redeem', 'statement_close'].includes(tx.type)
    ) {
      return false;
    }
    if (
      typeFilter === 'stock' &&
      !['stock', 'stock_dividend', 'stock_split', 'holding_adjustment'].includes(tx.type)
    ) {
      return false;
    }
    if (state.txTagFilter && !(tx.tags || []).includes(state.txTagFilter)) return false;
    if (state.txAccountFilter && tx.accountRef !== state.txAccountFilter && tx.cardId !== state.txAccountFilter.replace(/^card:/, '')) return false;
    if (state.txReconcileFilter === 'reconciled' && !tx.reconciled) return false;
    if (state.txReconcileFilter === 'unreconciled' && tx.reconciled) return false;
    if (q) {
      const hay = `${tx.title} ${tx.category} ${displayCategory(tx.category, 'en')} ${tx.subcategory || ''} ${displaySubcategory(tx.subcategory || '', 'en')} ${tx.accountName || ''} ${tx.note || ''} ${(tx.tags || []).join(' ')} ${tx.ticker || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Computes consistent cashflow totals for a filtered transaction slice:
 * credit-card refunds (income on card:*) offset expenses instead of inflating income.
 */
export function summarizeTransactionsSlice(
  txs: Transaction[],
  includeInvestInExpense = false
): { income: number; expense: number; net: number } {
  let inc = 0;
  let exp = 0;
  let cardRefunds = 0;
  for (const tx of txs) {
    if (tx.excludeFromStats) continue;
    const amt = Number(tx.amountHKD || 0);
    if (tx.type === 'income' && String(tx.accountRef || '').startsWith('card:')) {
      cardRefunds += amt;
    } else if (tx.type === 'income' || tx.type === 'stock_dividend') {
      inc += amt;
    } else if (tx.type === 'expense') {
      exp += getPersonalExpenseHKD(tx);
    } else if (includeInvestInExpense && tx.type === 'stock' && tx.stockAction === 'buy') {
      exp += amt;
    }
  }
  const netInc = financeMoney(inc);
  const netExp = Math.max(0, financeMoney(exp - cardRefunds));
  return { income: netInc, expense: netExp, net: financeMoney(netInc - netExp) };
}

/**
 * Renders ONLY the transaction feed (summary bar + grouped date lists + load-more/show-all buttons),
 * allowing partial DOM updates during Chinese IME search without resetting focus or composition!
 */
export function renderDashboardTxFeed(
  state: LedgerState,
  opts: {
    searchQuery: string;
    pageSize: number;
    periodSync: boolean;
    selectedDateISO?: string;
    smartFilter?: SmartTxFilter;
    extraFilters?: DashboardExtraFilters;
    batchMode?: boolean;
    selectedTxIds?: Set<string>;
  }
): { html: string; count: number } {
  const lang = resolveLanguage(state.generalSettings.language);
  const smartFilter = opts.smartFilter || 'all';
  const filtered = filterDashboardTransactions(
    state,
    opts.searchQuery,
    opts.periodSync,
    opts.selectedDateISO || '',
    smartFilter,
    opts.extraFilters
  );
  const typeFilter = state.txTypeFilter || 'all';
  const hasExtraFilter = Boolean(
    opts.extraFilters?.dateFrom ||
      opts.extraFilters?.dateTo ||
      opts.extraFilters?.minAmount != null ||
      opts.extraFilters?.maxAmount != null
  );
  const hasActiveFilter = Boolean(
    opts.searchQuery.trim() ||
      opts.periodSync ||
      opts.selectedDateISO ||
      smartFilter !== 'all' ||
      typeFilter !== 'all' ||
      state.txTagFilter ||
      state.txAccountFilter ||
      state.txReconcileFilter !== 'all' ||
      hasExtraFilter
  );
  const includeInvest = Boolean(state.generalSettings.includeInvestInExpense);
  const showTime = Boolean(state.generalSettings.showTxTime);
  const showTags = isFeatureEnabled(state, 'tags');
  const showReceipts = isFeatureEnabled(state, 'receiptPhotos');
  const showHolidays =
    isFeatureEnabled(state, 'calendarHoliday') && state.generalSettings.showHkHolidays !== false;
  const batchMode = Boolean(opts.batchMode);
  const selectedIds = opts.selectedTxIds || new Set<string>();

  const sliceStats = summarizeTransactionsSlice(filtered, includeInvest);
  const visibleTxs = filtered.slice(0, opts.pageSize);
  const remainingCount = Math.max(0, filtered.length - visibleTxs.length);

  const byDate = new Map<string, Transaction[]>();
  const undatedLabel = tr(lang, '未註明日期', 'Undated');
  for (const tx of visibleTxs) {
    const key = String(tx.date || '').slice(0, 10) || undatedLabel;
    const arr = byDate.get(key) || [];
    arr.push(tx);
    byDate.set(key, arr);
  }

  const batchBarHtml = batchMode
    ? `<div class="card stack-sm" style="padding:12px;border-color:var(--accent);background:var(--bg-surface-muted)">
        <div class="row-between" style="flex-wrap:wrap;gap:6px">
          <strong style="font-size:13px">${tr(lang, `批量整理模式（已選 ${selectedIds.size} 筆）`, `Batch Edit (${selectedIds.size} selected)`)}</strong>
          <div class="row-gap" style="gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-action="batch-select-visible">${tr(lang, `全選目前頁 (${visibleTxs.length})`, `Select Page (${visibleTxs.length})`)}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-action="toggle-batch-mode">${tr(lang, '完成', 'Done')}</button>
          </div>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;gap:6px">
          <select class="select" style="flex:1;min-width:130px;padding:6px 10px" data-batch-cat-select>
            <option value="">${tr(lang, '批次改分類（選填）', 'Set category (optional)')}</option>
            ${Object.keys(state.customCategories)
              .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(displayCategory(c, lang))}</option>`)
              .join('')}
          </select>
          <input class="input" style="flex:1;min-width:120px;padding:6px 10px" data-batch-tag-input placeholder="${tr(lang, '批次加 #標籤（選填）', 'Add #tag (optional)')}" />
          <button type="button" class="btn btn-sm btn-primary" data-action="batch-apply-meta">${tr(lang, '套用修改', 'Apply')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-action="batch-mark-reimbursed">${tr(lang, '標記已報銷', 'Mark Claimed')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-action="batch-mark-reconciled">${tr(lang, '標記已對帳', 'Mark Reconciled')}</button>
        </div>
      </div>`
    : '';

  const txGroupsHtml =
    visibleTxs.length === 0
      ? `<div class="card empty-inline stack-sm" style="align-items:center">
          <div>${tr(lang, '暫無符合條件的交易紀錄；點擊「+」開始記帳或調整上方篩選條件', 'No matching transactions. Tap "+" to add one or adjust filters above.')}</div>
          ${hasActiveFilter ? `<button type="button" class="btn btn-sm btn-primary" data-action="clear-all-tx-filters">${tr(lang, '一鍵重設全部篩選', 'Clear All Filters')}</button>` : ''}
        </div>`
      : [...byDate.entries()]
          .map(([dateStr, items]) => {
            const dayStats = summarizeTransactionsSlice(items, includeInvest);
            const holidayName = showHolidays ? getHkPublicHolidayName(dateStr, lang) : null;
            const rows = items
              .map((tx) => {
                const isExp = tx.type === 'expense';
                const isInc = tx.type === 'income' || tx.type === 'stock_dividend';
                const amtClass = isExp ? 'expense' : isInc ? 'income' : 'neutral';
                const signAmt = isExp ? -tx.amountHKD : isInc ? tx.amountHKD : tx.amountHKD;
                const amtText = formatMoney(signAmt, {
                  showSign: isExp || isInc,
                  hideBalance: false,
                  respectPrivacy: false,
                });
                const timeBadge = showTime
                  ? (() => {
                      const hhmm = formatLocalTimeHHMM(tx.createdAt);
                      return hhmm ? `<span class="badge mono">${escapeHtml(hhmm)}</span>` : '';
                    })()
                  : '';
                const origBadge =
                  tx.originalCurrency && tx.originalCurrency !== 'HKD' && tx.originalAmount
                    ? `<span class="badge">${escapeHtml(tx.originalCurrency)} ${Number(tx.originalAmount).toFixed(2)}</span>`
                    : '';
                const rebateBadge =
                  Number(tx.rebateEarned || 0) > 0
                    ? `<span class="badge warning">+${tx.rebateEarned}${tx.rebateUnit === '飛行里數' ? tr(lang, '里', ' mi') : tr(lang, '回贈', ' rebate')}</span>`
                    : '';
                const splitCatBadge =
                  Array.isArray(tx.splits) && tx.splits.length > 0
                    ? `<span class="badge accent">${tr(lang, `拆帳 ${tx.splits.length} 類`, `${tx.splits.length} splits`)}</span>`
                    : '';
                const receiptBadge =
                  showReceipts && tx.receiptAttachmentId
                    ? `<span class="badge" title="${tr(lang, '已附收據相片', 'Receipt attached')}">${svgIcon('camera', 'xs')}</span>`
                    : '';
                const splitBadge =
                  Number(tx.splitPeerShareHKD || 0) > 0
                    ? `<span class="badge ${tx.splitSettled ? 'positive' : 'info'}">${
                        tx.splitSettled
                          ? tr(lang, 'AA 已收齊', 'AA Settled')
                          : tr(lang, `AA 待收 $${Number(tx.splitPeerShareHKD).toFixed(0)}`, `AA Due $${Number(tx.splitPeerShareHKD).toFixed(0)}`)
                      }</span>`
                    : '';
                const reimbBadge =
                  tx.reimbursable && !(Number(tx.splitPeerShareHKD || 0) > 0)
                    ? `<span class="badge ${tx.reimbursed ? 'positive' : 'warning'}">${
                        tx.reimbursed ? tr(lang, '已報銷', 'Claimed') : tr(lang, '待報銷', 'Pending Claim')
                      }</span>`
                    : '';
                const reconciledBadge = tx.reconciled
                  ? `<span class="badge positive">${svgIcon('check', 'xs')}<span>${tr(lang, '已對帳', 'Matched')}</span></span>`
                  : '';
                const tagsHtml = showTags
                  ? (tx.tags || [])
                      .slice(0, 3)
                      .map((tg) => `<span class="badge">#${escapeHtml(tg)}</span>`)
                      .join('')
                  : '';
                const isPicked = batchMode && selectedIds.has(tx.id);
                const rowIconName =
                  tx.type === 'stock' || tx.type === 'stock_dividend' || tx.type === 'stock_split' || tx.type === 'holding_adjustment'
                    ? 'broker'
                    : tx.type === 'transfer'
                    ? 'refresh'
                    : tx.isCard ||
                      String(tx.accountRef || '').startsWith('card:') ||
                      tx.type === 'repay' ||
                      tx.type === 'cashout' ||
                      tx.type === 'rebate_redeem' ||
                      tx.type === 'statement_close'
                    ? 'card'
                    : 'bank';

                const catDisp = displayCategory(tx.category, lang);
                const subDisp = tx.subcategory ? displaySubcategory(tx.subcategory, lang) : '';
                const rowTitleDisp = tx.title ? tx.title : catDisp;

                return `
                  <div class="tx-row" ${batchMode ? `data-batch-toggle-tx="${escapeHtml(tx.id)}"` : `data-edit-tx="${escapeHtml(tx.id)}"`} role="button" tabindex="0" aria-label="${batchMode ? tr(lang, '選取交易', 'Select transaction') : tr(lang, '編輯交易', 'Edit transaction')} ${escapeHtml(rowTitleDisp)}" style="${isPicked ? 'background:var(--accent-soft)' : ''}">
                    ${
                      batchMode
                        ? `<input type="checkbox" style="width:18px;height:18px;flex-shrink:0;pointer-events:none" ${isPicked ? 'checked' : ''} aria-label="${tr(lang, '選取', 'Select')} ${escapeHtml(rowTitleDisp)}" />`
                        : `<span class="tx-type-icon ${amtClass}" aria-hidden="true">${svgIcon(rowIconName, 'sm')}</span>`
                    }
                    <div class="tx-main">
                      <div class="tx-title">${escapeHtml(rowTitleDisp)}</div>
                      <div class="tx-meta">
                        <span>${escapeHtml(catDisp)}${subDisp ? ` · ${escapeHtml(subDisp)}` : ''}</span>
                        ${tx.accountName ? `<span>· ${escapeHtml(displayCardName(tx.accountName, lang))}</span>` : ''}
                        ${reconciledBadge}${timeBadge}${origBadge}${rebateBadge}${splitCatBadge}${receiptBadge}${splitBadge}${reimbBadge}${tagsHtml}
                      </div>
                    </div>
                    <div class="tx-amt-col">
                      <div class="tx-amt tabular-nums ${amtClass}">${amtText}</div>
                    </div>
                  </div>
                `;
              })
              .join('');

            const hasDayTotals = dayStats.income > 0 || dayStats.expense > 0;
            return `
              <div>
                <div class="tx-day-header">
                  <span style="display:inline-flex;align-items:center;gap:6px">
                    <span>${escapeHtml(formatDateDisplay(dateStr, state.generalSettings.dateFormat))}</span>
                    ${holidayName ? `<span class="badge accent">${escapeHtml(holidayName)}</span>` : ''}
                  </span>
                  <span class="tabular-nums" style="display:flex;gap:8px">
                    ${dayStats.income > 0 ? `<span style="color:var(--positive)">+${formatMoney(dayStats.income, { respectPrivacy: false })}</span>` : ''}
                    ${dayStats.expense > 0 ? `<span style="color:var(--danger)">-${formatMoney(dayStats.expense, { respectPrivacy: false })}</span>` : ''}
                    ${!hasDayTotals ? `<span>${items.length} ${tr(lang, '筆', 'tx')}</span>` : ''}
                  </span>
                </div>
                <div class="tx-list">${rows}</div>
              </div>
            `;
          })
          .join('');

  const summaryHtml =
    hasActiveFilter && filtered.length > 0
      ? `<div class="chart-tooltip-bar row-between tabular-nums" style="margin-top:0;flex-wrap:wrap;gap:6px">
          <span><strong>${tr(lang, `篩選統計（${filtered.length} 筆 · 已扣卡退款）`, `Filtered (${filtered.length} tx · net of refunds)`)}</strong></span>
          <span>${tr(lang, '收', 'In')} <b style="color:var(--positive)">${formatMoney(sliceStats.income, { showSign: true, respectPrivacy: false })}</b> · ${tr(lang, '支', 'Out')} <b style="color:var(--danger)">${formatMoney(-sliceStats.expense, { showSign: true, respectPrivacy: false })}</b> · ${tr(lang, '淨額', 'Net')} <b>${formatMoney(sliceStats.net, { showSign: true, respectPrivacy: false })}</b></span>
        </div>`
      : '';

  const loadMoreHtml =
    remainingCount > 0
      ? `<div class="row-gap" style="gap:8px">
          <button type="button" class="btn btn-secondary" style="flex:1" data-action="load-more-tx">${tr(lang, `載入更多（尚餘 ${remainingCount} 筆）`, `Load More (${remainingCount} left)`)}</button>
          <button type="button" class="btn btn-secondary" data-action="show-all-tx">${tr(lang, `全部展開 (${filtered.length})`, `Show All (${filtered.length})`)}</button>
        </div>`
      : '';

  return {
    count: filtered.length,
    html: `${batchBarHtml}${summaryHtml}${txGroupsHtml}${loadMoreHtml}`,
  };
}

export function renderDashboardView(
  state: LedgerState,
  opts: {
    searchQuery: string;
    pageSize: number;
    periodSync: boolean;
    health: StorageHealthReport | null;
    txViewMode?: 'list' | 'calendar';
    calYear?: number;
    calMonthZero?: number;
    selectedDateISO?: string;
    smartFilter?: SmartTxFilter;
    extraFilters?: DashboardExtraFilters;
    showAdvFilters?: boolean;
    showSearchBar?: boolean;
    showTxTools?: boolean;
    batchMode?: boolean;
    selectedTxIds?: Set<string>;
    dismissedWrapUpKey?: string;
  }
): string {
  const lang = resolveLanguage(state.generalSettings.language);
  const nw = computeNetWorthSummary(state);
  const forecast = computeCashflowForecast(state, 30);
  const budget = computeBudgetSummary(state);
  const safeSpend = computeSafeToSpend(state);
  const periodSummary = computePeriodCashflowSummary(state, state.summaryPeriod);
  const wrapUp = computeMonthlyWrapUp(state);
  const stockUnrealizedPnL = financeMoney(nw.stockPricePnLHKD + nw.stockFxPnLHKD);
  const hide = state.hideBalance;

  const stocksEnabled = isFeatureEnabled(state, 'stocks');
  const budgetEnabled = isFeatureEnabled(state, 'budget');
  const subscriptionEnabled = isFeatureEnabled(state, 'subscription');
  const safeToSpendEnabled = isFeatureEnabled(state, 'safeToSpend');
  const calendarViewEnabled = isFeatureEnabled(state, 'calendarView');
  const mpfDepositEnabled = isFeatureEnabled(state, 'mpfAndDeposit');
  const showHolidays =
    isFeatureEnabled(state, 'calendarHoliday') && state.generalSettings.showHkHolidays !== false;

  const txViewMode = calendarViewEnabled && opts.txViewMode === 'calendar' ? 'calendar' : 'list';
  const now = new Date();
  const calYear = opts.calYear ?? now.getFullYear();
  const calMonthZero = opts.calMonthZero ?? now.getMonth();
  const selectedDateISO = txViewMode === 'calendar' ? opts.selectedDateISO || '' : '';
  const smartFilter: SmartTxFilter = opts.smartFilter || 'all';
  const extraFilters = opts.extraFilters || {};
  const hasExtraFilter = Boolean(
    extraFilters.dateFrom ||
      extraFilters.dateTo ||
      extraFilters.minAmount != null ||
      extraFilters.maxAmount != null
  );
  const searchOpen = Boolean(opts.showSearchBar || opts.searchQuery.trim());
  const hasHiddenFilter = Boolean(
    hasExtraFilter ||
      smartFilter !== 'all' ||
      state.txReconcileFilter !== 'all' ||
      Boolean(state.txTagFilter) ||
      Boolean(state.txAccountFilter)
  );
  const showAdvFilters = Boolean(opts.showAdvFilters);
  const showTxTools = Boolean(opts.showTxTools);
  const batchMode = Boolean(opts.batchMode);

  const feed = renderDashboardTxFeed(state, {
    searchQuery: opts.searchQuery,
    pageSize: opts.pageSize,
    periodSync: opts.periodSync,
    selectedDateISO,
    smartFilter,
    extraFilters,
    batchMode,
    selectedTxIds: opts.selectedTxIds,
  });

  // Critical-only inline banners on Dashboard (routine cashflow schedule & backup reminders live in the top-right Bell Notification Center)
  const alerts: string[] = [];
  if (opts.health?.lastSaveFailed) {
    alerts.push(`
      <div class="alert-banner danger" role="alert">
        <div>
          <strong class="inline-icon-label">${svgIcon('alert', 'sm')}<span>${tr(lang, '本機儲存寫入失敗警告', 'Local Storage Write Warning')}</span></strong>
          <div style="margin-top:2px">${tr(lang, '瀏覽器目前未能寫入 IndexedDB（可能處於私密瀏覽模式或空間已滿）。請立即匯出加密 Vault 備份以免關閉分頁後遺失資料。', 'Unable to write to IndexedDB (private browsing or full storage). Export an encrypted Vault backup now.')}</div>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-action="export-encrypted-vault">${tr(lang, '立即備份', 'Backup Now')}</button>
      </div>
    `);
  }
  if (forecast.shortfallEvents.length > 0) {
    const first = forecast.shortfallEvents[0];
    alerts.push(`
      <div class="alert-banner danger" role="alert">
        <div>
          <strong class="inline-icon-label">${svgIcon('alert', 'sm')}<span>${tr(lang, '未來 30 日現金流預警', '30-Day Cashflow Alert')}</span></strong>
          <div style="margin-top:2px">${tr(
            lang,
            `預計於 <b>${escapeHtml(first.date)}</b>（${escapeHtml(first.label)}）後流動資金降至 <b class="tabular-nums">${formatMoney(first.projectedLiquidHKD, { hideBalance: hide })}</b>，請提前調撥資金。`,
            `Liquid cash projected to drop to <b class="tabular-nums">${formatMoney(first.projectedLiquidHKD, { hideBalance: hide })}</b> after <b>${escapeHtml(first.date)}</b> (${escapeHtml(first.label)}).`
          )}</div>
        </div>
        <button type="button" class="btn btn-sm btn-danger-soft" data-goto-tab="analytics">${tr(lang, '查看預測', 'Forecast')}</button>
      </div>
    `);
  }

  const showWrapUp =
    wrapUp.txCount > 0 &&
    wrapUp.isCycleStartWindow &&
    opts.dismissedWrapUpKey !== wrapUp.cycleKey;
  if (showWrapUp) {
    alerts.push(`
      <section class="card stack-sm" aria-label="${tr(lang, '上月財務回顧', 'Last Cycle Wrap-Up')}" style="border-color:var(--brand-emerald)">
        <div class="row-between">
          <div class="row-gap" style="gap:6px">
            <span class="badge positive">${svgIcon('sparkles', 'xs')}</span>
            <h2 class="section-title">${tr(lang, `上月財務回顧（${escapeHtml(wrapUp.rangeStart.slice(5))} ～ ${escapeHtml(wrapUp.rangeEnd.slice(5))}）`, `Last Cycle Wrap-Up (${escapeHtml(wrapUp.rangeStart.slice(5))} – ${escapeHtml(wrapUp.rangeEnd.slice(5))})`)}</h2>
          </div>
          <button type="button" class="icon-btn" style="width:28px;height:28px" data-dismiss-wrapup="${escapeHtml(wrapUp.cycleKey)}" aria-label="${tr(lang, '收起上月回顧', 'Dismiss wrap-up')}">${svgIcon('close', 'xs')}</button>
        </div>
        <div class="grid-3" style="gap:8px">
          <div style="padding:8px 10px;border-radius:10px;background:var(--bg-surface-muted)">
            <div class="muted" style="font-size:11px">${tr(lang, '上月儲蓄率', 'Savings Rate')}</div>
            <strong class="tabular-nums" style="font-size:15px;color:${wrapUp.savingsRatePct >= 0 ? 'var(--positive)' : 'var(--danger)'}">${wrapUp.savingsRatePct}%</strong>
          </div>
          <div style="padding:8px 10px;border-radius:10px;background:var(--bg-surface-muted)">
            <div class="muted" style="font-size:11px">${tr(lang, '最大支出分類', 'Top Category')}</div>
            <strong style="font-size:13px">${escapeHtml(wrapUp.topCategory ? displayCategory(wrapUp.topCategory, lang) : '—')}</strong>
            ${wrapUp.topCategoryHKD > 0 ? `<div class="muted tabular-nums" style="font-size:11px">${formatMoney(wrapUp.topCategoryHKD, { hideBalance: hide })}</div>` : ''}
          </div>
          <div style="padding:8px 10px;border-radius:10px;background:var(--bg-surface-muted)">
            <div class="muted" style="font-size:11px">${tr(lang, '信用卡回贈收穫', 'Card Rewards')}</div>
            <strong class="tabular-nums" style="font-size:13px;color:var(--positive)">${wrapUp.rebateEarnedHKD > 0 ? formatMoney(wrapUp.rebateEarnedHKD, { hideBalance: false }) : wrapUp.milesEarned > 0 ? `${wrapUp.milesEarned} ${tr(lang, '里', 'mi')}` : '$0'}</strong>
            ${wrapUp.rebateEarnedHKD > 0 && wrapUp.milesEarned > 0 ? `<div class="muted tabular-nums" style="font-size:11px">+${wrapUp.milesEarned} ${tr(lang, '里', 'mi')}</div>` : ''}
          </div>
        </div>
      </section>
    `);
  }

  const periodBtns: Array<[SummaryPeriod, string]> = [
    ['month', t(lang, 'periodMonth')],
    ['lastMonth', t(lang, 'periodLastMonth')],
    ['quarter', t(lang, 'periodQuarter')],
    ['year', t(lang, 'periodYear')],
    ['all', t(lang, 'periodAll')],
  ];
  const typeTabs: Array<[NonNullable<LedgerState['txTypeFilter']>, string]> = [
    ['all', t(lang, 'filterAll')],
    ['expense', t(lang, 'filterExpense')],
    ...(subscriptionEnabled ? ([['subscription', t(lang, 'filterSubscription')]] as Array<[NonNullable<LedgerState['txTypeFilter']>, string]>) : []),
    ['cashout', t(lang, 'filterCashout')],
    ...(stocksEnabled ? ([['stock', t(lang, 'filterStock')]] as Array<[NonNullable<LedgerState['txTypeFilter']>, string]>) : []),
  ];
  const curTypeFilter = state.txTypeFilter || 'all';
  const depositMpfTotal = financeMoney(nw.depositHKD + nw.mpfHKD);

  let calendarHtml = '';
  if (txViewMode === 'calendar') {
    const cal = computeMonthlyCalendarCells(state, calYear, calMonthZero);
    const weekdays = lang === 'en' ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] : ['日', '一', '二', '三', '四', '五', '六'];
    calendarHtml = `
      <div class="card stack-sm" style="padding:12px">
        <div class="row-between" style="flex-wrap:wrap;gap:6px">
          <div class="row-gap" style="gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-cal-nav="-1" aria-label="${tr(lang, '上個月', 'Previous month')}">‹</button>
            <strong style="font-size:14px">${escapeHtml(cal.monthLabel)}</strong>
            <button type="button" class="btn btn-sm btn-secondary" data-cal-nav="1" aria-label="${tr(lang, '下個月', 'Next month')}">›</button>
          </div>
          <div class="row-gap" style="gap:6px">
            <span class="badge positive">${escapeHtml(t(lang, 'noSpendDay'))} ${cal.noSpendDaysCount}${tr(lang, ' 日', 'd')}</span>
            ${selectedDateISO ? `<button type="button" class="btn btn-sm btn-secondary" data-cal-select-date="">${tr(lang, '清除日期', 'Clear Date')}</button>` : ''}
          </div>
        </div>
        <div class="cal-weekdays">${weekdays.map((w) => `<span>${w}</span>`).join('')}</div>
        <div class="cal-grid">
          ${cal.cells
            .map((cell) => {
              if (!cell.inMonth) return `<div class="cal-cell blank"></div>`;
              const hol = showHolidays ? getHkPublicHolidayName(cell.dateISO, lang) : null;
              const cls = [
                'cal-cell',
                cell.isToday ? 'today' : '',
                selectedDateISO === cell.dateISO ? 'selected' : '',
                cell.isNoSpendDay ? 'no-spend' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return `
                <button type="button" class="${cls}" data-cal-select-date="${escapeHtml(cell.dateISO)}" title="${escapeHtml(cell.dateISO)}${hol ? ` ${hol}` : ''}">
                  <span class="cal-day-num">${cell.day}${hol ? '·' : ''}</span>
                  ${cell.expenseHKD > 0 ? `<span class="cal-amt-exp tabular-nums">-${Math.round(cell.expenseHKD)}</span>` : ''}
                  ${cell.incomeHKD > 0 ? `<span class="cal-amt-inc tabular-nums">+${Math.round(cell.incomeHKD)}</span>` : ''}
                  ${cell.isNoSpendDay && cell.incomeHKD === 0 ? `<span class="cal-nospend-dot">${escapeHtml(t(lang, 'noSpendDay'))}</span>` : ''}
                </button>`;
            })
            .join('')}
        </div>
      </div>`;
  }

  return `
    <div class="stack-md">
      <section class="hero-card" aria-label="${tr(lang, '資產淨值總覽', 'Net Worth Overview')}">
        <div class="hero-inner">
          <div class="row-between">
            <span class="hero-label">${escapeHtml(t(lang, 'netWorthLabel'))}</span>
            <span class="hero-rebate-pill tabular-nums">${escapeHtml(t(lang, 'availableRebate'))} ${formatMoney(nw.totalRebateHKD, { hideBalance: hide })}</span>
          </div>
          <div class="hero-amount tabular-nums">${formatMoney(nw.netWorthHKD, { hideBalance: hide })}</div>
          <div class="hero-metrics">
            <div>
              <div class="hero-metric-label">${escapeHtml(t(lang, 'liquidCash'))}</div>
              <div class="hero-metric-val tabular-nums">${formatMoney(nw.liquidHKD, { hideBalance: hide })}</div>
            </div>
            <div>
              <div class="hero-metric-label">${stocksEnabled ? escapeHtml(t(lang, 'stockValue')) : escapeHtml(t(lang, 'depositAndMpf'))}</div>
              <div class="hero-metric-val stock tabular-nums">${formatMoney(stocksEnabled ? nw.stockHKD : depositMpfTotal, { hideBalance: hide })}</div>
            </div>
            <div>
              <div class="hero-metric-label">${nw.loanDebtHKD > 0 ? escapeHtml(t(lang, 'cardAndLoanDebt')) : escapeHtml(t(lang, 'cardDebt'))}</div>
              <div class="hero-metric-val debt tabular-nums">${formatMoney(nw.totalDebtHKD > 0 ? -nw.totalDebtHKD : 0, { hideBalance: hide })}</div>
            </div>
          </div>
        </div>

        <div class="hero-period-strip" role="tablist" aria-label="${tr(lang, '收支統計期間', 'Summary period')}">
          ${periodBtns
            .map(
              ([id, label]) =>
                `<button type="button" class="hero-period-pill ${state.summaryPeriod === id ? 'active' : ''}" data-summary-period="${id}">${label}</button>`
            )
            .join('')}
        </div>

        <div class="hero-flow-grid">
          <div class="hero-flow-box">
            <div class="hero-flow-label">${escapeHtml(periodSummary.periodLabel)}${escapeHtml(t(lang, 'incomeSuffix'))}</div>
            <div class="hero-flow-val income tabular-nums">${formatMoney(periodSummary.income, { hideBalance: hide })}</div>
          </div>
          <div class="hero-flow-box">
            <div class="hero-flow-label">${escapeHtml(periodSummary.periodLabel)}${escapeHtml(t(lang, 'expenseSuffix'))}</div>
            <div class="hero-flow-val expense tabular-nums">${formatMoney(periodSummary.expense, { hideBalance: hide })}</div>
          </div>
        </div>

        ${
          mpfDepositEnabled && depositMpfTotal > 0
            ? `<div class="hero-pnl-strip">
                <span>${tr(lang, '定期存款', 'Deposits')} ${formatMoney(nw.depositHKD, { hideBalance: hide })} · ${tr(lang, 'MPF 強積金', 'MPF')} ${formatMoney(nw.mpfHKD, { hideBalance: hide })}</span>
                <strong class="tabular-nums" style="color:#38bdf8">${formatMoney(depositMpfTotal, { hideBalance: hide })}</strong>
              </div>`
            : ''
        }

        ${
          stocksEnabled && state.holdings.length > 0
            ? `<div class="hero-pnl-strip">
                <span>${tr(lang, '股票浮動盈虧', 'Unrealized Equity P&L')} (${state.generalSettings.stockCostMethod === 'average' ? tr(lang, '移動平均', 'Weighted Avg') : tr(lang, '攤薄成本', 'Diluted')})</span>
                <strong class="tabular-nums" style="color:${stockUnrealizedPnL >= 0 ? '#34d399' : '#fb7185'}">${formatMoney(stockUnrealizedPnL, { showSign: true, hideBalance: hide })}</strong>
              </div>`
            : ''
        }
      </section>

      ${alerts.join('')}

      ${
        budgetEnabled && budget.totalBudget > 0
          ? `
        <section class="card stack-sm" aria-label="${tr(lang, '本月預算摘要', 'Monthly Budget Summary')}">
          <div class="row-between">
            <h2 class="section-title">${escapeHtml(t(lang, 'monthlyBudgetTitle'))}</h2>
            <span class="badge ${budget.totalStatus === 'over' ? 'danger' : budget.totalStatus === 'warn' ? 'warning' : 'positive'} tabular-nums">
              ${budget.totalPct}% · ${tr(lang, '餘額', 'Left')} ${formatMoney(budget.totalRemaining, { hideBalance: hide })}
            </span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${budget.totalStatus === 'over' ? 'over' : budget.totalStatus === 'warn' ? 'warn' : ''}" style="width:${Math.min(100, budget.totalPct)}%"></div>
          </div>
          ${
            safeToSpendEnabled
              ? `<div class="safe-spend-strip tabular-nums">
                  <span>${escapeHtml(t(lang, 'daysToPayday'))} <strong>${safeSpend.daysRemaining}</strong>${tr(lang, ' 日', 'd')} · ${escapeHtml(t(lang, 'safeToSpendPrefix'))} <strong>${formatMoney(safeSpend.dailySafeHKD, { hideBalance: hide })}</strong></span>
                  <span class="badge positive">${escapeHtml(t(lang, 'noSpendDay'))} ${safeSpend.noSpendDaysThisCycle}${tr(lang, ' 日', 'd')}</span>
                </div>`
              : ''
          }
        </section>`
          : ''
      }

      ${
        state.quickTemplates.length > 0
          ? `
        <section class="stack-sm" aria-label="${tr(lang, '常用快速記帳範本', 'Quick Templates')}">
          <div class="row-between">
            <span class="muted inline-icon-label" style="font-weight:700">${svgIcon('bolt', 'xs')}<span>${escapeHtml(t(lang, 'quickTemplatesTitle'))}</span></span>
            <button type="button" class="btn btn-sm btn-secondary" data-action="open-add-tx">${escapeHtml(t(lang, 'customAddBtn'))}</button>
          </div>
          <div class="template-strip">
            ${state.quickTemplates
              .map(
                (tpl) =>
                  `<button type="button" class="template-chip" data-use-template="${escapeHtml(tpl.id)}">${escapeHtml(tpl.name)} · $${tpl.amountOriginal}</button>`
              )
              .join('')}
          </div>
        </section>`
          : ''
      }

      <section class="stack-sm" aria-label="${tr(lang, '交易流水帳', 'Transaction Ledger')}">
        <div class="row-between" style="gap:8px;flex-wrap:nowrap">
          <div class="row-gap" style="gap:7px;min-width:0;flex-wrap:nowrap">
            <h2 class="section-title" style="white-space:nowrap">${escapeHtml(t(lang, 'txListTitle'))}${lang === 'en' ? ` (<span data-tx-count>${feed.count}</span>)` : `（<span data-tx-count>${feed.count}</span>）`}</h2>
            <button type="button" class="btn btn-sm ${opts.periodSync ? 'btn-primary' : 'btn-secondary'}" style="padding:3px 9px;font-size:11px;border-radius:999px;white-space:nowrap" data-action="toggle-tx-period-sync" title="${tr(lang, '切換流水帳是否跟隨上方期間篩選', 'Toggle syncing transactions with summary period')}">
              ${opts.periodSync ? tr(lang, `僅看${escapeHtml(periodSummary.periodLabel)}`, `${escapeHtml(periodSummary.periodLabel)} Only`) : escapeHtml(t(lang, 'syncPeriodAll'))}
            </button>
          </div>
          <div class="row-gap" style="gap:6px;flex-shrink:0;flex-wrap:nowrap">
            ${
              calendarViewEnabled
                ? `<button type="button" class="tx-tool-btn ${txViewMode === 'calendar' ? 'active' : ''}" data-tx-view-mode="${txViewMode === 'calendar' ? 'list' : 'calendar'}" title="${txViewMode === 'calendar' ? tr(lang, '切換回清單視圖', 'Switch to List view') : tr(lang, '切換月曆視圖', 'Switch to Calendar view')}" aria-label="${txViewMode === 'calendar' ? tr(lang, '切換回清單視圖', 'Switch to List view') : tr(lang, '切換月曆視圖', 'Switch to Calendar view')}">${svgIcon(txViewMode === 'calendar' ? 'list' : 'calendar', 'sm')}</button>`
                : ''
            }
            <button type="button" class="tx-tool-btn ${showAdvFilters || hasHiddenFilter ? 'active' : ''}" data-action="toggle-adv-filters" aria-expanded="${showAdvFilters ? 'true' : 'false'}" title="${tr(lang, '篩選條件（對帳狀態、日期、金額、報銷）', 'Filters (status, date, amount, claims)')}" aria-label="${tr(lang, '展開或收起篩選面板', 'Toggle filters panel')}">${svgIcon('filter', 'sm')}${hasHiddenFilter ? '<span class="tx-tool-dot" aria-hidden="true"></span>' : ''}</button>
            ${
              state.transactions.length > 0
                ? `<button type="button" class="tx-tool-btn ${showTxTools || batchMode ? 'active' : ''}" data-action="toggle-tx-tools" aria-expanded="${showTxTools ? 'true' : 'false'}" title="${tr(lang, '批量整理與匯出 CSV', 'Batch edit & export CSV')}" aria-label="${tr(lang, '更多流水操作（批量整理與匯出 CSV）', 'More ledger tools')}">${svgIcon('moreHorizontal', 'sm')}</button>`
                : ''
            }
            <button type="button" class="tx-tool-btn ${searchOpen ? 'active' : ''}" data-action="toggle-tx-search" aria-expanded="${searchOpen ? 'true' : 'false'}" title="${tr(lang, '搜尋交易紀錄', 'Search transactions')}" aria-label="${tr(lang, '搜尋交易紀錄', 'Search transactions')}">${svgIcon('search', 'sm')}</button>
          </div>
        </div>

        <div class="seg-tabs seg-tabs-full" role="tablist" aria-label="${tr(lang, '交易類型篩選', 'Transaction type filter')}">
          ${typeTabs
            .map(
              ([id, label]) =>
                `<button type="button" class="seg-tab ${curTypeFilter === id ? 'active' : ''}" data-type-filter="${id}">${label}</button>`
            )
            .join('')}
        </div>

        ${
          searchOpen
            ? `<div class="row-gap" style="gap:6px;flex-wrap:nowrap">
                <input id="dash-search" class="input" type="search" placeholder="${escapeHtml(t(lang, 'searchPlaceholder'))}" value="${escapeHtml(opts.searchQuery)}" aria-label="${tr(lang, '搜尋交易紀錄', 'Search transactions')}" style="flex:1;min-width:0" />
                <button type="button" class="btn btn-sm btn-secondary" style="flex-shrink:0;padding:8px 11px" data-action="close-tx-search" aria-label="${tr(lang, '關閉搜尋列', 'Close search bar')}">${opts.searchQuery ? tr(lang, '清除', 'Clear') : tr(lang, '取消', 'Cancel')}</button>
              </div>`
            : ''
        }

        ${
          showTxTools && state.transactions.length > 0
            ? `<div class="card row-between" style="padding:8px 10px;background:var(--bg-surface-muted);flex-wrap:wrap;gap:6px">
                <span class="muted" style="font-size:11.5px;font-weight:700">${tr(lang, '流水工具', 'Ledger Tools')}</span>
                <div class="row-gap" style="gap:6px">
                  <button type="button" class="btn btn-sm ${batchMode ? 'btn-primary' : 'btn-secondary'}" data-action="toggle-batch-mode" title="${tr(lang, '批量改分類、補標籤、標記報銷或對帳', 'Batch update category, tags, claims, or reconciliation')}">${svgIcon('check', 'xs')}<span>${batchMode ? tr(lang, '退出批量', 'Exit Batch') : tr(lang, '批量整理', 'Batch Edit')}</span></button>
                  <button type="button" class="btn btn-sm btn-secondary" data-action="export-filtered-csv" title="${tr(lang, '以 UTF-8 BOM 格式匯出目前篩選流水，兼容香港 Excel / Numbers', 'Export filtered transactions as UTF-8 CSV')}">${svgIcon('download', 'xs')}<span>${escapeHtml(t(lang, 'exportCsvBtn'))}</span></button>
                </div>
              </div>`
            : ''
        }

        ${
          showAdvFilters
            ? `<div class="card stack-sm" style="padding:11px 12px;background:var(--bg-surface-muted)">
                <div class="seg-tabs seg-tabs-full" role="tablist" aria-label="${tr(lang, '對帳狀態篩選', 'Reconciliation filter')}">
                  ${(['all', 'unreconciled', 'reconciled'] as const)
                    .map(
                      (mode) =>
                        `<button type="button" class="seg-tab ${state.txReconcileFilter === mode ? 'active' : ''}" data-reconcile-filter="${mode}">${mode === 'all' ? t(lang, 'reconcileAll') : mode === 'unreconciled' ? t(lang, 'reconcilePending') : t(lang, 'reconcileDone')}</button>`
                    )
                    .join('')}
                </div>
                <div class="row-gap" style="flex-wrap:wrap;gap:6px" aria-label="${tr(lang, '快捷進階篩選', 'Quick smart filters')}">
                  <button type="button" class="btn btn-sm ${smartFilter === 'pendingClaims' ? 'btn-primary' : 'btn-secondary'}" style="padding:3px 10px;font-size:11.5px;border-radius:999px" data-smart-filter="pendingClaims">${tr(lang, '待報銷／未收 AA', 'Pending Claims / AA')}</button>
                  <button type="button" class="btn btn-sm ${smartFilter === 'withReceipt' ? 'btn-primary' : 'btn-secondary'}" style="padding:3px 10px;font-size:11.5px;border-radius:999px" data-smart-filter="withReceipt">${svgIcon('camera', 'xs')}<span>${tr(lang, '含收據相片', 'With Receipt')}</span></button>
                  <button type="button" class="btn btn-sm ${smartFilter === 'large500' ? 'btn-primary' : 'btn-secondary'}" style="padding:3px 10px;font-size:11.5px;border-radius:999px" data-smart-filter="large500">${tr(lang, '大額支出 (≥$500)', 'Large (≥$500)')}</button>
                </div>
                <div class="grid-2" style="gap:8px">
                  <label class="field">
                    <span class="field-label" style="font-size:11px">${tr(lang, '開始日期', 'From Date')}</span>
                    <input class="input" type="date" data-adv-filter="dateFrom" value="${escapeHtml(extraFilters.dateFrom || '')}" />
                  </label>
                  <label class="field">
                    <span class="field-label" style="font-size:11px">${tr(lang, '結束日期', 'To Date')}</span>
                    <input class="input" type="date" data-adv-filter="dateTo" value="${escapeHtml(extraFilters.dateTo || '')}" />
                  </label>
                  <label class="field">
                    <span class="field-label" style="font-size:11px">${tr(lang, '最低金額 (HKD)', 'Min Amount (HKD)')}</span>
                    <input class="input tabular-nums" type="text" inputmode="decimal" placeholder="0" data-adv-filter="minAmount" value="${extraFilters.minAmount != null ? String(extraFilters.minAmount) : ''}" />
                  </label>
                  <label class="field">
                    <span class="field-label" style="font-size:11px">${tr(lang, '最高金額 (HKD)', 'Max Amount (HKD)')}</span>
                    <input class="input tabular-nums" type="text" inputmode="decimal" placeholder="${tr(lang, '不限', 'Any')}" data-adv-filter="maxAmount" value="${extraFilters.maxAmount != null ? String(extraFilters.maxAmount) : ''}" />
                  </label>
                </div>
                ${
                  hasHiddenFilter || opts.searchQuery
                    ? `<div style="display:flex;justify-content:flex-end">
                        <button type="button" class="btn btn-sm btn-secondary" data-action="clear-all-tx-filters">${tr(lang, '重設全部篩選', 'Reset All Filters')}</button>
                      </div>`
                    : ''
                }
              </div>`
            : ''
        }

        ${
          !showAdvFilters && hasHiddenFilter
            ? `<div class="row-gap" style="flex-wrap:wrap;gap:6px">
                ${state.txReconcileFilter !== 'all' ? `<span class="badge accent">${state.txReconcileFilter === 'unreconciled' ? t(lang, 'reconcilePending') : t(lang, 'reconcileDone')}</span>` : ''}
                ${smartFilter !== 'all' ? `<span class="badge accent">${smartFilter === 'pendingClaims' ? tr(lang, '待報銷／未收 AA', 'Pending Claims / AA') : smartFilter === 'withReceipt' ? tr(lang, '含收據相片', 'With Receipt') : tr(lang, '大額支出 (≥$500)', 'Large (≥$500)')}</span>` : ''}
                ${hasExtraFilter ? `<span class="badge accent">${tr(lang, '日期／金額篩選中', 'Date / Amount Filter')}</span>` : ''}
                ${state.txTagFilter ? `<button type="button" class="btn btn-sm btn-secondary" style="padding:2px 9px;font-size:11px;border-radius:999px" data-clear-tag><span>#${escapeHtml(state.txTagFilter)}</span>${svgIcon('close', 'xs')}</button>` : ''}
                ${
                  state.txAccountFilter
                    ? `<button type="button" class="btn btn-sm btn-secondary" style="padding:2px 9px;font-size:11px;border-radius:999px" data-clear-account-filter><span>${escapeHtml(
                        state.txAccountFilter.startsWith('card:')
                          ? displayCardName(state.creditCards.find((c) => c.id === state.txAccountFilter.slice(5))?.name || tr(lang, '信用卡', 'Card'), lang)
                          : state.accounts.find((a) => a.id === state.txAccountFilter.slice(4))?.name || tr(lang, '戶口', 'Account')
                      )}</span>${svgIcon('close', 'xs')}</button>`
                    : ''
                }
                <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 9px;font-size:11px;border-radius:999px" data-action="clear-all-tx-filters">${tr(lang, '重設全部', 'Reset')}</button>
              </div>`
            : ''
        }

        ${calendarHtml}

        <div data-tx-feed-container class="stack-sm">${feed.html}</div>
      </section>
    </div>
  `;
}
