import type { AccountType, AssetsSubTab, LedgerState } from '../../types/ledger.ts';
import {
  accountCurrency,
  computeAccountTotalHKD,
  computeNetWorthSummary,
  getAccountCurrencyBalances,
  isFeatureEnabled,
  isMultiCurrencyAccount,
} from '../../core/ledger.ts';
import { ACCOUNT_TYPE_ORDER, sortAccountsByType } from '../../core/accountCatalog.ts';
import { getCardAvailableLimitHKD, getCardInstallmentReservedHKD, stripBankPrefixFromCardName } from '../../core/cards.ts';
import { evaluateHoldingPnL, getTickerInfo, isHKStampExemptETF, mergeHoldingsByTicker } from '../../core/stocks.ts';
import { computeReconcileSummary } from '../../core/reconcile.ts';
import { escapeHtml, financeMoney, formatMoney, getLocalDateStr } from '../../core/money.ts';
import { displayAccountGroupName, displayBankName, displayCardName as localizeCardName, resolveLanguage, t, tr } from '../../core/i18n.ts';
import { accountTypeIcon, svgIcon } from '../icons.ts';

function accountTypeDisplayLabel(type: AccountType, lang: 'zh-HK' | 'en'): string {
  switch (type) {
    case 'loan':
      return tr(lang, '貸款負債', 'Loan');
    case 'broker':
      return tr(lang, '證券戶口', 'Brokerage');
    case 'wallet':
      return tr(lang, '電子錢包', 'E-Wallet');
    case 'cash':
      return tr(lang, '現金', 'Cash');
    case 'deposit':
      return tr(lang, '定期存款', 'Fixed Deposit');
    case 'mpf':
      return tr(lang, 'MPF 強積金', 'MPF');
    default:
      return tr(lang, '銀行戶口', 'Bank');
  }
}

export function renderAssetsView(state: LedgerState): string {
  const hide = state.hideBalance;
  const lang = resolveLanguage(state.generalSettings.language);
  const stocksEnabled = isFeatureEnabled(state, 'stocks');
  const cardAdvisorEnabled = isFeatureEnabled(state, 'cardAdvisor');
  const mpfDepositEnabled = isFeatureEnabled(state, 'mpfAndDeposit');
  const sub: AssetsSubTab = !stocksEnabled && state.assetsSubTab === 'stocks' ? 'accounts' : state.assetsSubTab;
  const todayISO = getLocalDateStr();

  let headerActionHtml = '';
  let content = '';

  if (sub === 'accounts') {
    const visibleAccounts = sortAccountsByType(
      state.accounts.filter((a) => {
        if (!mpfDepositEnabled && (a.type === 'deposit' || a.type === 'mpf') && Math.abs(Number(a.balance || 0)) < 0.01) {
          return false;
        }
        return true;
      })
    );

    headerActionHtml = `
      <div class="row-gap" style="gap:6px;flex-wrap:nowrap">
        <button type="button" class="btn btn-sm btn-secondary" data-action="open-account-groups-sheet">${tr(lang, '群組', 'Groups')}</button>
        <button type="button" class="btn btn-sm btn-primary" data-action="open-add-account">${escapeHtml(t(lang, 'addAccountBtn'))}</button>
      </div>
    `;

    const hasCustomGroups =
      (state.accountGroups || []).length > 0 && visibleAccounts.some((a) => Boolean(a.groupId));
    const groupedByType = !(hasCustomGroups && (state.accountGroups || []).length > 1);

    const renderAccountCard = (a: LedgerState['accounts'][number]) => {
      const ccy = accountCurrency(a);
      const multi = isMultiCurrencyAccount(a);
      const pocketMap = getAccountCurrencyBalances(a);
      const pocketEntries = Object.entries(pocketMap);
      const hkdVal = computeAccountTotalHKD(a, state.fxRates, state.fxManualOverrides);
      const rec = computeReconcileSummary(state, `acc:${a.id}`);
      const typeLabel = accountTypeDisplayLabel(a.type, lang);
      const isMaturedDeposit =
        a.type === 'deposit' && a.balance > 0 && Boolean(a.maturityDate && a.maturityDate <= todayISO);

      const metaParts: string[] = [];
      if (!groupedByType) metaParts.push(typeLabel);
      if (multi) {
        metaParts.push(`${tr(lang, '多幣種', 'Multi-CCY')} (${pocketEntries.map(([code]) => escapeHtml(code)).join(' / ')})`);
      } else if (ccy !== 'HKD') {
        metaParts.push(escapeHtml(ccy));
      }
      if (a.type === 'deposit') {
        if (a.interestRateApr) metaParts.push(`${a.interestRateApr}% APR`);
        if (a.maturityDate) metaParts.push(`${tr(lang, '到期', 'Matures')} ${escapeHtml(a.maturityDate)}`);
      } else if (a.type === 'mpf' && a.mpfTrustee) {
        metaParts.push(escapeHtml(a.mpfTrustee));
      }
      const metaLineHtml =
        metaParts.length > 0
          ? `<div class="muted" style="margin-top:2px">${metaParts.join(' · ')}</div>`
          : '';

      const pocketsStripHtml = multi
        ? `<div class="row-gap" style="flex-wrap:wrap;gap:6px;padding:7px 9px;border-radius:10px;background:var(--bg-surface-muted)">
            ${pocketEntries
              .map(
                ([code, amt]) =>
                  `<span class="badge tabular-nums" style="background:var(--bg-surface);border:1px solid var(--border-subtle);color:var(--text-primary)">${escapeHtml(code)} ${formatMoney(amt, { hideBalance: hide, currency: code === 'HKD' ? 'HKD' : code }).replace(`${code} `, '')}</span>`
              )
              .join('')}
          </div>`
        : '';

      const pendingBadge =
        rec.unreconciledCount > 0
          ? `<span class="badge warning tabular-nums">${tr(lang, `未對帳 ${rec.unreconciledCount}`, `${rec.unreconciledCount} pending`)}</span>`
          : '';

      return `
        <div class="card stack-sm asset-card-clickable" style="padding:13px 14px" data-edit-account="${escapeHtml(a.id)}" role="button" tabindex="0" aria-label="${tr(lang, '管理戶口', 'Manage account')} ${escapeHtml(a.name)}">
          <div class="acc-card-head">
            <div class="acc-card-left">
              <span class="acc-icon-badge" aria-hidden="true">${accountTypeIcon(a.type, 'md')}</span>
              <div class="acc-card-meta">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span class="acc-card-name">${escapeHtml(a.name)}</span>
                  ${isMaturedDeposit ? `<span class="badge warning">${tr(lang, '已到期', 'Matured')}</span>` : ''}
                  ${pendingBadge}
                </div>
                ${a.note ? `<div class="muted" style="font-size:11.5px;margin-top:2px;line-height:1.35">${escapeHtml(a.note)}</div>` : ''}
                ${metaLineHtml}
              </div>
            </div>
            <div class="acc-card-right">
              <div class="acc-card-bal">
                <div class="tabular-nums" style="font-size:16.5px;font-weight:800;white-space:nowrap;color:${a.type === 'loan' ? 'var(--danger)' : 'var(--text-primary)'}">
                  ${multi ? formatMoney(hkdVal, { hideBalance: hide }) : formatMoney(a.balance, { hideBalance: hide, currency: ccy })}
                </div>
                ${
                  multi
                    ? `<div class="muted" style="font-size:10.5px">${tr(lang, '折合港幣', 'Total HKD')}</div>`
                    : ccy !== 'HKD'
                    ? `<div class="muted tabular-nums" style="font-size:11px">≈ ${formatMoney(hkdVal, { hideBalance: hide })}</div>`
                    : ''
                }
              </div>
              <span class="asset-chevron" aria-hidden="true">${svgIcon('chevronRight', 'xs')}</span>
            </div>
          </div>
          ${pocketsStripHtml}
        </div>`;
    };

    const calcGroupTotalHKD = (members: LedgerState['accounts']) =>
      financeMoney(
        members.reduce((sum, a) => {
          const val = computeAccountTotalHKD(a, state.fxRates, state.fxManualOverrides);
          return sum + (a.type === 'loan' ? -Math.abs(val) : val);
        }, 0)
      );

    let accCards = '';
    if (visibleAccounts.length === 0) {
      accCards = `
        <div class="card empty-state-card">
          <div class="empty-state-icon">${svgIcon('bank', 'lg')}</div>
          <strong>${tr(lang, '尚未建立任何戶口', 'No accounts yet')}</strong>
          <p class="muted">${tr(lang, '建立你的主力銀行戶口、八達通、證券倉或定期存款開始追蹤資產。', 'Add your bank account, Octopus wallet, brokerage, or fixed deposit to start tracking.')}</p>
          <button type="button" class="btn btn-primary btn-sm" data-action="open-add-account">${escapeHtml(t(lang, 'addAccountBtn'))}</button>
        </div>`;
    } else if (!groupedByType) {
      const groupedSections: string[] = [];
      const usedIds = new Set<string>();
      for (const grp of state.accountGroups) {
        const members = sortAccountsByType(visibleAccounts.filter((a) => a.groupId === grp.id));
        if (members.length === 0) continue;
        members.forEach((m) => usedIds.add(m.id));
        const grpTotalHKD = calcGroupTotalHKD(members);
        groupedSections.push(`
          <div class="stack-sm">
            <div class="row-between" style="padding:2px 2px">
              <strong style="font-size:13px;color:var(--text-secondary)">${escapeHtml(displayAccountGroupName(grp.name, lang))}${lang === 'en' ? ` (${members.length})` : `（${members.length}）`}</strong>
              <span class="muted tabular-nums" style="font-size:12px">${formatMoney(grpTotalHKD, { hideBalance: hide })}</span>
            </div>
            <div class="grid-2">${members.map(renderAccountCard).join('')}</div>
          </div>`);
      }
      const ungrouped = sortAccountsByType(visibleAccounts.filter((a) => !usedIds.has(a.id)));
      if (ungrouped.length > 0) {
        groupedSections.push(`
          <div class="stack-sm">
            <div class="row-between" style="padding:2px 2px">
              <strong style="font-size:13px;color:var(--text-secondary)">${tr(lang, '其他戶口', 'Other Accounts')}${lang === 'en' ? ` (${ungrouped.length})` : `（${ungrouped.length}）`}</strong>
              <span class="muted tabular-nums" style="font-size:12px">${formatMoney(calcGroupTotalHKD(ungrouped), { hideBalance: hide })}</span>
            </div>
            <div class="grid-2">${ungrouped.map(renderAccountCard).join('')}</div>
          </div>`);
      }
      accCards = `<div class="stack-md">${groupedSections.join('')}</div>`;
    } else {
      const typeSections: string[] = [];
      for (const accType of ACCOUNT_TYPE_ORDER) {
        const members = visibleAccounts.filter((a) => a.type === accType);
        if (members.length === 0) continue;
        const secTotalHKD = calcGroupTotalHKD(members);
        typeSections.push(`
          <div class="stack-sm">
            <div class="row-between" style="padding:2px 2px">
              <strong style="font-size:13px;color:var(--text-secondary)">${accountTypeDisplayLabel(accType, lang)}${lang === 'en' ? ` (${members.length})` : `（${members.length}）`}</strong>
              <span class="muted tabular-nums" style="font-size:12px">${formatMoney(secTotalHKD, { hideBalance: hide })}</span>
            </div>
            <div class="grid-2">${members.map(renderAccountCard).join('')}</div>
          </div>`);
      }
      accCards = `<div class="stack-md">${typeSections.join('')}</div>`;
    }

    content = accCards;
  } else if (sub === 'cards') {
    headerActionHtml = `<button type="button" class="btn btn-sm btn-primary" data-action="open-add-card">${escapeHtml(t(lang, 'addCardBtn'))}</button>`;

    const totalCardDebtHKD = financeMoney(
      state.creditCards.reduce((sum, c) => sum + Math.max(0, c.billedAmount + c.unbilledAmount), 0)
    );

    const cardsHtml =
      state.creditCards.length === 0
        ? `<div class="card empty-state-card">
            <div class="empty-state-icon">${svgIcon('card', 'lg')}</div>
            <strong>${tr(lang, '尚未新增信用卡', 'No credit cards yet')}</strong>
            <p class="muted">${tr(lang, '內置香港 10 大銀行 16 張熱門卡範本，自動計回贈、里數、截數日與外幣手續費。', 'Includes 16 HK bank card presets with automatic cashback, miles, statement cycle & FX fee calculation.')}</p>
            <button type="button" class="btn btn-primary btn-sm" data-action="open-add-card">${escapeHtml(t(lang, 'addCardBtn'))}</button>
          </div>`
        : `<div class="grid-2">
            ${state.creditCards
              .map((c) => {
                const avail = getCardAvailableLimitHKD(c, state.installmentPlans);
                const reserved = getCardInstallmentReservedHKD(c.id, state.installmentPlans);
                const rec = computeReconcileSummary(state, `card:${c.id}`);
                const isMiles = c.rewardUnit === '飛行里數';
                const rewardText = isMiles
                  ? lang === 'en'
                    ? `${hide ? '••••' : c.milesBalance.toLocaleString('en-HK')} mi ($${c.hkdPerMile}/mi)`
                    : `${hide ? '••••' : c.milesBalance.toLocaleString('en-HK')} 里（$${c.hkdPerMile}/里）`
                  : `${formatMoney(c.rebateBalance, { hideBalance: hide })} ${tr(lang, '回贈', 'Rebate')}`;

                const displayCardName = localizeCardName(stripBankPrefixFromCardName(c.bank, c.name), lang);
                const bankLabel = displayBankName(c.bank, lang);
                const currentBalance = financeMoney(c.billedAmount + c.unbilledAmount);
                const usedLimit = Math.max(0, financeMoney(c.limit - avail));
                const utilPct = c.limit > 0 ? Math.min(100, Math.max(0, Math.round((usedLimit / c.limit) * 100))) : 0;
                const utilToneClass = utilPct >= 95 ? 'danger' : utilPct >= 80 ? 'warn' : '';
                const dateHint =
                  reserved > 0
                    ? tr(lang, '已扣分期', 'Net of inst.')
                    : c.fxFeeRate === 0
                    ? tr(lang, '免外幣費', '0% FX')
                    : '';

                return `
                  <div class="credit-card-tile card-clickable ${escapeHtml(c.theme || 'card-indigo')}" data-edit-card="${escapeHtml(c.id)}" role="button" tabindex="0" aria-label="${tr(lang, '管理信用卡', 'Manage card')} ${escapeHtml(displayCardName)}">
                    <div class="row-between" style="align-items:center;gap:8px">
                      <span style="font-size:11px;opacity:0.84;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(bankLabel)}</span>
                      ${
                        c.lockedStatementDate || rec.unreconciledCount > 0
                          ? `<div class="row-gap" style="gap:5px;flex-shrink:0">
                              ${c.lockedStatementDate ? `<span class="badge" style="background:hsla(0,0%,100%,0.22);color:#fff" title="${tr(lang, `已鎖定至 ${c.lockedStatementDate}`, `Locked to ${c.lockedStatementDate}`)}">${svgIcon('lock', 'xs')}</span>` : ''}
                              ${rec.unreconciledCount > 0 ? `<span class="badge tabular-nums" style="background:hsla(38,95%,54%,0.28);color:#fff">${tr(lang, `未對帳 ${rec.unreconciledCount}`, `${rec.unreconciledCount} pending`)}</span>` : ''}
                            </div>`
                          : ''
                      }
                    </div>
                    <div class="cc-title-row">
                      <span class="cc-card-name" title="${escapeHtml(displayCardName)}">${escapeHtml(displayCardName)}</span>
                      <span class="cc-last4 tabular-nums">•••• ${escapeHtml(c.last4)}</span>
                    </div>
                    <div class="form-grid-2" style="margin-top:13px">
                      <div>
                        <div style="font-size:11px;opacity:0.78">${tr(lang, '現時結欠', 'Current Balance')}</div>
                        <div class="tabular-nums" style="font-size:18px;font-weight:800;line-height:1.2;margin-top:2px">${formatMoney(currentBalance, { hideBalance: hide })}</div>
                      </div>
                      <div style="text-align:right">
                        <div style="font-size:11px;opacity:0.78">${tr(lang, '結單應繳結欠', 'Statement Due')}</div>
                        <div class="tabular-nums" style="font-size:18px;font-weight:800;line-height:1.2;margin-top:2px;${c.billedAmount <= 0 ? 'opacity:0.72' : ''}">${formatMoney(c.billedAmount, { hideBalance: hide })}</div>
                      </div>
                    </div>
                    <div class="cc-util-row" title="${tr(lang, `信用額使用率 ${utilPct}%`, `Credit utilization ${utilPct}%`)}">
                      <div class="cc-util-track" role="progressbar" aria-valuenow="${utilPct}" aria-valuemin="0" aria-valuemax="100" aria-label="${tr(lang, '信用額使用率', 'Credit utilization')}">
                        <div class="cc-util-fill ${utilToneClass}" style="width:${utilPct}%"></div>
                      </div>
                      <span class="cc-util-avail tabular-nums">${tr(lang, '可用信用額', 'Avail')} ${formatMoney(avail, { hideBalance: hide })}</span>
                    </div>
                    <div class="cc-dates-row">
                      <span>${tr(lang, `截數日 ${c.statementDay} 號 · 還款日 ${c.dueDay} 號`, `Stmt Day ${c.statementDay} · Due Day ${c.dueDay}`)}</span>
                      ${dateHint ? `<span style="opacity:0.9">${dateHint}</span>` : ''}
                    </div>
                    <div class="cc-footer-row">
                      <strong class="tabular-nums" style="font-size:13.5px;font-weight:800;letter-spacing:0.01em">${rewardText}</strong>
                      <span style="display:inline-flex;align-items:center;opacity:0.72" aria-hidden="true">${svgIcon('chevronRight', 'xs')}</span>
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
            <h3 class="section-title">${tr(lang, `進行中信用卡免息分期（${activePlans.length}）`, `Active 0% Installments (${activePlans.length})`)}</h3>
          </div>
          ${activePlans
            .map((p) => {
              const card = state.creditCards.find((c) => c.id === p.cardId);
              const pct = Math.round((p.postedMonths / Math.max(1, p.totalMonths)) * 100);
              return `
                <div class="stack-sm" style="gap:6px;padding:8px 0;border-bottom:1px solid var(--border-subtle)">
                  <div class="row-between" style="font-size:13px;flex-wrap:wrap">
                    <span><strong>${escapeHtml(p.title)}</strong> <span class="muted">· ${escapeHtml(card ? localizeCardName(card.name, lang) : '')}</span></span>
                    <div class="row-gap">
                      <span class="tabular-nums">${tr(lang, '每期', 'Monthly')} ${formatMoney(p.monthlyAmountHKD, { hideBalance: hide })} (${p.postedMonths}/${p.totalMonths})</span>
                      <button type="button" class="btn btn-sm btn-secondary" data-settle-installment="${escapeHtml(p.id)}">${tr(lang, '提早清還', 'Early Settle')}</button>
                    </div>
                  </div>
                  <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                </div>`;
            })
            .join('')}
        </div>`;

    content = `
      <div class="row-between" style="gap:8px;flex-wrap:wrap">
        <span class="muted tabular-nums" style="font-weight:700">${
          state.creditCards.length > 0
            ? tr(
                lang,
                `共 ${state.creditCards.length} 張 · 總結欠 ${formatMoney(totalCardDebtHKD, { hideBalance: hide })}`,
                `${state.creditCards.length} cards · Total ${formatMoney(totalCardDebtHKD, { hideBalance: hide })}`
              )
            : tr(lang, '共 0 張信用卡', '0 credit cards')
        }</span>
        <div class="row-gap" style="gap:6px">
          ${state.creditCards.length > 1 ? `<button type="button" class="btn btn-sm btn-secondary" data-action="open-sort-cards">${svgIcon('sort', 'xs')}<span>${tr(lang, '排序', 'Sort')}</span></button>` : ''}
          ${cardAdvisorEnabled && state.creditCards.length > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-action="open-card-advisor">${svgIcon('award', 'xs')}<span>${escapeHtml(t(lang, 'cardAdvisorBtn'))}</span></button>` : ''}
          <button type="button" class="btn btn-sm btn-secondary" data-action="open-add-installment">${escapeHtml(t(lang, 'addInstallmentBtn'))}</button>
        </div>
      </div>
      ${cardsHtml}
      ${plansHtml}
    `;
  } else {
    const viewMode = state.stockViewMode;
    const hideZero = Boolean(state.hideZeroHoldings);
    const nw = computeNetWorthSummary(state);
    const unrealizedHKD = financeMoney(nw.stockPricePnLHKD + nw.stockFxPnLHKD);
    const realizedHKD = financeMoney(state.realizedStockPnL || 0);
    const divTotalHKD = financeMoney(state.totalDividendHKD || 0);

    const accName = (id: string) => state.accounts.find((a) => a.id === id)?.name || tr(lang, '未指定券商', 'Unassigned');
    const rawList =
      viewMode === 'merged'
        ? mergeHoldingsByTicker(state.holdings)
        : state.holdings.map((h) => ({ ...h, _accIds: h.accountId ? [h.accountId] : [], _lotCount: 1 }));
    const zeroCount = rawList.filter((h) => Number(h.shares || 0) <= 0).length;
    const list = hideZero ? rawList.filter((h) => Number(h.shares || 0) > 0) : rawList;

    const costMethod = state.generalSettings.stockCostMethod === 'average' ? 'average' : 'diluted';
    const costLabel = costMethod === 'diluted' ? tr(lang, '攤薄回本價', 'Diluted Avg') : tr(lang, '會計均價', 'Weighted Avg');
    const hasActiveHoldings = state.holdings.some((h) => h.shares > 0);
    const liveQuotesEnabled = isFeatureEnabled(state, 'liveStockQuotes');
    const quoteUpdatedLabel = state.stockQuotesUpdatedAt
      ? tr(
          lang,
          `更新 ${state.stockQuotesUpdatedAt.replace('T', ' ').slice(5, 16)}`,
          `Updated ${state.stockQuotesUpdatedAt.replace('T', ' ').slice(5, 16)}`
        )
      : '';

    headerActionHtml =
      hasActiveHoldings && liveQuotesEnabled
        ? `<button type="button" class="btn btn-sm btn-primary" data-action="auto-update-all-stock-prices">${svgIcon('refresh', 'xs')}<span>${tr(lang, '更新現價', 'Refresh')}</span></button>`
        : '';

    const portfolioStripHtml =
      state.holdings.length > 0 || realizedHKD !== 0 || divTotalHKD > 0
        ? `
        <div class="portfolio-hero">
          <div class="row-between" style="align-items:flex-start;gap:8px">
            <div>
              <div class="muted" style="font-size:11.5px">${tr(lang, '證券總市值 (HKD)', 'Portfolio Value (HKD)')}</div>
              <div class="row-gap" style="gap:8px;margin-top:3px;align-items:baseline">
                <strong class="tabular-nums" style="font-size:22px;font-weight:800;letter-spacing:-0.02em">${formatMoney(nw.stockHKD, { hideBalance: hide })}</strong>
                <span class="badge ${unrealizedHKD >= 0 ? 'positive' : 'danger'} tabular-nums">${tr(lang, '未實現', 'Unrlzd')} ${formatMoney(unrealizedHKD, { showSign: true, hideBalance: hide })}</span>
              </div>
            </div>
            <div style="text-align:right;flex-shrink:0">
              <span class="badge">${costMethod === 'diluted' ? tr(lang, '攤薄成本法', 'Diluted') : tr(lang, '移動平均法', 'Weighted')}</span>
              ${quoteUpdatedLabel ? `<div class="muted tabular-nums" style="font-size:10px;margin-top:4px">${escapeHtml(quoteUpdatedLabel)}</div>` : ''}
            </div>
          </div>
          <div class="portfolio-sub-grid">
            <div>
              <div class="muted" style="font-size:11px">${tr(lang, '累計已實現損益', 'Realized P&L')}</div>
              <strong class="tabular-nums" style="font-size:14.5px;color:${realizedHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(realizedHKD, { showSign: true, hideBalance: hide })}</strong>
            </div>
            <div>
              <div class="muted" style="font-size:11px">${tr(lang, '累計已收股息', 'Total Dividends')}</div>
              <strong class="tabular-nums" style="font-size:14.5px;color:var(--positive)">${formatMoney(divTotalHKD, { showSign: true, hideBalance: hide })}</strong>
            </div>
          </div>
        </div>`
        : '';

    const cardsHtml =
      list.length === 0
        ? `<div class="card empty-state-card">
            <div class="empty-state-icon">${svgIcon('broker', 'lg')}</div>
            <strong>${zeroCount > 0 && hideZero ? tr(lang, `已隱藏 ${zeroCount} 隻已清倉股票`, `${zeroCount} zero-share holdings hidden`) : tr(lang, '尚未有任何證券持倉', 'No equity holdings yet')}</strong>
            <p class="muted">${tr(lang, '點擊「+」選擇「股票」新增港美歐股買入／股息，或於證券戶口補錄現有持股。', 'Tap + → Stocks to record HK/US/EU trades or dividends, or add existing holdings in your broker account.')}</p>
          </div>`
        : `<div class="grid-2">
            ${list
              .map((h) => {
                const info = getTickerInfo(h.ticker);
                const ev = evaluateHoldingPnL(h, state.fxRates, state.fxManualOverrides, costMethod);
                const isMultiMerged = viewMode === 'merged' && h._lotCount > 1;
                const holdKey = `${h.ticker}|${h.accountId}`;
                const etfBadge =
                  info.market === 'HK' && isHKStampExemptETF(h.ticker, h.name)
                    ? `<span class="badge positive">${tr(lang, '免印花稅 ETF', '0% Stamp ETF')}</span>`
                    : '';
                const divBadge =
                  Number(h.dividendTotalHKD || 0) > 0
                    ? `<span class="badge warning">${tr(lang, '已派息', 'Div')} ${formatMoney(h.dividendTotalHKD || 0, { hideBalance: hide })}</span>`
                    : '';
                const dayChgPct =
                  Number(h.prevClose || 0) > 0 && Number(h.currentPrice || 0) > 0
                    ? Number((((h.currentPrice - Number(h.prevClose)) / Number(h.prevClose)) * 100).toFixed(2))
                    : null;
                const dayBadge =
                  dayChgPct != null
                    ? `<span class="badge ${dayChgPct >= 0 ? 'positive' : 'danger'} tabular-nums">${tr(lang, '今日', '1D')} ${dayChgPct >= 0 ? '+' : ''}${dayChgPct}%</span>`
                    : '';
                const cardActionAttr = isMultiMerged
                  ? `data-switch-by-account="${escapeHtml(h.ticker)}"`
                  : `data-edit-holding="${escapeHtml(holdKey)}"`;
                return `
                  <div class="card stack-sm asset-card-clickable" style="padding:13px 14px" ${cardActionAttr} role="button" tabindex="0" aria-label="${tr(lang, '管理持倉', 'Manage holding')} ${escapeHtml(h.name)}">
                    <div class="holding-head">
                      <div class="holding-left">
                        <div class="row-gap" style="gap:6px;flex-wrap:wrap">
                          <span class="badge info">${escapeHtml(lang === 'en' ? `${info.market} Stocks` : info.label)}</span>
                          <strong style="font-size:14.5px">${escapeHtml(h.name)}</strong>
                          ${dayBadge}${etfBadge}${divBadge}
                        </div>
                        <div class="muted mono holding-meta-line">
                          ${escapeHtml(h.ticker)} · ${hide ? '••••' : h.shares} ${tr(lang, '股', 'sh')} · ${isMultiMerged ? tr(lang, `${h._lotCount} 個券商倉`, `${h._lotCount} brokers`) : escapeHtml(accName(h.accountId))}
                        </div>
                      </div>
                      <div class="holding-right">
                        <div>
                          <div class="tabular-nums" style="font-size:16px;font-weight:800;white-space:nowrap">${ev.valuationMissing ? tr(lang, '待核對匯率', 'Check FX') : formatMoney(ev.marketValueHKD, { hideBalance: hide })}</div>
                          <div class="tabular-nums" style="font-size:12px;font-weight:700;white-space:nowrap;color:${ev.totalPnLHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">
                            ${ev.valuationMissing ? '—' : `${formatMoney(ev.totalPnLHKD, { showSign: true, hideBalance: hide })} (${ev.pnlPct >= 0 ? '+' : ''}${ev.pnlPct}%)`}
                          </div>
                        </div>
                        <span class="asset-chevron" aria-hidden="true">${svgIcon('chevronRight', 'xs')}</span>
                      </div>
                    </div>
                    ${
                      h.currency !== 'HKD' && !ev.valuationMissing
                        ? `
                      <div class="row-between" style="font-size:11px;padding:6px 10px;border-radius:10px;background:var(--bg-surface-muted)">
                        <span>${tr(lang, '股價損益', 'Price P&L')} <strong class="tabular-nums" style="color:${ev.pricePnLHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(ev.pricePnLHKD, { showSign: true, hideBalance: hide })}</strong></span>
                        <span>${tr(lang, '匯兌損益', 'FX P&L')} <strong class="tabular-nums" style="color:${ev.fxPnLHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(ev.fxPnLHKD, { showSign: true, hideBalance: hide })}</strong></span>
                      </div>`
                        : ''
                    }
                    <div class="holding-footer">
                      <div class="muted tabular-nums" style="font-size:11.5px;display:flex;flex-wrap:wrap;gap:4px 12px">
                        <span>${tr(lang, '現價', 'Price')} ${hide ? '••••' : `${h.currency} ${h.currentPrice.toFixed(2)}`}</span>
                        <span>${costLabel} ${hide ? '••••' : `${h.currency} ${ev.unitCostOrig.toFixed(2)}`}</span>
                      </div>
                      ${
                        isMultiMerged
                          ? `<span class="muted" style="font-size:11px;flex-shrink:0">${tr(lang, '按券商分倉管理', 'By broker')}</span>`
                          : ''
                      }
                    </div>
                  </div>`;
              })
              .join('')}
          </div>`;

    const legacyReviewHoldings = state.holdings.filter((h) => h.shares > 0 && h.legacyCostNeedsReview);
    const legacyReviewBanner =
      legacyReviewHoldings.length > 0
        ? `<div class="alert-banner warning">
            <div>
              <strong>${tr(lang, `有 ${legacyReviewHoldings.length} 隻由舊版遷移之外幣持倉待補填購入匯率`, `${legacyReviewHoldings.length} legacy foreign holding(s) need cost FX rate`)}</strong>
              <div class="muted" style="margin-top:2px">${tr(lang, '補填「購入時匯率」後即可準確計算港幣總市值與股價／匯兌浮盈拆解。', 'Enter the historical purchase FX rate to unlock accurate HKD cost basis and FX P&L attribution.')}</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-edit-holding="${escapeHtml(legacyReviewHoldings[0].ticker)}|${escapeHtml(legacyReviewHoldings[0].accountId)}">${tr(lang, `核對 ${legacyReviewHoldings[0].ticker}`, `Review ${legacyReviewHoldings[0].ticker}`)}</button>
          </div>`
        : '';

    content = `
      ${legacyReviewBanner}
      ${portfolioStripHtml}
      <div class="row-between" style="gap:8px;flex-wrap:wrap">
        <div class="seg-tabs">
          <button type="button" class="seg-tab ${viewMode === 'merged' ? 'active' : ''}" data-stock-view="merged">${tr(lang, '合併檢視', 'Merged')}</button>
          <button type="button" class="seg-tab ${viewMode === 'byAccount' ? 'active' : ''}" data-stock-view="byAccount">${tr(lang, '按券商分倉', 'By Broker')}</button>
        </div>
        <div class="row-gap" style="gap:6px">
          ${hasActiveHoldings ? `<button type="button" class="btn btn-sm btn-secondary" data-action="open-batch-stock-prices">${tr(lang, '批次改價', 'Manual Edit')}</button>` : ''}
          ${zeroCount > 0 ? `<button type="button" class="btn btn-sm ${hideZero ? 'btn-primary' : 'btn-secondary'}" data-action="toggle-hide-zero-holdings">${hideZero ? tr(lang, `顯示已清倉 (${zeroCount})`, `Show Closed (${zeroCount})`) : tr(lang, `隱藏零股 (${zeroCount})`, `Hide Zero (${zeroCount})`)}</button>` : ''}
        </div>
      </div>
      ${cardsHtml}
    `;
  }

  const assetTabs: Array<[AssetsSubTab, string]> = [
    ['accounts', t(lang, 'assetsTabAccounts')],
    ['cards', t(lang, 'assetsTabCards')],
    ...(stocksEnabled ? ([['stocks', t(lang, 'assetsTabStocks')]] as Array<[AssetsSubTab, string]>) : []),
  ];
  return `
    <div class="stack-md">
      <div class="stack-sm">
        <div class="row-between" style="gap:8px">
          <h1 style="margin:0;font-size:20px;font-weight:800">${escapeHtml(t(lang, 'assetsTitle'))}</h1>
          ${headerActionHtml}
        </div>
        <div class="seg-tabs seg-tabs-full" role="tablist" aria-label="${tr(lang, '資產子分類', 'Asset categories')}">
          ${assetTabs
            .map(
              ([k, label]) =>
                `<button type="button" role="tab" aria-selected="${sub === k ? 'true' : 'false'}" class="seg-tab ${sub === k ? 'active' : ''}" data-assets-tab="${k}">${escapeHtml(label)}</button>`
            )
            .join('')}
        </div>
      </div>
      ${content}
    </div>
  `;
}
