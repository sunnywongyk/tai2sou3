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
  getActiveCurrencies,
  getCurrencyRate,
  getLocalDateStr,
  parseFormAmount,
} from '../../core/money.ts';
import {
  commitTransaction,
  duplicateTransaction,
  editTransaction,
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
import { openAddAccountSheet, openAddCardSheet, openCardAdvisorSheet } from './entitySheets.ts';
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

  const modeTabs: Array<[string, string]> = [
    ['expense', tr(lang, '支出', 'Expense')],
    ['income', tr(lang, '收入', 'Income')],
    ['transfer', tr(lang, '轉帳', 'Transfer')],
    ['repay', tr(lang, '還卡數', 'Repay')],
    ['cashout', tr(lang, '套現', 'Cashout')],
    ...(stocksEnabled ? ([['stock', tr(lang, '股票', 'Stocks')]] as Array<[string, string]>) : []),
  ];

  const advisorHeaderBtnHtml = cardAdvisorEnabled
    ? `<button type="button" class="btn btn-sm" data-open-advisor-from-tx title="${tr(lang, '精明揀卡軍師', 'Smart Card Advisor')}" aria-label="${tr(lang, '開啟精明揀卡軍師', 'Open Smart Card Advisor')}" style="background:var(--accent-soft);color:var(--accent-text);border:1px solid rgba(16,185,129,0.32);border-radius:999px;padding:4px 10px;font-size:11.5px;gap:4px">${svgIcon('award', 'xs')}<span>${tr(lang, '揀卡', 'Best Card')}</span></button>`
    : '';

  ctx.openSheet(
    tr(lang, '快速記帳', 'Quick Record'),
    `
      <form id="sheet-add-tx-form" class="stack-md">
        <div class="seg-tabs seg-tabs-full">
          ${modeTabs
            .map(
              ([m, label]) =>
                `<button type="button" class="seg-tab ${startMode === m ? 'active' : ''}" data-tx-mode="${m}">${label}</button>`
            )
            .join('')}
        </div>
        <input type="hidden" name="mode" value="${escapeHtml(startMode)}" />

        <label class="field">
          <span class="field-label">${tr(lang, '交易日期', 'Date')}</span>
          <input class="input" name="date" type="date" value="${getLocalDateStr()}" required />
        </label>

        <div data-pane="standard" class="stack-sm">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '金額', 'Amount')}</span>
              <input class="input input-lg tabular-nums" name="amount" type="text" inputmode="none" placeholder="0.00" value="${escapeHtml(initAmount)}" data-open-calc required />
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '交易貨幣', 'Currency')}</span>
              <select class="select" name="currency">${curOpts}</select>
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
          <div class="field">
            <div class="row-between" style="gap:6px">
              <span class="field-label">${tr(lang, '付款／入帳來源', 'Account / Card')}</span>
              <div class="row-gap" style="gap:6px">
                <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px" data-inline-add-account>${tr(lang, '+ 新增戶口', '+ Add Account')}</button>
                <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px" data-inline-add-card>${tr(lang, '+ 新增信用卡', '+ Add Card')}</button>
              </div>
            </div>
            <select class="select" name="accountRef">${accOpts}${cardOpts}</select>
          </div>
          <label class="field hidden" data-std-acc-ccy-wrap>
            <span class="field-label">${tr(lang, '扣款／入帳銀行子倉幣種', 'Account Currency Pocket')}</span>
            <select class="select" name="stdAccountCurrency"></select>
          </label>
          <div data-refund-link-wrap class="field hidden">
            <span class="field-label">${tr(lang, '連結原信用卡消費（退款時自動按比例沖回回贈／里數）', 'Link Original Card Spend (Auto-clawback Rebate/Miles)')}</span>
            <select class="select" name="refundOfTxId"><option value="">${tr(lang, '不連結（一般信用卡退款）', 'Unlinked (General Card Refund)')}</option></select>
          </div>
          <div data-rebate-offset-wrap class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '回贈抵銷來源（選填）', 'Rebate Offset Source (Optional)')}</span>
              <select class="select" name="rebateOffsetCardId">${rebateOffsetOpts}</select>
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '抵銷金額 (HKD)', 'Offset Amount (HKD)')}</span>
              <input class="input tabular-nums" name="rebateOffsetAmt" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" />
            </label>
          </div>
          <label class="field">
            <span class="field-label">${tr(lang, '商戶／描述（自動記憶常用分類與卡）', 'Merchant / Title (Auto-memory)')}</span>
            <input class="input" name="title" list="tx-merchant-datalist" autocomplete="off" placeholder="${tr(lang, '例如：Starbucks、大家樂、港鐵、百佳', 'e.g. Starbucks, Cafe de Coral, MTR, PARKnSHOP')}" value="${escapeHtml(initTitle)}" />
            <datalist id="tx-merchant-datalist"></datalist>
            <span class="muted hidden" data-merchant-hint style="color:var(--positive);font-size:11px"></span>
          </label>
          <div class="${tagsEnabled ? 'form-grid-2' : ''}">
            ${
              tagsEnabled
                ? `<label class="field">
                    <span class="field-label">${tr(lang, '標籤（逗號分隔或點選下方膠囊）', 'Tags (comma-separated or tap below)')}</span>
                    <input class="input" name="tags" placeholder="${tr(lang, '日常, 旅行, 報銷', 'daily, travel, claim')}" value="${escapeHtml((preset?.tags || []).join(', '))}" />
                  </label>`
                : `<input type="hidden" name="tags" value="" />`
            }
            <label class="field">
              <span class="field-label">${tr(lang, '結單實扣港幣（選填，外幣用）', 'Statement Billed HKD (Optional, FX)')}</span>
              <input class="input tabular-nums" name="actualHKD" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '留空按匯率換算', 'Leave blank for auto FX')}" />
            </label>
          </div>
          ${presetTagChipsHtml}
          ${
            notesEnabled
              ? `<label class="field">
                  <span class="field-label">${tr(lang, '備註（選填）', 'Note (Optional)')}</span>
                  <input class="input" name="note" placeholder="${tr(lang, '例如：與朋友食飯、保養單號、報銷說明', 'e.g. Dinner with friends, warranty ID, claim note')}" />
                </label>`
              : `<input type="hidden" name="note" value="" />`
          }
          <div class="chart-tooltip-bar" data-live-tx-preview>${tr(lang, '輸入金額以即時試算折算港幣、外幣費與信用卡回贈', 'Enter an amount to preview HKD equivalent, FX fee & card rewards')}</div>
          <div class="row-gap" style="flex-wrap:wrap">
            <label class="row-gap ${splitCatEnabled ? '' : 'hidden'}" style="font-size:13px;cursor:pointer" data-split-cat-toggle-wrap>
              <input type="checkbox" name="enableSplitCat" /> <span>${tr(lang, '拆單多分類', 'Split Categories')}</span>
            </label>
            <label class="row-gap" style="font-size:13px;cursor:pointer" data-aa-toggle-wrap>
              <input type="checkbox" name="enableAASplit" /> <span>${tr(lang, 'AA 夾錢分帳', 'AA Split Bill')}</span>
            </label>
            <label class="row-gap" style="font-size:13px;cursor:pointer">
              <input type="checkbox" name="reimbursable" /> <span>${tr(lang, '代墊待報銷', 'Reimbursable')}</span>
            </label>
            <label class="row-gap ${subEnabled ? '' : 'hidden'}" style="font-size:13px;cursor:pointer">
              <input type="checkbox" name="makeRecurring" /> <span>${tr(lang, '設為定期交易', 'Make Recurring')}</span>
            </label>
            <label class="row-gap" style="font-size:13px;cursor:pointer">
              <input type="checkbox" name="saveAsTemplate" /> <span>${tr(lang, '存為常用範本', 'Save as Template')}</span>
            </label>
          </div>
          <div data-split-cat-wrap class="stack-sm hidden" style="padding:10px;border-radius:12px;background:var(--bg-surface-muted)">
            <div class="row-between" style="flex-wrap:wrap;gap:6px">
              <span class="field-label" style="margin:0">${tr(lang, '一筆交易拆帳至多個預算分類 (HKD)', 'Split one transaction across categories (HKD)')}</span>
              <button type="button" class="btn btn-sm btn-secondary" data-add-split-row>${tr(lang, '+ 新增分類', '+ Add Split')}</button>
            </div>
            <div data-split-cat-rows class="stack-sm" style="gap:6px"></div>
            <div class="muted tabular-nums" data-split-cat-summary style="font-size:11.5px"></div>
          </div>
          <div data-aa-split-wrap class="form-grid-2 hidden" style="padding:10px;border-radius:12px;background:var(--bg-surface-muted)">
            <label class="field">
              <span class="field-label">${tr(lang, '我的個人份額 (HKD)', 'My Share (HKD)')}</span>
              <input class="input tabular-nums" name="aaOwnShareHKD" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '例如總數 ÷ 人數', 'e.g. total ÷ people')}" />
            </label>
            <div class="field" style="justify-content:center">
              <span class="field-label">${tr(lang, '待朋友 PayMe/FPS 歸還', 'Owed by Friends (PayMe/FPS)')}</span>
              <strong class="tabular-nums" data-aa-peer-preview style="font-size:15px;color:var(--info)">$0.00</strong>
            </div>
          </div>
          <div data-inline-rec-wrap class="form-grid-2 hidden" style="padding:10px;border-radius:12px;background:var(--bg-surface-muted)">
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
              <span class="field-label">${tr(lang, '重覆次數（留空 = 無限期）', 'Repeat Count (blank = Indefinite)')}</span>
              <input class="input tabular-nums" name="recTotalCount" type="number" min="0" value="" placeholder="${tr(lang, '無限期', 'Indefinite')}" />
            </label>
          </div>
          ${
            receiptPhotosEnabled
              ? `<div data-receipt-wrap class="stack-sm" style="padding:10px;border-radius:12px;background:var(--bg-surface-muted)">
                  <div class="row-between" style="flex-wrap:wrap;gap:6px">
                    <span class="field-label" style="margin:0">${tr(lang, '收據相片附件（本機離線壓縮 WebP · 點圖放大）', 'Receipt Photo (Local WebP · Tap to Zoom)')}</span>
                    <div class="row-gap" style="gap:6px">
                      <button type="button" class="btn btn-sm btn-secondary" data-pick-receipt>${svgIcon('camera', 'xs')}<span>${tr(lang, '拍照／選取收據', 'Photo / Receipt')}</span></button>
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
            <span class="muted">${tr(lang, '戶口轉帳、同戶口倉內換匯或償還貸款', 'Transfer between accounts, convert FX in-account, or repay a loan')}</span>
            <div class="row-gap" style="gap:6px">
              <button type="button" class="btn btn-sm btn-secondary hidden" style="padding:2px 8px;font-size:11px" data-xfer-same-acc-fx>${tr(lang, '倉內換匯', 'In-Account FX')}</button>
              <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px" data-inline-add-account>${tr(lang, '+ 新增戶口', '+ Add Account')}</button>
            </div>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '轉出戶口', 'From Account')}</span><select class="select" name="fromAcc">${allAccOpts}</select></label>
            <label class="field"><span class="field-label">${tr(lang, '轉入戶口（可選同戶口換匯或貸款）', 'To Account (Same for FX or Loan)')}</span><select class="select" name="toAcc">${allAccOpts}</select></label>
          </div>
          <div class="form-grid-2 hidden" data-xfer-ccy-row>
            <label class="field"><span class="field-label">${tr(lang, '轉出幣種（現金子倉）', 'From Currency (Pocket)')}</span><select class="select" name="fromCurrency"></select></label>
            <label class="field"><span class="field-label">${tr(lang, '轉入幣種（可自動開啟新子倉）', 'To Currency (Auto-creates Pocket)')}</span><select class="select" name="toCurrency"></select></label>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '轉出金額（按轉出幣種）', 'Amount Sent (Source Currency)')}</span><input class="input tabular-nums" name="xferFromAmt" type="text" inputmode="none" data-open-calc placeholder="0.00" /></label>
            <label class="field"><span class="field-label">${tr(lang, '實際到帳（跨幣種選填）', 'Actual Received (Optional, FX)')}</span><input class="input tabular-nums" name="xferToAmt" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '留空自動換算', 'Leave blank for auto FX')}" /></label>
          </div>
          <label class="field"><span class="field-label">${tr(lang, '其中貸款利息（HKD · 還貸款選填）', 'Loan Interest Portion (HKD, Optional)')}</span><input class="input tabular-nums" name="loanInterest" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" /></label>
          <div class="chart-tooltip-bar" data-live-xfer-preview>${tr(lang, '跨幣轉帳或倉內換匯可輸入實際到帳金額以檢視隱含匯率', 'Enter actual received amount on FX transfers to see implied rate')}</div>
        </div>

        <div data-pane="repay" class="stack-sm hidden">
          <div class="row-between">
            <span class="muted">${tr(lang, '由銀行戶口償還信用卡結欠', 'Repay credit card balance from a bank account')}</span>
            <div class="row-gap" style="gap:6px">
              <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px" data-inline-add-account>${tr(lang, '+ 戶口', '+ Account')}</button>
              <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px" data-inline-add-card>${tr(lang, '+ 信用卡', '+ Card')}</button>
            </div>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '扣款戶口', 'Pay From Account')}</span><select class="select" name="repayAcc">${allAccOpts}</select></label>
            <label class="field"><span class="field-label">${tr(lang, '還款信用卡', 'Credit Card')}</span><select class="select" name="repayCard">${state.creditCards.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(displayCardName(c.name, lang))} (${tr(lang, '欠', 'Due')} $${(c.billedAmount + c.unbilledAmount).toFixed(0)})</option>`).join('')}</select></label>
          </div>
          <div class="field">
            <div class="row-between" style="flex-wrap:wrap;gap:6px">
              <span class="field-label">${tr(lang, '還款金額 (HKD)', 'Repayment Amount (HKD)')}</span>
              <div class="row-gap" style="gap:6px">
                <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px" data-fill-card-debt="billed">${tr(lang, '填入已出結欠', 'Fill Billed')}</button>
                <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px" data-fill-card-debt="total">${tr(lang, '填入全部欠款', 'Fill Total')}</button>
              </div>
            </div>
            <input class="input tabular-nums" name="repayAmt" type="text" inputmode="none" data-open-calc placeholder="0.00" />
            <span class="muted tabular-nums" data-repay-debt-hint style="font-size:11px"></span>
          </div>
        </div>

        <div data-pane="cashout" class="stack-sm hidden">
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '套現信用卡', 'Credit Card')}</span><select class="select" name="coCard">${state.creditCards.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(displayCardName(c.name, lang))}</option>`).join('')}</select></label>
            <label class="field"><span class="field-label">${tr(lang, '入帳銀行／錢包', 'Deposit To Account / Wallet')}</span><select class="select" name="coDest">${allAccOpts}</select></label>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '套現總額 (HKD)', 'Gross Cashout (HKD)')}</span><input class="input tabular-nums" name="coGross" type="text" inputmode="none" data-open-calc placeholder="0.00" /></label>
            <label class="field"><span class="field-label">${tr(lang, '手續費 (HKD)', 'Handling Fee (HKD)')}</span><input class="input tabular-nums" name="coFee" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" /></label>
          </div>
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
            <label class="field"><span class="field-label">${tr(lang, '股票代號（如 2800.HK / NVDA）', 'Ticker (e.g. 2800.HK / NVDA)')}</span><input class="input mono" name="ticker" placeholder="2800.HK" /></label>
          </div>
          <label class="field">
            <span class="field-label">${tr(lang, '股票名稱', 'Stock Name')}</span>
            <input class="input" name="stockName" placeholder="${tr(lang, '如：盈富基金、騰訊控股、NVIDIA', 'e.g. Tracker Fund, Tencent, NVIDIA')}" />
          </label>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '股數（股息免填）', 'Shares (Skip for Dividend)')}</span><input class="input tabular-nums" name="shares" type="text" inputmode="none" data-open-calc placeholder="100" /></label>
            <label class="field"><span class="field-label">${tr(lang, '成交價／股息總額（原幣）', 'Price / Gross Dividend (Orig. CCY)')}</span><input class="input tabular-nums" name="price" type="text" inputmode="none" data-open-calc placeholder="0.00" /></label>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '扣款／入帳券商戶口', 'Brokerage Account')}</span><select class="select" name="stockAcc">${allAccOpts}</select></label>
            <label class="field"><span class="field-label">${tr(lang, '券商費率範本', 'Broker Fee Schedule')}</span><select class="select" name="brokerId">${state.brokers.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(displayBankName(b.name, lang))}</option>`).join('')}</select></label>
          </div>
          <label class="field hidden" data-stock-cash-ccy-wrap>
            <span class="field-label">${tr(lang, '結算現金子倉幣種', 'Settlement Cash Pocket')}</span>
            <select class="select" name="stockCashCurrency"></select>
          </label>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '實際手續費覆寫（原幣，留空自動計）', 'Custom Fee Override (Blank = Auto)')}</span><input class="input tabular-nums" name="customFeeOrig" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '自動套用券商費率', 'Auto broker fee')}" /></label>
            <label class="field"><span class="field-label">${tr(lang, '股息預扣稅（原幣）', 'Dividend Withholding Tax (Orig. CCY)')}</span><input class="input tabular-nums" name="taxOrig" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" /></label>
          </div>
          <div class="row-between">
            <div class="chart-tooltip-bar" data-live-stock-preview style="flex:1;margin-top:0">${tr(lang, '輸入代號、股數與成交價以預覽費用（ETF 自動 0% 印花稅）', 'Enter ticker, shares & price to preview fees (0% HK stamp duty on ETFs)')}</div>
            <button type="button" class="btn btn-sm btn-secondary" data-us-div-tax style="margin-left:8px">${tr(lang, '美股 30% 稅', 'US 30% Tax')}</button>
          </div>
        </div>

        <div class="row-gap">
          <button type="submit" class="btn btn-primary" style="flex:1">${tr(lang, '儲存記帳', 'Save Entry')}</button>
          <button type="button" class="btn btn-secondary" data-save-another>${tr(lang, '儲存並再記一筆', 'Save & Add Another')}</button>
        </div>
      </form>
    `,
    (panel) => {
      const form = panel.querySelector<HTMLFormElement>('#sheet-add-tx-form')!;
      const modeInput = form.querySelector<HTMLInputElement>('input[name="mode"]')!;
      const catSel = form.querySelector<HTMLSelectElement>('select[name="category"]')!;
      const subSel = form.querySelector<HTMLSelectElement>('select[name="subcategory"]')!;
      const accSel = form.querySelector<HTMLSelectElement>('select[name="accountRef"]')!;
      const amtInput = form.querySelector<HTMLInputElement>('input[name="amount"]')!;
      const refundWrap = panel.querySelector<HTMLElement>('[data-refund-link-wrap]')!;
      const refundSel = form.querySelector<HTMLSelectElement>('select[name="refundOfTxId"]')!;
      const offsetWrap = panel.querySelector<HTMLElement>('[data-rebate-offset-wrap]')!;
      const makeRecCb = form.querySelector<HTMLInputElement>('input[name="makeRecurring"]')!;
      const inlineRecWrap = panel.querySelector<HTMLElement>('[data-inline-rec-wrap]')!;
      const livePreview = panel.querySelector<HTMLElement>('[data-live-tx-preview]')!;
      const xferPreview = panel.querySelector<HTMLElement>('[data-live-xfer-preview]')!;
      const stockPreview = panel.querySelector<HTMLElement>('[data-live-stock-preview]')!;

      const populateCats = (flow: 'expense' | 'income') => {
        const s = ctx.getState();
        const map = flow === 'income' ? s.customIncomeCategories : s.customCategories;
        const cats = Object.keys(map);
        catSel.innerHTML = cats
          .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(displayCategory(c, lang))}</option>`)
          .join('');
        const targetCat = initialOpts?.category || preset?.category;
        if (targetCat && cats.includes(targetCat)) catSel.value = targetCat;
        const fillSub = () => {
          const subs = map[catSel.value] || [];
          subSel.innerHTML =
            `<option value="">${tr(lang, '（不指定）', '(None)')}</option>` +
            subs
              .map((sub) => `<option value="${escapeHtml(sub)}">${escapeHtml(displaySubcategory(sub, lang))}</option>`)
              .join('');
          if (preset?.subcategory && subs.includes(preset.subcategory)) subSel.value = preset.subcategory;
        };
        fillSub();
        catSel.onchange = () => {
          fillSub();
          updateStandardPreview();
        };
      };

      const refreshRefundSelector = () => {
        const isCardRefund = modeInput.value === 'income' && accSel.value.startsWith('card:');
        refundWrap.classList.toggle('hidden', !isCardRefund);
        offsetWrap.classList.toggle('hidden', modeInput.value !== 'expense');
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
          livePreview.textContent = tr(
            lang,
            '輸入金額以即時試算折算港幣、外幣費與信用卡回贈',
            'Enter an amount to preview HKD equivalent, FX fee & card rewards'
          );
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
            const rw = computeCardRebate(
              card,
              netHKD,
              String(fd.get('category') || ''),
              String(fd.get('title') || ''),
              String(fd.get('date') || getLocalDateStr()),
              s.transactions,
              undefined,
              fxFeeHKD
            );
            parts.push(tr(lang, `實付 $${netHKD.toFixed(2)}`, `Net $${netHKD.toFixed(2)}`));
            if (fxFeeHKD > 0) parts.push(tr(lang, `含外幣費 $${fxFeeHKD.toFixed(2)}`, `incl. FX fee $${fxFeeHKD.toFixed(2)}`));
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
          const fxNote = ccy !== 'HKD' ? ` (1 ${ccy} ≈ ${fx.toFixed(4)} HKD)` : '';
          parts.push(tr(lang, `折算港幣 $${netHKD.toFixed(2)}${fxNote}`, `HKD Equivalent $${netHKD.toFixed(2)}${fxNote}`));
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
        livePreview.textContent = parts.join(' · ');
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
          xferPreview.textContent = tr(lang, '請先選擇轉出及轉入戶口', 'Select source and destination accounts');
          return;
        }
        const isSameAcc = fromAcc.id === toAcc.id;
        if (isSameAcc && fromCcy === toCcy) {
          xferPreview.textContent = tr(
            lang,
            '同戶口換匯請選擇不同的轉入幣種（例如 HKD → USD）',
            'Pick a different target currency for in-account FX (e.g. HKD → USD)'
          );
          return;
        }
        if (fromCcy !== toCcy) {
          const prefix = isSameAcc
            ? tr(lang, `倉內換匯（${fromAcc.name}）`, `In-Account FX (${fromAcc.name})`)
            : `${fromAcc.name} → ${toAcc.name}`;
          if (fAmt > 0 && tAmt > 0) {
            const q = formatCrossFxQuote(fromCcy, fAmt, toCcy, tAmt);
            xferPreview.textContent = tr(
              lang,
              `${prefix}：${fromCcy} ${fAmt.toFixed(2)} → ${toCcy} ${tAmt.toFixed(2)} · 隱含匯率：${q.text}`,
              `${prefix}: ${fromCcy} ${fAmt.toFixed(2)} → ${toCcy} ${tAmt.toFixed(2)} · Implied FX: ${q.text}`
            );
          } else if (fAmt > 0) {
            const fromFx = getCurrencyRate(fromCcy, s.fxRates, s.fxManualOverrides) || 1;
            const toFx = getCurrencyRate(toCcy, s.fxRates, s.fxManualOverrides) || 1;
            const estTo = financeMoney((fAmt * fromFx) / toFx);
            xferPreview.textContent = tr(
              lang,
              `${prefix}：${fromCcy} ${fAmt.toFixed(2)} → 約 ${toCcy} ${estTo.toFixed(2)}（可填實際到帳鎖定匯率）`,
              `${prefix}: ${fromCcy} ${fAmt.toFixed(2)} → est. ${toCcy} ${estTo.toFixed(2)} (fill received amount to lock rate)`
            );
          } else {
            xferPreview.textContent = tr(
              lang,
              `${prefix}（${fromCcy} → ${toCcy}）· 輸入金額以試算匯率`,
              `${prefix} (${fromCcy} → ${toCcy}) · Enter amount to estimate FX`
            );
          }
        } else if (toAcc.type === 'loan' && fAmt > 0) {
          const interest = Math.max(0, parseFormAmount(fd.get('loanInterest'), 0));
          xferPreview.textContent = tr(
            lang,
            `償還本金 $${Math.max(0, financeMoney(fAmt - interest)).toFixed(2)} · 利息支出 $${interest.toFixed(2)}`,
            `Principal $${Math.max(0, financeMoney(fAmt - interest)).toFixed(2)} · Interest $${interest.toFixed(2)}`
          );
        } else {
          xferPreview.textContent = tr(
            lang,
            '跨幣轉帳或倉內換匯可輸入實際到帳金額以檢視隱含匯率',
            'Enter actual received amount on FX transfers to see implied rate'
          );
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
          stockPreview.textContent = tr(
            lang,
            '輸入代號、股數與成交價以預覽費用（ETF 自動 0% 印花稅）',
            'Enter ticker, shares & price to preview fees (0% HK stamp duty on ETFs)'
          );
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
          stockPreview.textContent = tr(
            lang,
            `${marketLabel} (${info.currency}) 淨股息 ${net.toFixed(2)} ≈ $${financeMoney(net * fx).toFixed(2)} HKD${pocketHint}`,
            `${marketLabel} (${info.currency}) Net Dividend ${net.toFixed(2)} ≈ $${financeMoney(net * fx).toFixed(2)} HKD${pocketHint}`
          );
          return;
        }
        if (!(shares > 0)) return;
        const stampExempt = info.market === 'HK' && isHKStampExemptETF(ticker);
        const q = getBrokerFeeQuote(s.brokers, brokerId, shares * price, info.market, shares, action, { stampExempt });
        const customFeeRaw = String(fd.get('customFeeOrig') || '').trim();
        const fee = customFeeRaw !== '' ? Math.max(0, parseFormAmount(customFeeRaw, 0)) : q.total;
        const totalOrig = action === 'buy' ? shares * price + fee : Math.max(0, shares * price - fee);
        stockPreview.textContent = tr(
          lang,
          `${marketLabel} (${info.currency})${stampExempt ? ' · 免印花稅 ETF' : ''} · 費用 ${fee.toFixed(2)} · 總額 ${totalOrig.toFixed(2)} (≈ $${financeMoney(totalOrig * fx).toFixed(2)})${pocketHint}`,
          `${marketLabel} (${info.currency})${stampExempt ? ' · Stamp-Exempt ETF' : ''} · Fee ${fee.toFixed(2)} · Total ${totalOrig.toFixed(2)} (≈ $${financeMoney(totalOrig * fx).toFixed(2)})${pocketHint}`
        );
      };

      const titleInput = form.querySelector<HTMLInputElement>('input[name="title"]')!;
      const merchantDatalist = panel.querySelector<HTMLDataListElement>('#tx-merchant-datalist')!;
      const merchantHint = panel.querySelector<HTMLElement>('[data-merchant-hint]')!;
      const aaToggleWrap = panel.querySelector<HTMLElement>('[data-aa-toggle-wrap]')!;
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
      splitCb?.addEventListener('change', () => {
        splitWrap?.classList.toggle('hidden', !splitCb.checked);
        if (splitCb.checked && splitRowsHost && splitRowsHost.children.length === 0) {
          const total = getCurrentEstimatedHKD();
          const half = total > 0 ? financeMoney(total / 2) : undefined;
          const cats = Object.keys(ctx.getState().customCategories);
          addSplitRow(catSel.value || cats[0], half);
          addSplitRow(cats.find((c) => c !== catSel.value) || cats[0], total > 0 && half ? financeMoney(total - half) : undefined);
        }
        updateSplitSummary();
      });

      // Wave 3: Receipt Photo WebP compression & preview
      let pendingReceiptDataUrl: string | null = null;
      const receiptFileInput = panel.querySelector<HTMLInputElement>('[data-receipt-file]');
      const receiptPreviewImg = panel.querySelector<HTMLImageElement>('[data-receipt-preview]');
      const clearReceiptBtn = panel.querySelector<HTMLElement>('[data-clear-receipt]');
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
          const kb = Math.round((pendingReceiptDataUrl.length * 0.75) / 1024);
          ctx.showToast(tr(lang, `已本機離線壓縮收據相片（約 ${kb} KB）`, `Receipt photo compressed locally (~${kb} KB)`));
        } catch {
          ctx.showToast(tr(lang, '讀取或壓縮收據圖片失敗', 'Failed to read or compress receipt image'), { isError: true });
        }
      });

      const tickerInput = form.querySelector<HTMLInputElement>('input[name="ticker"]');
      const stockNameInput = form.querySelector<HTMLInputElement>('input[name="stockName"]');
      const stockPriceInput = form.querySelector<HTMLInputElement>('input[name="price"]');
      const stockActionSel = form.querySelector<HTMLSelectElement>('select[name="stockAction"]');
      let stockLookupSeq = 0;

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
        aaPeerPreview.textContent = `$${peer.toFixed(2)}`;
      };

      populateCats(preset?.flowType === 'income' ? 'income' : 'expense');
      refreshMerchantDatalist(preset?.flowType === 'income' ? 'income' : 'expense');
      if (preset?.accountRef) accSel.value = preset.accountRef;
      refreshRefundSelector();
      updateStandardPreview();

      const switchMode = (mode: string) => {
        modeInput.value = mode;
        panel.querySelectorAll<HTMLElement>('[data-tx-mode]').forEach((b) => b.classList.toggle('active', b.dataset.txMode === mode));
        panel.querySelector('[data-pane="standard"]')?.classList.toggle('hidden', mode !== 'expense' && mode !== 'income');
        panel.querySelector('[data-pane="transfer"]')?.classList.toggle('hidden', mode !== 'transfer');
        panel.querySelector('[data-pane="repay"]')?.classList.toggle('hidden', mode !== 'repay');
        panel.querySelector('[data-pane="cashout"]')?.classList.toggle('hidden', mode !== 'cashout');
        panel.querySelector('[data-pane="stock"]')?.classList.toggle('hidden', mode !== 'stock');
        aaToggleWrap.classList.toggle('hidden', mode !== 'expense');
        if (splitToggleWrap) {
          splitToggleWrap.classList.toggle('hidden', !splitCatEnabled || mode !== 'expense');
        }
        if (mode !== 'expense') {
          aaCb.checked = false;
          aaWrap.classList.add('hidden');
          if (splitCb) splitCb.checked = false;
          splitWrap?.classList.add('hidden');
        }
        amtInput.required = mode === 'expense' || mode === 'income';
        if (mode === 'expense' || mode === 'income') {
          populateCats(mode);
          refreshMerchantDatalist(mode);
          refreshRefundSelector();
          updateStandardPreview();
        }
      };

      panel.querySelectorAll<HTMLElement>('[data-tx-mode]').forEach((b) => {
        b.addEventListener('click', () => switchMode(b.dataset.txMode || 'expense'));
      });

      // Clickable #tag chips
      const tagsInput = form.querySelector<HTMLInputElement>('input[name="tags"]');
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
        });
      });

      // Inline + 新增戶口 / + 新增信用卡
      panel.querySelectorAll<HTMLElement>('[data-inline-add-account]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const curMode = modeInput.value as AddTxInitialOptions['mode'];
          openAddAccountSheet(ctx, (newAccId) => {
            openAddTxSheet(ctx, preset, { mode: curMode, accountId: newAccId });
          });
        });
      });
      panel.querySelectorAll<HTMLElement>('[data-inline-add-card]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const curMode = modeInput.value as AddTxInitialOptions['mode'];
          openAddCardSheet(ctx, (newCardId) => {
            openAddTxSheet(ctx, preset, { mode: curMode, cardId: newCardId });
          });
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
          `已出月結單結欠 $${c.billedAmount.toFixed(2)} · 未出帳單 $${c.unbilledAmount.toFixed(2)} · 合計 $${financeMoney(c.billedAmount + c.unbilledAmount).toFixed(2)}`,
          `Billed $${c.billedAmount.toFixed(2)} · Unbilled $${c.unbilledAmount.toFixed(2)} · Total $${financeMoney(c.billedAmount + c.unbilledAmount).toFixed(2)}`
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
      const xferCcyRow = panel.querySelector<HTMLElement>('[data-xfer-ccy-row]');
      const fromCcySel = form.querySelector<HTMLSelectElement>('select[name="fromCurrency"]');
      const toCcySel = form.querySelector<HTMLSelectElement>('select[name="toCurrency"]');
      const sameAccFxBtn = panel.querySelector<HTMLButtonElement>('[data-xfer-same-acc-fx]');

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
        const showRow = Boolean(
          (fromAcc && isMultiCurrencyAccount(fromAcc)) ||
            (toAcc && isMultiCurrencyAccount(toAcc)) ||
            (isSameAcc && canSameAccFx)
        );
        xferCcyRow?.classList.toggle('hidden', !showRow);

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
              return `<option value="${c}">${c}${tr(lang, `（現有子倉 · 餘額 ${balStr}）`, ` (Existing · Bal ${balStr})`)}</option>`;
            }),
            ...(allowNewPocket
              ? activeList
                  .filter((c) => !existingCcys.includes(c.code))
                  .map(
                    (c) =>
                      `<option value="${c.code}">${c.code} ${displayCurrencyName(c.code, c.name, lang)}${tr(lang, '（自動開啟新子倉）', ' (New Pocket)')}</option>`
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
        updateXferPreview();
      };

      fromAccSel?.addEventListener('change', () => syncXferCurrencySelectors(false));
      toAccSel?.addEventListener('change', () => syncXferCurrencySelectors(false));
      fromCcySel?.addEventListener('change', () => {
        if (fromAccSel && toAccSel && fromAccSel.value === toAccSel.value && toCcySel && toCcySel.value === fromCcySel.value) {
          syncXferCurrencySelectors(true);
          return;
        }
        updateXferPreview();
      });
      toCcySel?.addEventListener('change', updateXferPreview);
      sameAccFxBtn?.addEventListener('click', () => {
        if (!fromAccSel || !toAccSel) return;
        toAccSel.value = fromAccSel.value;
        syncXferCurrencySelectors(true);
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
      makeRecCb.addEventListener('change', () => inlineRecWrap.classList.toggle('hidden', !makeRecCb.checked));
      aaCb.addEventListener('change', () => {
        aaWrap.classList.toggle('hidden', !aaCb.checked);
        if (aaCb.checked) updateAAPreview();
      });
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
      form.addEventListener('input', () => {
        if (modeInput.value === 'expense' || modeInput.value === 'income') {
          updateStandardPreview();
          if (aaCb.checked) updateAAPreview();
          if (splitCb?.checked) updateSplitSummary();
        } else if (modeInput.value === 'transfer') updateXferPreview();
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

        if (mode === 'expense' || mode === 'income') {
          const rawVal = evalSafeAmountExpression(fd.get('amount'));
          if (!Number.isFinite(rawVal) || rawVal <= 0) {
            ctx.showToast(tr(lang, '請輸入大於零的有效金額', 'Please enter a valid amount greater than zero'), { isError: true });
            return;
          }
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
              String(fd.get('category') || ''),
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
          const rawCategory = String(fd.get('category') || '');
          const title = String(fd.get('title') || '').trim() || displayCategory(rawCategory, lang) || tr(lang, '記帳', 'Entry');
          const tx: Transaction = {
            id: createUniqueId('tx'),
            date,
            type: mode,
            title,
            merchant: title,
            category: rawCategory || '其他',
            subcategory: String(fd.get('subcategory') || ''),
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
          amtInput.value = '';
          pendingReceiptDataUrl = null;
          if (receiptFileInput) receiptFileInput.value = '';
          if (receiptPreviewImg) {
            receiptPreviewImg.src = '';
            receiptPreviewImg.classList.add('hidden');
          }
          clearReceiptBtn?.classList.add('hidden');
          if (splitCb) splitCb.checked = false;
          splitWrap?.classList.add('hidden');
          if (splitRowsHost) splitRowsHost.innerHTML = '';
          updateStandardPreview();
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
        const curCat = String(fd.get('category') || '');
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
              </label>`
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
            ? `<div class="form-grid-2">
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
      if (editCatSel && editSubSel && (tx.type === 'expense' || tx.type === 'income')) {
        const catMap = tx.type === 'income' ? state.customIncomeCategories : state.customCategories;
        const mainList = Object.keys(catMap);
        if (tx.category && !mainList.includes(tx.category)) mainList.unshift(tx.category);
        editCatSel.innerHTML = mainList
          .map((c) => `<option value="${escapeHtml(c)}" ${c === tx.category ? 'selected' : ''}>${escapeHtml(displayCategory(c, lang))}</option>`)
          .join('');
        const fillEditSubs = (selectedCat: string, initSub?: string) => {
          const subs = [...(catMap[selectedCat] || [])];
          if (initSub && !subs.includes(initSub)) subs.unshift(initSub);
          editSubSel.innerHTML =
            `<option value="">${tr(lang, '（不選子分類）', '(None)')}</option>` +
            subs
              .map((sub) => `<option value="${escapeHtml(sub)}" ${sub === initSub ? 'selected' : ''}>${escapeHtml(displaySubcategory(sub, lang))}</option>`)
              .join('');
        };
        fillEditSubs(editCatSel.value || tx.category, tx.subcategory);
        editCatSel.addEventListener('change', () => fillEditSubs(editCatSel.value, ''));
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

        const res = editTransaction(ctx.getState(), tx.id, {
          title: String(fd.get('title') || ''),
          date: String(fd.get('date') || ''),
          category: String(fd.get('category') || ''),
          subcategory: fd.has('subcategory') ? String(fd.get('subcategory') || '') : undefined,
          amountHKD: targetAmtHKD,
          originalAmount: fd.has('originalAmount') ? parseFormAmount(fd.get('originalAmount'), Number(tx.originalAmount || 0)) : undefined,
          txFxRate: fd.has('txFxRate') ? parseFormAmount(fd.get('txFxRate'), Number(tx.txFxRate || 1), { precision: 6 }) : undefined,
          accountRef: fd.has('accountRef') ? String(fd.get('accountRef') || '') : undefined,
          rebateOffset: fd.has('rebateOffset') ? parseFormAmount(fd.get('rebateOffset'), 0) : undefined,
          toAmount: fd.has('toAmount') && String(fd.get('toAmount')).trim() !== '' ? parseFormAmount(fd.get('toAmount'), 0) : undefined,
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
