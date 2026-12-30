import type { LedgerState, RecurringFrequency, SplitCategoryItem, Transaction } from '../../types/ledger.ts';
import type { AppContext } from './sheetManager.ts';
import {
  displayBankName,
  displayCardName,
  displayCategory,
  displayCurrencyName,
  displayFrequency,
  displaySubcategory,
  resolveLanguage,
  tr,
} from '../../core/i18n.ts';
import {
  createUniqueId,
  escapeHtml,
  evalSafeAmountExpression,
  financeMoney,
  formatCrossFxQuote,
  formatMoney,
  getActiveCurrencies,
  getCurrencyRate,
  getLocalDateStr,
  parseFormAmount,
} from '../../core/money.ts';
import {
  commitTransaction,
  duplicateTransaction,
  editTransaction,
  ensureCustomCategory,
  getAccountCurrencies,
  getAccountCurrencyBalances,
  isFeatureEnabled,
  isMultiCurrencyAccount,
  softDeleteTransaction,
} from '../../core/ledger.ts';
import { computeCardRebate } from '../../core/cards.ts';
import { getBrokerFeeQuote, getTickerInfo, isHKStampExemptETF, lookupStockName, normalizeTicker, rememberStockName } from '../../core/stocks.ts';
import { fetchLiveStockQuote } from '../../core/liveQuotes.ts';
import { addRecurringDate, saveRecurringSchedule } from '../../core/recurring.ts';
import { buildMerchantMemory, findMerchantMemory, settleSplitBillPeerShare } from '../../core/merchantMemory.ts';
import { compressReceiptImageToWebP } from '../../core/storage.ts';
import { triggerHapticLight } from '../../platform/bridge.ts';
import { accountTypeTag, svgIcon } from '../icons.ts';
import { openCardAdvisorSheet } from './entitySheets.ts';
import { buildTxFormOptionGroups, openReceiptLightbox } from './txFormHelpers.ts';

function displayStockMarketLabel(info: { market: string; label: string }, lang: 'zh-HK' | 'en'): string {
  if (lang !== 'en') return info.label;
  return `${info.market} Stock`;
}

function displayRebateRuleName(ruleName: string, lang: 'zh-HK' | 'en'): string {
  if (lang !== 'en' || !ruleName) return ruleName;
  if (/^基本\s*/.test(ruleName)) {
    return ruleName.replace(/^基本\s*/, 'Base ').replace(/\/里/g, '/mi');
  }
  if (/[\u4e00-\u9fff]/.test(ruleName)) {
    const mileMatch = ruleName.match(/\$?\d+(?:\.\d+)?\s*\/\s*里/);
    if (mileMatch) return `Promo ${mileMatch[0].replace(/\s*\/\s*里/, '/mi')}`;
    const pctMatch = ruleName.match(/\d+(?:\.\d+)?%/);
    if (pctMatch) return `Promo ${pctMatch[0]}`;
    return 'Promo Rule';
  }
  return ruleName;
}

export interface AddTxInitialOptions {
  mode?: 'expense' | 'income' | 'transfer' | 'repay' | 'cashout' | 'stock';
  cardId?: string;
  accountId?: string;
  inAccountFx?: boolean;
  amount?: number;
  title?: string;
  category?: string;
  currency?: string;
}

export function openAddTxSheet(
  ctx: AppContext,
  preset?: LedgerState['quickTemplates'][number],
  initialOpts?: AddTxInitialOptions
): void {
  const state = ctx.getState();
  const lang = resolveLanguage(state.generalSettings.language);
  const stocksEnabled = isFeatureEnabled(state, 'stocks');
  const cardAdvisorEnabled = isFeatureEnabled(state, 'cardAdvisor');
  const tagsEnabled = isFeatureEnabled(state, 'tags');
  const notesEnabled = isFeatureEnabled(state, 'notes');
  const subEnabled = isFeatureEnabled(state, 'subscription');
  const splitCatEnabled = isFeatureEnabled(state, 'splitCategory');
  const receiptPhotosEnabled = isFeatureEnabled(state, 'receiptPhotos');
  const startMode = initialOpts?.mode || preset?.flowType || 'expense';
  const initCurrency = (initialOpts?.currency || preset?.originalCurrency || 'HKD').toUpperCase();
  const initAmount =
    initialOpts?.amount != null && Number.isFinite(initialOpts.amount) && initialOpts.amount > 0
      ? String(initialOpts.amount)
      : preset && Number(preset.amountOriginal) > 0
      ? String(preset.amountOriginal)
      : '';
  const initTitle = initialOpts?.title ?? preset?.title ?? '';

  const { accOpts, cardOpts, allAccOpts, rebateOffsetOpts, curOpts, presetTagChipsHtml } =
    buildTxFormOptionGroups(state, { initCurrency, tagsEnabled });
  const hasCashRebateCards = state.creditCards.some((c) => c.rewardUnit !== '飛行里數' && c.rebateBalance > 0);
  const hasPresetTags = Boolean(preset?.tags && preset.tags.length > 0);

  const modeTabs: Array<[string, string]> = [
    ['expense', tr(lang, '支出', 'Expense')],
    ['income', tr(lang, '收入', 'Income')],
    ['transfer', tr(lang, '轉帳', 'Transfer')],
    ['repay', tr(lang, '還卡數', 'Repay')],
    ['cashout', tr(lang, '套現', 'Cashout')],
    ...(stocksEnabled ? ([['stock', tr(lang, '股票', 'Stocks')]] as Array<[string, string]>) : []),
  ];

  const advisorHeaderBtnHtml = cardAdvisorEnabled
    ? `<button type="button" class="btn btn-sm ${startMode === 'expense' ? '' : 'hidden'}" data-open-advisor-from-tx title="${tr(lang, '精明揀卡軍師', 'Smart Card Advisor')}" aria-label="${tr(lang, '開啟精明揀卡軍師', 'Open Smart Card Advisor')}" style="background:var(--accent-soft);color:var(--accent-text);border:1px solid rgba(16,185,129,0.32);border-radius:999px;padding:4px 10px;font-size:11.5px;gap:4px">${svgIcon('award', 'xs')}<span>${tr(lang, '揀卡', 'Best Card')}</span></button>`
    : '';

  ctx.openSheet(
    tr(lang, '快速記帳', 'Quick Record'),
    `
      <form id="sheet-add-tx-form" class="stack-sm">
        <div class="seg-tabs seg-tabs-full">
          ${modeTabs
            .map(
              ([m, label]) =>
                `<button type="button" class="seg-tab ${startMode === m ? 'active' : ''}" data-tx-mode="${m}">${label}</button>`
            )
            .join('')}
        </div>
        <input type="hidden" name="mode" value="${escapeHtml(startMode)}" />

        <div class="tx-date-bar">
          <span class="field-label" style="margin:0">${tr(lang, '交易日期', 'Date')}</span>
          <input class="input" name="date" type="date" value="${getLocalDateStr()}" aria-label="${tr(lang, '交易日期', 'Date')}" required />
        </div>

        <div data-pane="standard" class="stack-sm">
          <div class="tx-hero-box">
            <div class="tx-hero-row">
              <select class="select tx-hero-ccy" name="currency" aria-label="${tr(lang, '交易貨幣', 'Currency')}">${curOpts}</select>
              <div class="tx-hero-amt-wrap">
                <span class="tx-hero-sign ${startMode === 'income' ? 'income' : 'expense'}" data-hero-sign>${startMode === 'income' ? '+' : '−'}</span>
                <input class="input tx-hero-input tabular-nums ${startMode === 'income' ? 'income' : ''}" name="amount" type="text" inputmode="none" placeholder="0.00" value="${escapeHtml(initAmount)}" aria-label="${tr(lang, '金額', 'Amount')}" data-open-calc required />
              </div>
            </div>
            <label class="field ${initCurrency === 'HKD' ? 'hidden' : ''}" data-fx-actual-wrap style="padding-top:6px;border-top:1px solid var(--border-subtle)">
              <span class="field-label">${tr(lang, '結單實扣港幣（選填）', 'Statement Billed HKD (Optional)')}</span>
              <input class="input tabular-nums" name="actualHKD" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '留空按匯率自動換算', 'Leave blank for auto FX')}" />
            </label>
          </div>

          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '主分類', 'Category')}</span>
              <select class="select" name="category"></select>
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '子分類', 'Subcategory')}</span>
              <select class="select" name="subcategory"></select>
            </label>
          </div>

          <div class="tx-drawer stack-sm hidden" data-inline-custom-cat-wrap>
            <label class="field hidden" data-custom-cat-wrap>
              <span class="field-label">${tr(lang, '新主分類名稱', 'New Category Name')}</span>
              <input class="input" name="customCategory" placeholder="${tr(lang, '輸入新分類名稱（儲存時自動加入）', 'Enter new category (auto-saved)')}" />
            </label>
            <label class="field hidden" data-custom-sub-wrap>
              <span class="field-label" data-custom-sub-label>${tr(lang, '新子分類名稱（選填）', 'New Subcategory Name (Optional)')}</span>
              <input class="input" name="customSubcategory" placeholder="${tr(lang, '輸入新子分類名稱（儲存時自動加入）', 'Enter new subcategory (auto-saved)')}" />
            </label>
          </div>

          <label class="field">
            <span class="field-label" data-std-source-label>${startMode === 'income' ? tr(lang, '入帳來源', 'Deposit To') : tr(lang, '付款來源', 'Pay From')}</span>
            <select class="select" name="accountRef">${accOpts}${cardOpts}</select>
          </label>

          <label class="field hidden" data-std-acc-ccy-wrap>
            <span class="field-label">${tr(lang, '銀行現金子倉幣種', 'Account Currency Pocket')}</span>
            <select class="select" name="stdAccountCurrency"></select>
          </label>

          <div data-refund-link-wrap class="field hidden">
            <span class="field-label">${tr(lang, '連結原信用卡消費（退款自動沖回回贈）', 'Link Original Card Spend (Auto-clawback)')}</span>
            <select class="select" name="refundOfTxId"><option value="">${tr(lang, '不連結（一般信用卡退款）', 'Unlinked (General Card Refund)')}</option></select>
          </div>

          <label class="field">
            <span class="field-label">${tr(lang, '商戶／描述', 'Merchant / Title')}</span>
            <input class="input" name="title" list="tx-merchant-datalist" autocomplete="off" placeholder="${
              startMode === 'income'
                ? tr(lang, '例如：月薪、花紅、股息、網購退款', 'e.g. Salary, Bonus, Dividend, Refund')
                : tr(lang, '例如：Starbucks、大家樂、港鐵、百佳', 'e.g. Starbucks, Cafe de Coral, MTR, PARKnSHOP')
            }" value="${escapeHtml(initTitle)}" />
            <datalist id="tx-merchant-datalist"></datalist>
            <span class="muted hidden" data-merchant-hint style="color:var(--positive);font-size:11px"></span>
          </label>

          <div class="tx-preview-pill hidden" data-live-tx-preview></div>

          <div class="tx-opt-chips" aria-label="${tr(lang, '進階記帳選項', 'Optional entry tools')}">
            ${notesEnabled ? `<button type="button" class="tx-opt-chip" data-opt-toggle="note"><span class="tx-chip-dot"></span><span>${tr(lang, '備註', 'Note')}</span></button>` : ''}
            ${tagsEnabled ? `<button type="button" class="tx-opt-chip ${hasPresetTags ? 'active has-value' : ''}" data-opt-toggle="tags"><span class="tx-chip-dot"></span><span>${tr(lang, '#標籤', '#Tags')}</span></button>` : ''}
            ${hasCashRebateCards ? `<button type="button" class="tx-opt-chip ${startMode === 'expense' ? '' : 'hidden'}" data-opt-toggle="rebate" data-expense-only-chip><span class="tx-chip-dot"></span><span>${tr(lang, '回贈抵銷', 'Rebate Offset')}</span></button>` : ''}
            ${splitCatEnabled ? `<button type="button" class="tx-opt-chip ${startMode === 'expense' ? '' : 'hidden'}" data-opt-toggle="split" data-split-cat-toggle-wrap><span class="tx-chip-dot"></span><span>${tr(lang, '拆單', 'Split')}</span></button>` : ''}
            <button type="button" class="tx-opt-chip ${startMode === 'expense' ? '' : 'hidden'}" data-opt-toggle="aa" data-aa-toggle-wrap><span class="tx-chip-dot"></span><span>${tr(lang, 'AA 分帳', 'AA Split')}</span></button>
            <button type="button" class="tx-opt-chip ${startMode === 'expense' ? '' : 'hidden'}" data-opt-toggle="reimb" data-reimb-toggle-wrap><span class="tx-chip-dot"></span><span>${tr(lang, '待報銷', 'Claim')}</span></button>
            ${subEnabled ? `<button type="button" class="tx-opt-chip" data-opt-toggle="rec"><span class="tx-chip-dot"></span><span>${tr(lang, '定期', 'Recurring')}</span></button>` : ''}
            <button type="button" class="tx-opt-chip" data-opt-toggle="tpl"><span class="tx-chip-dot"></span><span>${tr(lang, '存為範本', 'Template')}</span></button>
            ${receiptPhotosEnabled ? `<button type="button" class="tx-opt-chip" data-opt-toggle="receipt"><span class="tx-chip-dot"></span><span>${tr(lang, '收據', 'Receipt')}</span></button>` : ''}
          </div>

          <input type="checkbox" name="enableSplitCat" class="hidden" />
          <input type="checkbox" name="enableAASplit" class="hidden" />
          <input type="checkbox" name="reimbursable" class="hidden" />
          <input type="checkbox" name="makeRecurring" class="hidden" />
          <input type="checkbox" name="saveAsTemplate" class="hidden" />

          ${
            notesEnabled
              ? `<div class="tx-drawer hidden" data-opt-drawer="note">
                  <label class="field">
                    <span class="field-label">${tr(lang, '備註', 'Note')}</span>
                    <input class="input" name="note" placeholder="${tr(lang, '例如：與朋友食飯、保養單號、報銷說明', 'e.g. Dinner with friends, warranty ID, claim note')}" />
                  </label>
                </div>`
              : `<input type="hidden" name="note" value="" />`
          }

          ${
            tagsEnabled
              ? `<div class="tx-drawer stack-sm ${hasPresetTags ? '' : 'hidden'}" data-opt-drawer="tags">
                  <label class="field">
                    <span class="field-label">${tr(lang, '標籤（逗號分隔或點選下方膠囊）', 'Tags (comma-separated or tap below)')}</span>
                    <input class="input" name="tags" placeholder="${tr(lang, '日常, 旅行, 報銷', 'daily, travel, claim')}" value="${escapeHtml((preset?.tags || []).join(', '))}" />
                  </label>
                  ${presetTagChipsHtml}
                </div>`
              : `<input type="hidden" name="tags" value="" />`
          }

          <div data-rebate-offset-wrap class="tx-drawer form-grid-2 hidden">
            <label class="field">
              <span class="field-label">${tr(lang, '回贈抵銷來源', 'Rebate Source')}</span>
              <select class="select" name="rebateOffsetCardId">${rebateOffsetOpts}</select>
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '抵銷金額 (HKD)', 'Offset (HKD)')}</span>
              <input class="input tabular-nums" name="rebateOffsetAmt" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" />
            </label>
          </div>

          <div data-split-cat-wrap class="tx-drawer stack-sm hidden">
            <div class="row-between" style="flex-wrap:wrap;gap:6px">
              <span class="field-label" style="margin:0">${tr(lang, '一筆交易拆帳至多個分類 (HKD)', 'Split across categories (HKD)')}</span>
              <button type="button" class="btn btn-sm btn-secondary" data-add-split-row>${tr(lang, '+ 新增分類', '+ Add Split')}</button>
            </div>
            <div data-split-cat-rows class="stack-sm" style="gap:6px"></div>
            <div class="muted tabular-nums" data-split-cat-summary style="font-size:11.5px"></div>
          </div>

          <div data-aa-split-wrap class="tx-drawer form-grid-2 hidden">
            <label class="field">
              <span class="field-label">${tr(lang, '我的個人份額 (HKD)', 'My Share (HKD)')}</span>
              <input class="input tabular-nums" name="aaOwnShareHKD" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '總數 ÷ 人數', 'total ÷ people')}" />
            </label>
            <div class="field" style="justify-content:center">
              <span class="field-label">${tr(lang, '待朋友歸還', 'Owed by Friends')}</span>
              <strong class="tabular-nums" data-aa-peer-preview style="font-size:15px;color:var(--info)">$0.00</strong>
            </div>
          </div>

          <div data-inline-rec-wrap class="tx-drawer form-grid-2 hidden">
            <label class="field">
              <span class="field-label">${tr(lang, '重複頻率', 'Frequency')}</span>
              <select class="select" name="recFreq">
                <option value="每日">${displayFrequency('每日', lang)}</option>
                <option value="每週">${displayFrequency('每週', lang)}</option>
                <option value="每月" selected>${displayFrequency('每月', lang)}</option>
                <option value="每年">${displayFrequency('每年', lang)}</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '重覆次數', 'Repeat Count')}</span>
              <input class="input tabular-nums" name="recTotalCount" type="number" min="0" value="" placeholder="${tr(lang, '留空 = 無限期', 'Blank = Indefinite')}" />
            </label>
          </div>

          ${
            receiptPhotosEnabled
              ? `<div data-receipt-wrap class="tx-drawer stack-sm hidden">
                  <div class="row-between" style="flex-wrap:wrap;gap:6px">
                    <span class="field-label" style="margin:0">${tr(lang, '收據相片（本機離線壓縮）', 'Receipt Photo (Local WebP)')}</span>
                    <div class="row-gap" style="gap:6px">
                      <button type="button" class="btn btn-sm btn-secondary" data-pick-receipt>${svgIcon('camera', 'xs')}<span>${tr(lang, '拍照／選取', 'Photo / Pick')}</span></button>
                      <button type="button" class="btn btn-sm btn-danger-soft hidden" data-clear-receipt>${tr(lang, '移除', 'Remove')}</button>
                    </div>
                  </div>
                  <input type="file" accept="image/*" capture="environment" class="hidden" data-receipt-file />
                  <img class="receipt-thumb hidden" data-receipt-preview alt="${tr(lang, '收據預覽', 'Receipt preview')}" title="${tr(lang, '點擊全屏放大檢視', 'Tap to zoom fullscreen')}" style="cursor:zoom-in" />
                </div>`
              : ''
          }
        </div>

        <div data-pane="transfer" class="stack-sm hidden">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <span class="muted" style="font-size:12px">${tr(lang, '戶口轉帳、倉內換匯或償還貸款', 'Transfer, in-account FX, or loan repayment')}</span>
            <button type="button" class="btn btn-sm btn-secondary hidden" style="padding:2px 8px;font-size:11px" data-xfer-same-acc-fx>${tr(lang, '倉內換匯', 'In-Account FX')}</button>
          </div>

          <div class="tx-flow-stack">
            <div class="tx-flow-card">
              <label class="field">
                <span class="field-label">${tr(lang, '轉出戶口', 'From Account')}</span>
                <select class="select" name="fromAcc">${allAccOpts}</select>
              </label>
              <label class="field hidden" data-xfer-from-ccy-wrap>
                <span class="field-label">${tr(lang, '轉出幣種', 'From Currency')}</span>
                <select class="select" name="fromCurrency"></select>
              </label>
              <label class="field">
                <span class="field-label">${tr(lang, '轉出金額', 'Amount Sent')}</span>
                <input class="input input-lg tabular-nums" name="xferFromAmt" type="text" inputmode="none" data-open-calc placeholder="0.00" />
              </label>
            </div>

            <div class="tx-flow-divider">
              <button type="button" class="tx-flow-swap-btn" data-xfer-swap title="${tr(lang, '互換轉出與轉入方向', 'Swap From & To')}" aria-label="${tr(lang, '互換轉出與轉入方向', 'Swap From & To')}">${svgIcon('sort', 'xs')}</button>
            </div>

            <div class="tx-flow-card">
              <label class="field">
                <span class="field-label">${tr(lang, '轉入戶口', 'To Account')}</span>
                <select class="select" name="toAcc">${allAccOpts}</select>
              </label>
              <label class="field hidden" data-xfer-to-ccy-wrap>
                <span class="field-label">${tr(lang, '轉入幣種', 'To Currency')}</span>
                <select class="select" name="toCurrency"></select>
              </label>
              <label class="field hidden" data-xfer-to-amt-wrap>
                <span class="field-label">${tr(lang, '實際到帳（選填）', 'Actual Received (Optional)')}</span>
                <input class="input tabular-nums" name="xferToAmt" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '留空按匯率自動換算', 'Leave blank for auto FX')}" />
              </label>
            </div>
          </div>

          <label class="field hidden" data-xfer-loan-wrap>
            <span class="field-label">${tr(lang, '其中貸款利息 (HKD)', 'Loan Interest Portion (HKD)')}</span>
            <input class="input tabular-nums" name="loanInterest" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" />
          </label>

          <div class="tx-preview-pill hidden" data-live-xfer-preview></div>
        </div>

        <div data-pane="repay" class="stack-sm hidden">
          <span class="muted" style="font-size:12px">${tr(lang, '由銀行戶口償還信用卡結欠', 'Repay credit card balance from a bank account')}</span>

          <div class="tx-flow-stack">
            <div class="tx-flow-card">
              <label class="field">
                <span class="field-label">${tr(lang, '扣款戶口', 'Pay From Account')}</span>
                <select class="select" name="repayAcc">${allAccOpts}</select>
              </label>
            </div>
            <div class="tx-flow-divider">
              <span class="tx-flow-arrow-pill" aria-hidden="true">${svgIcon('arrowDown', 'xs')}</span>
            </div>
            <div class="tx-flow-card">
              <label class="field">
                <span class="field-label">${tr(lang, '還款信用卡', 'Credit Card')}</span>
                <select class="select" name="repayCard">${state.creditCards.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(displayCardName(c.name, lang))} (${tr(lang, '欠', 'Due')} ${formatMoney(c.billedAmount + c.unbilledAmount)})</option>`).join('')}</select>
              </label>
            </div>
          </div>

          <div class="tx-hero-box">
            <div class="row-between" style="flex-wrap:wrap;gap:6px">
              <span class="field-label" style="margin:0">${tr(lang, '還款金額 (HKD)', 'Repayment Amount (HKD)')}</span>
              <div class="row-gap" style="gap:6px">
                <button type="button" class="btn btn-sm btn-secondary" style="padding:3px 9px;font-size:11px" data-fill-card-debt="billed">${tr(lang, '填入結單應繳', 'Fill Statement Due')}</button>
                <button type="button" class="btn btn-sm btn-secondary" style="padding:3px 9px;font-size:11px" data-fill-card-debt="total">${tr(lang, '填入全部結欠', 'Fill Total')}</button>
              </div>
            </div>
            <input class="input tx-hero-input tabular-nums" name="repayAmt" type="text" inputmode="none" data-open-calc placeholder="0.00" aria-label="${tr(lang, '還款金額 (HKD)', 'Repayment Amount (HKD)')}" />
            <span class="muted tabular-nums" data-repay-debt-hint style="font-size:11.5px;line-height:1.4"></span>
          </div>
        </div>

        <div data-pane="cashout" class="stack-sm hidden">
          <div class="tx-flow-stack">
            <div class="tx-flow-card">
              <label class="field">
                <span class="field-label">${tr(lang, '套現信用卡', 'Credit Card')}</span>
                <select class="select" name="coCard">${state.creditCards.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(displayCardName(c.name, lang))}</option>`).join('')}</select>
              </label>
            </div>
            <div class="tx-flow-divider">
              <span class="tx-flow-arrow-pill" aria-hidden="true">${svgIcon('arrowDown', 'xs')}</span>
            </div>
            <div class="tx-flow-card">
              <label class="field">
                <span class="field-label">${tr(lang, '入帳銀行／錢包', 'Deposit To Account / Wallet')}</span>
                <select class="select" name="coDest">${allAccOpts}</select>
              </label>
            </div>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '套現總額 (HKD)', 'Gross Cashout (HKD)')}</span><input class="input input-lg tabular-nums" name="coGross" type="text" inputmode="none" data-open-calc placeholder="0.00" /></label>
            <label class="field"><span class="field-label">${tr(lang, '手續費 (HKD)', 'Handling Fee (HKD)')}</span><input class="input input-lg tabular-nums" name="coFee" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" /></label>
          </div>
          <div class="tx-preview-pill hidden" data-live-co-preview></div>
        </div>

        <div data-pane="stock" class="stack-sm hidden">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '操作', 'Action')}</span>
              <select class="select" name="stockAction">
                <option value="buy">${tr(lang, '買入股票', 'Buy Stock')}</option>
                <option value="sell">${tr(lang, '賣出股票', 'Sell Stock')}</option>
                <option value="dividend">${tr(lang, '記錄股息', 'Record Dividend')}</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '股票代號', 'Ticker')}</span>
              <input class="input mono" name="ticker" placeholder="${tr(lang, '如 2800.HK / NVDA', 'e.g. 2800.HK / NVDA')}" />
            </label>
          </div>

          <label class="field">
            <span class="field-label">${tr(lang, '股票名稱', 'Stock Name')}</span>
            <input class="input" name="stockName" placeholder="${tr(lang, '如：盈富基金、騰訊控股、NVIDIA', 'e.g. Tracker Fund, Tencent, NVIDIA')}" />
          </label>

          <div class="form-grid-2" data-stock-qty-price-grid>
            <label class="field" data-stock-shares-wrap>
              <span class="field-label">${tr(lang, '股數', 'Shares')}</span>
              <input class="input tabular-nums" name="shares" type="text" inputmode="none" data-open-calc placeholder="100" />
            </label>
            <label class="field">
              <span class="field-label" data-stock-price-label>${tr(lang, '成交價（原幣）', 'Price (Orig. CCY)')}</span>
              <input class="input tabular-nums" name="price" type="text" inputmode="none" data-open-calc placeholder="0.00" />
            </label>
          </div>

          <div class="field hidden" data-stock-tax-wrap>
            <div class="row-between" style="gap:6px">
              <span class="field-label">${tr(lang, '股息預扣稅（原幣）', 'Withholding Tax (Orig. CCY)')}</span>
              <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 9px;font-size:11px" data-us-div-tax>${tr(lang, '美股 30% 稅', 'US 30% Tax')}</button>
            </div>
            <input class="input tabular-nums" name="taxOrig" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" />
          </div>

          <label class="field">
            <span class="field-label" data-stock-acc-label>${tr(lang, '扣款／入帳券商戶口', 'Brokerage Account')}</span>
            <select class="select" name="stockAcc">${allAccOpts}</select>
          </label>

          <label class="field hidden" data-stock-cash-ccy-wrap>
            <span class="field-label">${tr(lang, '結算現金子倉幣種', 'Settlement Cash Pocket')}</span>
            <select class="select" name="stockCashCurrency"></select>
          </label>

          <div class="stack-sm" data-stock-fee-section>
            <label class="field">
              <span class="field-label">${tr(lang, '券商費率範本', 'Broker Fee Schedule')}</span>
              <select class="select" name="brokerId">${state.brokers.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(displayBankName(b.name, lang))}</option>`).join('')}</select>
            </label>
            <div class="tx-opt-chips">
              <button type="button" class="tx-opt-chip" data-opt-toggle="stockFee"><span class="tx-chip-dot"></span><span>${tr(lang, '自訂手續費覆寫', 'Override Fee')}</span></button>
            </div>
            <label class="tx-drawer field hidden" data-opt-drawer="stockFee">
              <span class="field-label">${tr(lang, '實際手續費（原幣，留空自動套用券商費率）', 'Custom Fee (Orig. CCY, blank = auto)')}</span>
              <input class="input tabular-nums" name="customFeeOrig" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '自動套用券商費率', 'Auto broker fee')}" />
            </label>
          </div>

          <div class="tx-preview-pill hidden" data-live-stock-preview></div>
        </div>

        <div class="tx-sticky-footer">
          <button type="submit" class="btn btn-primary" style="flex:1">${tr(lang, '儲存記帳', 'Save Entry')}</button>
          <button type="button" class="btn btn-secondary" data-save-another>${tr(lang, '再記一筆', 'Save & Next')}</button>
        </div>
      </form>
    `,
    (panel) => {
      const form = panel.querySelector<HTMLFormElement>('#sheet-add-tx-form')!;
      const modeInput = form.querySelector<HTMLInputElement>('input[name="mode"]')!;
      const catSel = form.querySelector<HTMLSelectElement>('select[name="category"]')!;
      const subSel = form.querySelector<HTMLSelectElement>('select[name="subcategory"]')!;
      const inlineCustomCatWrap = panel.querySelector<HTMLElement>('[data-inline-custom-cat-wrap]');
      const customCatWrap = panel.querySelector<HTMLElement>('[data-custom-cat-wrap]');
      const customSubWrap = panel.querySelector<HTMLElement>('[data-custom-sub-wrap]');
      const customSubLabel = panel.querySelector<HTMLElement>('[data-custom-sub-label]');
      const customCatInput = form.querySelector<HTMLInputElement>('input[name="customCategory"]');
      const customSubInput = form.querySelector<HTMLInputElement>('input[name="customSubcategory"]');
      const accSel = form.querySelector<HTMLSelectElement>('select[name="accountRef"]')!;
      const ccySel = form.querySelector<HTMLSelectElement>('select[name="currency"]')!;
      const amtInput = form.querySelector<HTMLInputElement>('input[name="amount"]')!;
      const heroSign = panel.querySelector<HTMLElement>('[data-hero-sign]');
      const fxActualWrap = panel.querySelector<HTMLElement>('[data-fx-actual-wrap]');
      const stdSourceLabel = panel.querySelector<HTMLElement>('[data-std-source-label]');
      const advisorHeaderBtn = panel.querySelector<HTMLElement>('[data-open-advisor-from-tx]');
      const refundWrap = panel.querySelector<HTMLElement>('[data-refund-link-wrap]')!;
      const refundSel = form.querySelector<HTMLSelectElement>('select[name="refundOfTxId"]')!;
      const offsetWrap = panel.querySelector<HTMLElement>('[data-rebate-offset-wrap]')!;
      const makeRecCb = form.querySelector<HTMLInputElement>('input[name="makeRecurring"]')!;
      const reimbCb = form.querySelector<HTMLInputElement>('input[name="reimbursable"]')!;
      const saveTplCb = form.querySelector<HTMLInputElement>('input[name="saveAsTemplate"]')!;
      const inlineRecWrap = panel.querySelector<HTMLElement>('[data-inline-rec-wrap]')!;
      const livePreview = panel.querySelector<HTMLElement>('[data-live-tx-preview]')!;
      const xferPreview = panel.querySelector<HTMLElement>('[data-live-xfer-preview]')!;
      const coPreview = panel.querySelector<HTMLElement>('[data-live-co-preview]');
      const stockPreview = panel.querySelector<HTMLElement>('[data-live-stock-preview]')!;
      const noteInput = form.querySelector<HTMLInputElement>('input[name="note"]');
      const actualHkdInput = form.querySelector<HTMLInputElement>('input[name="actualHKD"]');
      const rebateCardSel = form.querySelector<HTMLSelectElement>('select[name="rebateOffsetCardId"]');
      const rebateAmtInput = form.querySelector<HTMLInputElement>('input[name="rebateOffsetAmt"]');
      const customFeeInput = form.querySelector<HTMLInputElement>('input[name="customFeeOrig"]');

      const setPreviewText = (el: HTMLElement | null, text: string) => {
        if (!el) return;
        const clean = text.trim();
        el.textContent = clean;
        el.classList.toggle('hidden', !clean);
      };

      const syncFxActualVisibility = () => {
        const isForeign = String(ccySel.value || 'HKD').toUpperCase() !== 'HKD';
        fxActualWrap?.classList.toggle('hidden', !isForeign);
        if (!isForeign && actualHkdInput) actualHkdInput.value = '';
      };
      ccySel.addEventListener('change', () => {
        syncFxActualVisibility();
        updateStandardPreview();
      });

      const syncCustomCatDrawer = () => {
        const isCustomCat = catSel.value === '__custom__';
        const isCustomSub = isCustomCat || subSel.value === '__custom__';
        inlineCustomCatWrap?.classList.toggle('hidden', !isCustomCat && !isCustomSub);
        customCatWrap?.classList.toggle('hidden', !isCustomCat);
        customSubWrap?.classList.toggle('hidden', !isCustomSub);
        if (customSubLabel) {
          customSubLabel.textContent = isCustomCat
            ? tr(lang, '新子分類名稱（選填）', 'New Subcategory Name (Optional)')
            : tr(lang, '新子分類名稱', 'New Subcategory Name');
        }
        if (!isCustomCat && customCatInput) customCatInput.value = '';
        if (!isCustomSub && customSubInput) customSubInput.value = '';
      };

      const getResolvedCategoryInput = () => {
        const rawCat = catSel.value;
        const rawSub = subSel.value;
        const isCustomCat = rawCat === '__custom__';
        const isCustomSub = isCustomCat || rawSub === '__custom__';
        const category = isCustomCat ? String(customCatInput?.value || '').trim() : rawCat;
        const subcategory = isCustomSub ? String(customSubInput?.value || '').trim() : rawSub;
        return { category, subcategory, isCustomCat, isCustomSub, rawSub };
      };

      const populateCats = (flow: 'expense' | 'income', preferredCat?: string, preferredSub?: string) => {
        const s = ctx.getState();
        const map = flow === 'income' ? s.customIncomeCategories : s.customCategories;
        const cats = Object.keys(map);
        catSel.innerHTML =
          cats
            .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(displayCategory(c, lang))}</option>`)
            .join('') +
          `<option value="__custom__">${tr(lang, '+ 新增自訂分類…', '+ Add Category…')}</option>`;
        const targetCat = preferredCat ?? initialOpts?.category ?? preset?.category;
        if (targetCat && cats.includes(targetCat)) catSel.value = targetCat;
        const fillSub = (initSub?: string) => {
          if (catSel.value === '__custom__') {
            subSel.innerHTML = `<option value="__custom__">${tr(lang, '自訂子分類（選填）', 'Custom subcategory (optional)')}</option>`;
            subSel.value = '__custom__';
            syncCustomCatDrawer();
            return;
          }
          const subs = map[catSel.value] || [];
          subSel.innerHTML =
            `<option value="">${tr(lang, '（不指定）', '(None)')}</option>` +
            subs
              .map((sub) => `<option value="${escapeHtml(sub)}">${escapeHtml(displaySubcategory(sub, lang))}</option>`)
              .join('') +
            `<option value="__custom__">${tr(lang, '+ 新增自訂子分類…', '+ Add Subcategory…')}</option>`;
          const targetSub = initSub ?? preset?.subcategory;
          if (targetSub && subs.includes(targetSub)) subSel.value = targetSub;
          syncCustomCatDrawer();
        };
        fillSub(preferredSub);
        catSel.onchange = () => {
          fillSub('');
          updateStandardPreview();
        };
        subSel.onchange = () => {
          syncCustomCatDrawer();
        };
      };
      customCatInput?.addEventListener('input', () => updateStandardPreview());

      const refreshRefundSelector = () => {
        const isCardRefund = modeInput.value === 'income' && accSel.value.startsWith('card:');
        refundWrap.classList.toggle('hidden', !isCardRefund);
        if (modeInput.value !== 'expense') {
          offsetWrap.classList.add('hidden');
          panel.querySelector('[data-opt-toggle="rebate"]')?.classList.remove('active');
        }
        if (isCardRefund) {
          const candidates = ctx
            .getState()
            .transactions.filter((t) => t.type === 'expense' && t.accountRef === accSel.value)
            .slice(0, 30);
          refundSel.innerHTML =
            `<option value="">${tr(lang, '不連結（一般信用卡退款）', 'Unlinked (General Card Refund)')}</option>` +
            candidates
              .map(
                (t) =>
                  `<option value="${escapeHtml(t.id)}">${escapeHtml(t.date)} · ${escapeHtml(t.title)} ($${t.amountHKD.toFixed(2)})</option>`
              )
              .join('');
        }
      };

      const updateStandardPreview = () => {
        const s = ctx.getState();
        const fd = new FormData(form);
        const val = evalSafeAmountExpression(fd.get('amount'));
        if (!Number.isFinite(val) || val <= 0) {
          setPreviewText(livePreview, '');
          return;
        }
        const ccy = String(fd.get('currency') || 'HKD').toUpperCase();
        const fx = getCurrencyRate(ccy, s.fxRates, s.fxManualOverrides) || 1;
        const actualHKD = parseFormAmount(fd.get('actualHKD'), 0);
        const offsetAmt = fd.get('rebateOffsetCardId') ? Math.max(0, parseFormAmount(fd.get('rebateOffsetAmt'), 0)) : 0;
        let grossHKD = actualHKD > 0 ? financeMoney(actualHKD) : financeMoney(val * fx);
        let fxFeeHKD = 0;
        const accRef = String(fd.get('accountRef') || '');
        const parts: string[] = [];

        if (accRef.startsWith('card:') && modeInput.value === 'expense') {
          const card = s.creditCards.find((c) => c.id === accRef.slice(5));
          if (card) {
            if (ccy !== 'HKD') {
              if (actualHKD > 0) fxFeeHKD = Math.max(0, financeMoney(actualHKD - val * fx));
              else if (Number(card.fxFeeRate || 0) > 0) {
                fxFeeHKD = financeMoney(grossHKD * Number(card.fxFeeRate));
                grossHKD = financeMoney(grossHKD + fxFeeHKD);
              }
            }
            const netHKD = Math.max(0, financeMoney(grossHKD - offsetAmt));
            const resolvedCat = getResolvedCategoryInput().category;
            const rw = computeCardRebate(
              card,
              netHKD,
              resolvedCat,
              String(fd.get('title') || ''),
              String(fd.get('date') || getLocalDateStr()),
              s.transactions,
              undefined,
              fxFeeHKD
            );
            parts.push(tr(lang, `實付 ${formatMoney(netHKD)}`, `Net ${formatMoney(netHKD)}`));
            if (fxFeeHKD > 0) parts.push(tr(lang, `含外幣費 ${formatMoney(fxFeeHKD)}`, `incl. FX fee ${formatMoney(fxFeeHKD)}`));
            const ruleDisp = displayRebateRuleName(rw.ruleName, lang);
            parts.push(
              tr(
                lang,
                `預計回贈 +${rw.rebate}${rw.unit === '飛行里數' ? '里' : '元'}（${ruleDisp}）`,
                `Est. Reward +${rw.unit === '飛行里數' ? `${rw.rebate} mi` : `$${rw.rebate}`} (${ruleDisp})`
              )
            );
          }
        } else {
          const netHKD = Math.max(0, financeMoney(grossHKD - offsetAmt));
          if (ccy !== 'HKD' || offsetAmt > 0) {
            const fxNote = ccy !== 'HKD' ? ` (1 ${ccy} ≈ ${fx.toFixed(4)} HKD)` : '';
            parts.push(tr(lang, `折算港幣 ${formatMoney(netHKD)}${fxNote}`, `HKD Equivalent ${formatMoney(netHKD)}${fxNote}`));
          }
          if (accRef.startsWith('acc:')) {
            const acc = s.accounts.find((a) => a.id === accRef.slice(4));
            if (acc && isMultiCurrencyAccount(acc)) {
              const explicitPocket = String(fd.get('stdAccountCurrency') || '').trim().toUpperCase();
              const pockets = getAccountCurrencyBalances(acc);
              const matched = explicitPocket || (ccy in pockets ? ccy : acc.currency);
              parts.push(
                tr(
                  lang,
                  `${modeInput.value === 'income' ? '入帳' : '扣款'} ${matched} 子倉`,
                  `${modeInput.value === 'income' ? 'Credit' : 'Debit'} ${matched} pocket`
                )
              );
            }
          }
        }
        setPreviewText(livePreview, parts.join(' · '));
      };

      const updateCashoutPreview = () => {
        const fd = new FormData(form);
        const gross = financeMoney(parseFormAmount(fd.get('coGross'), 0));
        const fee = Math.max(0, financeMoney(parseFormAmount(fd.get('coFee'), 0)));
        if (!(gross > 0)) {
          setPreviewText(coPreview, '');
          return;
        }
        const net = financeMoney(gross - fee);
        setPreviewText(
          coPreview,
          tr(
            lang,
            `實際入帳淨額 ${formatMoney(net)}${fee > 0 ? `（已扣手續費 ${formatMoney(fee)}）` : ''}`,
            `Net Cash Deposited ${formatMoney(net)}${fee > 0 ? ` (after ${formatMoney(fee)} fee)` : ''}`
          )
        );
      };

      const updateXferPreview = () => {
        const s = ctx.getState();
        const fd = new FormData(form);
        const fromAcc = s.accounts.find((a) => a.id === fd.get('fromAcc'));
        const toAcc = s.accounts.find((a) => a.id === fd.get('toAcc'));
        const fromCcy = String(fd.get('fromCurrency') || fromAcc?.currency || 'HKD').toUpperCase();
        const toCcy = String(fd.get('toCurrency') || toAcc?.currency || 'HKD').toUpperCase();
        const fAmt = parseFormAmount(fd.get('xferFromAmt'), 0);
        const tAmt = parseFormAmount(fd.get('xferToAmt'), 0);
        if (!fromAcc || !toAcc) {
          setPreviewText(xferPreview, '');
          return;
        }
        const isSameAcc = fromAcc.id === toAcc.id;
        if (isSameAcc && fromCcy === toCcy) {
          setPreviewText(
            xferPreview,
            tr(
              lang,
              '同戶口換匯請選擇不同的轉入幣種（例如 HKD → USD）',
              'Pick a different target currency for in-account FX (e.g. HKD → USD)'
            )
          );
          return;
        }
        if (fromCcy !== toCcy) {
          const prefix = isSameAcc
            ? tr(lang, `倉內換匯（${fromAcc.name}）`, `In-Account FX (${fromAcc.name})`)
            : `${fromAcc.name} → ${toAcc.name}`;
          if (fAmt > 0 && tAmt > 0) {
            const q = formatCrossFxQuote(fromCcy, fAmt, toCcy, tAmt);
            setPreviewText(
              xferPreview,
              tr(
                lang,
                `${prefix}：${fromCcy} ${fAmt.toFixed(2)} → ${toCcy} ${tAmt.toFixed(2)} · 隱含匯率 ${q.text}`,
                `${prefix}: ${fromCcy} ${fAmt.toFixed(2)} → ${toCcy} ${tAmt.toFixed(2)} · Implied FX ${q.text}`
              )
            );
          } else if (fAmt > 0) {
            const fromFx = getCurrencyRate(fromCcy, s.fxRates, s.fxManualOverrides) || 1;
            const toFx = getCurrencyRate(toCcy, s.fxRates, s.fxManualOverrides) || 1;
            const estTo = financeMoney((fAmt * fromFx) / toFx);
            setPreviewText(
              xferPreview,
              tr(
                lang,
                `${prefix}：${fromCcy} ${fAmt.toFixed(2)} → 約 ${toCcy} ${estTo.toFixed(2)}`,
                `${prefix}: ${fromCcy} ${fAmt.toFixed(2)} → est. ${toCcy} ${estTo.toFixed(2)}`
              )
            );
          } else {
            setPreviewText(xferPreview, '');
          }
        } else if (toAcc.type === 'loan' && fAmt > 0) {
          const interest = Math.max(0, parseFormAmount(fd.get('loanInterest'), 0));
          setPreviewText(
            xferPreview,
            tr(
              lang,
              `償還本金 ${formatMoney(Math.max(0, financeMoney(fAmt - interest)))} · 利息支出 ${formatMoney(interest)}`,
              `Principal ${formatMoney(Math.max(0, financeMoney(fAmt - interest)))} · Interest ${formatMoney(interest)}`
            )
          );
        } else {
          setPreviewText(xferPreview, '');
        }
      };

      const updateStockPreview = () => {
        const s = ctx.getState();
        const fd = new FormData(form);
        const action = String(fd.get('stockAction') || 'buy') as 'buy' | 'sell' | 'dividend';
        const ticker = normalizeTicker(String(fd.get('ticker') || ''));
        const shares = parseFormAmount(fd.get('shares'), 0, { precision: 6 });
        const price = parseFormAmount(fd.get('price'), 0, { precision: 6 });
        const brokerId = String(fd.get('brokerId') || 'futu');
        if (!ticker || !(price > 0)) {
          setPreviewText(stockPreview, '');
          return;
        }
        const info = getTickerInfo(ticker);
        const marketLabel = displayStockMarketLabel(info, lang);
        const fx = getCurrencyRate(info.currency, s.fxRates, s.fxManualOverrides) || 1;
        const pickedAcc = s.accounts.find((a) => a.id === fd.get('stockAcc'));
        let pocketHint = '';
        if (pickedAcc && isMultiCurrencyAccount(pickedAcc)) {
          const explicitCcy = String(fd.get('stockCashCurrency') || '').trim().toUpperCase();
          const pockets = getAccountCurrencyBalances(pickedAcc);
          const resolvedCcy = explicitCcy || (info.currency in pockets ? info.currency : pickedAcc.currency);
          pocketHint = tr(
            lang,
            ` · ${action === 'buy' ? '扣' : '入'} ${resolvedCcy} 子倉`,
            ` · ${action === 'buy' ? 'Debit' : 'Credit'} ${resolvedCcy} pocket`
          );
        }
        if (action === 'dividend') {
          const tax = Math.max(0, parseFormAmount(fd.get('taxOrig'), 0));
          const net = Math.max(0, price - tax);
          setPreviewText(
            stockPreview,
            tr(
              lang,
              `${marketLabel} (${info.currency}) 淨股息 ${net.toFixed(2)} ≈ ${formatMoney(financeMoney(net * fx))}${pocketHint}`,
              `${marketLabel} (${info.currency}) Net Dividend ${net.toFixed(2)} ≈ ${formatMoney(financeMoney(net * fx))}${pocketHint}`
            )
          );
          return;
        }
        if (!(shares > 0)) {
          setPreviewText(stockPreview, '');
          return;
        }
        const stampExempt = info.market === 'HK' && isHKStampExemptETF(ticker);
        const q = getBrokerFeeQuote(s.brokers, brokerId, shares * price, info.market, shares, action, { stampExempt });
        const customFeeRaw = String(fd.get('customFeeOrig') || '').trim();
        const fee = customFeeRaw !== '' ? Math.max(0, parseFormAmount(customFeeRaw, 0)) : q.total;
        const totalOrig = action === 'buy' ? shares * price + fee : Math.max(0, shares * price - fee);
        setPreviewText(
          stockPreview,
          tr(
            lang,
            `${marketLabel} (${info.currency})${stampExempt ? ' · 免印花稅 ETF' : ''} · 費用 ${fee.toFixed(2)} · 總額 ${totalOrig.toFixed(2)} (≈ ${formatMoney(financeMoney(totalOrig * fx))})${pocketHint}`,
            `${marketLabel} (${info.currency})${stampExempt ? ' · Stamp-Exempt ETF' : ''} · Fee ${fee.toFixed(2)} · Total ${totalOrig.toFixed(2)} (≈ ${formatMoney(financeMoney(totalOrig * fx))})${pocketHint}`
          )
        );
      };

      const titleInput = form.querySelector<HTMLInputElement>('input[name="title"]')!;
      const merchantDatalist = panel.querySelector<HTMLDataListElement>('#tx-merchant-datalist')!;
      const merchantHint = panel.querySelector<HTMLElement>('[data-merchant-hint]')!;
      const aaToggleWrap = panel.querySelector<HTMLElement>('[data-aa-toggle-wrap]')!;
      const reimbToggleWrap = panel.querySelector<HTMLElement>('[data-reimb-toggle-wrap]');
      const aaCb = form.querySelector<HTMLInputElement>('input[name="enableAASplit"]')!;
      const aaWrap = panel.querySelector<HTMLElement>('[data-aa-split-wrap]')!;
      const aaOwnInput = form.querySelector<HTMLInputElement>('input[name="aaOwnShareHKD"]')!;
      const aaPeerPreview = panel.querySelector<HTMLElement>('[data-aa-peer-preview]')!;

      // Wave 2: Split Category dynamic rows
      const splitToggleWrap = panel.querySelector<HTMLElement>('[data-split-cat-toggle-wrap]');
      const splitCb = form.querySelector<HTMLInputElement>('input[name="enableSplitCat"]');
      const splitWrap = panel.querySelector<HTMLElement>('[data-split-cat-wrap]');
      const splitRowsHost = panel.querySelector<HTMLElement>('[data-split-cat-rows]');
      const splitSummaryEl = panel.querySelector<HTMLElement>('[data-split-cat-summary]');
      const getCurrentEstimatedHKD = () => {
        const s = ctx.getState();
        const fd = new FormData(form);
        const val = evalSafeAmountExpression(fd.get('amount'));
        const ccy = String(fd.get('currency') || 'HKD').toUpperCase();
        const fx = getCurrencyRate(ccy, s.fxRates, s.fxManualOverrides) || 1;
        const actualHKD = parseFormAmount(fd.get('actualHKD'), 0);
        const offsetAmt = fd.get('rebateOffsetCardId') ? Math.max(0, parseFormAmount(fd.get('rebateOffsetAmt'), 0)) : 0;
        const gross = Number.isFinite(val) && val > 0 ? (actualHKD > 0 ? financeMoney(actualHKD) : financeMoney(val * fx)) : 0;
        return Math.max(0, financeMoney(gross - offsetAmt));
      };
      const readSplitRows = (): SplitCategoryItem[] => {
        if (!splitRowsHost) return [];
        const items: SplitCategoryItem[] = [];
        splitRowsHost.querySelectorAll<HTMLElement>('[data-split-row]').forEach((row) => {
          const cat = row.querySelector<HTMLSelectElement>('select[data-split-cat]')?.value || '';
          const amt = financeMoney(parseFormAmount(row.querySelector<HTMLInputElement>('input[data-split-amt]')?.value, 0));
          if (cat && amt > 0) items.push({ category: cat, amountHKD: amt });
        });
        return items;
      };
      const updateSplitSummary = () => {
        if (!splitSummaryEl) return;
        const total = getCurrentEstimatedHKD();
        const sum = financeMoney(readSplitRows().reduce((a, b) => a + b.amountHKD, 0));
        const diff = financeMoney(total - sum);
        splitSummaryEl.textContent =
          total > 0
            ? tr(
                lang,
                `已分配 $${sum.toFixed(2)} ／ 交易總額 $${total.toFixed(2)}${Math.abs(diff) <= 0.05 ? '（完全脗合）' : diff > 0 ? `（尚餘 $${diff.toFixed(2)} 未分配）` : `（超出 $${Math.abs(diff).toFixed(2)}）`}`,
                `Allocated $${sum.toFixed(2)} / Total $${total.toFixed(2)}${Math.abs(diff) <= 0.05 ? ' (Matched)' : diff > 0 ? ` ($${diff.toFixed(2)} left)` : ` ($${Math.abs(diff).toFixed(2)} over)`}`
              )
            : tr(lang, `已分配 $${sum.toFixed(2)}`, `Allocated $${sum.toFixed(2)}`);
      };
      const addSplitRow = (initCat?: string, initAmt?: number) => {
        if (!splitRowsHost) return;
        const cats = Object.keys(ctx.getState().customCategories);
        const row = document.createElement('div');
        row.className = 'row-gap';
        row.dataset.splitRow = '1';
        row.innerHTML = `
          <select class="select" data-split-cat style="flex:1">
            ${cats.map((c) => `<option value="${escapeHtml(c)}" ${c === initCat ? 'selected' : ''}>${escapeHtml(displayCategory(c, lang))}</option>`).join('')}
          </select>
          <input class="input tabular-nums" data-split-amt type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '金額 HKD', 'Amount HKD')}" style="width:110px" value="${initAmt && initAmt > 0 ? initAmt.toFixed(2) : ''}" />
          <button type="button" class="btn btn-sm btn-danger-soft" data-remove-split-row aria-label="${tr(lang, '移除', 'Remove')}">×</button>
        `;
        row.querySelector('[data-remove-split-row]')?.addEventListener('click', () => {
          row.remove();
          updateSplitSummary();
        });
        row.querySelector('[data-split-amt]')?.addEventListener('input', updateSplitSummary);
        row.querySelector('[data-split-cat]')?.addEventListener('change', updateSplitSummary);
        splitRowsHost.appendChild(row);
        updateSplitSummary();
      };
      panel.querySelector('[data-add-split-row]')?.addEventListener('click', () => {
        const total = getCurrentEstimatedHKD();
        const used = financeMoney(readSplitRows().reduce((a, b) => a + b.amountHKD, 0));
        const rem = Math.max(0, financeMoney(total - used));
        const cats = Object.keys(ctx.getState().customCategories);
        const usedCats = new Set(readSplitRows().map((r) => r.category));
        const nextCat = cats.find((c) => !usedCats.has(c)) || cats[0];
        addSplitRow(nextCat, rem > 0 ? rem : undefined);
      });

      // Wave 3: Receipt Photo WebP compression & preview
      let pendingReceiptDataUrl: string | null = null;
      const receiptWrap = panel.querySelector<HTMLElement>('[data-receipt-wrap]');
      const receiptFileInput = panel.querySelector<HTMLInputElement>('[data-receipt-file]');
      const receiptPreviewImg = panel.querySelector<HTMLImageElement>('[data-receipt-preview]');
      const clearReceiptBtn = panel.querySelector<HTMLElement>('[data-clear-receipt]');
      const tagsInput = form.querySelector<HTMLInputElement>('input[name="tags"]');

      const syncOptionChipDots = () => {
        panel.querySelector('[data-opt-toggle="note"]')?.classList.toggle('has-value', Boolean(noteInput?.value.trim()));
        panel.querySelector('[data-opt-toggle="tags"]')?.classList.toggle('has-value', Boolean(tagsInput?.value.trim()));
        panel
          .querySelector('[data-opt-toggle="rebate"]')
          ?.classList.toggle('has-value', Boolean(rebateCardSel?.value && parseFormAmount(rebateAmtInput?.value, 0) > 0));
        panel.querySelector('[data-opt-toggle="receipt"]')?.classList.toggle('has-value', Boolean(pendingReceiptDataUrl));
        panel
          .querySelector('[data-opt-toggle="stockFee"]')
          ?.classList.toggle('has-value', Boolean(customFeeInput?.value.trim()));
      };

      receiptPreviewImg?.addEventListener('click', () => {
        if (receiptPreviewImg.src) openReceiptLightbox(receiptPreviewImg.src);
      });
      panel.querySelector('[data-pick-receipt]')?.addEventListener('click', () => receiptFileInput?.click());
      clearReceiptBtn?.addEventListener('click', () => {
        pendingReceiptDataUrl = null;
        if (receiptFileInput) receiptFileInput.value = '';
        if (receiptPreviewImg) {
          receiptPreviewImg.src = '';
          receiptPreviewImg.classList.add('hidden');
        }
        clearReceiptBtn.classList.add('hidden');
        syncOptionChipDots();
      });
      receiptFileInput?.addEventListener('change', async () => {
        const file = receiptFileInput.files?.[0];
        if (!file) return;
        try {
          pendingReceiptDataUrl = await compressReceiptImageToWebP(file);
          if (receiptPreviewImg) {
            receiptPreviewImg.src = pendingReceiptDataUrl;
            receiptPreviewImg.classList.remove('hidden');
          }
          clearReceiptBtn?.classList.remove('hidden');
          syncOptionChipDots();
          const kb = Math.round((pendingReceiptDataUrl.length * 0.75) / 1024);
          ctx.showToast(tr(lang, `已本機離線壓縮收據相片（約 ${kb} KB）`, `Receipt photo compressed locally (~${kb} KB)`));
        } catch {
          ctx.showToast(tr(lang, '讀取或壓縮收據圖片失敗', 'Failed to read or compress receipt image'), { isError: true });
        }
      });

      // Progressive Optional Chips Wiring
      panel.querySelectorAll<HTMLElement>('[data-opt-toggle]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const key = chip.dataset.optToggle || '';
          if (key === 'note' || key === 'tags' || key === 'stockFee') {
            const drawer = panel.querySelector<HTMLElement>(`[data-opt-drawer="${key}"]`);
            if (!drawer) return;
            const willOpen = drawer.classList.contains('hidden');
            drawer.classList.toggle('hidden', !willOpen);
            chip.classList.toggle('active', willOpen);
          } else if (key === 'rebate') {
            const willOpen = offsetWrap.classList.contains('hidden');
            offsetWrap.classList.toggle('hidden', !willOpen);
            chip.classList.toggle('active', willOpen);
          } else if (key === 'split' && splitCb) {
            splitCb.checked = !splitCb.checked;
            chip.classList.toggle('active', splitCb.checked);
            splitWrap?.classList.toggle('hidden', !splitCb.checked);
            if (splitCb.checked && splitRowsHost && splitRowsHost.children.length === 0) {
              const total = getCurrentEstimatedHKD();
              const half = total > 0 ? financeMoney(total / 2) : undefined;
              const cats = Object.keys(ctx.getState().customCategories);
              const baseCat = catSel.value && catSel.value !== '__custom__' ? catSel.value : cats[0];
              addSplitRow(baseCat, half);
              addSplitRow(
                cats.find((c) => c !== baseCat) || cats[0],
                total > 0 && half ? financeMoney(total - half) : undefined
              );
            }
            updateSplitSummary();
          } else if (key === 'aa') {
            aaCb.checked = !aaCb.checked;
            chip.classList.toggle('active', aaCb.checked);
            aaWrap.classList.toggle('hidden', !aaCb.checked);
            if (aaCb.checked) updateAAPreview();
          } else if (key === 'reimb') {
            reimbCb.checked = !reimbCb.checked;
            chip.classList.toggle('active', reimbCb.checked);
          } else if (key === 'rec') {
            makeRecCb.checked = !makeRecCb.checked;
            chip.classList.toggle('active', makeRecCb.checked);
            inlineRecWrap.classList.toggle('hidden', !makeRecCb.checked);
          } else if (key === 'tpl') {
            saveTplCb.checked = !saveTplCb.checked;
            chip.classList.toggle('active', saveTplCb.checked);
          } else if (key === 'receipt' && receiptWrap) {
            const willOpen = receiptWrap.classList.contains('hidden');
            receiptWrap.classList.toggle('hidden', !willOpen);
            chip.classList.toggle('active', willOpen);
          }
          syncOptionChipDots();
        });
      });

      const tickerInput = form.querySelector<HTMLInputElement>('input[name="ticker"]');
      const stockNameInput = form.querySelector<HTMLInputElement>('input[name="stockName"]');
      const stockPriceInput = form.querySelector<HTMLInputElement>('input[name="price"]');
      const stockActionSel = form.querySelector<HTMLSelectElement>('select[name="stockAction"]');
      const stockSharesWrap = panel.querySelector<HTMLElement>('[data-stock-shares-wrap]');
      const stockQtyPriceGrid = panel.querySelector<HTMLElement>('[data-stock-qty-price-grid]');
      const stockPriceLabel = panel.querySelector<HTMLElement>('[data-stock-price-label]');
      const stockTaxWrap = panel.querySelector<HTMLElement>('[data-stock-tax-wrap]');
      const stockFeeSection = panel.querySelector<HTMLElement>('[data-stock-fee-section]');
      const stockAccLabel = panel.querySelector<HTMLElement>('[data-stock-acc-label]');
      let stockLookupSeq = 0;

      const syncStockActionUI = () => {
        const isDiv = stockActionSel?.value === 'dividend';
        stockSharesWrap?.classList.toggle('hidden', isDiv);
        stockQtyPriceGrid?.classList.toggle('form-grid-2', !isDiv);
        stockTaxWrap?.classList.toggle('hidden', !isDiv);
        stockFeeSection?.classList.toggle('hidden', isDiv);
        if (stockPriceLabel) {
          stockPriceLabel.textContent = isDiv
            ? tr(lang, '股息總額（原幣）', 'Gross Dividend (Orig. CCY)')
            : tr(lang, '成交價（原幣）', 'Price (Orig. CCY)');
        }
        if (stockAccLabel) {
          stockAccLabel.textContent = isDiv
            ? tr(lang, '入帳券商／銀行戶口', 'Deposit Account')
            : stockActionSel?.value === 'sell'
            ? tr(lang, '入帳券商戶口', 'Brokerage Account (Credit)')
            : tr(lang, '扣款券商戶口', 'Brokerage Account (Debit)');
        }
        updateStockPreview();
      };
      stockActionSel?.addEventListener('change', syncStockActionUI);

      const lookupTickerMetaAndQuote = (rawTicker: string, fetchOnline: boolean) => {
        const trimmed = rawTicker.trim();
        if (!trimmed) return;
        const norm = normalizeTicker(trimmed);
        const localName = lookupStockName(ctx.getState(), norm);
        if (stockNameInput && stockNameInput.dataset.userEdited !== '1' && localName) {
          stockNameInput.value = localName;
        }
        if (!fetchOnline || !isFeatureEnabled(ctx.getState(), 'liveStockQuotes')) return;
        const seq = ++stockLookupSeq;
        void fetchLiveStockQuote(norm).then((quote) => {
          if (seq !== stockLookupSeq || !quote) return;
          if (stockNameInput && stockNameInput.dataset.userEdited !== '1' && !localName && quote.name) {
            stockNameInput.value = quote.name;
          }
          if (
            stockPriceInput &&
            stockActionSel?.value !== 'dividend' &&
            !stockPriceInput.value.trim() &&
            quote.price > 0
          ) {
            stockPriceInput.value = String(quote.price);
            updateStockPreview();
          }
        });
      };

      tickerInput?.addEventListener('change', () => {
        const raw = tickerInput.value.trim();
        if (!raw) return;
        const norm = normalizeTicker(raw);
        tickerInput.value = norm;
        lookupTickerMetaAndQuote(norm, true);
      });
      tickerInput?.addEventListener('input', () => {
        lookupTickerMetaAndQuote(tickerInput.value, false);
      });
      stockNameInput?.addEventListener('input', () => {
        stockNameInput.dataset.userEdited = stockNameInput.value.trim() ? '1' : '';
      });

      let merchantMemory = buildMerchantMemory(ctx.getState(), preset?.flowType === 'income' ? 'income' : 'expense');
      const refreshMerchantDatalist = (flow: 'expense' | 'income') => {
        merchantMemory = buildMerchantMemory(ctx.getState(), flow);
        merchantDatalist.innerHTML = merchantMemory
          .slice(0, 40)
          .map(
            (m) =>
              `<option value="${escapeHtml(m.title)}">${escapeHtml(displayCategory(m.category, lang))} · ${tr(lang, `曾記 ${m.count} 次`, `Used ${m.count}x`)}</option>`
          )
          .join('');
      };
      const updateAAPreview = () => {
        const totalHKD = getCurrentEstimatedHKD();
        const own = Math.max(0, financeMoney(parseFormAmount(aaOwnInput.value, 0)));
        const peer = Math.max(0, financeMoney(totalHKD - own));
        aaPeerPreview.textContent = formatMoney(peer);
      };

      populateCats(preset?.flowType === 'income' ? 'income' : 'expense');
      refreshMerchantDatalist(preset?.flowType === 'income' ? 'income' : 'expense');
      if (preset?.accountRef) accSel.value = preset.accountRef;
      refreshRefundSelector();
      syncFxActualVisibility();
      updateStandardPreview();

      const switchMode = (mode: string) => {
        modeInput.value = mode;
        panel.querySelectorAll<HTMLElement>('[data-tx-mode]').forEach((b) => b.classList.toggle('active', b.dataset.txMode === mode));
        panel.querySelector('[data-pane="standard"]')?.classList.toggle('hidden', mode !== 'expense' && mode !== 'income');
        panel.querySelector('[data-pane="transfer"]')?.classList.toggle('hidden', mode !== 'transfer');
        panel.querySelector('[data-pane="repay"]')?.classList.toggle('hidden', mode !== 'repay');
        panel.querySelector('[data-pane="cashout"]')?.classList.toggle('hidden', mode !== 'cashout');
        panel.querySelector('[data-pane="stock"]')?.classList.toggle('hidden', mode !== 'stock');
        advisorHeaderBtn?.classList.toggle('hidden', mode !== 'expense');

        const isExp = mode === 'expense';
        aaToggleWrap.classList.toggle('hidden', !isExp);
        reimbToggleWrap?.classList.toggle('hidden', !isExp);
        panel.querySelectorAll<HTMLElement>('[data-expense-only-chip]').forEach((el) => el.classList.toggle('hidden', !isExp));
        if (splitToggleWrap) {
          splitToggleWrap.classList.toggle('hidden', !splitCatEnabled || !isExp);
        }
        if (!isExp) {
          aaCb.checked = false;
          aaToggleWrap.classList.remove('active');
          aaWrap.classList.add('hidden');
          reimbCb.checked = false;
          reimbToggleWrap?.classList.remove('active');
          if (splitCb) splitCb.checked = false;
          splitToggleWrap?.classList.remove('active');
          splitWrap?.classList.add('hidden');
          offsetWrap.classList.add('hidden');
          panel.querySelector('[data-opt-toggle="rebate"]')?.classList.remove('active');
        }
        if (heroSign) {
          heroSign.textContent = mode === 'income' ? '+' : '−';
          heroSign.className = `tx-hero-sign ${mode === 'income' ? 'income' : 'expense'}`;
        }
        amtInput.classList.toggle('income', mode === 'income');
        if (stdSourceLabel) {
          stdSourceLabel.textContent = mode === 'income' ? tr(lang, '入帳來源', 'Deposit To') : tr(lang, '付款來源', 'Pay From');
        }
        if (mode === 'income') {
          titleInput.placeholder = tr(lang, '例如：月薪、花紅、股息、網購退款', 'e.g. Salary, Bonus, Dividend, Refund');
        } else if (mode === 'expense') {
          titleInput.placeholder = tr(lang, '例如：Starbucks、大家樂、港鐵、百佳', 'e.g. Starbucks, Cafe de Coral, MTR, PARKnSHOP');
        }
        amtInput.required = mode === 'expense' || mode === 'income';
        if (mode === 'expense' || mode === 'income') {
          populateCats(mode);
          refreshMerchantDatalist(mode);
          refreshRefundSelector();
          syncFxActualVisibility();
          updateStandardPreview();
        } else if (mode === 'stock') {
          syncStockActionUI();
        } else if (mode === 'cashout') {
          updateCashoutPreview();
        }
      };

      panel.querySelectorAll<HTMLElement>('[data-tx-mode]').forEach((b) => {
        b.addEventListener('click', () => switchMode(b.dataset.txMode || 'expense'));
      });

      // Clickable #tag chips
      panel.querySelectorAll<HTMLElement>('[data-append-tag]').forEach((chip) => {
        chip.addEventListener('click', () => {
          if (!tagsInput) return;
          const tg = chip.dataset.appendTag || '';
          if (!tg) return;
          const existing = tagsInput.value
            .split(/[,，]/)
            .map((x) => x.trim())
            .filter(Boolean);
          if (existing.includes(tg)) {
            tagsInput.value = existing.filter((x) => x !== tg).join(', ');
          } else {
            tagsInput.value = [...existing, tg].join(', ');
          }
          syncOptionChipDots();
        });
      });

      // Repay card quick fill (fillCardDebt) + live hint
      const repayCardSel = form.querySelector<HTMLSelectElement>('select[name="repayCard"]');
      const repayAmtInput = form.querySelector<HTMLInputElement>('input[name="repayAmt"]');
      const repayDebtHint = panel.querySelector<HTMLElement>('[data-repay-debt-hint]');
      const coCardSel = form.querySelector<HTMLSelectElement>('select[name="coCard"]');
      const updateRepayDebtHint = () => {
        if (!repayCardSel || !repayDebtHint) return;
        const c = ctx.getState().creditCards.find((x) => x.id === repayCardSel.value);
        if (!c) {
          repayDebtHint.textContent = tr(lang, '請先新增信用卡', 'Please add a credit card first');
          return;
        }
        repayDebtHint.textContent = tr(
          lang,
          `結單應繳結欠 ${formatMoney(c.billedAmount)} · 未出帳單 ${formatMoney(c.unbilledAmount)} · 現時總結欠 ${formatMoney(financeMoney(c.billedAmount + c.unbilledAmount))}`,
          `Statement Due ${formatMoney(c.billedAmount)} · Unbilled ${formatMoney(c.unbilledAmount)} · Total ${formatMoney(financeMoney(c.billedAmount + c.unbilledAmount))}`
        );
      };
      repayCardSel?.addEventListener('change', updateRepayDebtHint);
      panel.querySelectorAll<HTMLElement>('[data-fill-card-debt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!repayCardSel || !repayAmtInput) return;
          const c = ctx.getState().creditCards.find((x) => x.id === repayCardSel.value);
          if (!c) return;
          const fillKind = btn.dataset.fillCardDebt;
          const amt =
            fillKind === 'total'
              ? financeMoney(c.billedAmount + c.unbilledAmount)
              : financeMoney(c.billedAmount > 0 ? c.billedAmount : c.unbilledAmount);
          if (amt > 0) {
            repayAmtInput.value = amt.toFixed(2);
          } else {
            ctx.showToast(
              tr(lang, `「${c.name}」目前沒有未償還結欠`, `"${displayCardName(c.name, lang)}" has no outstanding balance`),
              { isError: true }
            );
          }
        });
      });

      const fromAccSel = form.querySelector<HTMLSelectElement>('select[name="fromAcc"]');
      const toAccSel = form.querySelector<HTMLSelectElement>('select[name="toAcc"]');
      const xferFromCcyWrap = panel.querySelector<HTMLElement>('[data-xfer-from-ccy-wrap]');
      const xferToCcyWrap = panel.querySelector<HTMLElement>('[data-xfer-to-ccy-wrap]');
      const xferToAmtWrap = panel.querySelector<HTMLElement>('[data-xfer-to-amt-wrap]');
      const xferLoanWrap = panel.querySelector<HTMLElement>('[data-xfer-loan-wrap]');
      const fromCcySel = form.querySelector<HTMLSelectElement>('select[name="fromCurrency"]');
      const toCcySel = form.querySelector<HTMLSelectElement>('select[name="toCurrency"]');
      const sameAccFxBtn = panel.querySelector<HTMLButtonElement>('[data-xfer-same-acc-fx]');
      const xferSwapBtn = panel.querySelector<HTMLButtonElement>('[data-xfer-swap]');

      const syncXferCrossCcyField = () => {
        const s = ctx.getState();
        const fromAcc = s.accounts.find((a) => a.id === fromAccSel?.value);
        const toAcc = s.accounts.find((a) => a.id === toAccSel?.value);
        const fromCcy = String(fromCcySel?.value || fromAcc?.currency || 'HKD').toUpperCase();
        const toCcy = String(toCcySel?.value || toAcc?.currency || 'HKD').toUpperCase();
        xferToAmtWrap?.classList.toggle('hidden', fromCcy === toCcy);
        xferLoanWrap?.classList.toggle('hidden', toAcc?.type !== 'loan');
      };

      const syncXferCurrencySelectors = (preferDifferentTo = false) => {
        if (!fromAccSel || !toAccSel || !fromCcySel || !toCcySel) return;
        const s = ctx.getState();
        const fromAcc = s.accounts.find((a) => a.id === fromAccSel.value);
        const toAcc = s.accounts.find((a) => a.id === toAccSel.value);
        const prevFromCcy = fromCcySel.value;
        const prevToCcy = toCcySel.value;

        const canSameAccFx = Boolean(fromAcc && (fromAcc.type === 'broker' || fromAcc.type === 'bank'));
        sameAccFxBtn?.classList.toggle('hidden', !canSameAccFx);

        const isSameAcc = Boolean(fromAcc && toAcc && fromAcc.id === toAcc.id);
        const showFromCcy = Boolean((fromAcc && isMultiCurrencyAccount(fromAcc)) || (isSameAcc && canSameAccFx));
        const showToCcy = Boolean((toAcc && isMultiCurrencyAccount(toAcc)) || (isSameAcc && canSameAccFx));
        xferFromCcyWrap?.classList.toggle('hidden', !showFromCcy);
        xferToCcyWrap?.classList.toggle('hidden', !showToCcy);

        if (fromAcc) {
          const pockets = getAccountCurrencyBalances(fromAcc);
          const ccys = getAccountCurrencies(fromAcc);
          fromCcySel.innerHTML = ccys
            .map((c) => {
              const balStr = Number(pockets[c] ?? 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
              return `<option value="${c}">${c}${tr(lang, `（餘額 ${balStr}）`, ` (Bal ${balStr})`)}</option>`;
            })
            .join('');
          fromCcySel.value = ccys.includes(prevFromCcy) ? prevFromCcy : fromAcc.currency;
        } else {
          fromCcySel.innerHTML = '<option value="HKD">HKD</option>';
        }

        if (toAcc) {
          const pockets = getAccountCurrencyBalances(toAcc);
          const existingCcys = getAccountCurrencies(toAcc);
          const activeList = getActiveCurrencies(s.enabledCurrencies, existingCcys);
          const allowNewPocket = toAcc.type === 'broker' || toAcc.type === 'bank';
          const optHtml = [
            ...existingCcys.map((c) => {
              const balStr = Number(pockets[c] ?? 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
              return `<option value="${c}">${c}${tr(lang, `（現有 · 餘額 ${balStr}）`, ` (Existing · Bal ${balStr})`)}</option>`;
            }),
            ...(allowNewPocket
              ? activeList
                  .filter((c) => !existingCcys.includes(c.code))
                  .map(
                    (c) =>
                      `<option value="${c.code}">${c.code} ${displayCurrencyName(c.code, c.name, lang)}${tr(lang, '（新子倉）', ' (New)')}</option>`
                  )
              : []),
          ].join('');
          toCcySel.innerHTML = optHtml;
          const allToVals = Array.from(toCcySel.options).map((o) => o.value);
          const chosenFromCcy = fromCcySel.value || fromAcc?.currency || 'HKD';
          if (preferDifferentTo || (isSameAcc && (!prevToCcy || prevToCcy === chosenFromCcy))) {
            const alt =
              existingCcys.find((c) => c !== chosenFromCcy) ||
              (chosenFromCcy !== 'USD' && allToVals.includes('USD') ? 'USD' : allToVals.find((c) => c !== chosenFromCcy)) ||
              toAcc.currency;
            toCcySel.value = alt;
          } else if (allToVals.includes(prevToCcy)) {
            toCcySel.value = prevToCcy;
          } else if (!isSameAcc && existingCcys.includes(chosenFromCcy)) {
            toCcySel.value = chosenFromCcy;
          } else {
            toCcySel.value = toAcc.currency;
          }
        } else {
          toCcySel.innerHTML = '<option value="HKD">HKD</option>';
        }
        syncXferCrossCcyField();
        updateXferPreview();
      };

      fromAccSel?.addEventListener('change', () => syncXferCurrencySelectors(false));
      toAccSel?.addEventListener('change', () => syncXferCurrencySelectors(false));
      fromCcySel?.addEventListener('change', () => {
        if (fromAccSel && toAccSel && fromAccSel.value === toAccSel.value && toCcySel && toCcySel.value === fromCcySel.value) {
          syncXferCurrencySelectors(true);
          return;
        }
        syncXferCrossCcyField();
        updateXferPreview();
      });
      toCcySel?.addEventListener('change', () => {
        syncXferCrossCcyField();
        updateXferPreview();
      });
      sameAccFxBtn?.addEventListener('click', () => {
        if (!fromAccSel || !toAccSel) return;
        toAccSel.value = fromAccSel.value;
        syncXferCurrencySelectors(true);
      });
      xferSwapBtn?.addEventListener('click', () => {
        if (!fromAccSel || !toAccSel) return;
        const oldFrom = fromAccSel.value;
        const oldTo = toAccSel.value;
        if (oldFrom === oldTo && fromCcySel && toCcySel) {
          const fc = fromCcySel.value;
          const tc = toCcySel.value;
          if (Array.from(fromCcySel.options).some((o) => o.value === tc)) {
            fromCcySel.value = tc;
            if (Array.from(toCcySel.options).some((o) => o.value === fc)) toCcySel.value = fc;
            syncXferCrossCcyField();
            updateXferPreview();
            return;
          }
        }
        fromAccSel.value = oldTo;
        toAccSel.value = oldFrom;
        syncXferCurrencySelectors(false);
      });

      const stdAccCcyWrap = panel.querySelector<HTMLElement>('[data-std-acc-ccy-wrap]');
      const stdAccCcySel = form.querySelector<HTMLSelectElement>('select[name="stdAccountCurrency"]');
      const syncStdAccountCurrencySelector = () => {
        if (!stdAccCcyWrap || !stdAccCcySel) return;
        const ref = accSel.value || '';
        const pickedAcc = ref.startsWith('acc:') ? ctx.getState().accounts.find((a) => a.id === ref.slice(4)) : undefined;
        const isMulti = Boolean(pickedAcc && isMultiCurrencyAccount(pickedAcc));
        stdAccCcyWrap.classList.toggle('hidden', !isMulti);
        if (!pickedAcc || !isMulti) {
          stdAccCcySel.innerHTML = `<option value="">${tr(lang, '自動', 'Auto')}</option>`;
          stdAccCcySel.value = '';
          return;
        }
        const prev = stdAccCcySel.value;
        const pockets = getAccountCurrencyBalances(pickedAcc);
        const ccys = getAccountCurrencies(pickedAcc);
        stdAccCcySel.innerHTML =
          `<option value="">${tr(lang, `自動配對（與交易幣種相同，否則 ${escapeHtml(pickedAcc.currency)}）`, `Auto-match (tx currency, else ${escapeHtml(pickedAcc.currency)})`)}</option>` +
          ccys
            .map((c) => {
              const balStr = Number(pockets[c] ?? 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
              return `<option value="${c}">${c} ${tr(lang, `子倉（餘額 ${balStr}）`, `Pocket (Bal ${balStr})`)}</option>`;
            })
            .join('');
        stdAccCcySel.value = ccys.includes(prev) ? prev : '';
      };

      // Smart default for Transfer To Account (avoid defaulting From === To when user has 2+ accounts)
      if (!initialOpts?.inAccountFx && fromAccSel && toAccSel && fromAccSel.value === toAccSel.value && toAccSel.options.length > 1) {
        toAccSel.selectedIndex = 1;
      }

      // Apply initial mode & card/account preselection
      if (initialOpts?.accountId) {
        if (Array.from(accSel.options).some((o) => o.value === `acc:${initialOpts.accountId}`)) {
          accSel.value = `acc:${initialOpts.accountId}`;
        }
        if (fromAccSel && Array.from(fromAccSel.options).some((o) => o.value === initialOpts.accountId)) {
          fromAccSel.value = initialOpts.accountId;
        }
        if (initialOpts.inAccountFx && toAccSel && Array.from(toAccSel.options).some((o) => o.value === initialOpts.accountId)) {
          toAccSel.value = initialOpts.accountId;
        }
      }
      if (initialOpts?.cardId) {
        if (Array.from(accSel.options).some((o) => o.value === `card:${initialOpts.cardId}`)) {
          accSel.value = `card:${initialOpts.cardId}`;
        }
        if (repayCardSel && Array.from(repayCardSel.options).some((o) => o.value === initialOpts.cardId)) {
          repayCardSel.value = initialOpts.cardId;
        }
        if (coCardSel && Array.from(coCardSel.options).some((o) => o.value === initialOpts.cardId)) {
          coCardSel.value = initialOpts.cardId;
        }
      }
      switchMode(startMode);
      syncStdAccountCurrencySelector();
      syncXferCurrencySelectors(Boolean(initialOpts?.inAccountFx));
      updateRepayDebtHint();
      titleInput.addEventListener('change', () => {
        const hit = findMerchantMemory(merchantMemory, titleInput.value);
        if (!hit) {
          merchantHint.classList.add('hidden');
          return;
        }
        if (Array.from(catSel.options).some((o) => o.value === hit.category)) {
          catSel.value = hit.category;
          catSel.onchange?.(new Event('change'));
          if (hit.subcategory && Array.from(subSel.options).some((o) => o.value === hit.subcategory)) {
            subSel.value = hit.subcategory;
          }
        }
        if (hit.accountRef && Array.from(accSel.options).some((o) => o.value === hit.accountRef)) {
          accSel.value = hit.accountRef;
          refreshRefundSelector();
          syncStdAccountCurrencySelector();
        }
        merchantHint.textContent = tr(
          lang,
          `已自動套用「${hit.title}」常用分類（${hit.category}）與付款來源`,
          `Auto-applied "${hit.title}" (${displayCategory(hit.category, lang)}) & payment source`
        );
        merchantHint.classList.remove('hidden');
        updateStandardPreview();
      });
      accSel.addEventListener('change', () => {
        refreshRefundSelector();
        syncStdAccountCurrencySelector();
        updateStandardPreview();
      });
      stdAccCcySel?.addEventListener('change', updateStandardPreview);
      const stockAccSel = form.querySelector<HTMLSelectElement>('select[name="stockAcc"]');
      const stockBrokerSel = form.querySelector<HTMLSelectElement>('select[name="brokerId"]');
      const stockCashCcyWrap = panel.querySelector<HTMLElement>('[data-stock-cash-ccy-wrap]');
      const stockCashCcySel = form.querySelector<HTMLSelectElement>('select[name="stockCashCurrency"]');
      if (initialOpts?.accountId && stockAccSel && Array.from(stockAccSel.options).some((o) => o.value === initialOpts.accountId)) {
        stockAccSel.value = initialOpts.accountId;
      } else if (stockAccSel) {
        // Default to the user's first brokerage account instead of a bank account when trading stocks
        const firstBrokerAcc = ctx.getState().accounts.find((a) => a.type === 'broker');
        if (firstBrokerAcc && Array.from(stockAccSel.options).some((o) => o.value === firstBrokerAcc.id)) {
          stockAccSel.value = firstBrokerAcc.id;
        }
      }
      const syncStockCashCurrencySelector = () => {
        if (!stockAccSel || !stockCashCcyWrap || !stockCashCcySel) return;
        const pickedAcc = ctx.getState().accounts.find((a) => a.id === stockAccSel.value);
        const isMulti = Boolean(pickedAcc && isMultiCurrencyAccount(pickedAcc));
        stockCashCcyWrap.classList.toggle('hidden', !isMulti);
        if (!pickedAcc || !isMulti) {
          stockCashCcySel.innerHTML = `<option value="">${tr(lang, '自動', 'Auto')}</option>`;
          stockCashCcySel.value = '';
          return;
        }
        const prev = stockCashCcySel.value;
        const pockets = getAccountCurrencyBalances(pickedAcc);
        const ccys = getAccountCurrencies(pickedAcc);
        stockCashCcySel.innerHTML =
          `<option value="">${tr(lang, `自動配對（優先按股票計價幣種，否則 ${escapeHtml(pickedAcc.currency)}）`, `Auto-match (stock currency, else ${escapeHtml(pickedAcc.currency)})`)}</option>` +
          ccys
            .map((c) => {
              const balStr = Number(pockets[c] ?? 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
              return `<option value="${c}">${c} ${tr(lang, `子倉（餘額 ${balStr}）`, `Pocket (Bal ${balStr})`)}</option>`;
            })
            .join('');
        stockCashCcySel.value = ccys.includes(prev) ? prev : '';
      };
      const syncStockBrokerFromAccount = () => {
        if (!stockAccSel || !stockBrokerSel) return;
        const pickedAcc = ctx.getState().accounts.find((a) => a.id === stockAccSel.value);
        if (pickedAcc?.brokerId && Array.from(stockBrokerSel.options).some((o) => o.value === pickedAcc.brokerId)) {
          stockBrokerSel.value = pickedAcc.brokerId;
        }
        syncStockCashCurrencySelector();
      };
      stockAccSel?.addEventListener('change', () => {
        syncStockBrokerFromAccount();
        updateStockPreview();
      });
      stockCashCcySel?.addEventListener('change', updateStockPreview);
      syncStockBrokerFromAccount();
      syncStockActionUI();
      form.addEventListener('input', () => {
        syncOptionChipDots();
        if (modeInput.value === 'expense' || modeInput.value === 'income') {
          updateStandardPreview();
          if (aaCb.checked) updateAAPreview();
          if (splitCb?.checked) updateSplitSummary();
        } else if (modeInput.value === 'transfer') updateXferPreview();
        else if (modeInput.value === 'cashout') updateCashoutPreview();
        else if (modeInput.value === 'stock') updateStockPreview();
      });
      panel.querySelector('[data-us-div-tax]')?.addEventListener('click', () => {
        const priceEl = form.querySelector<HTMLInputElement>('input[name="price"]')!;
        const taxEl = form.querySelector<HTMLInputElement>('input[name="taxOrig"]')!;
        const gross = parseFormAmount(priceEl.value, 0);
        if (gross > 0) {
          taxEl.value = financeMoney(gross * 0.3).toFixed(2);
          updateStockPreview();
        }
      });

      const doSubmit = async (keepOpen: boolean) => {
        const s = ctx.getState();
        const fd = new FormData(form);
        const mode = String(fd.get('mode') || 'expense');
        const date = String(fd.get('date') || getLocalDateStr());
        let savedStdCategory = '';
        let savedStdSubcategory = '';

        if (mode === 'expense' || mode === 'income') {
          const rawVal = evalSafeAmountExpression(fd.get('amount'));
          if (!Number.isFinite(rawVal) || rawVal <= 0) {
            ctx.showToast(tr(lang, '請輸入大於零的有效金額', 'Please enter a valid amount greater than zero'), { isError: true });
            return;
          }
          const resolvedCatInput = getResolvedCategoryInput();
          if (resolvedCatInput.isCustomCat && !resolvedCatInput.category) {
            ctx.showToast(tr(lang, '請輸入新主分類名稱', 'Please enter a new category name'), { isError: true });
            return;
          }
          if (!resolvedCatInput.isCustomCat && resolvedCatInput.rawSub === '__custom__' && !resolvedCatInput.subcategory) {
            ctx.showToast(
              tr(lang, '請輸入新子分類名稱，或改選「不指定」', 'Please enter a subcategory name or choose (None)'),
              { isError: true }
            );
            return;
          }
          const finalCategory = resolvedCatInput.category || '其他';
          const finalSubcategory = resolvedCatInput.subcategory;
          const ccy = String(fd.get('currency') || 'HKD').toUpperCase();
          const fx = getCurrencyRate(ccy, s.fxRates, s.fxManualOverrides) || 1;
          const actualHKD = parseFormAmount(fd.get('actualHKD'), 0);
          const accRef = String(fd.get('accountRef') || '');
          let grossHKD = actualHKD > 0 ? financeMoney(actualHKD) : financeMoney(rawVal * fx);
          let fxFeeHKD = 0;

          const rebateOffsetCardId = mode === 'expense' ? String(fd.get('rebateOffsetCardId') || '') || null : null;
          const rebateOffset = rebateOffsetCardId ? Math.max(0, financeMoney(parseFormAmount(fd.get('rebateOffsetAmt'), 0))) : 0;
          const refundOfTxId = mode === 'income' && accRef.startsWith('card:') ? String(fd.get('refundOfTxId') || '') || null : null;

          let accountName = '';
          let rebateEarned = 0;
          let rebateUnit: Transaction['rebateUnit'] = null;
          let rebateRuleId: string | null = null;
          let rebateRuleName: string | null = null;

          if (accRef.startsWith('card:')) {
            const card = s.creditCards.find((c) => c.id === accRef.slice(5));
            if (!card) {
              ctx.showToast(tr(lang, '請先建立信用卡或選擇戶口', 'Please add a credit card or select an account'), { isError: true });
              return;
            }
            accountName = card.name;
            if (mode === 'expense' && ccy !== 'HKD') {
              if (actualHKD > 0) fxFeeHKD = Math.max(0, financeMoney(actualHKD - rawVal * fx));
              else if (Number(card.fxFeeRate || 0) > 0) {
                fxFeeHKD = financeMoney(grossHKD * Number(card.fxFeeRate));
                grossHKD = financeMoney(grossHKD + fxFeeHKD);
              }
            }
          } else if (accRef.startsWith('acc:')) {
            const acc = s.accounts.find((a) => a.id === accRef.slice(4));
            if (!acc) {
              ctx.showToast(tr(lang, '請先建立戶口', 'Please add an account first'), { isError: true });
              return;
            }
            accountName = acc.name;
          } else {
            ctx.showToast(tr(lang, '請選擇付款／入帳來源', 'Please select a payment or deposit source'), { isError: true });
            return;
          }

          const amountHKD = Math.max(0, financeMoney(grossHKD - rebateOffset));

          let splits: SplitCategoryItem[] | undefined;
          if (mode === 'expense' && splitCb?.checked) {
            const rows = readSplitRows();
            if (rows.length > 0) {
              const splitSum = financeMoney(rows.reduce((a, b) => a + b.amountHKD, 0));
              if (Math.abs(splitSum - amountHKD) > 0.05) {
                ctx.showToast(
                  tr(
                    lang,
                    `拆單金額合計 $${splitSum.toFixed(2)} 與交易總額 $${amountHKD.toFixed(2)} 不符，請調整後儲存`,
                    `Split total $${splitSum.toFixed(2)} does not match transaction total $${amountHKD.toFixed(2)}`
                  ),
                  { isError: true }
                );
                return;
              }
              splits = rows;
            }
          }

          if (accRef.startsWith('card:') && mode === 'expense') {
            const card = s.creditCards.find((c) => c.id === accRef.slice(5))!;
            const rw = computeCardRebate(
              card,
              amountHKD,
              finalCategory,
              String(fd.get('title') || ''),
              date,
              s.transactions,
              undefined,
              fxFeeHKD
            );
            rebateEarned = rw.rebate;
            rebateUnit = rw.unit;
            rebateRuleId = rw.ruleId;
            rebateRuleName = rw.ruleName;
          }

          let receiptAttachmentId: string | undefined;
          if (pendingReceiptDataUrl) {
            const rcptId = createUniqueId('rcpt');
            const saved = await ctx.storage.saveAttachment(rcptId, pendingReceiptDataUrl);
            if (saved) receiptAttachmentId = rcptId;
          }

          const tags = String(fd.get('tags') || '')
            .split(/[,，]/)
            .map((t) => t.trim())
            .filter(Boolean);
          const enableAA = mode === 'expense' && fd.get('enableAASplit') === 'on';
          const aaOwnShare = enableAA ? Math.max(0, financeMoney(parseFormAmount(fd.get('aaOwnShareHKD'), 0))) : 0;
          const splitPeerShareHKD = enableAA && amountHKD > aaOwnShare ? financeMoney(amountHKD - aaOwnShare) : 0;
          if (splitPeerShareHKD > 0 && !tags.includes('AA分帳')) {
            tags.push('AA分帳');
          }
          const stdAccCcy = accRef.startsWith('acc:')
            ? String(fd.get('stdAccountCurrency') || '').trim().toUpperCase() || undefined
            : undefined;
          const title = String(fd.get('title') || '').trim() || displayCategory(finalCategory, lang) || tr(lang, '記帳', 'Entry');
          const tx: Transaction = {
            id: createUniqueId('tx'),
            date,
            type: mode,
            title,
            merchant: title,
            category: finalCategory,
            subcategory: finalSubcategory,
            amountHKD,
            grossAmountHKD: grossHKD,
            originalCurrency: ccy,
            originalAmount: rawVal,
            txFxRate: ccy === 'HKD' ? 1 : Number((grossHKD / rawVal).toFixed(6)),
            fxFeeHKD,
            accountRef: accRef,
            accountName,
            accountCurrency: stdAccCcy,
            isCard: accRef.startsWith('card:'),
            rebateEarned,
            rebateUnit,
            rebateRuleId,
            rebateRuleName,
            rebateOffset: rebateOffset > 0 ? rebateOffset : undefined,
            rebateOffsetCardId: rebateOffset > 0 ? rebateOffsetCardId : null,
            refundOfTxId,
            tags,
            note: String(fd.get('note') || '').trim() || undefined,
            splits,
            receiptAttachmentId,
            reimbursable: fd.get('reimbursable') === 'on' || splitPeerShareHKD > 0,
            splitTotalHKD: splitPeerShareHKD > 0 ? amountHKD : undefined,
            splitPeerShareHKD: splitPeerShareHKD > 0 ? splitPeerShareHKD : undefined,
            splitSettled: splitPeerShareHKD > 0 ? false : undefined,
            updatedAt: new Date().toISOString(),
          };
          const res = commitTransaction(s, tx);
          if (!res.ok) {
            if (receiptAttachmentId) await ctx.storage.deleteAttachment(receiptAttachmentId);
            ctx.showToast(res.error || tr(lang, '記帳失敗', 'Failed to save entry'), { isError: true });
            return;
          }
          if (resolvedCatInput.isCustomCat || resolvedCatInput.isCustomSub) {
            ensureCustomCategory(s, mode, finalCategory, finalSubcategory);
          }
          savedStdCategory = finalCategory;
          savedStdSubcategory = finalSubcategory;

          if (makeRecCb.checked) {
            const freq = String(fd.get('recFreq') || '每月') as RecurringFrequency;
            const totalCount = Math.max(0, parseInt(String(fd.get('recTotalCount') || '0'), 10));
            const nextDate = addRecurringDate(date, freq, Number(date.slice(8, 10)));
            const recSave = saveRecurringSchedule(s, {
              title,
              amount: amountHKD,
              amountOriginal: rawVal,
              originalCurrency: ccy,
              frequency: freq,
              nextDate: totalCount === 1 ? '' : nextDate,
              category: tx.category,
              flowType: mode,
              type: mode,
              accountRef: accRef,
              accountName,
              endMode: totalCount > 0 ? 'count' : 'indefinite',
              indefinite: totalCount === 0,
              totalCount,
              endDate: '',
              enabled: totalCount !== 1,
            });
            if (recSave.item) recSave.item.postedCount = 1;
          }

          if (fd.get('saveAsTemplate') === 'on') {
            const exists = s.quickTemplates.some(
              (tpl) => tpl.title === title && tpl.amountOriginal === rawVal && tpl.accountRef === accRef
            );
            if (!exists) {
              s.quickTemplates.push({
                id: createUniqueId('tpl'),
                name: title.slice(0, 14),
                flowType: mode,
                title,
                category: tx.category,
                subcategory: tx.subcategory || '',
                amountOriginal: rawVal,
                originalCurrency: ccy,
                accountRef: accRef,
                tags,
                updatedAt: new Date().toISOString(),
              });
            }
          }
        } else if (mode === 'transfer') {
          const fromId = String(fd.get('fromAcc') || '');
          const toId = String(fd.get('toAcc') || '');
          const fromAcc = s.accounts.find((a) => a.id === fromId);
          const toAcc = s.accounts.find((a) => a.id === toId);
          const fromCcy = String(fd.get('fromCurrency') || fromAcc?.currency || 'HKD').trim().toUpperCase();
          const toCcy = String(fd.get('toCurrency') || toAcc?.currency || 'HKD').trim().toUpperCase();
          const fromAmt = financeMoney(parseFormAmount(fd.get('xferFromAmt'), 0));
          const toAmtCustom = parseFormAmount(fd.get('xferToAmt'), 0);
          const loanInterest = financeMoney(parseFormAmount(fd.get('loanInterest'), 0));
          const isSameAcc = fromId === toId;
          if (!fromAcc || !toAcc || !(fromAmt > 0)) {
            ctx.showToast(
              tr(lang, '請選擇戶口並輸入大於零的轉出金額', 'Please select accounts and enter an amount greater than zero'),
              { isError: true }
            );
            return;
          }
          if (isSameAcc && fromCcy === toCcy) {
            ctx.showToast(
              tr(lang, '同戶口換匯必須選擇不同幣種（例如 HKD → USD）', 'In-account FX requires different source and target currencies (e.g. HKD → USD)'),
              { isError: true }
            );
            return;
          }
          const fromFx = getCurrencyRate(fromCcy, s.fxRates, s.fxManualOverrides) || 1;
          const amountHKD = financeMoney(fromAmt * fromFx);
          const quote = toAmtCustom > 0 && fromCcy !== toCcy ? formatCrossFxQuote(fromCcy, fromAmt, toCcy, toAmtCustom) : { rate: null, text: '' };
          const xferTitle = isSameAcc
            ? tr(lang, `倉內換匯：${fromAcc.name} (${fromCcy} → ${toCcy})`, `In-Account FX: ${fromAcc.name} (${fromCcy} → ${toCcy})`)
            : toAcc.type === 'loan'
            ? tr(lang, `貸款還款：${fromAcc.name} → ${toAcc.name}`, `Loan Repayment: ${fromAcc.name} → ${toAcc.name}`)
            : fromCcy !== toCcy
            ? tr(lang, `跨幣轉帳：${fromAcc.name} (${fromCcy}) → ${toAcc.name} (${toCcy})`, `FX Transfer: ${fromAcc.name} (${fromCcy}) → ${toAcc.name} (${toCcy})`)
            : tr(lang, `戶口轉帳：${fromAcc.name} → ${toAcc.name}`, `Transfer: ${fromAcc.name} → ${toAcc.name}`);
          const res = commitTransaction(s, {
            id: createUniqueId('tx'),
            date,
            type: 'transfer',
            title: xferTitle,
            category: isSameAcc ? '貨幣兌換' : toAcc.type === 'loan' ? '貸款還款' : '戶口轉帳',
            amountHKD,
            accountRef: `acc:${fromAcc.id}`,
            accountName: fromAcc.name,
            fromAccountId: fromAcc.id,
            toAccountId: toAcc.id,
            fromCurrency: fromCcy,
            toCurrency: toCcy,
            fromAmount: fromAmt,
            toAmount: toAmtCustom > 0 ? financeMoney(toAmtCustom) : null,
            impliedFxRate: quote.rate,
            loanInterestHKD: toAcc.type === 'loan' ? loanInterest : 0,
            loanPrincipalHKD: toAcc.type === 'loan' ? financeMoney(amountHKD - loanInterest) : undefined,
            note: quote.text ? tr(lang, `實際匯率：${quote.text}`, `Actual FX: ${quote.text}`) : '',
          });
          if (!res.ok) {
            ctx.showToast(res.error || tr(lang, '轉帳失敗', 'Transfer failed'), { isError: true });
            return;
          }
        } else if (mode === 'repay') {
          const accId = String(fd.get('repayAcc') || '');
          const cardId = String(fd.get('repayCard') || '');
          const amt = financeMoney(parseFormAmount(fd.get('repayAmt'), 0));
          const card = s.creditCards.find((c) => c.id === cardId);
          const acc = s.accounts.find((a) => a.id === accId);
          if (!card || !acc || !(amt > 0)) {
            ctx.showToast(
              tr(lang, '請選擇扣款戶口、信用卡與正數金額', 'Please select a payment account, credit card, and positive amount'),
              { isError: true }
            );
            return;
          }
          const res = commitTransaction(s, {
            id: createUniqueId('tx'),
            date,
            type: 'repay',
            title: tr(lang, `繳付 ${card.name} 卡數`, `Repay ${displayCardName(card.name, lang)}`),
            category: '卡數還款',
            amountHKD: amt,
            accountRef: `acc:${acc.id}`,
            accountName: acc.name,
            fromAccountId: acc.id,
            cardId: card.id,
            targetName: card.name,
          });
          if (!res.ok) {
            ctx.showToast(res.error || tr(lang, '還款失敗', 'Repayment failed'), { isError: true });
            return;
          }
        } else if (mode === 'cashout') {
          const cardId = String(fd.get('coCard') || '');
          const destId = String(fd.get('coDest') || '');
          const gross = financeMoney(parseFormAmount(fd.get('coGross'), 0));
          const fee = Math.max(0, financeMoney(parseFormAmount(fd.get('coFee'), 0)));
          const card = s.creditCards.find((c) => c.id === cardId);
          if (!card || !(gross > fee)) {
            ctx.showToast(
              tr(lang, '請選擇信用卡並確保套現總額大於手續費', 'Please select a credit card and ensure gross amount exceeds fee'),
              { isError: true }
            );
            return;
          }
          const res = commitTransaction(s, {
            id: createUniqueId('txco'),
            date,
            type: 'cashout',
            title: tr(lang, `信用卡套現：${card.name}`, `Card Cashout: ${displayCardName(card.name, lang)}`),
            category: '信用卡套現',
            amountHKD: gross,
            feeHKD: fee,
            netCashAmt: financeMoney(gross - fee),
            cardId: card.id,
            destinationAccountId: destId,
            accountRef: `card:${card.id}`,
            accountName: card.name,
          });
          if (!res.ok) {
            ctx.showToast(res.error || tr(lang, '套現記錄失敗', 'Failed to record cashout'), { isError: true });
            return;
          }
        } else if (mode === 'stock') {
          const action = String(fd.get('stockAction') || 'buy') as 'buy' | 'sell' | 'dividend';
          const ticker = normalizeTicker(String(fd.get('ticker') || ''));
          const resolvedStockName =
            String(fd.get('stockName') || '').trim() || lookupStockName(s, ticker) || ticker;
          if (resolvedStockName && resolvedStockName !== ticker) {
            rememberStockName(s, ticker, resolvedStockName);
          }
          const info = getTickerInfo(ticker);
          const fx = getCurrencyRate(info.currency, s.fxRates, s.fxManualOverrides) || 1;
          const accId = String(fd.get('stockAcc') || '');
          const stockCashCcy = String(fd.get('stockCashCurrency') || '').trim().toUpperCase() || undefined;
          const brokerId = String(fd.get('brokerId') || 'futu');
          const price = parseFormAmount(fd.get('price'), 0, { precision: 6 });
          const shares = parseFormAmount(fd.get('shares'), 0, { precision: 6 });
          const taxOrig = Math.max(0, parseFormAmount(fd.get('taxOrig'), 0));
          const customFeeStr = String(fd.get('customFeeOrig') || '').trim();

          if (action === 'dividend') {
            const netHKD = financeMoney(Math.max(0, price - taxOrig) * fx);
            const res = commitTransaction(s, {
              id: createUniqueId('txdiv'),
              date,
              type: 'stock_dividend',
              stockAction: 'dividend',
              ticker,
              stockName: resolvedStockName,
              accountId: accId,
              accountCurrency: stockCashCcy,
              originalCurrency: info.currency,
              originalAmount: price,
              taxOrig,
              txFxRate: fx,
              amountHKD: netHKD,
              title: tr(lang, `股息入帳：${resolvedStockName} (${ticker})`, `Dividend: ${resolvedStockName} (${ticker})`),
              category: '投資',
            });
            if (!res.ok) {
              ctx.showToast(res.error || tr(lang, '股息記錄失敗', 'Failed to record dividend'), { isError: true });
              return;
            }
          } else {
            const stampExempt = info.market === 'HK' && isHKStampExemptETF(ticker);
            const q = getBrokerFeeQuote(s.brokers, brokerId, shares * price, info.market, shares, action, { stampExempt });
            const feeOrig = customFeeStr !== '' ? Math.max(0, Number(customFeeStr)) : q.total;
            const res = commitTransaction(s, {
              id: createUniqueId('txst'),
              date,
              type: 'stock',
              stockAction: action,
              ticker,
              stockName: resolvedStockName,
              accountId: accId,
              accountCurrency: stockCashCcy,
              brokerId,
              shares,
              price,
              feeOrig,
              stampExempt,
              originalCurrency: info.currency,
              txFxRate: fx,
              amountHKD: financeMoney((shares * price + (action === 'buy' ? feeOrig : -feeOrig)) * fx),
              title: tr(
                lang,
                `${action === 'buy' ? '買入' : '賣出'} ${resolvedStockName} (${shares}股)`,
                `${action === 'buy' ? 'Buy' : 'Sell'} ${resolvedStockName} (${shares} sh)`
              ),
              category: '投資',
            });
            if (!res.ok) {
              ctx.showToast(res.error || tr(lang, '股票交易失敗', 'Stock trade failed'), { isError: true });
              return;
            }
          }
        }

        triggerHapticLight();
        await ctx.persist();
        ctx.render();
        if (keepOpen) {
          if ((mode === 'expense' || mode === 'income') && savedStdCategory) {
            populateCats(mode, savedStdCategory, savedStdSubcategory);
          }
          amtInput.value = '';
          const clearField = (name: string) => {
            const el = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
            if (el) el.value = '';
          };
          clearField('xferFromAmt');
          clearField('xferToAmt');
          clearField('repayAmt');
          clearField('coGross');
          clearField('coFee');
          pendingReceiptDataUrl = null;
          if (receiptFileInput) receiptFileInput.value = '';
          if (receiptPreviewImg) {
            receiptPreviewImg.src = '';
            receiptPreviewImg.classList.add('hidden');
          }
          clearReceiptBtn?.classList.add('hidden');
          if (splitCb) splitCb.checked = false;
          splitToggleWrap?.classList.remove('active');
          splitWrap?.classList.add('hidden');
          if (splitRowsHost) splitRowsHost.innerHTML = '';
          aaCb.checked = false;
          aaToggleWrap.classList.remove('active');
          aaWrap.classList.add('hidden');
          syncOptionChipDots();
          updateStandardPreview();
          updateXferPreview();
          updateCashoutPreview();
          updateRepayDebtHint();
          updateStockPreview();
          ctx.showToast(tr(lang, '已儲存！可繼續記下一筆', 'Saved! Ready for the next entry'));
        } else {
          ctx.closeSheet();
          ctx.showToast(tr(lang, '已成功記錄並更新結餘', 'Saved and balances updated'));
        }
      };

      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        void doSubmit(false);
      });
      panel.querySelector('[data-save-another]')?.addEventListener('click', () => void doSubmit(true));
      panel.querySelector('[data-open-advisor-from-tx]')?.addEventListener('click', () => {
        const fd = new FormData(form);
        const curAmt = evalSafeAmountExpression(fd.get('amount'));
        const curCcy = String(fd.get('currency') || 'HKD').toUpperCase();
        const curCat = getResolvedCategoryInput().category;
        const curTitle = String(fd.get('title') || '').trim();
        openCardAdvisorSheet(
          ctx,
          (cardId, amountOrig, currency, category, merchant) => {
            openAddTxSheet(ctx, preset, {
              mode: 'expense',
              cardId,
              amount: amountOrig,
              currency,
              category,
              title: merchant,
            });
          },
          {
            amount: Number.isFinite(curAmt) && curAmt > 0 ? curAmt : undefined,
            currency: curCcy,
            category: curCat,
            merchant: curTitle,
          }
        );
      });
    },
    advisorHeaderBtnHtml
  );
}

export function openEditTxSheet(ctx: AppContext, txId: string): void {
  const state = ctx.getState();
  const lang = resolveLanguage(state.generalSettings.language);
  const tx = state.transactions.find((x) => x.id === txId);
  if (!tx) return;
  const linkedRefunds = state.transactions.filter((x) => x.type === 'income' && x.refundOfTxId === tx.id);

  const canSwitchAcc =
    tx._financeEngineVersion === 1 &&
    (tx.type === 'expense' || tx.type === 'income') &&
    !tx.rebateOffsetCardId &&
    !tx.refundOfTxId;

  const cardTag = tr(lang, '信用卡', 'Card');
  const accSelectOpts = [
    ...state.accounts
      .filter((a) => a.type !== 'loan')
      .map((a) => {
        const ccyTag = isMultiCurrencyAccount(a) ? getAccountCurrencies(a).join('/') : a.currency;
        return `<option value="acc:${escapeHtml(a.id)}" ${tx.accountRef === `acc:${a.id}` ? 'selected' : ''}>[${accountTypeTag(a.type, lang)}] ${escapeHtml(a.name)} (${escapeHtml(ccyTag)})</option>`;
      }),
    ...(tx.type === 'expense'
      ? state.creditCards.map(
          (c) =>
            `<option value="card:${escapeHtml(c.id)}" ${tx.accountRef === `card:${c.id}` ? 'selected' : ''}>[${cardTag}] ${escapeHtml(displayCardName(c.name, lang))}</option>`
        )
      : []),
  ].join('');

  const canEditTransferAccounts = tx._financeEngineVersion === 1 && tx.type === 'transfer';
  const curFromAccId = tx.fromAccountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '');
  const curToAccId = tx.toAccountId || '';
  const buildTransferAccOpts = (selectedId: string) =>
    state.accounts
      .map((a) => {
        const ccyTag = isMultiCurrencyAccount(a) ? getAccountCurrencies(a).join('/') : a.currency;
        return `<option value="${escapeHtml(a.id)}" ${selectedId === a.id ? 'selected' : ''}>[${accountTypeTag(a.type, lang)}] ${escapeHtml(a.name)} (${escapeHtml(ccyTag)})</option>`;
      })
      .join('');

  const isForeignStd =
    tx._financeEngineVersion === 1 &&
    (tx.type === 'expense' || tx.type === 'income') &&
    Boolean(tx.originalCurrency && tx.originalCurrency !== 'HKD');
  const canDuplicate = tx.type !== 'holding_adjustment' && tx.type !== 'statement_close';
  const showSplitEditor = tx.type === 'expense' && (isFeatureEnabled(state, 'splitCategory') || Boolean(tx.splits && tx.splits.length > 0));
  const showReceiptEditor = isFeatureEnabled(state, 'receiptPhotos') || Boolean(tx.receiptAttachmentId);

  ctx.openSheet(
    tr(lang, '編輯交易', 'Edit Transaction'),
    `
      <form id="sheet-edit-tx-form" class="stack-sm">
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '商戶／標題', 'Merchant / Title')}</span>
            <input class="input" name="title" value="${escapeHtml(tx.title)}" required />
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, '日期', 'Date')}</span>
            <input class="input" name="date" type="date" value="${escapeHtml(tx.date)}" required />
          </label>
        </div>
        ${
          isForeignStd
            ? `<div class="form-grid-2">
                <label class="field">
                  <span class="field-label">${tr(lang, '原幣金額', 'Original Amount')} (${escapeHtml(tx.originalCurrency || '')})</span>
                  <input class="input tabular-nums" name="originalAmount" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${Number(tx.originalAmount || 0) > 0 ? Number(tx.originalAmount) : ''}" required />
                </label>
                <label class="field">
                  <span class="field-label">${tr(lang, '折算匯率', 'FX Rate')} (1 ${escapeHtml(tx.originalCurrency || '')} → HKD)</span>
                  <input class="input tabular-nums" name="txFxRate" type="number" step="0.000001" min="0.000001" value="${Number(tx.txFxRate || 1)}" required />
                </label>
              </div>`
            : ''
        }
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '金額 (HKD)', 'Amount (HKD)')}</span>
            <input class="input tabular-nums" name="amountHKD" type="text" inputmode="none" ${tx.type === 'holding_adjustment' || tx.type === 'stock' ? 'readonly' : 'data-open-calc'} placeholder="0.00" value="${Number(tx.amountHKD || 0) > 0 ? tx.amountHKD : ''}" />
          </label>
          ${
            tx.type === 'expense' || tx.type === 'income'
              ? `<label class="field">
                  <span class="field-label">${tr(lang, '主分類', 'Category')}</span>
                  <select class="select" name="category"></select>
                </label>`
              : `<label class="field">
                  <span class="field-label">${tr(lang, '分類', 'Category')}</span>
                  <input class="input" name="category" value="${escapeHtml(tx.category)}" />
                </label>`
          }
        </div>
        ${
          tx.type === 'expense' || tx.type === 'income'
            ? `<label class="field">
                <span class="field-label">${tr(lang, '子分類', 'Subcategory')}</span>
                <select class="select" name="subcategory"></select>
              </label>
              <div class="tx-drawer stack-sm hidden" data-edit-inline-custom-cat-wrap>
                <label class="field hidden" data-edit-custom-cat-wrap>
                  <span class="field-label">${tr(lang, '新主分類名稱', 'New Category Name')}</span>
                  <input class="input" name="customCategory" placeholder="${tr(lang, '輸入新分類名稱（儲存時自動加入）', 'Enter new category (auto-saved)')}" />
                </label>
                <label class="field hidden" data-edit-custom-sub-wrap>
                  <span class="field-label" data-edit-custom-sub-label>${tr(lang, '新子分類名稱（選填）', 'New Subcategory Name (Optional)')}</span>
                  <input class="input" name="customSubcategory" placeholder="${tr(lang, '輸入新子分類名稱（儲存時自動加入）', 'Enter new subcategory (auto-saved)')}" />
                </label>
              </div>`
            : ''
        }
        ${
          canSwitchAcc
            ? `<label class="field"><span class="field-label">${tr(lang, '付款／入帳來源（可原子切換戶口↔信用卡）', 'Account / Card (Switchable)')}</span><select class="select" name="accountRef">${accSelectOpts}</select></label>`
            : ''
        }
        ${
          tx.rebateOffsetCardId
            ? `<label class="field"><span class="field-label">${tr(lang, '回贈抵銷金額 (HKD)', 'Rebate Offset (HKD)')}</span><input class="input tabular-nums" name="rebateOffset" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${Number(tx.rebateOffset || 0) > 0 ? Number(tx.rebateOffset) : ''}" /></label>`
            : ''
        }
        ${
          tx.type === 'transfer'
            ? canEditTransferAccounts
              ? `<div class="tx-flow-stack">
                  <div class="tx-flow-card">
                    <label class="field">
                      <span class="field-label">${tr(lang, '轉出戶口', 'From Account')}</span>
                      <select class="select" name="fromAccountId">${buildTransferAccOpts(curFromAccId)}</select>
                    </label>
                    <label class="field hidden" data-edit-xfer-from-ccy-wrap>
                      <span class="field-label">${tr(lang, '轉出幣種', 'From Currency')}</span>
                      <select class="select" name="fromCurrency"></select>
                    </label>
                    <label class="field hidden" data-edit-xfer-from-amt-wrap>
                      <span class="field-label" data-edit-xfer-from-amt-label>${tr(lang, '轉出金額', 'Amount Sent')}</span>
                      <input class="input tabular-nums" name="fromAmount" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${tx.fromAmount && tx.fromAmount > 0 ? tx.fromAmount : ''}" />
                    </label>
                  </div>
                  <div class="tx-flow-divider">
                    <button type="button" class="tx-flow-swap-btn" data-edit-xfer-swap title="${tr(lang, '互換轉出與轉入方向', 'Swap From & To')}" aria-label="${tr(lang, '互換轉出與轉入方向', 'Swap From & To')}">${svgIcon('sort', 'xs')}</button>
                  </div>
                  <div class="tx-flow-card">
                    <label class="field">
                      <span class="field-label">${tr(lang, '轉入戶口', 'To Account')}</span>
                      <select class="select" name="toAccountId">${buildTransferAccOpts(curToAccId)}</select>
                    </label>
                    <label class="field hidden" data-edit-xfer-to-ccy-wrap>
                      <span class="field-label">${tr(lang, '轉入幣種', 'To Currency')}</span>
                      <select class="select" name="toCurrency"></select>
                    </label>
                    <label class="field hidden" data-edit-xfer-to-amt-wrap>
                      <span class="field-label" data-edit-xfer-to-amt-label>${tr(lang, `實際到帳金額（${escapeHtml(tx.toCurrency || '轉入幣種')}）`, `Actual Received (${escapeHtml(tx.toCurrency || 'Target CCY')})`)}</span>
                      <input class="input tabular-nums" name="toAmount" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '留空按匯率自動換算', 'Leave blank for auto FX')}" value="${tx.toAmount && tx.toAmount > 0 ? tx.toAmount : ''}" />
                    </label>
                  </div>
                </div>
                <label class="field hidden" data-edit-xfer-loan-wrap>
                  <span class="field-label">${tr(lang, '其中貸款利息 (HKD)', 'Loan Interest (HKD)')}</span>
                  <input class="input tabular-nums" name="loanInterestHKD" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${tx.loanInterestHKD && tx.loanInterestHKD > 0 ? tx.loanInterestHKD : ''}" />
                </label>`
              : `<div class="form-grid-2">
                  <label class="field"><span class="field-label">${tr(lang, `實際到帳金額（${escapeHtml(tx.toCurrency || '轉入幣種')}）`, `Actual Received (${escapeHtml(tx.toCurrency || 'Target CCY')})`)}</span><input class="input tabular-nums" name="toAmount" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${tx.toAmount && tx.toAmount > 0 ? tx.toAmount : ''}" /></label>
                  <label class="field"><span class="field-label">${tr(lang, '其中貸款利息 (HKD)', 'Loan Interest (HKD)')}</span><input class="input tabular-nums" name="loanInterestHKD" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${tx.loanInterestHKD && tx.loanInterestHKD > 0 ? tx.loanInterestHKD : ''}" /></label>
                </div>`
            : ''
        }
        ${
          tx.type === 'stock'
            ? `<div class="form-grid-2">
                <label class="field"><span class="field-label">${tr(lang, '股數', 'Shares')}</span><input class="input tabular-nums" name="shares" type="text" inputmode="none" data-open-calc placeholder="100" value="${tx.shares && tx.shares > 0 ? tx.shares : ''}" /></label>
                <label class="field"><span class="field-label">${tr(lang, '成交價（原幣）', 'Price (Orig. CCY)')}</span><input class="input tabular-nums" name="price" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${tx.price && tx.price > 0 ? tx.price : ''}" /></label>
              </div>
              <label class="field"><span class="field-label">${tr(lang, '手續費（原幣）', 'Fee (Orig. CCY)')}</span><input class="input tabular-nums" name="feeOrig" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${tx.feeOrig && tx.feeOrig > 0 ? tx.feeOrig : ''}" /></label>`
            : ''
        }
        ${
          showSplitEditor
            ? `<div class="stack-sm" style="padding:10px;border-radius:12px;background:var(--bg-surface-muted)">
                <div class="row-between" style="flex-wrap:wrap;gap:6px">
                  <label class="row-gap" style="font-size:12.5px;font-weight:700;cursor:pointer">
                    <input type="checkbox" name="editEnableSplit" ${tx.splits && tx.splits.length > 0 ? 'checked' : ''} />
                    <span>${tr(lang, '拆單多分類', 'Split Categories')}</span>
                  </label>
                  <button type="button" class="btn btn-sm btn-secondary ${tx.splits && tx.splits.length > 0 ? '' : 'hidden'}" data-edit-add-split>${tr(lang, '+ 新增分類', '+ Add Split')}</button>
                </div>
                <div data-edit-split-rows class="stack-sm ${tx.splits && tx.splits.length > 0 ? '' : 'hidden'}" style="gap:6px"></div>
                <div class="muted tabular-nums ${tx.splits && tx.splits.length > 0 ? '' : 'hidden'}" data-edit-split-summary style="font-size:11.5px"></div>
              </div>`
            : ''
        }
        ${
          isFeatureEnabled(state, 'tags')
            ? `<div class="field">
                <span class="field-label">${tr(lang, '標籤（逗號分隔或點選下方膠囊）', 'Tags (comma-separated or tap below)')}</span>
                <input class="input" name="tags" value="${escapeHtml((tx.tags || []).join(', '))}" />
                ${
                  state.tags.length > 0
                    ? `<div class="row-gap" style="flex-wrap:wrap;gap:6px;margin-top:4px">${state.tags
                        .map(
                          (tg) =>
                            `<button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px;border-radius:999px" data-edit-append-tag="${escapeHtml(tg)}">#${escapeHtml(tg)}</button>`
                        )
                        .join('')}</div>`
                    : ''
                }
              </div>`
            : `<input type="hidden" name="tags" value="${escapeHtml((tx.tags || []).join(', '))}" />`
        }
        ${
          isFeatureEnabled(state, 'notes')
            ? `<label class="field">
                <span class="field-label">${tr(lang, '備註', 'Note')}</span>
                <input class="input" name="note" value="${escapeHtml(tx.note || '')}" />
              </label>`
            : `<input type="hidden" name="note" value="${escapeHtml(tx.note || '')}" />`
        }
        ${
          showReceiptEditor
            ? `<div class="stack-sm" style="padding:10px;border-radius:12px;background:var(--bg-surface-muted)">
                <div class="row-between" style="flex-wrap:wrap;gap:6px">
                  <span class="field-label" style="margin:0">${tr(lang, '收據相片附件', 'Receipt Photo')}</span>
                  <div class="row-gap" style="gap:6px">
                    <button type="button" class="btn btn-sm btn-secondary" data-edit-pick-receipt>${svgIcon('camera', 'xs')}<span>${tx.receiptAttachmentId ? tr(lang, '更換收據', 'Replace Receipt') : tr(lang, '附加收據', 'Attach Receipt')}</span></button>
                    <button type="button" class="btn btn-sm btn-danger-soft ${tx.receiptAttachmentId ? '' : 'hidden'}" data-edit-clear-receipt>${tr(lang, '移除', 'Remove')}</button>
                  </div>
                </div>
                <input type="file" accept="image/*" capture="environment" class="hidden" data-edit-receipt-file />
                <img class="receipt-thumb hidden" data-edit-receipt-preview alt="${tr(lang, '收據預覽', 'Receipt preview')}" />
              </div>`
            : ''
        }
        <div class="row-gap">
          <label class="row-gap" style="font-size:13px"><input type="checkbox" name="reconciled" ${tx.reconciled ? 'checked' : ''} /> ${tr(lang, '已對帳核對', 'Reconciled')}</label>
          ${tx.type === 'expense' ? `<label class="row-gap" style="font-size:13px"><input type="checkbox" name="reimbursable" ${tx.reimbursable ? 'checked' : ''} /> ${tr(lang, '待報銷', 'Reimbursable')}</label>` : ''}
          ${tx.reimbursable ? `<label class="row-gap" style="font-size:13px"><input type="checkbox" name="reimbursed" ${tx.reimbursed ? 'checked' : ''} /> ${tr(lang, '已收回報銷', 'Reimbursed')}</label>` : ''}
        </div>
        ${
          Number(tx.splitPeerShareHKD || 0) > 0 && !tx.splitSettled
            ? `<div class="card stack-sm" style="background:var(--bg-surface-muted);padding:11px">
                <div class="row-between">
                  <strong style="font-size:12.5px">${tr(
                    lang,
                    `AA 夾錢待收款（個人份額 $${Math.max(0, financeMoney(tx.amountHKD - Number(tx.splitPeerShareHKD))).toFixed(2)}）`,
                    `AA Split Pending (My Share $${Math.max(0, financeMoney(tx.amountHKD - Number(tx.splitPeerShareHKD))).toFixed(2)})`
                  )}</strong>
                  <span class="badge info tabular-nums">${tr(lang, '待收', 'Owed')} $${Number(tx.splitPeerShareHKD).toFixed(2)}</span>
                </div>
                <div class="row-gap">
                  <select class="select" data-aa-settle-acc style="flex:1">
                    ${state.accounts
                      .filter((a) => a.type !== 'loan')
                      .map((a) => `<option value="${escapeHtml(a.id)}">[${accountTypeTag(a.type, lang)}] ${escapeHtml(a.name)}</option>`)
                      .join('')}
                  </select>
                  <button type="button" class="btn btn-sm btn-primary" data-settle-aa-now>${tr(lang, 'PayMe/FPS 已收款', 'Mark Paid (PayMe/FPS)')}</button>
                </div>
              </div>`
            : ''
        }
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存修改', 'Save Changes')}</button>
        ${canDuplicate ? `<button type="button" class="btn btn-secondary btn-block" data-duplicate-this-tx>${svgIcon('copy', 'xs')}<span>${tr(lang, '複製為今日新交易', 'Duplicate for Today')}</span></button>` : ''}
        <button type="button" class="btn btn-danger-soft btn-block" data-delete-this-tx>${tr(lang, '刪除此交易（移至 30 日回收筒）', 'Delete (Move to 30-Day Trash)')}</button>
      </form>
    `,
    (panel) => {
      const form = panel.querySelector<HTMLFormElement>('#sheet-edit-tx-form')!;
      const editCatSel = form.querySelector<HTMLSelectElement>('select[name="category"]');
      const editSubSel = form.querySelector<HTMLSelectElement>('select[name="subcategory"]');
      const editInlineCustomWrap = panel.querySelector<HTMLElement>('[data-edit-inline-custom-cat-wrap]');
      const editCustomCatWrap = panel.querySelector<HTMLElement>('[data-edit-custom-cat-wrap]');
      const editCustomSubWrap = panel.querySelector<HTMLElement>('[data-edit-custom-sub-wrap]');
      const editCustomSubLabel = panel.querySelector<HTMLElement>('[data-edit-custom-sub-label]');
      const editCustomCatInput = form.querySelector<HTMLInputElement>('input[name="customCategory"]');
      const editCustomSubInput = form.querySelector<HTMLInputElement>('input[name="customSubcategory"]');
      if (editCatSel && editSubSel && (tx.type === 'expense' || tx.type === 'income')) {
        const catMap = tx.type === 'income' ? state.customIncomeCategories : state.customCategories;
        const mainList = Object.keys(catMap);
        if (tx.category && !mainList.includes(tx.category)) mainList.unshift(tx.category);
        editCatSel.innerHTML =
          mainList
            .map((c) => `<option value="${escapeHtml(c)}" ${c === tx.category ? 'selected' : ''}>${escapeHtml(displayCategory(c, lang))}</option>`)
            .join('') +
          `<option value="__custom__">${tr(lang, '+ 新增自訂分類…', '+ Add Category…')}</option>`;
        const syncEditCustomDrawer = () => {
          const isCustomCat = editCatSel.value === '__custom__';
          const isCustomSub = isCustomCat || editSubSel.value === '__custom__';
          editInlineCustomWrap?.classList.toggle('hidden', !isCustomCat && !isCustomSub);
          editCustomCatWrap?.classList.toggle('hidden', !isCustomCat);
          editCustomSubWrap?.classList.toggle('hidden', !isCustomSub);
          if (editCustomSubLabel) {
            editCustomSubLabel.textContent = isCustomCat
              ? tr(lang, '新子分類名稱（選填）', 'New Subcategory Name (Optional)')
              : tr(lang, '新子分類名稱', 'New Subcategory Name');
          }
          if (!isCustomCat && editCustomCatInput) editCustomCatInput.value = '';
          if (!isCustomSub && editCustomSubInput) editCustomSubInput.value = '';
        };
        const fillEditSubs = (selectedCat: string, initSub?: string) => {
          if (selectedCat === '__custom__') {
            editSubSel.innerHTML = `<option value="__custom__">${tr(lang, '自訂子分類（選填）', 'Custom subcategory (optional)')}</option>`;
            editSubSel.value = '__custom__';
            syncEditCustomDrawer();
            return;
          }
          const subs = [...(catMap[selectedCat] || [])];
          if (initSub && !subs.includes(initSub)) subs.unshift(initSub);
          editSubSel.innerHTML =
            `<option value="">${tr(lang, '（不選子分類）', '(None)')}</option>` +
            subs
              .map((sub) => `<option value="${escapeHtml(sub)}" ${sub === initSub ? 'selected' : ''}>${escapeHtml(displaySubcategory(sub, lang))}</option>`)
              .join('') +
            `<option value="__custom__">${tr(lang, '+ 新增自訂子分類…', '+ Add Subcategory…')}</option>`;
          syncEditCustomDrawer();
        };
        fillEditSubs(editCatSel.value || tx.category, tx.subcategory);
        editCatSel.addEventListener('change', () => fillEditSubs(editCatSel.value, ''));
        editSubSel.addEventListener('change', syncEditCustomDrawer);
      }

      const editTagsInput = form.querySelector<HTMLInputElement>('input[name="tags"]');
      panel.querySelectorAll<HTMLElement>('[data-edit-append-tag]').forEach((chip) => {
        chip.addEventListener('click', () => {
          if (!editTagsInput) return;
          const tg = chip.dataset.editAppendTag || '';
          if (!tg) return;
          const existing = editTagsInput.value
            .split(/[,，]/)
            .map((x) => x.trim())
            .filter(Boolean);
          if (existing.includes(tg)) {
            editTagsInput.value = existing.filter((x) => x !== tg).join(', ');
          } else {
            editTagsInput.value = [...existing, tg].join(', ');
          }
        });
      });

      // Edit Split Category editor
      const editSplitCb = form.querySelector<HTMLInputElement>('input[name="editEnableSplit"]');
      const editSplitRowsHost = panel.querySelector<HTMLElement>('[data-edit-split-rows]');
      const editSplitSummaryEl = panel.querySelector<HTMLElement>('[data-edit-split-summary]');
      const editAddSplitBtn = panel.querySelector<HTMLElement>('[data-edit-add-split]');
      const editHkdInput = form.querySelector<HTMLInputElement>('input[name="amountHKD"]');
      const readEditSplits = (): SplitCategoryItem[] => {
        if (!editSplitRowsHost) return [];
        const list: SplitCategoryItem[] = [];
        editSplitRowsHost.querySelectorAll<HTMLElement>('[data-edit-split-row]').forEach((row) => {
          const cat = row.querySelector<HTMLSelectElement>('select')?.value || '';
          const amt = financeMoney(parseFormAmount(row.querySelector<HTMLInputElement>('input')?.value, 0));
          if (cat && amt > 0) list.push({ category: cat, amountHKD: amt });
        });
        return list;
      };
      const updateEditSplitSummary = () => {
        if (!editSplitSummaryEl) return;
        const total = financeMoney(parseFormAmount(editHkdInput?.value, tx.amountHKD));
        const sum = financeMoney(readEditSplits().reduce((a, b) => a + b.amountHKD, 0));
        const diff = financeMoney(total - sum);
        editSplitSummaryEl.textContent = tr(
          lang,
          `已分配 $${sum.toFixed(2)} ／ 交易總額 $${total.toFixed(2)}${Math.abs(diff) <= 0.05 ? '（完全脗合）' : diff > 0 ? `（尚餘 $${diff.toFixed(2)}）` : `（超出 $${Math.abs(diff).toFixed(2)}）`}`,
          `Allocated $${sum.toFixed(2)} / Total $${total.toFixed(2)}${Math.abs(diff) <= 0.05 ? ' (Matched)' : diff > 0 ? ` ($${diff.toFixed(2)} left)` : ` ($${Math.abs(diff).toFixed(2)} over)`}`
        );
      };
      const appendEditSplitRow = (initCat?: string, initAmt?: number) => {
        if (!editSplitRowsHost) return;
        const cats = Object.keys(ctx.getState().customCategories);
        if (initCat && !cats.includes(initCat)) cats.unshift(initCat);
        const row = document.createElement('div');
        row.className = 'row-gap';
        row.dataset.editSplitRow = '1';
        row.innerHTML = `
          <select class="select" style="flex:1">
            ${cats.map((c) => `<option value="${escapeHtml(c)}" ${c === initCat ? 'selected' : ''}>${escapeHtml(displayCategory(c, lang))}</option>`).join('')}
          </select>
          <input class="input tabular-nums" type="text" inputmode="none" data-open-calc placeholder="0.00" style="width:110px" value="${initAmt && initAmt > 0 ? initAmt.toFixed(2) : ''}" />
          <button type="button" class="btn btn-sm btn-danger-soft" aria-label="${tr(lang, '移除', 'Remove')}">×</button>
        `;
        row.querySelector('button')?.addEventListener('click', () => {
          row.remove();
          updateEditSplitSummary();
        });
        row.querySelector('input')?.addEventListener('input', updateEditSplitSummary);
        editSplitRowsHost.appendChild(row);
        updateEditSplitSummary();
      };
      if (tx.splits && tx.splits.length > 0) {
        for (const sp of tx.splits) appendEditSplitRow(sp.category, sp.amountHKD);
      }
      editAddSplitBtn?.addEventListener('click', () => {
        const total = financeMoney(parseFormAmount(editHkdInput?.value, tx.amountHKD));
        const used = financeMoney(readEditSplits().reduce((a, b) => a + b.amountHKD, 0));
        const rem = Math.max(0, financeMoney(total - used));
        const cats = Object.keys(ctx.getState().customCategories);
        appendEditSplitRow(cats[0], rem > 0 ? rem : undefined);
      });
      editSplitCb?.addEventListener('change', () => {
        const on = editSplitCb.checked;
        editSplitRowsHost?.classList.toggle('hidden', !on);
        editSplitSummaryEl?.classList.toggle('hidden', !on);
        editAddSplitBtn?.classList.toggle('hidden', !on);
        if (on && editSplitRowsHost && editSplitRowsHost.children.length === 0) {
          const total = financeMoney(parseFormAmount(editHkdInput?.value, tx.amountHKD));
          const half = financeMoney(total / 2);
          const cats = Object.keys(ctx.getState().customCategories);
          appendEditSplitRow(tx.category || cats[0], half);
          appendEditSplitRow(cats.find((c) => c !== tx.category) || cats[0], financeMoney(total - half));
        }
        updateEditSplitSummary();
      });
      editHkdInput?.addEventListener('input', () => {
        if (editSplitCb?.checked) updateEditSplitSummary();
      });

      // Edit Receipt Photo loader & picker
      let editReceiptAction: 'keep' | 'replace' | 'remove' = 'keep';
      let editNewReceiptDataUrl: string | null = null;
      const editReceiptFile = panel.querySelector<HTMLInputElement>('[data-edit-receipt-file]');
      const editReceiptPreview = panel.querySelector<HTMLImageElement>('[data-edit-receipt-preview]');
      const editClearReceiptBtn = panel.querySelector<HTMLElement>('[data-edit-clear-receipt]');
      if (editReceiptPreview) {
        editReceiptPreview.style.cursor = 'zoom-in';
        editReceiptPreview.title = tr(lang, '點擊全屏放大檢視', 'Tap to zoom fullscreen');
        editReceiptPreview.addEventListener('click', () => {
          if (editReceiptPreview.src) openReceiptLightbox(editReceiptPreview.src);
        });
      }
      if (tx.receiptAttachmentId && editReceiptPreview) {
        void ctx.storage.loadAttachment(tx.receiptAttachmentId).then((url) => {
          if (url && editReceiptAction === 'keep') {
            editReceiptPreview.src = url;
            editReceiptPreview.classList.remove('hidden');
          }
        });
      }
      panel.querySelector('[data-edit-pick-receipt]')?.addEventListener('click', () => editReceiptFile?.click());
      editClearReceiptBtn?.addEventListener('click', () => {
        editReceiptAction = 'remove';
        editNewReceiptDataUrl = null;
        if (editReceiptFile) editReceiptFile.value = '';
        if (editReceiptPreview) {
          editReceiptPreview.src = '';
          editReceiptPreview.classList.add('hidden');
        }
        editClearReceiptBtn.classList.add('hidden');
      });
      editReceiptFile?.addEventListener('change', async () => {
        const file = editReceiptFile.files?.[0];
        if (!file) return;
        try {
          editNewReceiptDataUrl = await compressReceiptImageToWebP(file);
          editReceiptAction = 'replace';
          if (editReceiptPreview) {
            editReceiptPreview.src = editNewReceiptDataUrl;
            editReceiptPreview.classList.remove('hidden');
          }
          editClearReceiptBtn?.classList.remove('hidden');
          const kb = Math.round((editNewReceiptDataUrl.length * 0.75) / 1024);
          ctx.showToast(tr(lang, `已本機離線壓縮新收據（約 ${kb} KB）`, `New receipt compressed locally (~${kb} KB)`));
        } catch {
          ctx.showToast(tr(lang, '讀取或壓縮收據圖片失敗', 'Failed to read or compress receipt image'), { isError: true });
        }
      });

      if (isForeignStd) {
        const origInput = form.querySelector<HTMLInputElement>('input[name="originalAmount"]');
        const rateInput = form.querySelector<HTMLInputElement>('input[name="txFxRate"]');
        const hkdInput = form.querySelector<HTMLInputElement>('input[name="amountHKD"]');
        const offsetInput = form.querySelector<HTMLInputElement>('input[name="rebateOffset"]');
        const syncFromForeign = () => {
          const orig = parseFormAmount(origInput?.value, 0);
          const rate = parseFormAmount(rateInput?.value, 0, { precision: 6 });
          const offset = parseFormAmount(offsetInput?.value, 0);
          if (orig > 0 && rate > 0 && hkdInput) {
            hkdInput.value = String(Math.max(0, financeMoney(orig * rate - offset)));
          }
        };
        origInput?.addEventListener('input', syncFromForeign);
        rateInput?.addEventListener('input', syncFromForeign);
        hkdInput?.addEventListener('input', () => {
          const orig = parseFormAmount(origInput?.value, 0);
          const hkd = parseFormAmount(hkdInput?.value, 0);
          const offset = parseFormAmount(offsetInput?.value, 0);
          if (orig > 0 && hkd >= 0 && rateInput) {
            rateInput.value = String(Number(((hkd + offset) / orig).toFixed(6)));
          }
        });
      }

      if (canEditTransferAccounts) {
        const editTitleInput = form.querySelector<HTMLInputElement>('input[name="title"]');
        const editHkdInputEl = form.querySelector<HTMLInputElement>('input[name="amountHKD"]');
        const editFromAccSel = form.querySelector<HTMLSelectElement>('select[name="fromAccountId"]');
        const editToAccSel = form.querySelector<HTMLSelectElement>('select[name="toAccountId"]');
        const editFromCcyWrap = panel.querySelector<HTMLElement>('[data-edit-xfer-from-ccy-wrap]');
        const editToCcyWrap = panel.querySelector<HTMLElement>('[data-edit-xfer-to-ccy-wrap]');
        const editFromCcySel = form.querySelector<HTMLSelectElement>('select[name="fromCurrency"]');
        const editToCcySel = form.querySelector<HTMLSelectElement>('select[name="toCurrency"]');
        const editFromAmtWrap = panel.querySelector<HTMLElement>('[data-edit-xfer-from-amt-wrap]');
        const editFromAmtLabel = panel.querySelector<HTMLElement>('[data-edit-xfer-from-amt-label]');
        const editFromAmtInput = form.querySelector<HTMLInputElement>('input[name="fromAmount"]');
        const editToAmtWrap = panel.querySelector<HTMLElement>('[data-edit-xfer-to-amt-wrap]');
        const editToAmtLabel = panel.querySelector<HTMLElement>('[data-edit-xfer-to-amt-label]');
        const editToAmtInput = form.querySelector<HTMLInputElement>('input[name="toAmount"]');
        const editLoanWrap = panel.querySelector<HTMLElement>('[data-edit-xfer-loan-wrap]');
        const editSwapBtn = panel.querySelector<HTMLElement>('[data-edit-xfer-swap]');

        const isAutoTransferTitle = (t: string) =>
          /^(戶口轉帳：|跨幣轉帳：|倉內換匯：|貸款還款：|Transfer: |FX Transfer: |In-Account FX: |Loan Repayment: )/.test(t.trim());
        let userEditedTitle = !isAutoTransferTitle(tx.title || '');
        editTitleInput?.addEventListener('input', () => {
          userEditedTitle = true;
        });

        const fillTransferCcySelect = (sel: HTMLSelectElement | null, accId: string, preferred?: string) => {
          if (!sel) return 'HKD';
          const acc = ctx.getState().accounts.find((a) => a.id === accId);
          if (!acc) return 'HKD';
          const ccys = getAccountCurrencies(acc);
          const pockets = getAccountCurrencyBalances(acc);
          const chosen = preferred && ccys.includes(preferred) ? preferred : ccys[0] || acc.currency;
          sel.innerHTML = ccys
            .map((c) => {
              const balStr = Number(pockets[c] ?? 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
              return `<option value="${c}" ${c === chosen ? 'selected' : ''}>${c} (${tr(lang, '餘額', 'Bal')} ${balStr})</option>`;
            })
            .join('');
          sel.value = chosen;
          return chosen;
        };

        const syncEditTransferUI = (opts: { initFromCcy?: string; initToCcy?: string; updateAutoTitle?: boolean } = {}) => {
          const s = ctx.getState();
          const fromAcc = s.accounts.find((a) => a.id === editFromAccSel?.value);
          const toAcc = s.accounts.find((a) => a.id === editToAccSel?.value);
          if (!fromAcc || !toAcc) return;

          const fromMulti = isMultiCurrencyAccount(fromAcc);
          const toMulti = isMultiCurrencyAccount(toAcc);
          const fromCcy = fillTransferCcySelect(editFromCcySel, fromAcc.id, opts.initFromCcy ?? editFromCcySel?.value);
          let toPref = opts.initToCcy ?? editToCcySel?.value;
          if (fromAcc.id === toAcc.id && toMulti && toPref === fromCcy) {
            toPref = getAccountCurrencies(toAcc).find((c) => c !== fromCcy) || fromCcy;
          }
          const toCcy = fillTransferCcySelect(editToCcySel, toAcc.id, toPref);

          editFromCcyWrap?.classList.toggle('hidden', !fromMulti);
          editToCcyWrap?.classList.toggle('hidden', !toMulti);

          const isFromForeign = fromCcy !== 'HKD';
          editFromAmtWrap?.classList.toggle('hidden', !isFromForeign);
          if (editFromAmtLabel) {
            editFromAmtLabel.textContent = tr(lang, `轉出金額 (${fromCcy})`, `Amount Sent (${fromCcy})`);
          }
          if (!isFromForeign && editFromAmtInput) {
            editFromAmtInput.value = '';
          }

          const isCrossCcy = fromCcy !== toCcy;
          editToAmtWrap?.classList.toggle('hidden', !isCrossCcy);
          if (editToAmtLabel) {
            editToAmtLabel.textContent = tr(lang, `實際到帳金額（${toCcy}，選填）`, `Actual Received (${toCcy}, Optional)`);
          }
          if (!isCrossCcy && editToAmtInput) {
            editToAmtInput.value = '';
          }

          editLoanWrap?.classList.toggle('hidden', toAcc.type !== 'loan');

          if (opts.updateAutoTitle && editTitleInput && !userEditedTitle) {
            const isSameAcc = fromAcc.id === toAcc.id;
            editTitleInput.value = isSameAcc
              ? tr(lang, `倉內換匯：${fromAcc.name} (${fromCcy} → ${toCcy})`, `In-Account FX: ${fromAcc.name} (${fromCcy} → ${toCcy})`)
              : toAcc.type === 'loan'
              ? tr(lang, `貸款還款：${fromAcc.name} → ${toAcc.name}`, `Loan Repayment: ${fromAcc.name} → ${toAcc.name}`)
              : fromCcy !== toCcy
              ? tr(lang, `跨幣轉帳：${fromAcc.name} (${fromCcy}) → ${toAcc.name} (${toCcy})`, `FX Transfer: ${fromAcc.name} (${fromCcy}) → ${toAcc.name} (${toCcy})`)
              : tr(lang, `戶口轉帳：${fromAcc.name} → ${toAcc.name}`, `Transfer: ${fromAcc.name} → ${toAcc.name}`);
          }
        };

        syncEditTransferUI({ initFromCcy: tx.fromCurrency || undefined, initToCcy: tx.toCurrency || undefined, updateAutoTitle: false });

        editFromAccSel?.addEventListener('change', () => {
          const fromAcc = ctx.getState().accounts.find((a) => a.id === editFromAccSel.value);
          syncEditTransferUI({ initFromCcy: fromAcc?.currency, updateAutoTitle: true });
        });
        editToAccSel?.addEventListener('change', () => {
          const toAcc = ctx.getState().accounts.find((a) => a.id === editToAccSel.value);
          syncEditTransferUI({ initToCcy: toAcc?.currency, updateAutoTitle: true });
        });
        editFromCcySel?.addEventListener('change', () => syncEditTransferUI({ updateAutoTitle: true }));
        editToCcySel?.addEventListener('change', () => syncEditTransferUI({ updateAutoTitle: true }));
        editFromAmtInput?.addEventListener('input', () => {
          const s = ctx.getState();
          const fromCcy = String(editFromCcySel?.value || 'HKD').toUpperCase();
          const fromAmt = parseFormAmount(editFromAmtInput.value, 0);
          if (fromAmt > 0 && fromCcy !== 'HKD' && editHkdInputEl) {
            const fx = getCurrencyRate(fromCcy, s.fxRates, s.fxManualOverrides) || 1;
            editHkdInputEl.value = String(financeMoney(fromAmt * fx));
          }
        });
        editSwapBtn?.addEventListener('click', () => {
          if (!editFromAccSel || !editToAccSel) return;
          const prevFromId = editFromAccSel.value;
          const prevToId = editToAccSel.value;
          const prevFromCcy = editFromCcySel?.value;
          const prevToCcy = editToCcySel?.value;
          editFromAccSel.value = prevToId;
          editToAccSel.value = prevFromId;
          syncEditTransferUI({ initFromCcy: prevToCcy, initToCcy: prevFromCcy, updateAutoTitle: true });
        });
      }

      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(form);
        const targetAmtHKD = parseFormAmount(fd.get('amountHKD'), Number(tx.amountHKD || 0));

        let nextSplits: SplitCategoryItem[] | undefined = undefined;
        if (editSplitCb) {
          if (editSplitCb.checked) {
            const rows = readEditSplits();
            if (rows.length > 0) {
              const splitSum = financeMoney(rows.reduce((a, b) => a + b.amountHKD, 0));
              if (Math.abs(splitSum - targetAmtHKD) > 0.05) {
                ctx.showToast(
                  tr(
                    lang,
                    `拆單金額合計 $${splitSum.toFixed(2)} 與交易總額 $${targetAmtHKD.toFixed(2)} 不符`,
                    `Split total $${splitSum.toFixed(2)} does not match transaction total $${targetAmtHKD.toFixed(2)}`
                  ),
                  { isError: true }
                );
                return;
              }
              nextSplits = rows;
            } else {
              nextSplits = [];
            }
          } else {
            nextSplits = [];
          }
        }

        let nextReceiptId: string | null | undefined = undefined;
        if (editReceiptAction === 'replace' && editNewReceiptDataUrl) {
          const rcptId = createUniqueId('rcpt');
          const saved = await ctx.storage.saveAttachment(rcptId, editNewReceiptDataUrl);
          if (saved) {
            if (tx.receiptAttachmentId) await ctx.storage.deleteAttachment(tx.receiptAttachmentId);
            nextReceiptId = rcptId;
          }
        } else if (editReceiptAction === 'remove') {
          if (tx.receiptAttachmentId) await ctx.storage.deleteAttachment(tx.receiptAttachmentId);
          nextReceiptId = null;
        }

        let resolvedEditCategory = String(fd.get('category') || '');
        let resolvedEditSubcategory = fd.has('subcategory') ? String(fd.get('subcategory') || '') : undefined;
        let shouldPersistCustomCat = false;
        if (tx.type === 'expense' || tx.type === 'income') {
          const isCustomCat = resolvedEditCategory === '__custom__';
          const isCustomSub = isCustomCat || resolvedEditSubcategory === '__custom__';
          if (isCustomCat) {
            const typedCat = String(fd.get('customCategory') || '').trim();
            if (!typedCat) {
              ctx.showToast(tr(lang, '請輸入新主分類名稱', 'Please enter a new category name'), { isError: true });
              return;
            }
            resolvedEditCategory = typedCat;
            resolvedEditSubcategory = String(fd.get('customSubcategory') || '').trim();
            shouldPersistCustomCat = true;
          } else if (isCustomSub) {
            const typedSub = String(fd.get('customSubcategory') || '').trim();
            if (!typedSub) {
              ctx.showToast(
                tr(lang, '請輸入新子分類名稱，或改選「不選子分類」', 'Please enter a subcategory name or choose (None)'),
                { isError: true }
              );
              return;
            }
            resolvedEditSubcategory = typedSub;
            shouldPersistCustomCat = true;
          }
        }

        const editFromCcy = fd.has('fromCurrency') ? String(fd.get('fromCurrency') || '').trim().toUpperCase() || undefined : undefined;
        const editToCcy = fd.has('toCurrency') ? String(fd.get('toCurrency') || '').trim().toUpperCase() || undefined : undefined;
        const editFromAmt =
          fd.has('fromAmount') && editFromCcy && editFromCcy !== 'HKD' && String(fd.get('fromAmount')).trim() !== ''
            ? parseFormAmount(fd.get('fromAmount'), 0)
            : undefined;
        const editToAmt =
          fd.has('toAmount') && (!canEditTransferAccounts || editFromCcy !== editToCcy) && String(fd.get('toAmount')).trim() !== ''
            ? parseFormAmount(fd.get('toAmount'), 0)
            : undefined;

        const res = editTransaction(ctx.getState(), tx.id, {
          title: String(fd.get('title') || ''),
          date: String(fd.get('date') || ''),
          category: resolvedEditCategory,
          subcategory: resolvedEditSubcategory,
          amountHKD: targetAmtHKD,
          originalAmount: fd.has('originalAmount') ? parseFormAmount(fd.get('originalAmount'), Number(tx.originalAmount || 0)) : undefined,
          txFxRate: fd.has('txFxRate') ? parseFormAmount(fd.get('txFxRate'), Number(tx.txFxRate || 1), { precision: 6 }) : undefined,
          accountRef: fd.has('accountRef') ? String(fd.get('accountRef') || '') : undefined,
          fromAccountId: fd.has('fromAccountId') ? String(fd.get('fromAccountId') || '') : undefined,
          toAccountId: fd.has('toAccountId') ? String(fd.get('toAccountId') || '') : undefined,
          fromCurrency: editFromCcy,
          toCurrency: editToCcy,
          fromAmount: editFromAmt,
          rebateOffset: fd.has('rebateOffset') ? parseFormAmount(fd.get('rebateOffset'), 0) : undefined,
          toAmount: editToAmt,
          loanInterestHKD: fd.has('loanInterestHKD') ? parseFormAmount(fd.get('loanInterestHKD'), 0) : undefined,
          shares: fd.has('shares') ? parseFormAmount(fd.get('shares'), 0) : undefined,
          price: fd.has('price') ? parseFormAmount(fd.get('price'), 0) : undefined,
          feeOrig: fd.has('feeOrig') ? parseFormAmount(fd.get('feeOrig'), 0) : undefined,
          tags: String(fd.get('tags') || '').split(/[,，]/),
          note: String(fd.get('note') || ''),
          splits: nextSplits,
          receiptAttachmentId: nextReceiptId,
          reconciled: fd.get('reconciled') === 'on',
          reimbursable: fd.get('reimbursable') === 'on',
          reimbursed: fd.get('reimbursed') === 'on',
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '修改失敗', 'Failed to update transaction'), { isError: true });
          return;
        }
        if (shouldPersistCustomCat && (tx.type === 'expense' || tx.type === 'income')) {
          ensureCustomCategory(ctx.getState(), tx.type, resolvedEditCategory, resolvedEditSubcategory);
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          res.isLegacy
            ? tr(lang, '已更新舊版歷史紀錄（戶口結餘不變）', 'Legacy record updated (balances unchanged)')
            : tr(lang, '已更新交易並重算結餘與同月回贈', 'Transaction updated; balances & monthly rewards recalculated')
        );
      });

      panel.querySelector('[data-settle-aa-now]')?.addEventListener('click', async () => {
        const destSel = panel.querySelector<HTMLSelectElement>('[data-aa-settle-acc]');
        const destId = destSel?.value || '';
        const res = settleSplitBillPeerShare(ctx.getState(), tx.id, destId, getLocalDateStr());
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, 'AA 收款核銷失敗', 'Failed to settle AA split'), { isError: true });
          return;
        }
        triggerHapticLight();
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已入帳朋友 AA 還款 $${Number(res.settledAmountHKD || 0).toFixed(2)}（不重複計入個人收入）`,
            `Recorded friend AA repayment $${Number(res.settledAmountHKD || 0).toFixed(2)} (excluded from personal income)`
          )
        );
      });

      panel.querySelector('[data-duplicate-this-tx]')?.addEventListener('click', async () => {
        const res = duplicateTransaction(ctx.getState(), tx.id, getLocalDateStr());
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '複製交易失敗', 'Failed to duplicate transaction'), { isError: true });
          return;
        }
        triggerHapticLight();
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已複製「${tx.title}」為今日新交易並更新結餘`,
            `Duplicated "${tx.title}" for today and updated balances`
          )
        );
      });

      panel.querySelector('[data-delete-this-tx]')?.addEventListener('click', () => {
        const warnMsg =
          linkedRefunds.length > 0
            ? tr(
                lang,
                `注意：此原消費已連結 ${linkedRefunds.length} 筆退款，直接刪除會令退款變成信用卡預付餘額！確定刪除嗎？`,
                `Warning: This expense has ${linkedRefunds.length} linked refund(s). Deleting it will convert them into card prepaid credit. Delete anyway?`
              )
            : tx._financeEngineVersion !== 1
            ? tr(
                lang,
                '此為舊版遷移前紀錄，刪除只移除流水顯示、不會變動現有結餘。',
                'This is a legacy pre-migration record. Deleting it removes the log entry without changing current balances.'
              )
            : tr(
                lang,
                '交易將移至 30 日回收筒，你可隨時按「撤銷」或到設定頁還原。',
                'This transaction will move to the 30-day Recycle Bin. You can Undo anytime or restore it in Settings.'
              );

        ctx.openConfirmSheet({
          title: tr(lang, '確認刪除此交易？', 'Delete This Transaction?'),
          message: warnMsg,
          confirmLabel: tr(lang, '移至回收筒', 'Move to Trash'),
          danger: true,
          onConfirm: async () => {
            const res = softDeleteTransaction(ctx.getState(), tx.id);
            if (!res.ok) {
              ctx.showToast(res.error || tr(lang, '刪除失敗', 'Failed to delete transaction'), { isError: true });
              return;
            }
            await ctx.persist();
            ctx.render();
            ctx.showToast(
              res.isLegacy
                ? tr(lang, '已刪除舊版紀錄（結餘不變）', 'Legacy record deleted (balances unchanged)')
                : tr(lang, '已移至回收筒並重算結餘', 'Moved to Recycle Bin and recalculated balances'),
              {
                undoTxId: res.deleted?.id,
              }
            );
          },
        });
      });
    }
  );
}
