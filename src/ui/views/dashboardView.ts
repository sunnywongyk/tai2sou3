import type { LedgerState, Transaction } from '../../types/ledger.ts';
import type { StorageHealthReport } from '../../core/storage.ts';
import { computeNetWorthSummary } from '../../core/ledger.ts';
import { computeCashflowForecast } from '../../core/forecast.ts';
import { computeBudgetSummary, computeMonthlyCashflowTrend } from '../../core/analytics.ts';
import { escapeHtml, financeMoney, formatDateDisplay, formatMoney } from '../../core/money.ts';

export function filterDashboardTransactions(state: LedgerState, searchQuery: string): Transaction[] {
  const q = searchQuery.trim().toLowerCase();
  return state.transactions.filter((tx) => {
    if (state.txTagFilter && !(tx.tags || []).includes(state.txTagFilter)) return false;
    if (state.txAccountFilter && tx.accountRef !== state.txAccountFilter && tx.cardId !== state.txAccountFilter.replace(/^card:/, '')) return false;
    if (state.txReconcileFilter === 'reconciled' && !tx.reconciled) return false;
    if (state.txReconcileFilter === 'unreconciled' && tx.reconciled) return false;
    if (q) {
      const hay = `${tx.title} ${tx.category} ${tx.subcategory || ''} ${tx.accountName || ''} ${tx.note || ''} ${(tx.tags || []).join(' ')} ${tx.ticker || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function renderDashboardView(
  state: LedgerState,
  opts: { searchQuery: string; pageSize: number; health: StorageHealthReport | null }
): string {
  const nw = computeNetWorthSummary(state);
  const forecast = computeCashflowForecast(state, 30);
  const budget = computeBudgetSummary(state);
  const thisMonthTrend = computeMonthlyCashflowTrend(state, 1)[0];
  const monthInc = thisMonthTrend?.income ?? 0;
  const monthExp = thisMonthTrend?.expense ?? 0;
  const stockUnrealizedPnL = financeMoney(nw.stockPricePnLHKD + nw.stockFxPnLHKD);
  const hide = state.hideBalance;

  // Filter transactions (asset-only privacy: transactions ALWAYS stay visible!)
  const filtered = filterDashboardTransactions(state, opts.searchQuery);
  const hasActiveFilter = Boolean(
    opts.searchQuery.trim() || state.txTagFilter || state.txAccountFilter || state.txReconcileFilter !== 'all'
  );
  let filteredInc = 0;
  let filteredExp = 0;
  for (const tx of filtered) {
    if (tx.type === 'expense') filteredExp += tx.amountHKD;
    else if (tx.type === 'income' || tx.type === 'stock_dividend') filteredInc += tx.amountHKD;
  }
  const filteredNet = financeMoney(filteredInc - filteredExp);

  const visibleTxs = filtered.slice(0, opts.pageSize);
  const remainingCount = Math.max(0, filtered.length - visibleTxs.length);

  // Group visible transactions by date
  const byDate = new Map<string, Transaction[]>();
  for (const tx of visibleTxs) {
    const key = String(tx.date || '').slice(0, 10) || '未註明日期';
    const arr = byDate.get(key) || [];
    arr.push(tx);
    byDate.set(key, arr);
  }

  const txGroupsHtml =
    visibleTxs.length === 0
      ? `<div class="card empty-inline">暫無符合條件的交易紀錄；點擊「+」開始記帳</div>`
      : [...byDate.entries()]
          .map(([dateStr, items]) => {
            let dayExp = 0;
            let dayInc = 0;
            for (const it of items) {
              if (it.type === 'expense') dayExp += it.amountHKD;
              else if (it.type === 'income' || it.type === 'stock_dividend') dayInc += it.amountHKD;
            }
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
                const origBadge =
                  tx.originalCurrency && tx.originalCurrency !== 'HKD' && tx.originalAmount
                    ? `<span class="badge">${escapeHtml(tx.originalCurrency)} ${Number(tx.originalAmount).toFixed(2)}</span>`
                    : '';
                const rebateBadge =
                  Number(tx.rebateEarned || 0) > 0
                    ? `<span class="badge warning">+${tx.rebateEarned}${tx.rebateUnit === '飛行里數' ? '里' : '回贈'}</span>`
                    : '';
                const reimbBadge = tx.reimbursable
                  ? `<span class="badge ${tx.reimbursed ? 'positive' : 'warning'}">${tx.reimbursed ? '已報銷' : '待報銷'}</span>`
                  : '';
                const tagsHtml = (tx.tags || [])
                  .slice(0, 3)
                  .map((tg) => `<span class="badge">#${escapeHtml(tg)}</span>`)
                  .join('');

                return `
                  <div class="tx-row" data-edit-tx="${escapeHtml(tx.id)}" role="button" tabindex="0" aria-label="編輯交易 ${escapeHtml(tx.title)}">
                    <button type="button" class="tx-reconcile-btn ${tx.reconciled ? 'checked' : ''}" data-toggle-reconcile="${escapeHtml(tx.id)}" title="${tx.reconciled ? '已對帳核對' : '點擊標記為已核對'}" aria-label="切換對帳狀態 ${escapeHtml(tx.title)}">✓</button>
                    <div class="tx-main">
                      <div class="tx-title">${escapeHtml(tx.title || tx.category)}</div>
                      <div class="tx-meta">
                        <span>${escapeHtml(tx.category)}${tx.subcategory ? ` · ${escapeHtml(tx.subcategory)}` : ''}</span>
                        ${tx.accountName ? `<span>· ${escapeHtml(tx.accountName)}</span>` : ''}
                        ${origBadge}${rebateBadge}${reimbBadge}${tagsHtml}
                      </div>
                    </div>
                    <div class="tx-amt-col">
                      <div class="tx-amt tabular-nums ${amtClass}">${amtText}</div>
                    </div>
                  </div>
                `;
              })
              .join('');

            return `
              <div>
                <div class="tx-day-header">
                  <span>${escapeHtml(formatDateDisplay(dateStr, state.generalSettings.dateFormat))}</span>
                  <span class="tabular-nums" style="display:flex;gap:8px">
                    ${dayInc > 0 ? `<span style="color:var(--positive)">+${formatMoney(financeMoney(dayInc), { respectPrivacy: false })}</span>` : ''}
                    ${dayExp > 0 ? `<span style="color:var(--danger)">-${formatMoney(financeMoney(dayExp), { respectPrivacy: false })}</span>` : ''}
                  </span>
                </div>
                <div class="tx-list">${rows}</div>
              </div>
            `;
          })
          .join('');

  // Alerts: Backup health + 30-day Cashflow shortfall
  const alerts: string[] = [];
  if (forecast.shortfallEvents.length > 0) {
    const first = forecast.shortfallEvents[0];
    alerts.push(`
      <div class="alert-banner danger" role="alert">
        <div>
          <strong>⚠ 未來 30 日現金流預警</strong>
          <div style="margin-top:2px">預計於 <b>${escapeHtml(first.date)}</b>（${escapeHtml(first.label)}）後流動資金降至 <b class="tabular-nums">${formatMoney(first.projectedLiquidHKD, { hideBalance: hide })}</b>，請提前調撥資金。</div>
        </div>
        <button type="button" class="btn btn-sm btn-danger-soft" data-goto-tab="analytics">查看預測</button>
      </div>
    `);
  } else if (forecast.events.length > 0) {
    const nextEv = forecast.events[0];
    alerts.push(`
      <div class="alert-banner info">
        <div>
          <strong>📅 未來 30 日現金流平穩</strong>
          <div style="margin-top:2px">下一筆排程：${escapeHtml(nextEv.date)} ${escapeHtml(nextEv.label)}（${formatMoney(nextEv.deltaHKD, { showSign: true, hideBalance: hide })}）；預計月底流動資金 ${formatMoney(forecast.endingLiquidHKD, { hideBalance: hide })}。</div>
        </div>
      </div>
    `);
  }

  if (opts.health?.backupReminderDue) {
    const daysTxt = opts.health.daysSinceBackup == null ? '尚未匯出加密備份' : `距離上次備份已 ${opts.health.daysSinceBackup} 日`;
    alerts.push(`
      <div class="alert-banner warning">
        <div>
          <strong>🛡 資料備份提醒</strong>
          <div style="margin-top:2px">${daysTxt}，建議匯出 AES-256 加密 Vault 存至 iCloud Drive 或 Google Drive。</div>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" data-goto-tab="settings">前往備份</button>
      </div>
    `);
  }

  return `
    <div class="stack-md">
      <section class="hero-card" aria-label="資產淨值總覽">
        <div class="hero-inner">
          <div class="row-between">
            <span class="hero-label">總資產淨值 (HKD)</span>
            <div class="row-gap" style="gap:6px">
              <span class="hero-rebate-pill tabular-nums">可用回贈 ${formatMoney(nw.totalRebateHKD, { hideBalance: hide })}</span>
              <button type="button" class="btn btn-sm" style="background:rgba(51,65,85,0.7);color:#e2e8f0;padding:3px 9px;font-size:10.5px;border-radius:999px" data-action="toggle-privacy" aria-label="${hide ? '顯示資產金額' : '隱藏資產金額'}">
                ${hide ? '顯示資產' : '隱藏資產'}
              </button>
            </div>
          </div>
          <div class="hero-amount tabular-nums">${formatMoney(nw.netWorthHKD, { hideBalance: hide })}</div>
          <div class="hero-metrics">
            <div>
              <div class="hero-metric-label">流動現金</div>
              <div class="hero-metric-val tabular-nums">${formatMoney(nw.liquidHKD, { hideBalance: hide })}</div>
            </div>
            <div>
              <div class="hero-metric-label">港美股市值</div>
              <div class="hero-metric-val stock tabular-nums">${formatMoney(nw.stockHKD, { hideBalance: hide })}</div>
            </div>
            <div>
              <div class="hero-metric-label">${nw.loanDebtHKD > 0 ? '卡數及貸款' : '信用卡欠款'}</div>
              <div class="hero-metric-val debt tabular-nums">${nw.totalDebtHKD > 0 ? '-' : ''}${formatMoney(nw.totalDebtHKD, { hideBalance: hide })}</div>
            </div>
          </div>
        </div>

        <div class="hero-flow-grid">
          <div class="hero-flow-box">
            <div class="hero-flow-label">本月收入</div>
            <div class="hero-flow-val income tabular-nums">${formatMoney(monthInc, { hideBalance: hide })}</div>
          </div>
          <div class="hero-flow-box">
            <div class="hero-flow-label">本月支出</div>
            <div class="hero-flow-val expense tabular-nums">${formatMoney(monthExp, { hideBalance: hide })}</div>
          </div>
        </div>

        ${
          state.holdings.length > 0
            ? `<div class="hero-pnl-strip">
                <span>股票浮動盈虧（含匯率損益）</span>
                <strong class="tabular-nums" style="color:${stockUnrealizedPnL >= 0 ? '#34d399' : '#fb7185'}">${formatMoney(stockUnrealizedPnL, { showSign: true, hideBalance: hide })}</strong>
              </div>`
            : ''
        }
      </section>

      ${alerts.join('')}

      ${
        budget.totalBudget > 0
          ? `
        <section class="card stack-sm" aria-label="本月預算摘要">
          <div class="row-between">
            <h2 class="section-title">本月消費預算</h2>
            <span class="badge ${budget.totalStatus === 'over' ? 'danger' : budget.totalStatus === 'warn' ? 'warning' : 'positive'} tabular-nums">
              ${budget.totalPct}% · 餘額 ${formatMoney(budget.totalRemaining, { hideBalance: hide })}
            </span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${budget.totalStatus === 'over' ? 'over' : budget.totalStatus === 'warn' ? 'warn' : ''}" style="width:${Math.min(100, budget.totalPct)}%"></div>
          </div>
        </section>`
          : ''
      }

      ${
        state.quickTemplates.length > 0
          ? `
        <section class="stack-sm" aria-label="常用快速記帳範本">
          <div class="row-between">
            <span class="muted" style="font-weight:700">⚡ 常用範本（一鍵記帳）</span>
            <button type="button" class="btn btn-sm btn-secondary" data-action="open-add-tx">自訂記帳</button>
          </div>
          <div class="template-strip">
            ${state.quickTemplates
              .map(
                (t) =>
                  `<button type="button" class="template-chip" data-use-template="${escapeHtml(t.id)}">${escapeHtml(t.name)} · $${t.amountOriginal}</button>`
              )
              .join('')}
          </div>
        </section>`
          : ''
      }

      <section class="stack-sm" aria-label="交易流水帳">
        <div class="row-between">
          <h2 class="section-title">交易流水（共 ${filtered.length} 筆）</h2>
          <div class="row-gap">
            ${filtered.length > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-action="export-filtered-csv" title="以 UTF-8 BOM 格式匯出目前篩選流水，兼容香港 Excel / Numbers">📥 匯出 CSV</button>` : ''}
            <div class="seg-tabs" role="tablist" aria-label="對帳狀態篩選">
              ${(['all', 'unreconciled', 'reconciled'] as const)
                .map(
                  (mode) =>
                    `<button type="button" class="seg-tab ${state.txReconcileFilter === mode ? 'active' : ''}" data-reconcile-filter="${mode}">${mode === 'all' ? '全部' : mode === 'unreconciled' ? '未對帳' : '已核對'}</button>`
                )
                .join('')}
            </div>
          </div>
        </div>

        <div class="row-gap">
          <input id="dash-search" class="input" type="search" placeholder="搜尋商戶、分類、標籤、代號或備註..." value="${escapeHtml(opts.searchQuery)}" aria-label="搜尋交易紀錄" style="flex:1;min-width:200px" />
          ${state.txTagFilter ? `<button type="button" class="btn btn-sm btn-secondary" data-clear-tag>標籤：#${escapeHtml(state.txTagFilter)} ✕</button>` : ''}
          ${
            state.txAccountFilter
              ? `<button type="button" class="btn btn-sm btn-secondary" data-clear-account-filter>篩選來源：${escapeHtml(
                  state.txAccountFilter.startsWith('card:')
                    ? state.creditCards.find((c) => c.id === state.txAccountFilter.slice(5))?.name || '信用卡'
                    : state.accounts.find((a) => a.id === state.txAccountFilter.slice(4))?.name || '戶口'
                )} ✕</button>`
              : ''
          }
        </div>

        ${
          hasActiveFilter && filtered.length > 0
            ? `<div class="chart-tooltip-bar row-between tabular-nums" style="margin-top:0;flex-wrap:wrap;gap:6px">
                <span><strong>篩選統計（${filtered.length} 筆）</strong></span>
                <span>收 <b style="color:var(--positive)">${formatMoney(financeMoney(filteredInc), { showSign: true, respectPrivacy: false })}</b> · 支 <b style="color:var(--danger)">${formatMoney(-financeMoney(filteredExp), { showSign: true, respectPrivacy: false })}</b> · 淨額 <b>${formatMoney(filteredNet, { showSign: true, respectPrivacy: false })}</b></span>
              </div>`
            : ''
        }

        ${txGroupsHtml}

        ${
          remainingCount > 0
            ? `<button type="button" class="btn btn-secondary btn-block" data-action="load-more-tx">載入更多（尚餘 ${remainingCount} 筆）</button>`
            : ''
        }
      </section>
    </div>
  `;
}
