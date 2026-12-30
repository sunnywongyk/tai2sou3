import type { LedgerState } from '../../types/ledger.ts';
import { displayCardName, displayCurrencyName, resolveLanguage, tr } from '../../core/i18n.ts';
import { escapeHtml, getActiveCurrencies, getLocalDateStr } from '../../core/money.ts';
import { getAccountCurrencies, isMultiCurrencyAccount } from '../../core/ledger.ts';
import { sortAccountsByType } from '../../core/accountCatalog.ts';
import { accountTypeTag } from '../icons.ts';

/**
 * Full-screen receipt photo lightbox with Escape-key dismissal and direct download.
 */
export function openReceiptLightbox(dataUrl: string): void {
  if (!dataUrl || typeof document === 'undefined') return;
  const lang = document.documentElement.lang === 'en' ? 'en' : 'zh-HK';
  const overlay = document.createElement('div');
  overlay.className = 'receipt-lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', tr(lang, '收據相片放大檢視', 'Receipt Photo Preview'));
  overlay.innerHTML = `
    <div class="receipt-lightbox-toolbar">
      <a class="btn btn-sm btn-secondary" href="${escapeHtml(dataUrl)}" download="lookup_receipt_${getLocalDateStr()}.webp">${tr(lang, '下載圖片', 'Download')}</a>
      <button type="button" class="btn btn-sm btn-primary" data-close-lightbox>${tr(lang, '關閉', 'Close')}</button>
    </div>
    <img src="${escapeHtml(dataUrl)}" alt="${tr(lang, '收據原圖', 'Receipt image')}" class="receipt-lightbox-img" />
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
  const lang = resolveLanguage(state.generalSettings?.language);
  const sortedAccounts = sortAccountsByType(state.accounts);
  const accLabel = (a: LedgerState['accounts'][number]) =>
    `${escapeHtml(a.name)}${a.note ? (lang === 'en' ? ` (${escapeHtml(a.note)})` : `（${escapeHtml(a.note)}）`) : ''}`;
  const accCcyTag = (a: LedgerState['accounts'][number]) =>
    isMultiCurrencyAccount(a) ? getAccountCurrencies(a).join('/') : a.currency;
  const formatAccWithCcy = (a: LedgerState['accounts'][number], extraSuffix = '') => {
    const ccy = accCcyTag(a);
    const hasCcyInName = new RegExp(`[\\(（]\\s*${ccy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[\\)）]\\s*$`, 'i').test(
      a.name.trim()
    );
    const suffixParts = [!hasCcyInName ? ccy : '', extraSuffix].filter(Boolean);
    const suffix = suffixParts.length > 0 ? ` (${escapeHtml(suffixParts.join(' · '))})` : '';
    return `[${accountTypeTag(a.type, lang)}] ${accLabel(a)}${suffix}`;
  };

  const accOpts = sortedAccounts
    .filter((a) => a.type !== 'loan')
    .map((a) => `<option value="acc:${escapeHtml(a.id)}">${formatAccWithCcy(a)}</option>`)
    .join('');

  const cardTag = tr(lang, '信用卡', 'Card');
  const cardOpts = state.creditCards
    .map((c) => `<option value="card:${escapeHtml(c.id)}">[${cardTag}] ${escapeHtml(displayCardName(c.name, lang))}</option>`)
    .join('');

  const allAccOpts = sortedAccounts
    .map(
      (a) =>
        `<option value="${escapeHtml(a.id)}">${formatAccWithCcy(a, a.type === 'loan' ? tr(lang, '貸款', 'Loan') : '')}</option>`
    )
    .join('');

  const cashCards = state.creditCards.filter((c) => c.rewardUnit !== '飛行里數' && c.rebateBalance > 0);
  const rebateOffsetOpts =
    `<option value="">${tr(lang, '不使用回贈抵銷', 'No Rebate Offset')}</option>` +
    cashCards
      .map(
        (c) =>
          `<option value="${escapeHtml(c.id)}">${escapeHtml(displayCardName(c.name, lang))}${
            lang === 'en' ? ` (Avail $${c.rebateBalance.toFixed(2)})` : `（可用 $${c.rebateBalance.toFixed(2)}）`
          }</option>`
      )
      .join('');

  const curOpts = getActiveCurrencies(state.enabledCurrencies, opts.initCurrency ? [opts.initCurrency] : [])
    .map(
      (c) =>
        `<option value="${c.code}" ${opts.initCurrency === c.code ? 'selected' : ''}>${
          lang === 'en' ? c.code : `${c.code} ${displayCurrencyName(c.code, c.name, lang)}`
        }</option>`
    )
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
