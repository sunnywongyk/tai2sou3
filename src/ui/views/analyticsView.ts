import type { AnalyticsSubTab, LedgerState, SummaryPeriod } from '../../types/ledger.ts';
import {
  buildInteractiveDonutSvg,
  buildInteractiveTrendSvg,
  buildNetWorthCurveSvg,
  computeAssetAllocation,
  computeBudgetSummary,
  computeCategoryBreakdown,
  computeMonthlyCashflowTrend,
  computePeriodCashflowSummary,
  computeRecurringBurnRate,
  computeTagProjectSummary,
} from '../../core/analytics.ts';
import { computeCashflowForecast } from '../../core/forecast.ts';
import { computeAnnualTaxAndClaimsSummary, type TaxYearBasis } from '../../core/insights.ts';
import { computeNetWorthSummary, isFeatureEnabled } from '../../core/ledger.ts';
import { escapeHtml, formatMoney, getLocalDateStr } from '../../core/money.ts';
import { displayCategory, displayFrequency, resolveLanguage, t, tr } from '../../core/i18n.ts';
import { svgIcon } from '../icons.ts';

export function renderAnalyticsView(
  state: LedgerState,
  forecastDays: 30 | 90 = 30,
  taxYear = new Date().getFullYear(),
  taxBasis: TaxYearBasis = 'hk_tax'
): string {
  const lang = resolveLanguage(state.generalSettings.language);
  const hide = state.hideBalance;
  const budgetEnabled = isFeatureEnabled(state, 'budget');
  const tagsEnabled = isFeatureEnabled(state, 'tags');
  const burnRateEnabled = isFeatureEnabled(state, 'recurringBurnRate');
  const mpfDepositEnabled = isFeatureEnabled(state, 'mpfAndDeposit');
  const pdfReportEnabled = isFeatureEnabled(state, 'pdfReport');
  let tab: AnalyticsSubTab = state.analyticsSubTab;
  if (tab === 'budget' && !budgetEnabled) tab = 'breakdown';
  if (tab === 'tags' && !tagsEnabled) tab = 'breakdown';
  const period = state.summaryPeriod;

  const nw = computeNetWorthSummary(state);
  const periodCashflow = computePeriodCashflowSummary(state, period);
  const budget = computeBudgetSummary(state);
  const breakdown = computeCategoryBreakdown(state, period);
  const trend = computeMonthlyCashflowTrend(state, 6);
  const tags = computeTagProjectSummary(state, period);
  const forecast = computeCashflowForecast(state, forecastDays);
  const burnRate = computeRecurringBurnRate(state);
  const assetAlloc = computeAssetAllocation(nw, lang);
  const taxSummary = computeAnnualTaxAndClaimsSummary(state, taxYear, taxBasis);

  let bodyHtml = '';
  if (tab === 'budget') {
    const sfHtml =
      state.budgets.sinkingFunds.length === 0
        ? ''
        : `
        <div class="stack-sm" style="padding-top:10px;border-top:1px solid var(--border-subtle)">
          <strong style="font-size:13px">${tr(lang, '年度儲備基金（Sinking Funds）', 'Annual Sinking Funds')}</strong>
          ${state.budgets.sinkingFunds
            .map((sf) => {
              const pct = sf.targetHKD > 0 ? Math.min(100, Math.round((sf.savedHKD / sf.targetHKD) * 100)) : 0;
              const remaining = Math.max(0, sf.targetHKD - sf.savedHKD);
              return `
                <div class="stack-sm" style="gap:5px;padding:6px 0">
                  <div class="row-between" style="font-size:12px;gap:8px">
                    <span><strong>${escapeHtml(sf.name)}</strong> <span class="muted">(${escapeHtml(sf.targetDate)})</span></span>
                    <div class="row-gap" style="gap:6px">
                      <span class="tabular-nums">${formatMoney(sf.savedHKD, { hideBalance: hide })} / ${formatMoney(sf.targetHKD, { hideBalance: hide })} (${pct}%)</span>
                      ${
                        remaining > 0
                          ? `<button type="button" class="btn btn-sm btn-secondary" data-topup-sf="${escapeHtml(sf.id)}" title="${tr(lang, '將本月建議儲備額加入已儲備進度', 'Add suggested monthly savings to this fund')}">${tr(lang, '+ 存入本月', '+ Top Up')}</button>`
                          : `<span class="badge positive">${tr(lang, '已達標', 'Funded')}</span>`
                      }
                    </div>
                  </div>
                  <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                </div>`;
            })
            .join('')}
        </div>`;

    const burnRateHtml = burnRateEnabled
      ? `
      <div class="card stack-sm">
        <div class="row-between" style="flex-wrap:wrap;gap:6px">
          <h2 class="section-title">${tr(lang, '固定訂閱與定期開支透視（Burn Rate）', 'Recurring & Subscription Burn Rate')}</h2>
          <span class="badge warning tabular-nums">${tr(lang, `年化 ${formatMoney(burnRate.annualTotalHKD, { hideBalance: hide })} / 年`, `${formatMoney(burnRate.annualTotalHKD, { hideBalance: hide })} / yr`)}</span>
        </div>
        <div class="form-grid-2" style="align-items:stretch">
          <div class="card" style="padding:10px 12px;background:var(--bg-surface-muted);display:flex;flex-direction:column;justify-content:space-between">
            <div class="muted">${tr(lang, '每月固定開支', 'Monthly Fixed Commitments')}</div>
            <strong class="tabular-nums" style="font-size:16px;color:var(--danger);margin-top:4px">${formatMoney(burnRate.monthlyTotalHKD, { hideBalance: hide })}</strong>
          </div>
          <div class="card" style="padding:10px 12px;background:var(--bg-surface-muted);display:flex;flex-direction:column;justify-content:space-between">
            <div class="muted">${tr(lang, '生效項目數', 'Active Schedules')}</div>
            <strong class="tabular-nums" style="font-size:15px;margin-top:4px">${tr(lang, `${burnRate.items.length} 項（定期／免息分期）`, `${burnRate.items.length} (Recurring & Plans)`)}</strong>
          </div>
        </div>
        ${
          burnRate.items.length === 0
            ? `<div class="muted">${tr(lang, '尚未設定定期支出或信用卡分期；建立後將自動折算每月固定開支。', 'No recurring expenses or installments yet. Once added, your monthly fixed burn rate appears here.')}</div>`
            : `<div class="stack-sm">
                ${burnRate.items
                  .slice(0, 8)
                  .map(
                    (it) => `
                  <div class="row-between" style="font-size:12.5px;padding:5px 0;border-bottom:1px solid var(--border-subtle);gap:8px">
                    <span style="min-width:0"><strong>${escapeHtml(it.title)}</strong> <span class="badge">${escapeHtml(displayFrequency(it.frequency, lang))}</span></span>
                    <span class="tabular-nums" style="white-space:nowrap;flex-shrink:0"><strong>${formatMoney(it.monthlyEquivalentHKD, { hideBalance: hide })}${tr(lang, '/月', '/mo')}</strong> <span class="muted">(${formatMoney(it.annualEquivalentHKD, { hideBalance: hide })}${tr(lang, '/年', '/yr')})</span></span>
                  </div>`
                  )
                  .join('')}
              </div>`
        }
      </div>`
      : '';

    bodyHtml = `
      <div class="stack-md">
        <div class="grid-2">
          <div class="card stack-md">
            <div class="row-between">
              <h2 class="section-title">${tr(lang, '每月總預算、分類與儲備基金', 'Monthly Budget, Categories & Sinking Funds')}</h2>
              <button type="button" class="btn btn-sm btn-primary" data-action="open-budget-sheet">${tr(lang, '設定預算／儲備', 'Edit Budget')}</button>
            </div>
            ${
              budget.totalBudget > 0
                ? `
              <div class="stack-sm">
                <div class="row-between">
                  <span class="muted">${tr(lang, '本月淨支出（已扣信用卡退款）', 'Monthly Net Spend (ex-Card Refunds)')}</span>
                  <strong class="tabular-nums">${formatMoney(budget.totalSpent, { hideBalance: hide })} / ${formatMoney(budget.totalBudget, { hideBalance: hide })}</strong>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${budget.totalStatus === 'over' ? 'over' : budget.totalStatus === 'warn' ? 'warn' : ''}" style="width:${Math.min(100, budget.totalPct)}%"></div>
                </div>
                <div class="row-between muted">
                  <span>${tr(lang, `已使用 ${budget.totalPct}%（≥80% 警示，≥100% 超支）`, `Used ${budget.totalPct}% (≥80% warn, ≥100% over)`)}</span>
                  <span>${tr(lang, '剩餘', 'Left')} ${formatMoney(budget.totalRemaining, { hideBalance: hide })}</span>
                </div>
              </div>`
                : `<div class="empty-inline">${tr(lang, '尚未設定每月預算，點擊右上角「設定預算／儲備」開始追蹤。', 'No monthly budget set yet. Tap "Edit Budget" above to start tracking.')}</div>`
            }
            <div class="stack-sm">
              ${budget.items
                .map(
                  (it) => `
                <div class="stack-sm" style="gap:5px">
                  <div class="row-between" style="font-size:13px">
                    <span><strong>${escapeHtml(displayCategory(it.category, lang))}</strong>${it.rolloverAdded > 0 ? ` <span class="badge accent">${tr(lang, `含上月結轉 +$${it.rolloverAdded.toFixed(0)}`, `Rollover +$${it.rolloverAdded.toFixed(0)}`)}</span>` : ''}</span>
                    <span class="tabular-nums">${formatMoney(it.spent, { hideBalance: hide })} / ${formatMoney(it.effectiveLimit, { hideBalance: hide })} (${it.pct}%)</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill ${it.status === 'over' ? 'over' : it.status === 'warn' ? 'warn' : ''}" style="width:${Math.min(100, it.pct)}%"></div>
                  </div>
                </div>`
                )
                .join('')}
            </div>
            ${sfHtml}
          </div>

          <div class="card stack-md">
            <div class="row-between" style="flex-wrap:wrap;gap:8px">
              <h2 class="section-title">${tr(lang, `未來 ${forecastDays} 日現金流與還款預測`, `${forecastDays}-Day Cashflow & Bill Forecast`)}</h2>
              <div class="row-gap">
                <div class="seg-tabs" role="tablist" aria-label="${tr(lang, '現金流預測天數', 'Forecast horizon')}">
                  <button type="button" class="seg-tab ${forecastDays === 30 ? 'active' : ''}" data-forecast-days="30">${tr(lang, '30 日', '30D')}</button>
                  <button type="button" class="seg-tab ${forecastDays === 90 ? 'active' : ''}" data-forecast-days="90">${tr(lang, '90 日', '90D')}</button>
                </div>
                <span class="badge ${forecast.shortfallEvents.length > 0 ? 'danger' : 'positive'}">
                  ${forecast.shortfallEvents.length > 0 ? tr(lang, '資金不足預警', 'Shortfall Alert') : tr(lang, '流動性充足', 'Healthy Cash')}
                </span>
              </div>
            </div>
            <div class="form-grid-2">
              <div class="card" style="padding:12px;background:var(--bg-surface-muted)">
                <div class="muted">${tr(lang, '現時流動資金', 'Current Liquid Cash')}</div>
                <strong class="tabular-nums" style="font-size:16px">${formatMoney(forecast.startingLiquidHKD, { hideBalance: hide })}</strong>
              </div>
              <div class="card" style="padding:12px;background:var(--bg-surface-muted)">
                <div class="muted">${tr(lang, `${forecastDays} 日後預估結餘`, `${forecastDays}D Projected Balance`)}</div>
                <strong class="tabular-nums" style="font-size:16px;color:${forecast.endingLiquidHKD < 0 ? 'var(--danger)' : 'var(--positive)'}">${formatMoney(forecast.endingLiquidHKD, { hideBalance: hide })}</strong>
              </div>
            </div>
            <div class="stack-sm">
              ${
                forecast.events.length === 0
                  ? `<div class="empty-inline">${tr(lang, `未來 ${forecastDays} 日暫無到期卡數、定期交易或分期扣款。`, `No upcoming card bills, recurring items, or installments in the next ${forecastDays} days.`)}</div>`
                  : forecast.events
                      .slice(0, forecastDays === 90 ? 14 : 8)
                      .map(
                        (ev) => `
                    <div class="row-between" style="font-size:13px;padding:6px 0;border-bottom:1px solid var(--border-subtle);gap:8px">
                      <div style="min-width:0;flex:1">
                        <div style="font-weight:700">${escapeHtml(ev.label)}</div>
                        <div class="muted">${escapeHtml(ev.date)}</div>
                      </div>
                      <div style="text-align:right;flex-shrink:0;white-space:nowrap">
                        <div class="tabular-nums" style="font-weight:800;color:${ev.deltaHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(ev.deltaHKD, { showSign: true, hideBalance: hide })}</div>
                        <div class="muted tabular-nums">${tr(lang, '結餘', 'Bal')} ${formatMoney(ev.projectedLiquidHKD, { hideBalance: hide })}</div>
                      </div>
                    </div>`
                      )
                      .join('')
              }
            </div>
          </div>
        </div>
        ${burnRateHtml}
      </div>
    `;
  } else if (tab === 'breakdown') {
    bodyHtml = `
      <div class="${mpfDepositEnabled && assetAlloc.items.length > 0 ? 'grid-2' : 'stack-md'}">
        <div class="card stack-md">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <h2 class="section-title">${tr(lang, '支出分類分佈（含多分類拆帳）', 'Spending by Category (incl. Splits)')}</h2>
            <div class="seg-tabs">
              ${(['month', 'lastMonth', 'quarter', 'year', 'all'] as SummaryPeriod[])
                .map(
                  (p) =>
                    `<button type="button" class="seg-tab ${period === p ? 'active' : ''}" data-summary-period="${p}">${
                      p === 'month'
                        ? t(lang, 'periodMonth')
                        : p === 'lastMonth'
                        ? t(lang, 'periodLastMonth')
                        : p === 'quarter'
                        ? t(lang, 'periodQuarter')
                        : p === 'year'
                        ? t(lang, 'periodYear')
                        : t(lang, 'periodAll')
                    }</button>`
                )
                .join('')}
            </div>
          </div>
          ${buildInteractiveDonutSvg(breakdown.items, breakdown.total, hide, lang, tr(lang, '總支出', 'Spend'))}
          <div class="chart-tooltip-bar" data-chart-tooltip>${tr(lang, '點擊或滑過上方圓餅圖扇區以顯示詳細分類金額', 'Tap or hover a slice above for exact category totals')}</div>
        </div>
        ${
          mpfDepositEnabled && assetAlloc.items.length > 0
            ? `<div class="card stack-md">
                <div class="row-between" style="flex-wrap:wrap;gap:6px">
                  <h2 class="section-title">${tr(lang, '總資產配置分佈（流動／定期／股票／MPF）', 'Gross Asset Allocation (Cash / Deposit / Stocks / MPF)')}</h2>
                  <span class="badge ${nw.totalDebtHKD > 0 ? 'danger' : 'positive'} tabular-nums">${tr(lang, '總負債', 'Total Debt')} ${formatMoney(nw.totalDebtHKD, { hideBalance: hide })}</span>
                </div>
                ${buildInteractiveDonutSvg(assetAlloc.items, assetAlloc.totalGrossAssetsHKD, hide, lang, tr(lang, '總資產', 'Assets'))}
                <div class="chart-tooltip-bar" data-chart-tooltip>${tr(
                  lang,
                  `淨資產 ${formatMoney(nw.netWorthHKD, { hideBalance: hide })}（總資產 ${formatMoney(assetAlloc.totalGrossAssetsHKD, { hideBalance: hide })} − 負債 ${formatMoney(nw.totalDebtHKD, { hideBalance: hide })}）`,
                  `Net Worth ${formatMoney(nw.netWorthHKD, { hideBalance: hide })} (Assets ${formatMoney(assetAlloc.totalGrossAssetsHKD, { hideBalance: hide })} − Debt ${formatMoney(nw.totalDebtHKD, { hideBalance: hide })})`
                )}</div>
              </div>`
            : ''
        }
      </div>
    `;
  } else if (tab === 'trend') {
    const currMonth = trend[trend.length - 1];
    const prevMonth = trend[trend.length - 2];
    let momBadgeHtml = '';
    if (currMonth && prevMonth && prevMonth.expense > 0) {
      const momPct = Math.round(((currMonth.expense - prevMonth.expense) / prevMonth.expense) * 100);
      const cls = momPct > 10 ? 'danger' : momPct <= 0 ? 'positive' : 'warning';
      momBadgeHtml = `<span class="badge ${cls} tabular-nums">${tr(lang, '本月支出較上月', 'Spend MoM')} ${momPct > 0 ? `+${momPct}%` : `${momPct}%`}</span>`;
    } else if (currMonth && currMonth.savingsRate != null) {
      momBadgeHtml = `<span class="badge accent tabular-nums">${tr(lang, '本月儲蓄率', 'Savings Rate')} ${currMonth.savingsRate}%</span>`;
    }
    bodyHtml = `
      <div class="grid-2">
        <div class="card stack-md">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <h2 class="section-title">${tr(lang, '近 6 個月收支趨勢與儲蓄率', '6-Month Cashflow Trend & Savings Rate')}</h2>
            ${momBadgeHtml}
          </div>
          ${buildInteractiveTrendSvg(trend, hide, lang)}
          <div class="chart-tooltip-bar" data-chart-tooltip>${tr(lang, '點擊柱狀圖查看該月收支與儲蓄率', 'Tap a bar to view monthly income, spend & savings rate')}</div>
        </div>
        <div class="card stack-md">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <h2 class="section-title">${tr(lang, '淨資產歷史走勢曲線', 'Net Worth Growth Curve')}</h2>
            <button type="button" class="btn btn-sm btn-secondary" data-action="recalibrate-networth-history" title="${tr(lang, '根據最新交易紀錄重算歷史淨資產走勢', 'Recalibrate historical curve from ledger transactions')}">${svgIcon('refresh', 'xs')}<span>${tr(lang, '校準曲線', 'Recalibrate')}</span></button>
          </div>
          ${buildNetWorthCurveSvg(state.netWorthHistory, hide, lang)}
          <div class="muted">${tr(lang, `系統每日自動記錄淨資產快照（現存 ${state.netWorthHistory.length} 個紀錄點）。`, `Daily net worth snapshots recorded automatically (${state.netWorthHistory.length} points).`)}</div>
        </div>
      </div>
    `;
  } else {
    const curYear = new Date().getFullYear();
    const yearOpts = [curYear, curYear - 1];
    bodyHtml = `
      <div class="stack-md">
        <div class="card stack-md">
          <div class="row-between">
            <h2 class="section-title">${tr(lang, '標籤專案與代墊報銷追蹤', 'Tag Projects & Reimbursements')}</h2>
            <span class="badge accent">${tr(lang, '已過濾非財務項目', 'Financial Entries Only')}</span>
          </div>
          ${
            tags.length === 0
              ? `<div class="empty-inline">${tr(lang, '暫無帶標籤的交易紀錄。', 'No tagged transactions yet.')}</div>`
              : `<div class="stack-sm">
                  ${tags
                    .map(
                      (tg) => `
                    <div class="row-between" style="padding:10px 0;border-bottom:1px solid var(--border-subtle);gap:8px;flex-wrap:wrap">
                      <div class="row-gap" style="gap:6px;flex-wrap:wrap">
                        <button type="button" class="btn btn-sm btn-secondary" data-filter-tag="${escapeHtml(tg.tag)}">#${escapeHtml(tg.tag)} (${tg.count}${tr(lang, ' 筆', '')})</button>
                        ${tg.pendingReimburseHKD > 0 ? `<span class="badge warning">${tr(lang, '待報銷', 'Pending')} ${formatMoney(tg.pendingReimburseHKD, { hideBalance: hide })}</span>` : ''}
                      </div>
                      <div class="tabular-nums" style="text-align:right;font-size:12.5px;margin-left:auto">
                        <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:2px 8px">
                          <span style="white-space:nowrap">${tr(lang, '支', 'Out')} <strong>${formatMoney(tg.expense, { hideBalance: hide })}</strong></span>
                          <span style="white-space:nowrap">${tr(lang, '收', 'In')} <strong>${formatMoney(tg.income, { hideBalance: hide })}</strong></span>
                        </div>
                        <div class="muted" style="white-space:nowrap">${tr(lang, '淨額', 'Net')} ${formatMoney(tg.net, { showSign: true, hideBalance: hide })}</div>
                      </div>
                    </div>`
                    )
                    .join('')}
                </div>`
          }
        </div>

        <div class="card stack-md">
          <div class="row-between" style="flex-wrap:wrap;gap:8px">
            <div>
              <h2 class="section-title">${tr(lang, `香港年度報稅與報銷匯總（${taxSummary.periodLabelZh}）`, `HK Tax & Claims (${taxSummary.periodLabelEn})`)}</h2>
              <div class="muted" style="font-size:11.5px;margin-top:2px">${escapeHtml(taxSummary.rangeStart)} – ${escapeHtml(taxSummary.rangeEnd)} · ${tr(lang, '自動辨識 TVC／扣稅年金、VHIS 自願醫保、慈善捐款、按揭利息及年度報銷總額。', 'Auto-detects MPF TVC, VHIS, approved charity, loan interest, and claims totals.')}</div>
            </div>
            <div class="row-gap" style="flex-wrap:wrap;gap:6px">
              <div class="seg-tabs">
                <button type="button" class="seg-tab ${taxBasis === 'hk_tax' ? 'active' : ''}" data-tax-basis="hk_tax">${tr(lang, '課稅年度 (4/1–3/31)', 'HK Tax Yr')}</button>
                <button type="button" class="seg-tab ${taxBasis === 'calendar' ? 'active' : ''}" data-tax-basis="calendar">${tr(lang, '公曆年', 'Calendar')}</button>
              </div>
              <div class="seg-tabs">
                ${yearOpts
                  .map(
                    (y) =>
                      `<button type="button" class="seg-tab ${taxYear === y ? 'active' : ''}" data-tax-year="${y}">${taxBasis === 'hk_tax' ? `${y}/${String(y + 1).slice(-2)}` : y}</button>`
                  )
                  .join('')}
              </div>
              <button type="button" class="btn btn-sm btn-primary" data-action="export-tax-csv">${svgIcon('download', 'xs')}<span>${tr(lang, '匯出報稅／報銷 CSV', 'Export Tax CSV')}</span></button>
            </div>
          </div>
          <div class="grid-3" style="gap:8px">
            <div style="padding:10px 12px;border-radius:10px;background:var(--bg-surface-muted)">
              <div class="muted" style="font-size:11px">${tr(lang, '年度總收入（含股息）', 'Annual Income')}</div>
              <strong class="tabular-nums" style="font-size:15px;color:var(--positive)">${formatMoney(taxSummary.totalIncomeHKD, { hideBalance: hide })}</strong>
            </div>
            <div style="padding:10px 12px;border-radius:10px;background:var(--bg-surface-muted)">
              <div class="muted" style="font-size:11px">${tr(lang, '年度個人總支出', 'Annual Personal Spend')}</div>
              <strong class="tabular-nums" style="font-size:15px">${formatMoney(taxSummary.totalExpenseHKD, { hideBalance: hide })}</strong>
            </div>
            <div style="padding:10px 12px;border-radius:10px;background:var(--bg-surface-muted)">
              <div class="muted" style="font-size:11px">${tr(lang, '年度股息入帳', 'Annual Dividends')}</div>
              <strong class="tabular-nums" style="font-size:15px;color:var(--positive)">${formatMoney(taxSummary.totalDividendHKD, { hideBalance: hide })}</strong>
            </div>
          </div>
          <div class="stack-sm">
            ${taxSummary.buckets
              .map(
                (b) => `
              <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border-subtle);font-size:13px">
                <div>
                  <strong>${escapeHtml(tr(lang, b.labelZh, b.labelEn))}</strong>
                  <span class="muted" style="margin-left:6px">${b.txCount} ${tr(lang, '筆', 'tx')}</span>
                </div>
                <strong class="tabular-nums">${formatMoney(b.totalHKD, { hideBalance: hide })}</strong>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  const analyticsTabs: Array<[AnalyticsSubTab, string]> = [
    ...(budgetEnabled ? ([['budget', t(lang, 'analyticsTabBudget')]] as Array<[AnalyticsSubTab, string]>) : []),
    ['breakdown', t(lang, 'analyticsTabBreakdown')],
    ['trend', t(lang, 'analyticsTabTrend')],
    ...(tagsEnabled ? ([['tags', t(lang, 'analyticsTabTags')]] as Array<[AnalyticsSubTab, string]>) : []),
  ];
  return `
    <div class="stack-md">
      <div class="print-only-header">
        <h1 style="margin:0;font-size:20px">${tr(lang, 'LookUp$ 睇數 — 個人資產負債與收支財務報告', 'LookUp$ — Personal Balance Sheet & Cashflow Report')}</h1>
        <p style="margin:4px 0 0;font-size:12px">${tr(
          lang,
          `列印日期：${getLocalDateStr()} · 淨資產：${formatMoney(nw.netWorthHKD, { hideBalance: false })}（流動 ${formatMoney(nw.liquidHKD, { hideBalance: false })} · 定期 ${formatMoney(nw.depositHKD, { hideBalance: false })} · 股票 ${formatMoney(nw.stockHKD, { hideBalance: false })} · MPF ${formatMoney(nw.mpfHKD, { hideBalance: false })} · 負債 ${formatMoney(nw.totalDebtHKD, { hideBalance: false })}） · ${escapeHtml(periodCashflow.periodLabel)}收入 ${formatMoney(periodCashflow.income, { hideBalance: false })} / 支出 ${formatMoney(periodCashflow.expense, { hideBalance: false })}`,
          `Printed: ${getLocalDateStr()} · Net Worth: ${formatMoney(nw.netWorthHKD, { hideBalance: false })} (Liquid ${formatMoney(nw.liquidHKD, { hideBalance: false })} · Deposit ${formatMoney(nw.depositHKD, { hideBalance: false })} · Stocks ${formatMoney(nw.stockHKD, { hideBalance: false })} · MPF ${formatMoney(nw.mpfHKD, { hideBalance: false })} · Debt ${formatMoney(nw.totalDebtHKD, { hideBalance: false })}) · ${escapeHtml(periodCashflow.periodLabel)} In ${formatMoney(periodCashflow.income, { hideBalance: false })} / Out ${formatMoney(periodCashflow.expense, { hideBalance: false })}`
        )}</p>
      </div>
      <div class="stack-sm">
        <div class="row-between" style="flex-wrap:wrap;gap:8px">
          <h1 style="margin:0;font-size:20px;font-weight:800">${escapeHtml(t(lang, 'analyticsTitle'))}</h1>
          <div class="row-gap" style="gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-action="export-tax-csv">${svgIcon('download', 'xs')}<span>${tr(lang, '報稅／報銷 CSV', 'Tax CSV')}</span></button>
            ${pdfReportEnabled ? `<button type="button" class="btn btn-sm btn-secondary" data-action="print-pdf-report">${svgIcon('printer', 'xs')}<span>${escapeHtml(t(lang, 'printPdfBtn'))}</span></button>` : ''}
          </div>
        </div>
        <div class="seg-tabs seg-tabs-full" role="tablist" aria-label="${tr(lang, '分析分頁', 'Analytics tabs')}">
          ${analyticsTabs
            .map(
              ([k, label]) =>
                `<button type="button" role="tab" aria-selected="${tab === k ? 'true' : 'false'}" class="seg-tab ${tab === k ? 'active' : ''}" data-analytics-tab="${k}">${label}</button>`
            )
            .join('')}
        </div>
      </div>
      ${bodyHtml}
    </div>
  `;
}
