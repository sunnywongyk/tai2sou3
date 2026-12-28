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
import { resolveLanguage, t, tr } from '../../core/i18n.ts';
import { svgIcon } from '../icons.ts';

export function renderAnalyticsView(
  state: LedgerState,
  forecastDays: 30 | 90 = 30,
  taxYear = new Date().getFullYear(),
  taxBasis: TaxYearBasis = 'hk_tax'
): string {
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
  const assetAlloc = computeAssetAllocation(nw);
  const taxSummary = computeAnnualTaxAndClaimsSummary(state, taxYear, taxBasis);

  let bodyHtml = '';
  if (tab === 'budget') {
    const sfHtml =
      state.budgets.sinkingFunds.length === 0
        ? ''
        : `
        <div class="stack-sm" style="padding-top:10px;border-top:1px solid var(--border-subtle)">
          <strong style="font-size:13px">年度儲備基金（Sinking Funds）</strong>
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
                          ? `<button type="button" class="btn btn-sm btn-secondary" data-topup-sf="${escapeHtml(sf.id)}" title="將本月建議儲備額加入已儲備進度">+ 存入本月</button>`
                          : `<span class="badge positive">已達標</span>`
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
          <h2 class="section-title">固定訂閱與定期開支透視（Burn Rate）</h2>
          <span class="badge warning tabular-nums">年化 ${formatMoney(burnRate.annualTotalHKD, { hideBalance: hide })} / 年</span>
        </div>
        <div class="form-grid-2">
          <div class="card" style="padding:10px 12px;background:var(--bg-surface-muted)">
            <div class="muted">每月固定底薪開支</div>
            <strong class="tabular-nums" style="font-size:16px;color:var(--danger)">${formatMoney(burnRate.monthlyTotalHKD, { hideBalance: hide })}</strong>
          </div>
          <div class="card" style="padding:10px 12px;background:var(--bg-surface-muted)">
            <div class="muted">生效項目數</div>
            <strong class="tabular-nums" style="font-size:16px">${burnRate.items.length} 項（定期／免息分期）</strong>
          </div>
        </div>
        ${
          burnRate.items.length === 0
            ? `<div class="muted">尚未設定定期支出或信用卡分期；建立後將自動折算每月固定底薪開支。</div>`
            : `<div class="stack-sm">
                ${burnRate.items
                  .slice(0, 8)
                  .map(
                    (it) => `
                  <div class="row-between" style="font-size:12.5px;padding:5px 0;border-bottom:1px solid var(--border-subtle)">
                    <span><strong>${escapeHtml(it.title)}</strong> <span class="badge">${escapeHtml(it.frequency)}</span></span>
                    <span class="tabular-nums"><strong>${formatMoney(it.monthlyEquivalentHKD, { hideBalance: hide })}/月</strong> <span class="muted">(${formatMoney(it.annualEquivalentHKD, { hideBalance: hide })}/年)</span></span>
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
              <h2 class="section-title">每月總預算、分類與儲備基金</h2>
              <button type="button" class="btn btn-sm btn-primary" data-action="open-budget-sheet">設定預算／儲備</button>
            </div>
            ${
              budget.totalBudget > 0
                ? `
              <div class="stack-sm">
                <div class="row-between">
                  <span class="muted">本月淨支出（已扣信用卡退款）</span>
                  <strong class="tabular-nums">${formatMoney(budget.totalSpent, { hideBalance: hide })} / ${formatMoney(budget.totalBudget, { hideBalance: hide })}</strong>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${budget.totalStatus === 'over' ? 'over' : budget.totalStatus === 'warn' ? 'warn' : ''}" style="width:${Math.min(100, budget.totalPct)}%"></div>
                </div>
                <div class="row-between muted">
                  <span>已使用 ${budget.totalPct}%（≥80% 警示，≥100% 超支）</span>
                  <span>剩餘 ${formatMoney(budget.totalRemaining, { hideBalance: hide })}</span>
                </div>
              </div>`
                : `<div class="empty-inline">尚未設定每月預算，點擊右上角「設定預算／儲備」開始追蹤。</div>`
            }
            <div class="stack-sm">
              ${budget.items
                .map(
                  (it) => `
                <div class="stack-sm" style="gap:5px">
                  <div class="row-between" style="font-size:13px">
                    <span><strong>${escapeHtml(it.category)}</strong>${it.rolloverAdded > 0 ? ` <span class="badge accent">含上月結轉 +$${it.rolloverAdded.toFixed(0)}</span>` : ''}</span>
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
              <h2 class="section-title">未來 ${forecastDays} 日現金流與還款預測</h2>
              <div class="row-gap">
                <div class="seg-tabs" role="tablist" aria-label="現金流預測天數">
                  <button type="button" class="seg-tab ${forecastDays === 30 ? 'active' : ''}" data-forecast-days="30">30 日</button>
                  <button type="button" class="seg-tab ${forecastDays === 90 ? 'active' : ''}" data-forecast-days="90">90 日</button>
                </div>
                <span class="badge ${forecast.shortfallEvents.length > 0 ? 'danger' : 'positive'}">
                  ${forecast.shortfallEvents.length > 0 ? '資金不足預警' : '流動性充足'}
                </span>
              </div>
            </div>
            <div class="form-grid-2">
              <div class="card" style="padding:12px;background:var(--bg-surface-muted)">
                <div class="muted">現時流動資金</div>
                <strong class="tabular-nums" style="font-size:16px">${formatMoney(forecast.startingLiquidHKD, { hideBalance: hide })}</strong>
              </div>
              <div class="card" style="padding:12px;background:var(--bg-surface-muted)">
                <div class="muted">${forecastDays} 日後預估結餘</div>
                <strong class="tabular-nums" style="font-size:16px;color:${forecast.endingLiquidHKD < 0 ? 'var(--danger)' : 'var(--positive)'}">${formatMoney(forecast.endingLiquidHKD, { hideBalance: hide })}</strong>
              </div>
            </div>
            <div class="stack-sm">
              ${
                forecast.events.length === 0
                  ? `<div class="empty-inline">未來 ${forecastDays} 日暫無到期卡數、定期交易或分期扣款。</div>`
                  : forecast.events
                      .slice(0, forecastDays === 90 ? 14 : 8)
                      .map(
                        (ev) => `
                    <div class="row-between" style="font-size:13px;padding:6px 0;border-bottom:1px solid var(--border-subtle)">
                      <div>
                        <div style="font-weight:700">${escapeHtml(ev.label)}</div>
                        <div class="muted">${escapeHtml(ev.date)}</div>
                      </div>
                      <div style="text-align:right">
                        <div class="tabular-nums" style="font-weight:800;color:${ev.deltaHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(ev.deltaHKD, { showSign: true, hideBalance: hide })}</div>
                        <div class="muted tabular-nums">結餘 ${formatMoney(ev.projectedLiquidHKD, { hideBalance: hide })}</div>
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
            <h2 class="section-title">支出分類分佈（含多分類拆帳）</h2>
            <div class="seg-tabs">
              ${(['month', 'lastMonth', 'quarter', 'year', 'all'] as SummaryPeriod[])
                .map(
                  (p) =>
                    `<button type="button" class="seg-tab ${period === p ? 'active' : ''}" data-summary-period="${p}">${p === 'month' ? '本月' : p === 'lastMonth' ? '上月' : p === 'quarter' ? '近季' : p === 'year' ? '本年' : '全部'}</button>`
                )
                .join('')}
            </div>
          </div>
          ${buildInteractiveDonutSvg(breakdown.items, breakdown.total, hide)}
          <div class="chart-tooltip-bar" data-chart-tooltip>點擊或滑過上方圓餅圖扇區以顯示詳細分類金額</div>
        </div>
        ${
          mpfDepositEnabled && assetAlloc.items.length > 0
            ? `<div class="card stack-md">
                <div class="row-between">
                  <h2 class="section-title">總資產配置分佈（流動／定期／股票／MPF）</h2>
                  <span class="badge accent tabular-nums">總負債 ${formatMoney(nw.totalDebtHKD, { hideBalance: hide })}</span>
                </div>
                ${buildInteractiveDonutSvg(assetAlloc.items, assetAlloc.totalGrossAssetsHKD, hide)}
                <div class="chart-tooltip-bar" data-chart-tooltip>淨資產 ${formatMoney(nw.netWorthHKD, { hideBalance: hide })}（總資產 ${formatMoney(assetAlloc.totalGrossAssetsHKD, { hideBalance: hide })} − 負債 ${formatMoney(nw.totalDebtHKD, { hideBalance: hide })}）</div>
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
      momBadgeHtml = `<span class="badge ${cls} tabular-nums">本月支出較上月 ${momPct > 0 ? `+${momPct}%` : `${momPct}%`}</span>`;
    } else if (currMonth && currMonth.savingsRate != null) {
      momBadgeHtml = `<span class="badge accent tabular-nums">本月儲蓄率 ${currMonth.savingsRate}%</span>`;
    }
    bodyHtml = `
      <div class="grid-2">
        <div class="card stack-md">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <h2 class="section-title">近 6 個月收支趨勢與儲蓄率</h2>
            ${momBadgeHtml}
          </div>
          ${buildInteractiveTrendSvg(trend, hide)}
          <div class="chart-tooltip-bar" data-chart-tooltip>點擊柱狀圖查看該月收支與儲蓄率</div>
        </div>
        <div class="card stack-md">
          <h2 class="section-title">淨資產歷史走勢曲線</h2>
          ${buildNetWorthCurveSvg(state.netWorthHistory, hide)}
          <div class="muted">系統每日自動記錄淨資產快照（現存 ${state.netWorthHistory.length} 個紀錄點）。</div>
        </div>
      </div>
    `;
  } else {
    const langForTax = resolveLanguage(state.generalSettings.language);
    const curYear = new Date().getFullYear();
    const yearOpts = [curYear, curYear - 1];
    bodyHtml = `
      <div class="stack-md">
        <div class="card stack-md">
          <div class="row-between">
            <h2 class="section-title">標籤專案與代墊報銷追蹤</h2>
            <span class="badge accent">已過濾非財務項目</span>
          </div>
          ${
            tags.length === 0
              ? `<div class="empty-inline">暫無帶標籤的交易紀錄。</div>`
              : `<div class="stack-sm">
                  ${tags
                    .map(
                      (tg) => `
                    <div class="row-between" style="padding:10px 0;border-bottom:1px solid var(--border-subtle)">
                      <div>
                        <button type="button" class="btn btn-sm btn-secondary" data-filter-tag="${escapeHtml(tg.tag)}">#${escapeHtml(tg.tag)} (${tg.count} 筆)</button>
                        ${tg.pendingReimburseHKD > 0 ? `<span class="badge warning" style="margin-left:6px">待報銷 ${formatMoney(tg.pendingReimburseHKD, { hideBalance: hide })}</span>` : ''}
                      </div>
                      <div class="tabular-nums" style="text-align:right;font-size:13px">
                        <div>支 <strong>${formatMoney(tg.expense, { hideBalance: hide })}</strong> · 收 <strong>${formatMoney(tg.income, { hideBalance: hide })}</strong></div>
                        <div class="muted">淨額 ${formatMoney(tg.net, { showSign: true, hideBalance: hide })}</div>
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
              <h2 class="section-title">${tr(langForTax, `香港年度報稅與報銷匯總（${taxSummary.periodLabelZh}）`, `HK Tax & Claims (${taxSummary.periodLabelEn})`)}</h2>
              <div class="muted" style="font-size:11.5px;margin-top:2px">${escapeHtml(taxSummary.rangeStart)} ～ ${escapeHtml(taxSummary.rangeEnd)} · ${tr(langForTax, '自動辨識 TVC／扣稅年金、VHIS 自願醫保、慈善捐款、按揭利息及年度報銷總額。', 'Auto-detects MPF TVC, VHIS, approved charity, loan interest, and claims totals.')}</div>
            </div>
            <div class="row-gap" style="flex-wrap:wrap;gap:6px">
              <div class="seg-tabs">
                <button type="button" class="seg-tab ${taxBasis === 'hk_tax' ? 'active' : ''}" data-tax-basis="hk_tax">${tr(langForTax, '課稅年度 (4/1–3/31)', 'HK Tax Yr')}</button>
                <button type="button" class="seg-tab ${taxBasis === 'calendar' ? 'active' : ''}" data-tax-basis="calendar">${tr(langForTax, '公曆年', 'Calendar')}</button>
              </div>
              <div class="seg-tabs">
                ${yearOpts
                  .map(
                    (y) =>
                      `<button type="button" class="seg-tab ${taxYear === y ? 'active' : ''}" data-tax-year="${y}">${taxBasis === 'hk_tax' ? `${y}/${String(y + 1).slice(-2)}` : y}</button>`
                  )
                  .join('')}
              </div>
              <button type="button" class="btn btn-sm btn-primary" data-action="export-tax-csv">${svgIcon('download', 'xs')}<span>匯出報稅／報銷 CSV</span></button>
            </div>
          </div>
          <div class="grid-3" style="gap:8px">
            <div style="padding:10px 12px;border-radius:10px;background:var(--bg-surface-muted)">
              <div class="muted" style="font-size:11px">${tr(langForTax, '年度總收入（含股息）', 'Annual Income')}</div>
              <strong class="tabular-nums" style="font-size:15px;color:var(--positive)">${formatMoney(taxSummary.totalIncomeHKD, { hideBalance: hide })}</strong>
            </div>
            <div style="padding:10px 12px;border-radius:10px;background:var(--bg-surface-muted)">
              <div class="muted" style="font-size:11px">${tr(langForTax, '年度個人總支出', 'Annual Personal Spend')}</div>
              <strong class="tabular-nums" style="font-size:15px">${formatMoney(taxSummary.totalExpenseHKD, { hideBalance: hide })}</strong>
            </div>
            <div style="padding:10px 12px;border-radius:10px;background:var(--bg-surface-muted)">
              <div class="muted" style="font-size:11px">${tr(langForTax, '年度股息入帳', 'Annual Dividends')}</div>
              <strong class="tabular-nums" style="font-size:15px;color:var(--positive)">${formatMoney(taxSummary.totalDividendHKD, { hideBalance: hide })}</strong>
            </div>
          </div>
          <div class="stack-sm">
            ${taxSummary.buckets
              .map(
                (b) => `
              <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border-subtle);font-size:13px">
                <div>
                  <strong>${escapeHtml(tr(langForTax, b.labelZh, b.labelEn))}</strong>
                  <span class="muted" style="margin-left:6px">${b.txCount} ${tr(langForTax, '筆', 'tx')}</span>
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

  const lang = resolveLanguage(state.generalSettings.language);
  const analyticsTabs: Array<[AnalyticsSubTab, string]> = [
    ...(budgetEnabled ? ([['budget', t(lang, 'analyticsTabBudget')]] as Array<[AnalyticsSubTab, string]>) : []),
    ['breakdown', t(lang, 'analyticsTabBreakdown')],
    ['trend', t(lang, 'analyticsTabTrend')],
    ...(tagsEnabled ? ([['tags', t(lang, 'analyticsTabTags')]] as Array<[AnalyticsSubTab, string]>) : []),
  ];
  return `
    <div class="stack-md">
      <div class="print-only-header">
        <h1 style="margin:0;font-size:20px">LookUp$ 睇數 — 個人資產負債與收支財務報告</h1>
        <p style="margin:4px 0 0;font-size:12px">列印日期：${getLocalDateStr()} · 淨資產：${formatMoney(nw.netWorthHKD, { hideBalance: false })}（流動 ${formatMoney(nw.liquidHKD, { hideBalance: false })} · 定期 ${formatMoney(nw.depositHKD, { hideBalance: false })} · 股票 ${formatMoney(nw.stockHKD, { hideBalance: false })} · MPF ${formatMoney(nw.mpfHKD, { hideBalance: false })} · 負債 ${formatMoney(nw.totalDebtHKD, { hideBalance: false })}） · ${escapeHtml(periodCashflow.periodLabel)}收入 ${formatMoney(periodCashflow.income, { hideBalance: false })} / 支出 ${formatMoney(periodCashflow.expense, { hideBalance: false })}</p>
      </div>
      <div class="stack-sm">
        <div class="row-between" style="flex-wrap:wrap;gap:8px">
          <h1 style="margin:0;font-size:20px;font-weight:800">${escapeHtml(t(lang, 'analyticsTitle'))}</h1>
          <div class="row-gap" style="gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-action="export-tax-csv">${svgIcon('download', 'xs')}<span>${tr(lang, '報稅／報銷 CSV', 'Tax CSV')}</span></button>
            ${pdfReportEnabled ? `<button type="button" class="btn btn-sm btn-secondary" data-action="print-pdf-report">${svgIcon('printer', 'xs')}<span>${escapeHtml(t(lang, 'printPdfBtn'))}</span></button>` : ''}
          </div>
        </div>
        <div class="seg-tabs seg-tabs-full" role="tablist" aria-label="分析分頁">
          ${analyticsTabs
            .map(
              ([k, label]) =>
                `<button type="button" class="seg-tab ${tab === k ? 'active' : ''}" data-analytics-tab="${k}">${label}</button>`
            )
            .join('')}
        </div>
      </div>
      ${bodyHtml}
    </div>
  `;
}
