import type { SplitCategoryItem } from '../../types/ledger.ts';
import type { AppContext } from './sheetManager.ts';
import {
  displayCardName,
  displayCategory,
  displaySubcategory,
  resolveLanguage,
  tr,
} from '../../core/i18n.ts';
import {
  createUniqueId,
  escapeHtml,
  financeMoney,
  getCurrencyRate,
  getLocalDateStr,
  parseFormAmount,
} from '../../core/money.ts';
import {
  duplicateTransaction,
  editTransaction,
  ensureCustomCategory,
  getAccountCurrencies,
  getAccountCurrencyBalances,
  isFeatureEnabled,
  isMultiCurrencyAccount,
  softDeleteTransaction,
} from '../../core/ledger.ts';
import { settleSplitBillPeerShare } from '../../core/merchantMemory.ts';
import { compressReceiptImageToWebP } from '../../core/storage.ts';
import { triggerHapticLight } from '../../platform/bridge.ts';
import { accountTypeTag, svgIcon } from '../icons.ts';
import { openReceiptLightbox } from './txFormHelpers.ts';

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
  const buildNonLoanAccOpts = (selectedId: string) =>
    state.accounts
      .filter((a) => a.type !== 'loan')
      .map((a) => {
        const ccyTag = isMultiCurrencyAccount(a) ? getAccountCurrencies(a).join('/') : a.currency;
        return `<option value="${escapeHtml(a.id)}" ${selectedId === a.id ? 'selected' : ''}>[${accountTypeTag(a.type, lang)}] ${escapeHtml(a.name)} (${escapeHtml(ccyTag)})</option>`;
      })
      .join('');

  const buildCardOpts = (selectedId: string) =>
    state.creditCards
      .map(
        (c) =>
          `<option value="${escapeHtml(c.id)}" ${selectedId === c.id ? 'selected' : ''}>[${cardTag}] ${escapeHtml(displayCardName(c.name, lang))}</option>`
      )
      .join('');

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
    `<option value="none" ${!tx.accountRef || tx.accountRef === 'none' ? 'selected' : ''}>${tr(lang, '不綁定戶口（純記帳）', 'No Account (Simple Record)')}</option>`,
  ].join('');

  const canEditTransferAccounts = tx._financeEngineVersion === 1 && tx.type === 'transfer';
  const canEditRepayAccounts = tx._financeEngineVersion === 1 && tx.type === 'repay';
  const canEditCashoutAccounts = tx._financeEngineVersion === 1 && tx.type === 'cashout';
  const canEditStockAccount = tx._financeEngineVersion === 1 && tx.type === 'stock';

  const curFromAccId = tx.fromAccountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '');
  const curToAccId = tx.toAccountId || '';
  const curCardId = tx.cardId || (tx.accountRef?.startsWith('card:') ? tx.accountRef.slice(5) : '');
  const curDestAccId = tx.destinationAccountId || tx.bankId || tx.walletId || '';
  const curStockAccId = String(tx.accountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : ''));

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
          canEditRepayAccounts
            ? `<div class="tx-flow-stack">
                <div class="tx-flow-card">
                  <label class="field">
                    <span class="field-label">${tr(lang, '扣款戶口', 'Pay From Account')}</span>
                    <select class="select" name="fromAccountId">${buildNonLoanAccOpts(curFromAccId)}</select>
                  </label>
                </div>
                <div class="tx-flow-divider">
                  <span class="tx-flow-arrow-pill" aria-hidden="true">${svgIcon('arrowDown', 'xs')}</span>
                </div>
                <div class="tx-flow-card">
                  <label class="field">
                    <span class="field-label">${tr(lang, '還款信用卡', 'Credit Card')}</span>
                    <select class="select" name="cardId">${buildCardOpts(curCardId)}</select>
                  </label>
                </div>
              </div>`
            : ''
        }
        ${
          canEditCashoutAccounts
            ? `<div class="tx-flow-stack">
                <div class="tx-flow-card">
                  <label class="field">
                    <span class="field-label">${tr(lang, '套現信用卡', 'Source Credit Card')}</span>
                    <select class="select" name="cardId">${buildCardOpts(curCardId)}</select>
                  </label>
                  <label class="field">
                    <span class="field-label">${tr(lang, '手續費 (HKD)', 'Cashout Fee (HKD)')}</span>
                    <input class="input tabular-nums" name="feeHKD" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${Number(tx.feeHKD || 0) > 0 ? Number(tx.feeHKD) : ''}" />
                  </label>
                </div>
                <div class="tx-flow-divider">
                  <span class="tx-flow-arrow-pill" aria-hidden="true">${svgIcon('arrowDown', 'xs')}</span>
                </div>
                <div class="tx-flow-card">
                  <label class="field">
                    <span class="field-label">${tr(lang, '入帳戶口', 'Deposit Account')}</span>
                    <select class="select" name="destinationAccountId">${buildNonLoanAccOpts(curDestAccId)}</select>
                  </label>
                </div>
              </div>`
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
            ? `${
                canEditStockAccount
                  ? `<label class="field">
                      <span class="field-label">${tr(lang, '扣款／入帳券商戶口', 'Brokerage Account')}</span>
                      <select class="select" name="stockAccountId">${buildNonLoanAccOpts(curStockAccId)}</select>
                    </label>
                    <label class="field hidden" data-edit-stock-ccy-wrap>
                      <span class="field-label">${tr(lang, '結算現金子倉幣種', 'Settlement Cash Pocket')}</span>
                      <select class="select" name="accountCurrency"></select>
                    </label>`
                  : ''
              }
              <div class="form-grid-2">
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
        <div class="row-gap" style="gap:8px;padding-top:4px">
          ${canDuplicate ? `<button type="button" class="btn btn-secondary" style="flex:1" data-duplicate-this-tx>${svgIcon('copy', 'xs')}<span>${tr(lang, '複製為今日', 'Duplicate')}</span></button>` : ''}
          <button type="button" class="btn btn-danger-soft" style="flex:1" data-delete-this-tx>${tr(lang, '移至回收筒', 'Delete')}</button>
        </div>
        <div class="tx-sticky-footer">
          <button type="submit" class="btn btn-primary" style="flex:1">${tr(lang, '儲存修改', 'Save Changes')}</button>
        </div>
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

      if (canEditStockAccount) {
        const stockAccSel = form.querySelector<HTMLSelectElement>('select[name="stockAccountId"]');
        const stockCcyWrap = panel.querySelector<HTMLElement>('[data-edit-stock-ccy-wrap]');
        const stockCcySel = form.querySelector<HTMLSelectElement>('select[name="accountCurrency"]');
        const syncEditStockPocket = (preferred?: string) => {
          if (!stockAccSel || !stockCcyWrap || !stockCcySel) return;
          const picked = ctx.getState().accounts.find((a) => a.id === stockAccSel.value);
          const isMulti = Boolean(picked && isMultiCurrencyAccount(picked));
          stockCcyWrap.classList.toggle('hidden', !isMulti);
          if (!picked || !isMulti) {
            stockCcySel.innerHTML = `<option value="">${tr(lang, '自動', 'Auto')}</option>`;
            stockCcySel.value = '';
            return;
          }
          const ccys = getAccountCurrencies(picked);
          const pockets = getAccountCurrencyBalances(picked);
          const chosen = preferred && ccys.includes(preferred) ? preferred : '';
          stockCcySel.innerHTML =
            `<option value="">${tr(lang, `自動配對（預設 ${picked.currency}）`, `Auto-match (default ${picked.currency})`)}</option>` +
            ccys
              .map((c) => {
                const balStr = Number(pockets[c] ?? 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
                return `<option value="${c}" ${c === chosen ? 'selected' : ''}>${c} (${tr(lang, '餘額', 'Bal')} ${balStr})</option>`;
              })
              .join('');
          stockCcySel.value = chosen;
        };
        syncEditStockPocket(tx.accountCurrency ?? undefined);
        stockAccSel?.addEventListener('change', () => syncEditStockPocket(''));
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
          cardId: fd.has('cardId') ? String(fd.get('cardId') || '') : undefined,
          destinationAccountId: fd.has('destinationAccountId') ? String(fd.get('destinationAccountId') || '') : undefined,
          feeHKD: fd.has('feeHKD') ? parseFormAmount(fd.get('feeHKD'), 0) : undefined,
          stockAccountId: fd.has('stockAccountId') ? String(fd.get('stockAccountId') || '') : undefined,
          accountCurrency: fd.has('accountCurrency') ? String(fd.get('accountCurrency') || '') : undefined,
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
