import type { LedgerState } from '../../types/ledger.ts';
import { escapeHtml, getActiveCurrencies, getLocalDateStr } from '../../core/money.ts';
import { getAccountCurrencies, isMultiCurrencyAccount } from '../../core/ledger.ts';
import { sortAccountsByType } from '../../core/accountCatalog.ts';
import { accountTypeTag } from '../icons.ts';

/**
 * Full-screen receipt photo lightbox with Escape-key dismissal and direct download.
 */
export function openReceiptLightbox(dataUrl: string): void {
  if (!dataUrl || typeof document === 'undefined') return;
  const overlay = document.createElement('div');
  overlay.className = 'receipt-lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '收據相片放大檢視');
  overlay.innerHTML = `
    <div class="receipt-lightbox-toolbar">
      <a class="btn btn-sm btn-secondary" href="${escapeHtml(dataUrl)}" download="lookup_receipt_${getLocalDateStr()}.webp">下載圖片</a>
      <button type="button" class="btn btn-sm btn-primary" data-close-lightbox>關閉</button>
    </div>
    <img src="${escapeHtml(dataUrl)}" alt="收據原圖" class="receipt-lightbox-img" />
  `;
  const close = () => {
    overlay.remove();
    window.removeEventListener('keydown', onKey);
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') close();
  };
  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay || (ev.target as HTMLElement).closest('[data-close-lightbox]')) close();
  });
  window.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
}

export interface TxFormOptionGroups {
  accOpts: string;
  cardOpts: string;
  allAccOpts: string;
  rebateOffsetOpts: string;
  curOpts: string;
  presetTagChipsHtml: string;
}

/**
 * Builds reusable HTML <option> lists and quick-tag chips for transaction sheets.
 */
export function buildTxFormOptionGroups(
  state: LedgerState,
  opts: { initCurrency: string; tagsEnabled: boolean }
): TxFormOptionGroups {
  const sortedAccounts = sortAccountsByType(state.accounts);
  const accLabel = (a: LedgerState['accounts'][number]) =>
    `${escapeHtml(a.name)}${a.note ? `（${escapeHtml(a.note)}）` : ''}`;
  const accCcyTag = (a: LedgerState['accounts'][number]) =>
    isMultiCurrencyAccount(a) ? getAccountCurrencies(a).join('/') : a.currency;

  const accOpts = sortedAccounts
    .filter((a) => a.type !== 'loan')
    .map((a) => `<option value="acc:${escapeHtml(a.id)}">[${accountTypeTag(a.type)}] ${accLabel(a)} (${escapeHtml(accCcyTag(a))})</option>`)
    .join('');

  const cardOpts = state.creditCards
    .map((c) => `<option value="card:${escapeHtml(c.id)}">[信用卡] ${escapeHtml(c.name)}</option>`)
    .join('');

  const allAccOpts = sortedAccounts
    .map(
      (a) =>
        `<option value="${escapeHtml(a.id)}">[${accountTypeTag(a.type)}] ${accLabel(a)} (${escapeHtml(accCcyTag(a))}${a.type === 'loan' ? ' · 貸款' : ''})</option>`
    )
    .join('');

  const cashCards = state.creditCards.filter((c) => c.rewardUnit !== '飛行里數' && c.rebateBalance > 0);
  const rebateOffsetOpts =
    `<option value="">不使用回贈抵銷</option>` +
    cashCards
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}（可用 $${c.rebateBalance.toFixed(2)}）</option>`)
      .join('');

  const curOpts = getActiveCurrencies(state.enabledCurrencies, opts.initCurrency ? [opts.initCurrency] : [])
    .map((c) => `<option value="${c.code}" ${opts.initCurrency === c.code ? 'selected' : ''}>${c.code} ${c.name}</option>`)
    .join('');

  const presetTagChipsHtml =
    opts.tagsEnabled && state.tags.length > 0
      ? `<div class="row-gap" style="flex-wrap:wrap;gap:6px;margin-top:4px">${state.tags
          .map(
            (tg) =>
              `<button type="button" class="btn btn-sm btn-secondary" style="padding:2px 8px;font-size:11px;border-radius:999px" data-append-tag="${escapeHtml(tg)}">#${escapeHtml(tg)}</button>`
          )
          .join('')}</div>`
      : '';

  return {
    accOpts,
    cardOpts,
    allAccOpts,
    rebateOffsetOpts,
    curOpts,
    presetTagChipsHtml,
  };
}
