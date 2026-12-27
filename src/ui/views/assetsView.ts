import type { AssetsSubTab, LedgerState } from '../../types/ledger.ts';
import { accountCurrency, isFeatureEnabled } from '../../core/ledger.ts';
import { getCardAvailableLimitHKD, getCardInstallmentReservedHKD } from '../../core/cards.ts';
import { evaluateHoldingPnL, getTickerInfo, isHKStampExemptETF, mergeHoldingsByTicker } from '../../core/stocks.ts';
import { computeReconcileSummary } from '../../core/reconcile.ts';
import { escapeHtml, formatMoney, getCurrencyRate } from '../../core/money.ts';
import { resolveLanguage, t } from '../../core/i18n.ts';
import { accountTypeIcon, svgIcon } from '../icons.ts';

export function renderAssetsView(state: LedgerState): string {
  const hide = state.hideBalance;
  const stocksEnabled = isFeatureEnabled(state, 'stocks');
  const cardAdvisorEnabled = isFeatureEnabled(state, 'cardAdvisor');
  const sub: AssetsSubTab = !stocksEnabled && state.assetsSubTab === 'stocks' ? 'accounts' : state.assetsSubTab;

  let content = '';
  if (sub === 'accounts') {
    const accCards =
      state.accounts.length === 0
        ? `<div class="card empty-inline">尚未建立戶口，點擊右上角「+ 新增戶口」。</div>`
        : `<div class="grid-2">
            ${state.accounts
              .map((a) => {
                const ccy = accountCurrency(a);
                const fx = getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides);
                const hkdVal = a.balance * (fx || 0);
                const rec = computeReconcileSummary(state, `acc:${a.id}`);
                const typeLabel =
                  a.type === 'loan'
                    ? '貸款負債'
                    : a.type === 'broker'
                    ? '證券戶口'
                    : a.type === 'wallet'
                    ? '電子錢包'
                    : a.type === 'cash'
                    ? '現金'
                    : a.type === 'deposit'
                    ? '定期存款'
                    : a.type === 'mpf'
                    ? 'MPF 強積金'
                    : '銀行戶口';
                const extraMeta =
                  a.type === 'deposit'
                    ? `${a.interestRateApr ? ` · ${a.interestRateApr}% APR` : ''}${a.maturityDate ? ` · 到期 ${a.maturityDate}` : ''}`
                    : a.type === 'mpf' && a.mpfTrustee
                    ? ` · ${escapeHtml(a.mpfTrustee)}`
                    : '';
                return `
                  <div class="card stack-sm">
                    <div class="row-between">
                      <div class="row-gap">
                        <span class="acc-icon-badge" aria-hidden="true">${accountTypeIcon(a.type, 'md')}</span>
                        <div>
                          <div style="font-weight:800;font-size:14.5px">${escapeHtml(a.name)}</div>
                          <div class="muted">${typeLabel} · ${escapeHtml(ccy)}${extraMeta}</div>
                        </div>
                      </div>
                      <div style="text-align:right">
                        <div class="tabular-nums" style="font-size:17px;font-weight:800;color:${a.type === 'loan' ? 'var(--danger)' : 'var(--text-primary)'}">
                          ${formatMoney(a.balance, { hideBalance: hide, currency: ccy })}
                        </div>
                        ${ccy !== 'HKD' ? `<div class="muted tabular-nums">≈ ${formatMoney(hkdVal, { hideBalance: hide })}</div>` : ''}
                      </div>
                    </div>
                    <div class="row-between" style="padding-top:8px;border-top:1px solid var(--border-subtle);flex-wrap:wrap">
                      <span class="muted">已核對 ${rec.reconciledCount} · 未對帳 ${rec.unreconciledCount}</span>
                      <div class="row-gap">
                        <button type="button" class="btn btn-sm btn-secondary" data-filter-account="acc:${escapeHtml(a.id)}">流水</button>
                        <button type="button" class="btn btn-sm btn-secondary" data-open-reconcile="acc:${escapeHtml(a.id)}">對帳</button>
                        <button type="button" class="btn btn-sm btn-secondary" data-edit-account="${escapeHtml(a.id)}">管理</button>
                      </div>
                    </div>
                  </div>`;
              })
              .join('')}
          </div>`;

    content = `
      <div class="row-between">
        <h2 class="section-title">戶口、定期、MPF 與貸款（${state.accounts.length}）</h2>
        <button type="button" class="btn btn-sm btn-primary" data-action="open-add-account">+ 新增戶口</button>
      </div>
      ${accCards}
    `;
  } else if (sub === 'cards') {
    const cardsHtml =
      state.creditCards.length === 0
        ? `<div class="card empty-inline">尚未新增信用卡，點擊右上角「+ 新增信用卡」。</div>`
        : `<div class="grid-2">
            ${state.creditCards
              .map((c) => {
                const avail = getCardAvailableLimitHKD(c, state.installmentPlans);
                const reserved = getCardInstallmentReservedHKD(c.id, state.installmentPlans);
                const rec = computeReconcileSummary(state, `card:${c.id}`);
                const isMiles = c.rewardUnit === '飛行里數';
                const rewardText = isMiles
                  ? `${hide ? '••••' : c.milesBalance.toLocaleString('en-HK')} 里（$${c.hkdPerMile}/里）`
                  : `${formatMoney(c.rebateBalance, { hideBalance: hide })} 回贈`;
                return `
                  <div class="stack-sm">
                    <div class="credit-card-tile ${escapeHtml(c.theme || 'card-indigo')}" data-edit-card="${escapeHtml(c.id)}" role="button" tabindex="0" aria-label="管理信用卡 ${escapeHtml(c.name)}">
                      <div class="row-between">
                        <div>
                          <div style="font-size:11px;opacity:0.8">${escapeHtml(c.bank)}</div>
                          <div style="font-size:16px;font-weight:800">${escapeHtml(c.name)} <small style="opacity:0.75">•••• ${escapeHtml(c.last4)}</small></div>
                        </div>
                        <span class="badge" style="background:hsla(0,0%,100%,0.16);color:#fff">${escapeHtml(c.rewardUnit)}</span>
                      </div>
                      <div class="form-grid-2" style="margin-top:16px">
                        <div>
                          <div style="font-size:11px;opacity:0.75">已出／未出卡數</div>
                          <div class="tabular-nums" style="font-size:16px;font-weight:800">${formatMoney(c.billedAmount + c.unbilledAmount, { hideBalance: hide })}</div>
                        </div>
                        <div style="text-align:right">
                          <div style="font-size:11px;opacity:0.75">可用信用額${reserved > 0 ? '（已扣分期）' : ''}</div>
                          <div class="tabular-nums" style="font-size:16px;font-weight:800">${formatMoney(avail, { hideBalance: hide })}</div>
                        </div>
                      </div>
                      <div class="row-between" style="margin-top:12px;padding-top:10px;border-top:1px solid hsla(0,0%,100%,0.16);font-size:11px">
                        <span>截數 ${c.statementDay} 號 · 還款 ${c.dueDay} 號${c.fxFeeRate ? ` · 外幣費 ${(c.fxFeeRate * 100).toFixed(2)}%` : ''}</span>
                        <strong>${rewardText}</strong>
                      </div>
                    </div>
                    <div class="card stack-sm" style="padding:10px 14px;gap:8px">
                      <div class="row-between" style="flex-wrap:wrap;gap:6px">
                        <span class="muted inline-icon-label">${c.lockedStatementDate ? `${svgIcon('lock', 'xs')}<span>結單鎖至 ${c.lockedStatementDate}</span>` : `已出 ${formatMoney(c.billedAmount, { hideBalance: hide })} · 未對帳 ${rec.unreconciledCount} 筆`}</span>
                        <div class="row-gap" style="gap:6px">
                          <button type="button" class="btn btn-sm btn-primary" data-quick-card-tx="repay|${escapeHtml(c.id)}">還款</button>
                          <button type="button" class="btn btn-sm btn-secondary" data-quick-card-tx="cashout|${escapeHtml(c.id)}">套現</button>
                          ${!isMiles && c.rebateBalance > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-open-card-redeem="${escapeHtml(c.id)}">兌換</button>` : ''}
                          <button type="button" class="btn btn-sm btn-secondary" data-open-card-rules="${escapeHtml(c.id)}">規則 (${c.rules.length})</button>
                          ${c.unbilledAmount > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-card-rollover="${escapeHtml(c.id)}">結轉</button>` : ''}
                        </div>
                      </div>
                      <div class="row-gap" style="flex-wrap:wrap;gap:6px;padding-top:6px;border-top:1px solid var(--border-subtle)">
                        <button type="button" class="btn btn-sm btn-secondary" data-filter-account="card:${escapeHtml(c.id)}">流水</button>
                        <button type="button" class="btn btn-sm btn-secondary" data-open-reconcile="card:${escapeHtml(c.id)}">對帳</button>
                        <button type="button" class="btn btn-sm btn-secondary" data-card-due-reminder="${escapeHtml(c.id)}" title="加入每月還款日日曆提醒 (.ics)">${svgIcon('calendar', 'xs')}<span>提醒</span></button>
                        <button type="button" class="btn btn-sm btn-secondary" data-lock-statement="${escapeHtml(c.id)}">${c.lockedStatementDate ? '解鎖' : '鎖定'}</button>
                        <button type="button" class="btn btn-sm btn-secondary" data-edit-card="${escapeHtml(c.id)}">設定</button>
                      </div>
                    </div>
                  </div>`;
              })
              .join('')}
          </div>`;

    const activePlans = state.installmentPlans.filter((p) => p.enabled);
    const plansHtml =
      activePlans.length === 0
        ? ''
        : `
        <div class="card stack-sm">
          <div class="row-between">
            <h3 class="section-title">進行中信用卡免息分期（${activePlans.length}）</h3>
          </div>
          ${activePlans
            .map((p) => {
              const card = state.creditCards.find((c) => c.id === p.cardId);
              const pct = Math.round((p.postedMonths / Math.max(1, p.totalMonths)) * 100);
              return `
                <div class="stack-sm" style="gap:6px;padding:8px 0;border-bottom:1px solid var(--border-subtle)">
                  <div class="row-between" style="font-size:13px;flex-wrap:wrap">
                    <span><strong>${escapeHtml(p.title)}</strong> <span class="muted">· ${escapeHtml(card?.name || '')}</span></span>
                    <div class="row-gap">
                      <span class="tabular-nums">每期 ${formatMoney(p.monthlyAmountHKD, { hideBalance: hide })}（${p.postedMonths}/${p.totalMonths} 期）</span>
                      <button type="button" class="btn btn-sm btn-secondary" data-settle-installment="${escapeHtml(p.id)}">提早清還</button>
                    </div>
                  </div>
                  <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                </div>`;
            })
            .join('')}
        </div>`;

    content = `
      <div class="row-between" style="flex-wrap:wrap;gap:8px">
        <h2 class="section-title">香港信用卡與分期（${state.creditCards.length}）</h2>
        <div class="row-gap" style="flex-wrap:wrap;gap:6px">
          ${cardAdvisorEnabled && state.creditCards.length > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-action="open-card-advisor">${svgIcon('award', 'xs')}<span>精明揀卡</span></button>` : ''}
          <button type="button" class="btn btn-sm btn-secondary" data-action="open-add-installment">+ 新增免息分期</button>
          <button type="button" class="btn btn-sm btn-primary" data-action="open-add-card">+ 新增信用卡</button>
        </div>
      </div>
      ${cardsHtml}
      ${plansHtml}
    `;
  } else {
    const viewMode = state.stockViewMode;
    const accName = (id: string) => state.accounts.find((a) => a.id === id)?.name || '未指定券商';
    const list =
      viewMode === 'merged'
        ? mergeHoldingsByTicker(state.holdings)
        : state.holdings.map((h) => ({ ...h, _accIds: h.accountId ? [h.accountId] : [], _lotCount: 1 }));

    const costMethod = state.generalSettings.stockCostMethod === 'average' ? 'average' : 'diluted';
    const costLabel = costMethod === 'diluted' ? '攤薄回本價' : '會計均價';

    const cardsHtml =
      list.length === 0
        ? `<div class="card empty-inline">尚未有任何證券持倉；點擊「+」選擇「股票」新增買入或股息。</div>`
        : `<div class="grid-2">
            ${list
              .map((h) => {
                const info = getTickerInfo(h.ticker);
                const ev = evaluateHoldingPnL(h, state.fxRates, state.fxManualOverrides, costMethod);
                const isMultiMerged = viewMode === 'merged' && h._lotCount > 1;
                const etfBadge =
                  info.market === 'HK' && isHKStampExemptETF(h.ticker, h.name)
                    ? `<span class="badge positive">免印花稅 ETF</span>`
                    : '';
                const divBadge =
                  Number(h.dividendTotalHKD || 0) > 0
                    ? `<span class="badge warning">已派息 ${formatMoney(h.dividendTotalHKD || 0, { hideBalance: hide })}</span>`
                    : '';
                return `
                  <div class="card stack-sm">
                    <div class="row-between">
                      <div>
                        <div class="row-gap">
                          <span class="badge info">${escapeHtml(info.label)}</span>
                          <strong>${escapeHtml(h.name)}</strong>
                          ${etfBadge}${divBadge}
                        </div>
                        <div class="muted mono" style="margin-top:3px">
                          ${escapeHtml(h.ticker)} · ${hide ? '••••' : h.shares} 股 · ${isMultiMerged ? `${h._lotCount} 個券商倉` : escapeHtml(accName(h.accountId))}
                        </div>
                      </div>
                      <div style="text-align:right">
                        <div class="tabular-nums" style="font-size:16px;font-weight:800">${ev.valuationMissing ? '待核對匯率' : formatMoney(ev.marketValueHKD, { hideBalance: hide })}</div>
                        <div class="tabular-nums" style="font-size:12px;font-weight:700;color:${ev.totalPnLHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">
                          ${ev.valuationMissing ? '—' : `${formatMoney(ev.totalPnLHKD, { showSign: true, hideBalance: hide })} (${ev.pnlPct >= 0 ? '+' : ''}${ev.pnlPct}%)`}
                        </div>
                      </div>
                    </div>
                    ${
                      h.currency !== 'HKD' && !ev.valuationMissing
                        ? `
                      <div class="row-between" style="font-size:11px;padding:7px 10px;border-radius:10px;background:var(--bg-surface-muted)">
                        <span>股價損益 <strong class="tabular-nums" style="color:${ev.pricePnLHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(ev.pricePnLHKD, { showSign: true, hideBalance: hide })}</strong></span>
                        <span>匯兌損益 <strong class="tabular-nums" style="color:${ev.fxPnLHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(ev.fxPnLHKD, { showSign: true, hideBalance: hide })}</strong></span>
                      </div>`
                        : ''
                    }
                    <div class="row-between muted tabular-nums" style="font-size:12px">
                      <span>現價 ${hide ? '••••' : `${h.currency} ${h.currentPrice.toFixed(2)}`}</span>
                      <span>${costLabel} ${hide ? '••••' : `${h.currency} ${ev.unitCostOrig.toFixed(2)}`}</span>
                    </div>
                    <div class="row-between" style="padding-top:8px;border-top:1px solid var(--border-subtle);flex-wrap:wrap;gap:6px">
                      ${
                        isMultiMerged
                          ? `<button type="button" class="btn btn-sm btn-secondary btn-block" data-switch-by-account="${escapeHtml(h.ticker)}">分佈於 ${h._lotCount} 個券商 · 切換按券商編輯</button>`
                          : `
                            <div class="row-gap" style="flex-wrap:wrap;gap:6px">
                              <button type="button" class="btn btn-sm btn-secondary" data-edit-holding="${escapeHtml(h.ticker)}|${escapeHtml(h.accountId)}">編輯持倉</button>
                              <button type="button" class="btn btn-sm btn-secondary" data-update-price="${escapeHtml(h.ticker)}|${escapeHtml(h.accountId)}">更新現價</button>
                              <button type="button" class="btn btn-sm btn-secondary" data-open-split="${escapeHtml(h.ticker)}|${escapeHtml(h.accountId)}">拆股／合股</button>
                            </div>
                            <button type="button" class="btn btn-sm btn-danger-soft" data-zero-holding="${escapeHtml(h.ticker)}|${escapeHtml(h.accountId)}">歸零</button>
                          `
                      }
                    </div>
                  </div>`;
              })
              .join('')}
          </div>`;

    content = `
      <div class="row-between" style="flex-wrap:wrap;gap:8px">
        <h2 class="section-title">多券商證券持倉（${costMethod === 'diluted' ? '攤薄成本法' : '移動平均法'}）</h2>
        <div class="row-gap">
          ${state.holdings.some((h) => h.shares > 0) ? `<button type="button" class="btn btn-sm btn-secondary" data-action="open-batch-stock-prices">批次更新現價</button>` : ''}
          <div class="seg-tabs">
            <button type="button" class="seg-tab ${viewMode === 'merged' ? 'active' : ''}" data-stock-view="merged">合併檢視</button>
            <button type="button" class="seg-tab ${viewMode === 'byAccount' ? 'active' : ''}" data-stock-view="byAccount">按券商分倉</button>
          </div>
        </div>
      </div>
      ${cardsHtml}
    `;
  }

  const lang = resolveLanguage(state.generalSettings.language);
  const assetTabs: Array<[AssetsSubTab, string]> = [
    ['accounts', '戶口與貸款'],
    ['cards', '信用卡與分期'],
    ...(stocksEnabled ? ([['stocks', '證券持倉']] as Array<[AssetsSubTab, string]>) : []),
  ];
  return `
    <div class="stack-md">
      <div class="stack-sm">
        <h1 style="margin:0;font-size:20px;font-weight:800">${escapeHtml(t(lang, 'assetsTitle'))}</h1>
        <div class="seg-tabs seg-tabs-full" role="tablist" aria-label="資產子分類">
          ${assetTabs
            .map(
              ([k, label]) =>
                `<button type="button" class="seg-tab ${sub === k ? 'active' : ''}" data-assets-tab="${k}">${label}</button>`
            )
            .join('')}
        </div>
      </div>
      ${content}
    </div>
  `;
}
