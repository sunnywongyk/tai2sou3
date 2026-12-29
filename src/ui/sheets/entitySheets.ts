import type { LedgerState, RewardUnit } from '../../types/ledger.ts';
import type { AppContext } from './sheetManager.ts';
import {
  type AppLanguage,
  displayAccountGroupName,
  displayBankName,
  displayCardName,
  displayCategory,
  displayCurrencyName,
  displayPresetGroupLabel,
  displayPresetOptionLabel,
  displayRewardUnit,
  resolveLanguage,
  tr,
} from '../../core/i18n.ts';
import {
  createUniqueId,
  escapeHtml,
  financeMoney,
  getActiveCurrencies,
  getCurrencyRate,
  getLocalDateStr,
  parseFormAmount,
} from '../../core/money.ts';
import {
  accountCurrency,
  commitTransaction,
  deleteAccountSafely,
  deleteCardSafely,
  getAccountCurrencies,
  getAccountCurrencyBalances,
  getAccountOpeningBalances,
  isFeatureEnabled,
  isMultiCurrencyAccount,
  manualStatementRollover,
  registerBaseAccount,
  registerBaseCard,
  settleInstallmentPlanEarly,
  settleMaturedDeposit,
  updateAccountOpeningBalances,
  updateHoldingPrice,
} from '../../core/ledger.ts';
import {
  HK_CARD_CATALOG,
  recommendBestCards,
  reorderCreditCards,
  stripBankPrefixFromCardName,
} from '../../core/cards.ts';
import {
  HK_ACCOUNT_PRESET_GROUPS,
  addInitialHoldingsToBrokerAccount,
  findAccountPresetById,
  sortAccountsByType,
  type InitialHoldingInput,
} from '../../core/accountCatalog.ts';
import { getTickerInfo, lookupStockName, normalizeTicker, rememberStockName } from '../../core/stocks.ts';
import { fetchLiveStockQuote, fetchLiveStockQuotes } from '../../core/liveQuotes.ts';
import { computeReconcileSummary, createCalibrationTransaction } from '../../core/reconcile.ts';
import { processDueSchedules } from '../../core/recurring.ts';
import { buildAppNotifications } from '../../core/notifications.ts';
import type { StorageHealthReport } from '../../core/storage.ts';
import { svgIcon } from '../icons.ts';

function formatCardName(name: string, lang: AppLanguage): string {
  const mapped = displayCardName(name, lang);
  if (lang === 'en' && mapped === '銀聯雙幣白金卡') return 'UnionPay Dual Currency Platinum';
  return mapped;
}

function formatMarketLabel(market: string, zhLabel: string, lang: AppLanguage): string {
  return lang === 'en' ? `${market} Stocks` : zhLabel;
}

function formatAdvisorRuleName(ruleName: string, lang: AppLanguage): string {
  if (lang !== 'en') return ruleName;
  const mileMatch = ruleName.match(/^基本 \$(\S+)\/里$/);
  if (mileMatch) return `Base $${mileMatch[1]}/mi`;
  const pctMatch = ruleName.match(/^基本 (\S+)%$/);
  if (pctMatch) return `Base ${pctMatch[1]}%`;
  return ruleName;
}

function formatAdvisorCapNote(capNote: string, lang: AppLanguage): string {
  if (lang !== 'en') return capNote;
  const remMatch = capNote.match(/^本月上限尚餘 \$(\d+)$/);
  if (remMatch) return `Monthly cap left: $${remMatch[1]}`;
  const lowMatch = capNote.match(/^本月上限僅餘 \$(\d+)（超額按基本率計）$/);
  if (lowMatch) return `Only $${lowMatch[1]} cap left this month (excess at base rate)`;
  return capNote;
}

function createInitialStockRowElement(state: LedgerState): HTMLElement {
  const lang = resolveLanguage(state.generalSettings?.language);
  const row = document.createElement('div');
  row.className = 'card stack-sm';
  row.style.padding = '10px';
  row.setAttribute('data-init-stock-row', '1');
  row.innerHTML = `
    <div class="row-between" style="gap:6px">
      <span class="muted" data-stock-market-badge style="font-weight:700">${tr(lang, '輸入代號自動識別市場與現價', 'Enter ticker to detect market & price')}</span>
      <button type="button" class="icon-btn" data-remove-stock-row aria-label="${tr(lang, '移除此股票', 'Remove stock')}" style="width:26px;height:26px">${svgIcon('close', 'xs')}</button>
    </div>
    <div class="form-grid-2">
      <label class="field">
        <span class="field-label">${tr(lang, '股票代號', 'Ticker')}</span>
        <input class="input mono" data-st-ticker placeholder="2800.HK / NVDA" required />
      </label>
      <label class="field">
        <span class="field-label">${tr(lang, '股票名稱', 'Stock Name')}</span>
        <input class="input" data-st-name placeholder="${tr(lang, '如：盈富基金、NVIDIA', 'e.g. Tracker Fund, NVIDIA')}" />
      </label>
    </div>
    <div class="form-grid-2">
      <label class="field">
        <span class="field-label">${tr(lang, '現持股數', 'Shares Held')}</span>
        <input class="input tabular-nums" data-st-shares type="text" inputmode="none" data-open-calc placeholder="100" required />
      </label>
      <label class="field">
        <span class="field-label">${tr(lang, '平均成本價（原幣）', 'Avg Cost (Orig. Ccy)')}</span>
        <input class="input tabular-nums" data-st-avg type="text" inputmode="none" data-open-calc placeholder="0.00" required />
      </label>
    </div>
    <label class="field">
      <span class="field-label">${tr(lang, '現時市價（原幣，留空則同成本價）', 'Current Price (Orig. Ccy, blank = avg cost)')}</span>
      <input class="input tabular-nums" data-st-price type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '輸入代號自動獲取或手動輸入', 'Auto-fetched by ticker or enter manually')}" />
    </label>
  `;

  const tickerEl = row.querySelector<HTMLInputElement>('[data-st-ticker]')!;
  const nameEl = row.querySelector<HTMLInputElement>('[data-st-name]')!;
  const priceEl = row.querySelector<HTMLInputElement>('[data-st-price]')!;
  const badgeEl = row.querySelector<HTMLElement>('[data-stock-market-badge]')!;
  let lookupSeq = 0;

  nameEl.addEventListener('input', () => {
    nameEl.dataset.userEdited = nameEl.value.trim() ? '1' : '';
  });
  priceEl.addEventListener('input', () => {
    priceEl.dataset.userEdited = priceEl.value.trim() ? '1' : '';
  });

  const applyTickerLookup = (raw: string, fetchOnline: boolean) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      badgeEl.textContent = tr(lang, '輸入代號自動識別市場與現價', 'Enter ticker to detect market & price');
      return;
    }
    const norm = normalizeTicker(trimmed);
    const info = getTickerInfo(norm);
    const marketLabel = formatMarketLabel(info.market, info.label, lang);
    const localName = lookupStockName(state, norm);
    if (nameEl.dataset.userEdited !== '1') {
      nameEl.value = localName || '';
    }
    const liveEnabled = isFeatureEnabled(state, 'liveStockQuotes');
    badgeEl.textContent =
      fetchOnline && liveEnabled
        ? tr(lang, `${marketLabel} · ${info.currency} · 查詢現價中…`, `${marketLabel} · ${info.currency} · Fetching price...`)
        : `${marketLabel} · ${info.currency}`;

    if (!fetchOnline || !liveEnabled) return;
    const seq = ++lookupSeq;
    void fetchLiveStockQuote(norm).then((quote) => {
      if (seq !== lookupSeq || !row.isConnected) return;
      if (quote) {
        if (nameEl.dataset.userEdited !== '1' && !localName && quote.name) {
          nameEl.value = quote.name;
        }
        if (priceEl.dataset.userEdited !== '1' && quote.price > 0) {
          priceEl.value = String(quote.price);
        }
        badgeEl.textContent = tr(
          lang,
          `${marketLabel} · ${info.currency} · 現價 ${quote.price}`,
          `${marketLabel} · ${info.currency} · Price ${quote.price}`
        );
      } else {
        badgeEl.textContent = `${marketLabel} · ${info.currency}`;
      }
    });
  };

  tickerEl.addEventListener('input', () => {
    applyTickerLookup(tickerEl.value, false);
  });
  tickerEl.addEventListener('change', () => {
    const raw = tickerEl.value.trim();
    if (!raw) return;
    const norm = normalizeTicker(raw);
    tickerEl.value = norm;
    applyTickerLookup(norm, true);
  });
  row.querySelector('[data-remove-stock-row]')?.addEventListener('click', () => row.remove());
  return row;
}

function collectInitialStockRows(container: HTMLElement): InitialHoldingInput[] {
  const out: InitialHoldingInput[] = [];
  container.querySelectorAll<HTMLElement>('[data-init-stock-row]').forEach((row) => {
    const ticker = row.querySelector<HTMLInputElement>('[data-st-ticker]')?.value.trim() || '';
    const name = row.querySelector<HTMLInputElement>('[data-st-name]')?.value.trim() || '';
    const shares = parseFormAmount(row.querySelector<HTMLInputElement>('[data-st-shares]')?.value, 0);
    const avgCost = parseFormAmount(row.querySelector<HTMLInputElement>('[data-st-avg]')?.value, 0);
    const currentPriceRaw = row.querySelector<HTMLInputElement>('[data-st-price]')?.value.trim() || '';
    const currentPrice = currentPriceRaw ? parseFormAmount(currentPriceRaw, 0) : undefined;
    if (ticker && shares > 0 && avgCost > 0) {
      out.push({ ticker, name, shares, avgCost, currentPrice });
    }
  });
  return out;
}

function createExtraCurrencyRowElement(
  state: LedgerState,
  primaryCcy: string,
  presetCcy = '',
  presetOpening?: number,
  currentBalHint?: number
): HTMLElement {
  const lang = resolveLanguage(state.generalSettings?.language);
  const active = getActiveCurrencies(state.enabledCurrencies, presetCcy ? [presetCcy] : []);
  const normPrimary = String(primaryCcy || 'HKD').trim().toUpperCase();
  const defaultCode =
    presetCcy ||
    (normPrimary !== 'USD' ? 'USD' : 'HKD');
  const optsHtml = active
    .map(
      (c) =>
        `<option value="${c.code}" ${c.code === defaultCode ? 'selected' : ''}>${c.code} ${escapeHtml(displayCurrencyName(c.code, c.name, lang))}</option>`
    )
    .join('');

  const row = document.createElement('div');
  row.className = 'stack-sm';
  row.dataset.extraCcyRow = '1';
  row.style.cssText = 'padding:8px 10px;border:1px solid var(--border);border-radius:10px;background:var(--bg-surface)';
  row.innerHTML = `
    <div class="row-gap" style="gap:8px;align-items:flex-end">
      <label class="field" style="flex:1;min-width:110px">
        <span class="field-label" style="font-size:11px">${tr(lang, '外幣子倉幣種', 'Foreign Currency Pocket')}</span>
        <select class="select" data-extra-ccy>${optsHtml}</select>
      </label>
      <label class="field" style="flex:1.2;min-width:110px">
        <span class="field-label" style="font-size:11px">${tr(lang, '期初現金結餘', 'Opening Balance')}</span>
        <input class="input tabular-nums" data-extra-bal type="text" inputmode="none" data-open-calc data-allow-negative="1" placeholder="0.00" value="${presetOpening != null && presetOpening !== 0 ? String(presetOpening) : ''}" />
      </label>
      <button type="button" class="icon-btn" style="width:34px;height:38px;flex-shrink:0" data-remove-extra-ccy aria-label="${tr(lang, '移除此幣種子倉', 'Remove currency pocket')}">${svgIcon('close', 'xs')}</button>
    </div>
    ${
      currentBalHint != null
        ? `<div class="muted tabular-nums" style="font-size:11px">${tr(lang, `現時結餘：${escapeHtml(defaultCode)} ${currentBalHint.toFixed(2)}`, `Current balance: ${escapeHtml(defaultCode)} ${currentBalHint.toFixed(2)}`)}</div>`
        : ''
    }
  `;
  row.querySelector('[data-remove-extra-ccy]')?.addEventListener('click', () => row.remove());
  return row;
}

function collectExtraCurrencyBalances(
  container: HTMLElement | null,
  primaryCcy: string,
  primaryOpening: number
): Record<string, number> {
  const normPrimary = String(primaryCcy || 'HKD').trim().toUpperCase() || 'HKD';
  const out: Record<string, number> = { [normPrimary]: financeMoney(primaryOpening) };
  if (!container) return out;
  container.querySelectorAll<HTMLElement>('[data-extra-ccy-row]').forEach((row) => {
    const ccy = String(row.querySelector<HTMLSelectElement>('[data-extra-ccy]')?.value || '')
      .trim()
      .toUpperCase();
    const amt = financeMoney(parseFormAmount(row.querySelector<HTMLInputElement>('[data-extra-bal]')?.value, 0, { allowNegative: true }));
    if (!ccy || ccy === normPrimary) return;
    out[ccy] = amt;
  });
  return out;
}

export function openAddAccountSheet(ctx: AppContext, onCreated?: (accId: string) => void): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const presetOptionsHtml =
    HK_ACCOUNT_PRESET_GROUPS.map(
      (grp) =>
        `<optgroup label="${escapeHtml(displayPresetGroupLabel(grp.label, lang))}">${grp.options
          .map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(displayPresetOptionLabel(o.label, lang))}</option>`)
          .join('')}</optgroup>`
    ).join('') + `<option value="__custom__">${tr(lang, '其他（自行輸入戶口名稱）', 'Other (Enter custom account name)')}</option>`;

  const brokerOptsHtml = s.brokers
    .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(displayPresetOptionLabel(b.name, lang))}</option>`)
    .join('');

  const mpfDepositEnabled = isFeatureEnabled(s, 'mpfAndDeposit');
  const curOptsHtml = getActiveCurrencies(s.enabledCurrencies)
    .map((c) => `<option value="${c.code}">${c.code} ${escapeHtml(displayCurrencyName(c.code, c.name, lang))}</option>`)
    .join('');

  ctx.openSheet(
    tr(lang, '新增戶口／券商／儲蓄／貸款', 'Add Account / Broker / Savings / Loan'),
    `
      <form id="sheet-add-acc" class="stack-sm">
        <label class="field">
          <span class="field-label">${tr(lang, '預設香港銀行／電子錢包／證券商', 'HK Bank / E-Wallet / Broker Preset')}</span>
          <select class="select" name="presetId">
            ${presetOptionsHtml}
          </select>
        </label>
        <label class="field hidden" data-custom-name-wrap>
          <span class="field-label">${tr(lang, '自訂戶口名稱', 'Custom Account Name')}</span>
          <input class="input" name="customName" placeholder="${tr(lang, '例如：Wise 英鎊戶口、宏利 MPF、ZA 3個月定期', 'e.g. Wise GBP, Manulife MPF, ZA 3-Month Deposit')}" />
        </label>
        <label class="field">
          <span class="field-label">${tr(lang, '戶口備註（選填，將以細字顯示於戶口下方）', 'Account Note (Optional, shown below account name)')}</span>
          <input class="input" name="note" placeholder="${tr(lang, '例如：出糧戶口、儲蓄、港美股綜合倉', 'e.g. Payroll, Savings, HK/US Equities')}" />
        </label>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '戶口類型', 'Account Type')}</span>
            <select class="select" name="type">
              <option value="bank">${tr(lang, '銀行戶口', 'Bank Account')}</option>
              <option value="wallet">${tr(lang, '電子錢包／八達通', 'E-Wallet / Octopus')}</option>
              <option value="broker">${tr(lang, '證券戶口', 'Brokerage Account')}</option>
              <option value="cash">${tr(lang, '現金', 'Cash')}</option>
              ${mpfDepositEnabled ? `<option value="deposit">${tr(lang, '定期存款（到期自動計息回流）', 'Time Deposit (Auto Maturity Settlement)')}</option>` : ''}
              ${mpfDepositEnabled ? `<option value="mpf">${tr(lang, 'MPF 強積金／退休儲蓄', 'MPF / Retirement Savings')}</option>` : ''}
              <option value="loan">${tr(lang, '貸款負債', 'Loan / Liability')}</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, '主幣種', 'Primary Currency')}</span>
            <select class="select" name="currency">${curOptsHtml}</select>
          </label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '主幣種期初現金結餘／本金／結欠（支援負數透支）', 'Opening Balance / Principal / Debt (Negative allowed)')}</span>
          <input class="input tabular-nums" name="balance" type="text" inputmode="none" data-open-calc data-allow-negative="1" value="" placeholder="0.00" />
        </label>

        <div data-multi-ccy-section class="card stack-sm hidden" style="background:var(--bg-surface-muted);padding:12px">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <div>
              <strong style="font-size:13px">${tr(lang, '多幣種現金子倉（銀行／證券適用，選填）', 'Multi-Currency Pockets (Bank / Broker, Optional)')}</strong>
              <div class="muted" style="font-size:11.5px">${tr(lang, '同一銀行或證券戶口可同時持有港幣、美元、人民幣、日圓、英鎊等外幣，支援倉內換匯及分幣自動扣款', 'Hold HKD, USD, CNY, JPY, GBP and more in one account with in-account FX and per-currency deduction')}</div>
            </div>
            <button type="button" class="btn btn-sm btn-secondary" data-add-extra-ccy>${tr(lang, '+ 新增幣種', '+ Add Currency')}</button>
          </div>
          <div data-extra-ccy-list class="stack-sm"></div>
        </div>

        <div data-deposit-section class="card stack-sm hidden" style="background:var(--bg-surface-muted);padding:12px">
          <strong style="font-size:13px">${tr(lang, '定期存款設定（到期自動回流現金流預測）', 'Time Deposit Settings (Auto Cashflow Forecast)')}</strong>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '年利率 APR (%)', 'Annual Rate APR (%)')}</span><input class="input tabular-nums" name="depositApr" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '例如：3.80', 'e.g. 3.80')}" /></label>
            <label class="field"><span class="field-label">${tr(lang, '到期日', 'Maturity Date')}</span><input class="input" name="maturityDate" type="date" /></label>
          </div>
        </div>

        <div data-mpf-section class="card stack-sm hidden" style="background:var(--bg-surface-muted);padding:12px">
          <label class="field"><span class="field-label">${tr(lang, 'MPF 受託人／計劃（選填）', 'MPF Trustee / Scheme (Optional)')}</span><input class="input" name="mpfTrustee" placeholder="${tr(lang, '例如：滙豐智選 / 宏利環球精選 / eMPF', 'e.g. HSBC SuperTrust / Manulife / eMPF')}" /></label>
          <div class="muted">${tr(lang, 'MPF 計入總資產淨值與資產配置圖，不混入日常流動現金。', 'MPF is counted in total net worth and allocation, separate from liquid cash.')}</div>
        </div>

        <div data-broker-section class="card stack-sm hidden" style="background:var(--bg-surface-muted);padding:12px">
          <label class="field">
            <span class="field-label">${tr(lang, '對應券商費率範本', 'Broker Fee Schedule')}</span>
            <select class="select" name="brokerId">${brokerOptsHtml}</select>
          </label>
          <div class="row-between" style="padding-top:4px">
            <div>
              <strong style="font-size:13px">${tr(lang, '已有股票持倉（期初持倉，選填）', 'Existing Stock Holdings (Opening, Optional)')}</strong>
              <div class="muted">${tr(lang, '直接記錄現有持股，不扣現金、不產生假買入流水', 'Records existing positions without deducting cash or creating fake buy entries')}</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-add-init-stock>${tr(lang, '+ 加入股票', '+ Add Stock')}</button>
          </div>
          <div data-init-stocks-list class="stack-sm"></div>
        </div>

        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '確認新增戶口', 'Add Account')}</button>
      </form>
    `,
    (panel) => {
      const form = panel.querySelector<HTMLFormElement>('#sheet-add-acc')!;
      const presetSel = form.querySelector<HTMLSelectElement>('select[name="presetId"]')!;
      const customWrap = panel.querySelector<HTMLElement>('[data-custom-name-wrap]')!;
      const customInput = form.querySelector<HTMLInputElement>('input[name="customName"]')!;
      const noteInput = form.querySelector<HTMLInputElement>('input[name="note"]')!;
      const typeSel = form.querySelector<HTMLSelectElement>('select[name="type"]')!;
      const ccySel = form.querySelector<HTMLSelectElement>('select[name="currency"]')!;
      const multiCcySection = panel.querySelector<HTMLElement>('[data-multi-ccy-section]')!;
      const extraCcyList = panel.querySelector<HTMLElement>('[data-extra-ccy-list]')!;
      const brokerSection = panel.querySelector<HTMLElement>('[data-broker-section]')!;
      const depositSection = panel.querySelector<HTMLElement>('[data-deposit-section]')!;
      const mpfSection = panel.querySelector<HTMLElement>('[data-mpf-section]')!;
      const brokerSel = form.querySelector<HTMLSelectElement>('select[name="brokerId"]')!;
      const stocksList = panel.querySelector<HTMLElement>('[data-init-stocks-list]')!;

      // Default to HSBC (004) for quick HK onboarding
      presetSel.value = 'bank_004';

      const syncTypeVisibility = () => {
        const t = typeSel.value;
        multiCcySection.classList.toggle('hidden', t !== 'broker' && t !== 'bank');
        brokerSection.classList.toggle('hidden', t !== 'broker');
        depositSection.classList.toggle('hidden', t !== 'deposit');
        mpfSection.classList.toggle('hidden', t !== 'mpf');
      };

      const addExtraCurrencyIfNew = (code?: string) => {
        const primary = ccySel.value || 'HKD';
        const used = new Set<string>([primary]);
        extraCcyList.querySelectorAll<HTMLSelectElement>('[data-extra-ccy]').forEach((el) => used.add(el.value));
        const pick = code || ['USD', 'CNY', 'HKD', 'JPY', 'EUR', 'GBP'].find((c) => !used.has(c)) || 'USD';
        if (code && used.has(code)) {
          ctx.showToast(tr(lang, `${code} 已在現金子倉清單中`, `${code} is already in the currency pocket list`));
          return;
        }
        extraCcyList.appendChild(createExtraCurrencyRowElement(ctx.getState(), primary, pick));
      };

      panel.querySelector('[data-add-extra-ccy]')?.addEventListener('click', () => addExtraCurrencyIfNew());

      const syncPresetSelection = () => {
        const val = presetSel.value;
        const isCustom = val === '__custom__';
        customWrap.classList.toggle('hidden', !isCustom);
        customInput.required = isCustom;
        if (!isCustom) {
          const preset = findAccountPresetById(val);
          if (preset) {
            typeSel.value = preset.type;
            if (preset.defaultCurrency && Array.from(ccySel.options).some((o) => o.value === preset.defaultCurrency)) {
              ccySel.value = preset.defaultCurrency;
            }
            if (preset.brokerId && Array.from(brokerSel.options).some((o) => o.value === preset.brokerId)) {
              brokerSel.value = preset.brokerId;
            }
          }
        }
        syncTypeVisibility();
      };

      presetSel.addEventListener('change', syncPresetSelection);
      typeSel.addEventListener('change', syncTypeVisibility);
      panel.querySelector('[data-add-init-stock]')?.addEventListener('click', () => {
        stocksList.appendChild(createInitialStockRowElement(ctx.getState()));
      });

      syncPresetSelection();

      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(form);
        const presetId = String(fd.get('presetId') || '');
        const isCustom = presetId === '__custom__';
        const preset = isCustom ? undefined : findAccountPresetById(presetId);
        const note = noteInput.value.trim();
        const resolvedName = isCustom
          ? customInput.value.trim()
          : preset
          ? displayPresetOptionLabel(preset.name, lang)
          : '';

        if (!resolvedName) {
          ctx.showToast(tr(lang, '請輸入戶口名稱', 'Please enter an account name'), { isError: true });
          return;
        }

        const type = String(fd.get('type') || 'bank') as LedgerState['accounts'][number]['type'];
        const primaryCcy = String(fd.get('currency') || 'HKD').trim().toUpperCase();
        const primaryBal = financeMoney(parseFormAmount(fd.get('balance'), 0, { allowNegative: true }));
        const multiBalances =
          type === 'broker' || type === 'bank'
            ? collectExtraCurrencyBalances(extraCcyList, primaryCcy, primaryBal)
            : { [primaryCcy]: primaryBal };
        const hasMultiCcy = Object.keys(multiBalances).length > 1;

        const aprVal = parseFormAmount(fd.get('depositApr'), 0);
        const matDate = String(fd.get('maturityDate') || '').trim();
        const trustee = String(fd.get('mpfTrustee') || '').trim();
        const nowIso = new Date().toISOString();
        const acc = {
          id: createUniqueId('acc'),
          name: resolvedName,
          note: note || undefined,
          type,
          currency: primaryCcy,
          balance: primaryBal,
          ...(hasMultiCcy ? { currencyBalances: multiBalances } : {}),
          icon: type,
          brokerId: type === 'broker' ? String(fd.get('brokerId') || 'futu') : undefined,
          interestRateApr: type === 'deposit' && aprVal > 0 ? aprVal : undefined,
          maturityDate: type === 'deposit' && matDate ? matDate : undefined,
          mpfTrustee: type === 'mpf' && trustee ? trustee : undefined,
          createdDate: getLocalDateStr(),
          updatedAt: nowIso,
        };
        const state = ctx.getState();
        state.accounts.push(acc);
        registerBaseAccount(state, acc);

        let addedHoldings = 0;
        if (type === 'broker') {
          const initRows = collectInitialStockRows(stocksList);
          if (initRows.length > 0) {
            addedHoldings = addInitialHoldingsToBrokerAccount(state, acc.id, initRows).added;
          }
        }

        await ctx.persist();
        ctx.render();
        ctx.showToast(
          addedHoldings > 0
            ? tr(
                lang,
                `已新增證券戶口「${acc.name}」並登錄 ${addedHoldings} 隻期初持股`,
                `Added broker "${acc.name}" with ${addedHoldings} opening holding(s)`
              )
            : hasMultiCcy
            ? tr(
                lang,
                `已新增多幣種戶口「${acc.name}」（${Object.keys(multiBalances).join(' / ')}）`,
                `Added multi-currency account "${acc.name}" (${Object.keys(multiBalances).join(' / ')})`
              )
            : tr(lang, `已新增戶口「${acc.name}」`, `Added account "${acc.name}"`)
        );
        if (onCreated) onCreated(acc.id);
        else ctx.closeSheet();
      });
    }
  );
}

export function openEditAccountSheet(ctx: AppContext, accountId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const acc = s.accounts.find((a) => a.id === accountId);
  if (!acc) return;
  const isBroker = acc.type === 'broker';
  const isBank = acc.type === 'bank';
  const supportsMultiCcy = isBroker || isBank;
  const isDeposit = acc.type === 'deposit';
  const isMpf = acc.type === 'mpf';
  const canSwitchLiquidType = acc.type === 'bank' || acc.type === 'wallet' || acc.type === 'cash';
  const primaryCcy = accountCurrency(acc);
  const openingMap = getAccountOpeningBalances(s, acc.id);
  const currentMap = getAccountCurrencyBalances(acc);
  const openingPrimary = openingMap[primaryCcy] ?? 0;
  const rec = computeReconcileSummary(s, `acc:${acc.id}`);
  const todayISO = getLocalDateStr();
  const isMaturedDeposit = isDeposit && acc.balance > 0 && Boolean(acc.maturityDate && acc.maturityDate <= todayISO);

  const brokerOptsHtml = s.brokers
    .map(
      (b) =>
        `<option value="${escapeHtml(b.id)}" ${acc.brokerId === b.id ? 'selected' : ''}>${escapeHtml(displayPresetOptionLabel(b.name, lang))}</option>`
    )
    .join('');
  const groupOptsHtml = (s.accountGroups || [])
    .map(
      (g) =>
        `<option value="${escapeHtml(g.id)}" ${acc.groupId === g.id ? 'selected' : ''}>${escapeHtml(displayAccountGroupName(g.name, lang))}</option>`
    )
    .join('');

  ctx.openSheet(
    tr(lang, `管理戶口 · ${acc.name}`, `Manage Account · ${acc.name}`),
    `
      <div class="sheet-quick-actions">
        <div class="sheet-quick-primary">
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-acc-ledger>${tr(lang, '流水', 'Ledger')}</button>
          ${supportsMultiCcy ? `<button type="button" class="btn btn-sm btn-secondary" data-sheet-acc-fx>${tr(lang, '換匯', 'FX')}</button>` : ''}
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-acc-reconcile>${tr(lang, '對帳', 'Reconcile')}${rec.unreconciledCount > 0 ? ` (${rec.unreconciledCount})` : ''}</button>
          ${
            isDeposit && acc.balance > 0
              ? `<button type="button" class="btn btn-sm ${isMaturedDeposit ? 'btn-primary' : 'btn-secondary'}" data-sheet-acc-settle>${tr(lang, '到期結算', 'Settle Deposit')}</button>`
              : ''
          }
        </div>
      </div>

      <form id="sheet-edit-acc" class="stack-sm">
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '戶口名稱', 'Account Name')}</span><input class="input" name="name" value="${escapeHtml(acc.name)}" required /></label>
          <label class="field"><span class="field-label">${tr(lang, '主幣種', 'Primary Currency')}</span><input class="input" value="${escapeHtml(primaryCcy)}" readonly /></label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '戶口備註（選填，以細字顯示於戶口下方）', 'Account Note (Optional, shown below account name)')}</span>
          <input class="input" name="note" value="${escapeHtml(acc.note || '')}" placeholder="${tr(lang, '例如：出糧戶口、儲蓄、港美股綜合倉', 'e.g. Payroll, Savings, HK/US Equities')}" />
        </label>

        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <label class="field">
            <span class="field-label">${tr(lang, `期初現金結餘（主幣種 ${escapeHtml(primaryCcy)}）`, `Opening Balance (${escapeHtml(primaryCcy)})`)}</span>
            <input class="input tabular-nums" name="openingBalance" type="text" inputmode="none" data-open-calc data-allow-negative="${acc.type === 'loan' ? '0' : '1'}" value="${openingPrimary !== 0 ? String(openingPrimary) : ''}" placeholder="0.00" />
          </label>
          <div class="muted tabular-nums" style="font-size:11.5px">
            ${tr(lang, `現時結餘：${escapeHtml(primaryCcy)} ${acc.balance.toFixed(2)} · 修改期初結餘後，系統會自動依全部歷史流水重算現時餘額。`, `Current balance: ${escapeHtml(primaryCcy)} ${acc.balance.toFixed(2)} · Editing opening balance automatically recalculates current balance from transaction history.`)}
          </div>
          ${
            supportsMultiCcy || canSwitchLiquidType
              ? `<div data-edit-multi-ccy-wrap style="padding-top:8px;border-top:1px solid var(--border-subtle)" class="stack-sm ${supportsMultiCcy ? '' : 'hidden'}">
                  <div class="row-between" style="flex-wrap:wrap;gap:6px">
                    <div>
                      <strong style="font-size:12.5px">${tr(lang, '多幣種現金子倉（期初結餘）', 'Multi-Currency Pockets (Opening Balance)')}</strong>
                      <div class="muted" style="font-size:11px">${tr(lang, '同一銀行或證券戶口可同時持有 USD／CNY／JPY／GBP 等外幣，無需另開戶口', 'Hold USD, CNY, JPY, GBP, etc. in the same account without creating separate accounts')}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-secondary" data-edit-add-ccy>${tr(lang, '+ 新增幣種', '+ Add Currency')}</button>
                  </div>
                  <div data-edit-extra-ccy-list class="stack-sm"></div>
                </div>`
              : ''
          }
        </div>

        ${
          canSwitchLiquidType
            ? `<label class="field">
                <span class="field-label">${tr(lang, '戶口類型', 'Account Type')}</span>
                <select class="select" name="type">
                  <option value="bank" ${acc.type === 'bank' ? 'selected' : ''}>${tr(lang, '銀行戶口', 'Bank Account')}</option>
                  <option value="wallet" ${acc.type === 'wallet' ? 'selected' : ''}>${tr(lang, '電子錢包／八達通', 'E-Wallet / Octopus')}</option>
                  <option value="cash" ${acc.type === 'cash' ? 'selected' : ''}>${tr(lang, '現金', 'Cash')}</option>
                </select>
              </label>`
            : ''
        }
        ${
          groupOptsHtml
            ? `<label class="field"><span class="field-label">${tr(lang, '戶口自訂群組', 'Custom Account Group')}</span><select class="select" name="groupId"><option value="">${tr(lang, '（依戶口類型預設）', '(Default by account type)')}</option>${groupOptsHtml}</select></label>`
            : ''
        }
        ${
          isDeposit
            ? `<div class="form-grid-2">
                <label class="field"><span class="field-label">${tr(lang, '定期年利率 APR (%)', 'Fixed Deposit APR (%)')}</span><input class="input tabular-nums" name="depositApr" type="text" inputmode="none" data-open-calc value="${acc.interestRateApr ?? ''}" placeholder="${tr(lang, '例如：3.80', 'e.g. 3.80')}" /></label>
                <label class="field"><span class="field-label">${tr(lang, '到期日', 'Maturity Date')}</span><input class="input" name="maturityDate" type="date" value="${escapeHtml(acc.maturityDate || '')}" /></label>
              </div>`
            : ''
        }
        ${
          isMpf
            ? `<label class="field"><span class="field-label">${tr(lang, 'MPF 受託人／計劃', 'MPF Trustee / Scheme')}</span><input class="input" name="mpfTrustee" value="${escapeHtml(acc.mpfTrustee || '')}" placeholder="${tr(lang, '例如：滙豐智選 / 宏利', 'e.g. HSBC SuperTrust / Manulife')}" /></label>`
            : ''
        }
        ${
          isBroker
            ? `<label class="field">
                <span class="field-label">${tr(lang, '對應券商費率範本', 'Broker Fee Schedule')}</span>
                <select class="select" name="brokerId">${brokerOptsHtml}</select>
              </label>
              <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
                <div class="row-between">
                  <div>
                    <strong style="font-size:13px">${tr(lang, '補錄現有股票持倉（選填）', 'Add Existing Holdings (Optional)')}</strong>
                    <div class="muted">${tr(lang, '加入該券商已有持股，不扣現金結餘', 'Adds existing shares to this broker without deducting cash')}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-add-edit-init-stock>${tr(lang, '+ 加入股票', '+ Add Stock')}</button>
                </div>
                <div data-edit-init-stocks-list class="stack-sm"></div>
              </div>`
            : ''
        }
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存變更', 'Save Changes')}</button>
        <button type="button" class="btn btn-danger-soft btn-block" data-del-acc>${tr(lang, '刪除此戶口', 'Delete Account')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector('[data-sheet-acc-ledger]')?.addEventListener('click', () => {
        ctx.navigateToAccountLedger(`acc:${acc.id}`);
      });
      panel.querySelector('[data-sheet-acc-fx]')?.addEventListener('click', () => {
        ctx.openQuickTx({ mode: 'transfer', accountId: acc.id, inAccountFx: true });
      });
      panel.querySelector('[data-sheet-acc-reconcile]')?.addEventListener('click', () => {
        openReconcileSheet(ctx, `acc:${acc.id}`);
      });
      panel.querySelector('[data-sheet-acc-settle]')?.addEventListener('click', () => {
        openSettleDepositSheet(ctx, acc.id);
      });

      const stocksList = panel.querySelector<HTMLElement>('[data-edit-init-stocks-list]');
      panel.querySelector('[data-add-edit-init-stock]')?.addEventListener('click', () => {
        stocksList?.appendChild(createInitialStockRowElement(ctx.getState()));
      });

      const editMultiWrap = panel.querySelector<HTMLElement>('[data-edit-multi-ccy-wrap]');
      const editExtraList = panel.querySelector<HTMLElement>('[data-edit-extra-ccy-list]');
      const editTypeSel = panel.querySelector<HTMLSelectElement>('select[name="type"]');
      const addEditExtraCcy = (code?: string) => {
        if (!editExtraList) return;
        const used = new Set<string>([primaryCcy]);
        editExtraList.querySelectorAll<HTMLSelectElement>('[data-extra-ccy]').forEach((el) => used.add(el.value));
        if (code && used.has(code)) {
          ctx.showToast(tr(lang, `${code} 已在現金子倉清單中`, `${code} is already in the currency pocket list`));
          return;
        }
        const nextPick = code || ['USD', 'CNY', 'JPY', 'GBP', 'EUR', 'AUD', 'HKD'].find((c) => !used.has(c)) || 'USD';
        editExtraList.appendChild(createExtraCurrencyRowElement(ctx.getState(), primaryCcy, nextPick));
      };
      if (editExtraList) {
        for (const [code, openAmt] of Object.entries(openingMap)) {
          if (code === primaryCcy) continue;
          editExtraList.appendChild(
            createExtraCurrencyRowElement(ctx.getState(), primaryCcy, code, openAmt, currentMap[code] ?? 0)
          );
        }
        panel.querySelector('[data-edit-add-ccy]')?.addEventListener('click', () => addEditExtraCcy());
      }
      editTypeSel?.addEventListener('change', () => {
        const show = editTypeSel.value === 'bank';
        editMultiWrap?.classList.toggle('hidden', !show);
      });

      panel.querySelector<HTMLFormElement>('#sheet-edit-acc')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        acc.name = String(fd.get('name') || acc.name).trim();
        const noteVal = String(fd.get('note') || '').trim();
        acc.note = noteVal || undefined;
        if (canSwitchLiquidType) {
          const nextType = String(fd.get('type') || acc.type);
          if (nextType === 'bank' || nextType === 'wallet' || nextType === 'cash') {
            acc.type = nextType;
            acc.icon = nextType;
          }
        }
        const gid = String(fd.get('groupId') || '').trim();
        if (gid) acc.groupId = gid;
        else delete acc.groupId;
        let addedHoldings = 0;
        if (isDeposit) {
          const apr = parseFormAmount(fd.get('depositApr'), 0);
          acc.interestRateApr = apr > 0 ? apr : undefined;
          acc.maturityDate = String(fd.get('maturityDate') || '').trim() || undefined;
        }
        if (isMpf) {
          acc.mpfTrustee = String(fd.get('mpfTrustee') || '').trim() || undefined;
        }
        if (isBroker) {
          acc.brokerId = String(fd.get('brokerId') || acc.brokerId || 'futu');
          if (stocksList) {
            const initRows = collectInitialStockRows(stocksList);
            if (initRows.length > 0) {
              addedHoldings = addInitialHoldingsToBrokerAccount(ctx.getState(), acc.id, initRows).added;
            }
          }
        }

        const nextOpeningPrimary = financeMoney(
          parseFormAmount(fd.get('openingBalance'), 0, { allowNegative: acc.type !== 'loan' })
        );
        const allowMultiNow = acc.type === 'broker' || acc.type === 'bank';
        const nextOpeningMap = allowMultiNow
          ? collectExtraCurrencyBalances(editExtraList, primaryCcy, nextOpeningPrimary)
          : { [primaryCcy]: nextOpeningPrimary };
        const updRes = updateAccountOpeningBalances(ctx.getState(), acc.id, nextOpeningMap);
        if (!updRes.ok) {
          ctx.showToast(updRes.error || tr(lang, '更新期初現金失敗', 'Failed to update opening balance'), { isError: true });
          return;
        }

        acc.updatedAt = new Date().toISOString();
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          addedHoldings > 0
            ? tr(
                lang,
                `已更新「${acc.name}」期初現金並補錄 ${addedHoldings} 隻期初持股`,
                `Updated "${acc.name}" opening cash and added ${addedHoldings} holding(s)`
              )
            : tr(lang, `已更新「${acc.name}」並重算結餘`, `Updated "${acc.name}" and recalculated balances`)
        );
      });
      panel.querySelector('[data-del-acc]')?.addEventListener('click', () => {
        ctx.openConfirmSheet({
          title: tr(lang, `確定刪除戶口「${acc.name}」？`, `Delete account "${acc.name}"?`),
          message: tr(
            lang,
            '若戶口仍有交易或股票持倉引用，系統將自動保護並阻止刪除。',
            'Accounts with linked transactions or stock holdings are protected from deletion.'
          ),
          confirmLabel: tr(lang, '確認刪除', 'Confirm Delete'),
          danger: true,
          onConfirm: async () => {
            const res = deleteAccountSafely(ctx.getState(), acc.id);
            if (!res.ok) {
              ctx.showToast(res.error || tr(lang, '未能刪除戶口', 'Unable to delete account'), { isError: true });
              return;
            }
            await ctx.persist();
            ctx.render();
            ctx.showToast(tr(lang, `已刪除戶口「${acc.name}」`, `Deleted account "${acc.name}"`));
          },
        });
      });
    }
  );
}

export function openAddCardSheet(ctx: AppContext, onCreated?: (cardId: string) => void): void {
  const lang = resolveLanguage(ctx.getState().generalSettings?.language);
  const byBank = new Map<string, Array<{ idx: number; card: (typeof HK_CARD_CATALOG)[number] }>>();
  HK_CARD_CATALOG.forEach((card, idx) => {
    const arr = byBank.get(card.bank) || [];
    arr.push({ idx, card });
    byBank.set(card.bank, arr);
  });
  const cardSelectHtml = [...byBank.entries()]
    .map(
      ([bank, list]) =>
        `<optgroup label="${escapeHtml(displayBankName(bank, lang))}">${list
          .map(
            ({ idx, card }) =>
              `<option value="${idx}">${escapeHtml(formatCardName(card.name, lang))} (${escapeHtml(displayRewardUnit(card.rewardUnit, lang))})</option>`
          )
          .join('')}</optgroup>`
    )
    .join('');

  ctx.openSheet(
    tr(lang, '新增信用卡', 'Add Credit Card'),
    `
      <form id="sheet-add-card" class="stack-sm">
        <div class="seg-tabs" style="width:100%">
          <button type="button" class="seg-tab active" data-card-source="catalog" style="flex:1">${tr(lang, '香港熱門卡範本（10 間銀行）', 'HK Popular Cards (10 Banks)')}</button>
          <button type="button" class="seg-tab" data-card-source="custom" style="flex:1">${tr(lang, '自訂銀行與卡名', 'Custom Bank & Card')}</button>
        </div>
        <input type="hidden" name="cardSource" value="catalog" />

        <div data-card-pane="catalog">
          <label class="field">
            <span class="field-label">${tr(lang, '按銀行選擇香港熱門信用卡', 'Choose HK Credit Card by Bank')}</span>
            <select class="select" name="tplIdx">
              ${cardSelectHtml}
            </select>
          </label>
        </div>

        <div data-card-pane="custom" class="stack-sm hidden">
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '發卡銀行／機構', 'Issuing Bank / Institution')}</span><input class="input" name="customBank" placeholder="${tr(lang, '例如：Mox / Sim / AE / DBS', 'e.g. Mox / Sim / AE / DBS')}" /></label>
            <label class="field"><span class="field-label">${tr(lang, '信用卡名稱', 'Card Name')}</span><input class="input" name="customName" placeholder="${tr(lang, '例如：Credit / Platinum', 'e.g. Credit / Platinum')}" /></label>
          </div>
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '獎賞單位', 'Reward Unit')}</span>
              <select class="select" name="customRewardUnit">
                <option value="現金回贈">${tr(lang, '現金回贈 (%)', 'Cash Rebate (%)')}</option>
                <option value="飛行里數">${tr(lang, '飛行里數 ($/里)', 'Air Miles ($/mi)')}</option>
                <option value="積分獎賞">${tr(lang, '積分獎賞 (%)', 'Reward Points (%)')}</option>
              </select>
            </label>
            <label class="field"><span class="field-label">${tr(lang, '基本回贈 (%) 或 港幣/里', 'Base Rebate (%) or HK$/Mile')}</span><input class="input tabular-nums" name="customRateVal" type="number" step="0.01" min="0" value="1.0" /></label>
          </div>
          <label class="field"><span class="field-label">${tr(lang, '外幣簽帳手續費 (%)', 'Foreign Currency Fee (%)')}</span><input class="input tabular-nums" name="customFxFeePct" type="number" step="0.01" min="0" value="1.95" /></label>
        </div>

        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '卡尾 4 位', 'Last 4 Digits')}</span><input class="input" name="last4" maxlength="4" value="" placeholder="0000" /></label>
          <label class="field"><span class="field-label">${tr(lang, '信用額 (HKD)', 'Credit Limit (HKD)')}</span><input class="input tabular-nums" name="limit" type="text" inputmode="none" data-open-calc placeholder="50000" value="50000" /></label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '截數日（1–31 號）', 'Statement Day (1–31)')}</span><input class="input" name="stmtDay" type="number" min="1" max="31" value="18" /></label>
          <label class="field"><span class="field-label">${tr(lang, '還款日（1–31 號）', 'Payment Due Day (1–31)')}</span><input class="input" name="dueDay" type="number" min="1" max="31" value="12" /></label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '已出月結單結欠（HKD · 選填）', 'Billed Statement Balance (HKD · Optional)')}</span><input class="input tabular-nums" name="initBilled" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" /></label>
          <label class="field"><span class="field-label">${tr(lang, '未出帳單結欠（HKD · 選填）', 'Unbilled Spend (HKD · Optional)')}</span><input class="input tabular-nums" name="initUnbilled" type="text" inputmode="none" data-open-calc placeholder="0.00" value="" /></label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '卡面配色（留空跟隨範本預設）', 'Card Color Theme (Blank = template default)')}</span>
          <select class="select" name="theme">
            <option value="">${tr(lang, '跟隨範本預設', 'Use template default')}</option>
            <option value="card-red">${tr(lang, '赤紅經典', 'Classic Red')}</option>
            <option value="card-emerald">${tr(lang, '翠綠活力', 'Emerald Green')}</option>
            <option value="card-teal">${tr(lang, '湛藍商務', 'Business Teal')}</option>
            <option value="card-indigo">${tr(lang, '靛藍旗艦', 'Flagship Indigo')}</option>
            <option value="card-midnight">${tr(lang, '曜石黑金', 'Midnight Obsidian')}</option>
            <option value="card-slate">${tr(lang, '鈦灰商務', 'Titanium Slate')}</option>
            <option value="card-amber">${tr(lang, '琥珀尊尚', 'Prestige Amber')}</option>
          </select>
        </label>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '新增信用卡', 'Add Credit Card')}</button>
      </form>
    `,
    (panel) => {
      const form = panel.querySelector<HTMLFormElement>('#sheet-add-card')!;
      const sourceInput = form.querySelector<HTMLInputElement>('input[name="cardSource"]')!;
      const customBankEl = form.querySelector<HTMLInputElement>('input[name="customBank"]')!;
      const customNameEl = form.querySelector<HTMLInputElement>('input[name="customName"]')!;
      const unitSel = form.querySelector<HTMLSelectElement>('select[name="customRewardUnit"]')!;
      const rateEl = form.querySelector<HTMLInputElement>('input[name="customRateVal"]')!;

      const setSource = (src: 'catalog' | 'custom') => {
        sourceInput.value = src;
        panel.querySelectorAll<HTMLElement>('[data-card-source]').forEach((b) => b.classList.toggle('active', b.dataset.cardSource === src));
        panel.querySelector('[data-card-pane="catalog"]')?.classList.toggle('hidden', src !== 'catalog');
        panel.querySelector('[data-card-pane="custom"]')?.classList.toggle('hidden', src !== 'custom');
        customBankEl.required = src === 'custom';
        customNameEl.required = src === 'custom';
      };

      panel.querySelectorAll<HTMLElement>('[data-card-source]').forEach((b) => {
        b.addEventListener('click', () => setSource(b.dataset.cardSource === 'custom' ? 'custom' : 'catalog'));
      });
      unitSel.addEventListener('change', () => {
        rateEl.value = unitSel.value === '飛行里數' ? '6' : '1.0';
      });

      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(form);
        const isCustom = String(fd.get('cardSource')) === 'custom';
        const tpl = HK_CARD_CATALOG[Number(fd.get('tplIdx') || 0)] || HK_CARD_CATALOG[0];
        const customUnit = String(fd.get('customRewardUnit') || '現金回贈') as RewardUnit;
        const customRateVal = Math.max(0, parseFormAmount(fd.get('customRateVal'), 0));
        const initBilled = Math.max(0, financeMoney(parseFormAmount(fd.get('initBilled'), 0)));
        const initUnbilled = Math.max(0, financeMoney(parseFormAmount(fd.get('initUnbilled'), 0)));
        const pickedTheme = String(fd.get('theme') || '').trim();
        const nowIso = new Date().toISOString();

        const card = isCustom
          ? {
              id: createUniqueId('cc'),
              bank: String(fd.get('customBank') || tr(lang, '自訂銀行', 'Custom Bank')).trim(),
              name: String(fd.get('customName') || tr(lang, '自訂信用卡', 'Custom Credit Card')).trim(),
              last4: String(fd.get('last4') || '0000').slice(0, 4),
              limit: financeMoney(parseFormAmount(fd.get('limit'), 50000)),
              statementDay: Math.max(1, Math.min(31, Number(fd.get('stmtDay') || 18))),
              dueDay: Math.max(1, Math.min(31, Number(fd.get('dueDay') || 12))),
              billedAmount: initBilled,
              unbilledAmount: initUnbilled,
              prepaidBalance: 0,
              rebateBalance: 0,
              milesBalance: 0,
              rewardUnit: customUnit,
              baseRate: customUnit === '飛行里數' ? 0 : customRateVal / 100,
              hkdPerMile: customUnit === '飛行里數' ? Math.max(0.1, customRateVal || 6) : 0,
              fxFeeRate: Math.max(0, parseFormAmount(fd.get('customFxFeePct'), 0)) / 100,
              theme: pickedTheme || 'card-teal',
              rules: [],
              updatedAt: nowIso,
            }
          : {
              id: createUniqueId('cc'),
              bank: tpl.bank,
              name: tpl.name,
              last4: String(fd.get('last4') || '0000').slice(0, 4),
              limit: financeMoney(parseFormAmount(fd.get('limit'), 50000)),
              statementDay: Math.max(1, Math.min(31, Number(fd.get('stmtDay') || 18))),
              dueDay: Math.max(1, Math.min(31, Number(fd.get('dueDay') || 12))),
              billedAmount: initBilled,
              unbilledAmount: initUnbilled,
              prepaidBalance: 0,
              rebateBalance: 0,
              milesBalance: 0,
              rewardUnit: tpl.rewardUnit,
              baseRate: tpl.baseRate,
              hkdPerMile: tpl.hkdPerMile,
              fxFeeRate: tpl.fxFeeRate,
              theme: pickedTheme || tpl.theme,
              rules: tpl.defaultRules.map((r) => ({ ...r, id: createUniqueId('rule') })),
              updatedAt: nowIso,
            };

        const s = ctx.getState();
        s.creditCards.push(card);
        registerBaseCard(s, card);
        await ctx.persist();
        ctx.render();
        ctx.showToast(
          tr(lang, `已新增信用卡「${card.name}」`, `Added credit card "${formatCardName(card.name, lang)}"`)
        );
        if (onCreated) onCreated(card.id);
        else ctx.closeSheet();
      });
    }
  );
}

export function openEditCardSheet(ctx: AppContext, cardId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const c = s.creditCards.find((x) => x.id === cardId);
  if (!c) return;
  const isMiles = c.rewardUnit === '飛行里數';
  const rec = computeReconcileSummary(s, `card:${c.id}`);
  const cardDisplay = formatCardName(c.name, lang);
  const cardThemes: Array<[string, string]> = [
    ['card-red', tr(lang, '赤紅經典', 'Classic Red')],
    ['card-emerald', tr(lang, '翠綠活力', 'Emerald Green')],
    ['card-teal', tr(lang, '湛藍商務', 'Business Teal')],
    ['card-indigo', tr(lang, '靛藍旗艦', 'Flagship Indigo')],
    ['card-midnight', tr(lang, '曜石黑金', 'Midnight Obsidian')],
    ['card-slate', tr(lang, '鈦灰商務', 'Titanium Slate')],
    ['card-amber', tr(lang, '琥珀尊尚', 'Prestige Amber')],
  ];

  ctx.openSheet(
    tr(lang, `管理信用卡 · ${c.name}`, `Manage Card · ${cardDisplay}`),
    `
      <div class="sheet-quick-actions">
        <div class="sheet-quick-primary">
          <button type="button" class="btn btn-sm btn-primary" data-sheet-card-repay>${tr(lang, '還款', 'Repay')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-card-ledger>${tr(lang, '流水', 'Ledger')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-open-rules>${tr(lang, '規則', 'Rules')} (${c.rules.length})</button>
        </div>
        <div class="sheet-quick-secondary">
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-card-cashout>${tr(lang, '套現', 'Cashout')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-card-reconcile>${tr(lang, '對帳', 'Reconcile')}${rec.unreconciledCount > 0 ? ` (${rec.unreconciledCount})` : ''}</button>
          ${!isMiles && c.rebateBalance > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-open-redeem>${tr(lang, '兌換回贈', 'Redeem')} ($${c.rebateBalance.toFixed(0)})</button>` : ''}
          ${c.unbilledAmount > 0 ? `<button type="button" class="btn btn-sm btn-secondary" data-manual-rollover>${tr(lang, '結轉結單', 'Roll Over')}</button>` : ''}
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-card-reminder>${svgIcon('calendar', 'xs')}<span>${tr(lang, '提醒', 'Remind')}</span></button>
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-card-lock>${c.lockedStatementDate ? tr(lang, `解鎖 (${c.lockedStatementDate})`, `Unlock (${c.lockedStatementDate})`) : tr(lang, '鎖定結單', 'Lock Statement')}</button>
        </div>
      </div>

      <form id="sheet-edit-card" class="stack-sm">
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '卡名', 'Card Name')}</span><input class="input" name="name" value="${escapeHtml(c.name)}" required /></label>
          <label class="field"><span class="field-label">${tr(lang, '卡尾 4 位', 'Last 4 Digits')}</span><input class="input" name="last4" maxlength="4" value="${escapeHtml(c.last4)}" /></label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '信用額 (HKD)', 'Credit Limit (HKD)')}</span><input class="input tabular-nums" name="limit" type="text" inputmode="none" data-open-calc value="${c.limit > 0 ? c.limit : ''}" placeholder="50000" /></label>
          <label class="field"><span class="field-label">${tr(lang, '外幣簽帳手續費 (%)', 'Foreign Currency Fee (%)')}</span><input class="input tabular-nums" name="fxFeePct" type="number" step="0.01" min="0" value="${((c.fxFeeRate || 0) * 100).toFixed(2)}" /></label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '截數日（1–31 號）', 'Statement Day (1–31)')}</span><input class="input" name="stmtDay" type="number" min="1" max="31" value="${c.statementDay}" /></label>
          <label class="field"><span class="field-label">${tr(lang, '還款日（1–31 號）', 'Payment Due Day (1–31)')}</span><input class="input" name="dueDay" type="number" min="1" max="31" value="${c.dueDay}" /></label>
        </div>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '回贈類型', 'Reward Type')}</span>
            <select class="select" name="rewardUnit">
              <option value="現金回贈" ${!isMiles ? 'selected' : ''}>${tr(lang, '現金回贈', 'Cash Rebate')}</option>
              <option value="飛行里數" ${isMiles ? 'selected' : ''}>${tr(lang, '飛行里數', 'Air Miles')}</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">${isMiles ? tr(lang, '基本里數 (HK$/里)', 'Base Rate (HK$/mi)') : tr(lang, '基本回贈 (%)', 'Base Rebate (%)')}</span>
            <input class="input tabular-nums" name="baseVal" type="number" step="0.01" value="${isMiles ? c.hkdPerMile : Number((c.baseRate * 100).toFixed(2))}" />
          </label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '卡面配色', 'Card Color Theme')}</span>
          <select class="select" name="theme">
            ${cardThemes.map(([val, label]) => `<option value="${val}" ${(c.theme || 'card-indigo') === val ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存信用卡設定', 'Save Card Settings')}</button>
        <button type="button" class="btn btn-danger-soft btn-block" data-del-card>${tr(lang, '刪除此信用卡', 'Delete Credit Card')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector('[data-sheet-card-repay]')?.addEventListener('click', () => {
        ctx.openQuickTx({ mode: 'repay', cardId: c.id });
      });
      panel.querySelector('[data-sheet-card-cashout]')?.addEventListener('click', () => {
        ctx.openQuickTx({ mode: 'cashout', cardId: c.id });
      });
      panel.querySelector('[data-sheet-card-ledger]')?.addEventListener('click', () => {
        ctx.navigateToAccountLedger(`card:${c.id}`);
      });
      panel.querySelector('[data-sheet-card-reconcile]')?.addEventListener('click', () => {
        openReconcileSheet(ctx, `card:${c.id}`);
      });
      panel.querySelector('[data-sheet-card-reminder]')?.addEventListener('click', () => {
        void ctx.triggerCardReminder(c.id);
      });
      panel.querySelector('[data-sheet-card-lock]')?.addEventListener('click', async () => {
        c.lockedStatementDate = c.lockedStatementDate ? undefined : getLocalDateStr();
        c.updatedAt = new Date().toISOString();
        await ctx.persist();
        ctx.render();
        ctx.showToast(
          c.lockedStatementDate
            ? tr(lang, `已鎖定「${c.name}」至 ${c.lockedStatementDate} 的對帳期`, `Locked "${cardDisplay}" statements through ${c.lockedStatementDate}`)
            : tr(lang, `已解鎖「${c.name}」結單鎖定`, `Unlocked statement period for "${cardDisplay}"`)
        );
        openEditCardSheet(ctx, c.id);
      });

      panel.querySelector<HTMLFormElement>('#sheet-edit-card')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        c.name = String(fd.get('name') || c.name).trim();
        c.last4 = String(fd.get('last4') || c.last4).slice(0, 4);
        c.limit = Math.max(0, financeMoney(parseFormAmount(fd.get('limit'), c.limit)));
        c.fxFeeRate = Math.max(0, parseFormAmount(fd.get('fxFeePct'), 0) / 100);
        c.statementDay = Math.min(31, Math.max(1, Number(fd.get('stmtDay') || c.statementDay)));
        c.dueDay = Math.min(31, Math.max(1, Number(fd.get('dueDay') || c.dueDay)));
        c.theme = String(fd.get('theme') || c.theme || 'card-indigo');
        const unit = String(fd.get('rewardUnit') || '現金回贈') as RewardUnit;
        c.rewardUnit = unit;
        const val = parseFormAmount(fd.get('baseVal'), 0);
        if (unit === '飛行里數') {
          c.hkdPerMile = val > 0 ? val : 5;
          c.baseRate = 0;
        } else {
          c.baseRate = Math.max(0, val / 100);
          c.hkdPerMile = 0;
        }
        c.updatedAt = new Date().toISOString();
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(tr(lang, `已更新信用卡「${c.name}」`, `Updated card "${formatCardName(c.name, lang)}"`));
      });

      panel.querySelector('[data-open-rules]')?.addEventListener('click', () => openCardRulesSheet(ctx, c.id));
      panel.querySelector('[data-open-redeem]')?.addEventListener('click', () => openRedeemRebateSheet(ctx, c.id));
      panel.querySelector('[data-manual-rollover]')?.addEventListener('click', () => {
        ctx.openConfirmSheet({
          title: tr(lang, `結轉「${c.name}」未出帳單？`, `Roll over unbilled spend for "${cardDisplay}"?`),
          message: tr(
            lang,
            `將把 $${c.unbilledAmount.toFixed(2)} 未出帳單結轉為已出月結單，並建立可追溯的月結單結轉紀錄。`,
            `Moves $${c.unbilledAmount.toFixed(2)} from unbilled spend into billed statement balance with a traceable rollover record.`
          ),
          confirmLabel: tr(lang, '確認結轉', 'Confirm Rollover'),
          onConfirm: async () => {
            const res = manualStatementRollover(ctx.getState(), c.id);
            if (!res.ok) {
              ctx.showToast(res.error || tr(lang, '結轉失敗', 'Rollover failed'), { isError: true });
              return;
            }
            await ctx.persist();
            ctx.render();
            ctx.showToast(
              tr(
                lang,
                `已結轉 $${Number(res.rolledHKD || 0).toFixed(2)} 至已出月結單`,
                `Rolled over $${Number(res.rolledHKD || 0).toFixed(2)} to billed statement`
              )
            );
          },
        });
      });
      panel.querySelector('[data-del-card]')?.addEventListener('click', () => {
        ctx.openConfirmSheet({
          title: tr(lang, `確定刪除信用卡「${c.name}」？`, `Delete credit card "${cardDisplay}"?`),
          message: tr(
            lang,
            '若仍有交易或免息分期關聯此卡，系統會阻止刪除以保護帳本完整性。',
            'Cards linked to existing transactions or installment plans are protected from deletion.'
          ),
          confirmLabel: tr(lang, '確認刪除', 'Confirm Delete'),
          danger: true,
          onConfirm: async () => {
            const res = deleteCardSafely(ctx.getState(), c.id);
            if (!res.ok) {
              ctx.showToast(res.error || tr(lang, '未能刪除信用卡', 'Unable to delete credit card'), { isError: true });
              return;
            }
            await ctx.persist();
            ctx.render();
            ctx.showToast(tr(lang, `已刪除信用卡「${c.name}」`, `Deleted credit card "${cardDisplay}"`));
          },
        });
      });
    }
  );
}

export function openCardRulesSheet(ctx: AppContext, cardId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const c = s.creditCards.find((x) => x.id === cardId);
  if (!c) return;
  const isMiles = c.rewardUnit === '飛行里數';
  const cardDisplay = formatCardName(c.name, lang);

  ctx.openSheet(
    tr(lang, `回贈／里數加碼規則 · ${c.name}`, `Bonus Reward Rules · ${cardDisplay}`),
    `
      <div class="stack-md">
        <div class="stack-sm">
          ${
            c.rules.length === 0
              ? `<div class="muted">${tr(lang, '目前未設定特別加碼規則（一律按基本回贈率計算）。', 'No bonus rules configured yet (base reward rate applies to all spend).')}</div>`
              : c.rules
                  .map(
                    (r) => `
                <div class="row-between card" style="padding:10px 12px">
                  <div>
                    <strong style="font-size:13px">${escapeHtml(r.name)}</strong>
                    <div class="muted">${r.category ? `${tr(lang, '分類：', 'Category: ')}${escapeHtml(displayCategory(r.category, lang))} · ` : ''}${r.merchantKeywords?.length ? `${tr(lang, '商戶：', 'Merchants: ')}${escapeHtml(r.merchantKeywords.join('/'))} · ` : ''}${isMiles ? `$${r.hkdPerMile}/${tr(lang, '里', 'mi')}` : `${((r.rate || 0) * 100).toFixed(1)}%`}${r.monthlyCap ? ` · ${tr(lang, '月上限', 'Monthly cap')} $${r.monthlyCap}` : ''}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-danger-soft" data-del-rule="${escapeHtml(r.id)}">${tr(lang, '刪除', 'Delete')}</button>
                </div>`
                  )
                  .join('')
          }
        </div>
        <form id="sheet-add-rule" class="stack-sm" style="padding-top:10px;border-top:1px solid var(--border-subtle)">
          <strong style="font-size:13px">${tr(lang, '+ 新增回贈規則', '+ Add Bonus Rule')}</strong>
          <input class="input" name="name" required placeholder="${tr(lang, '規則名稱（如：網上簽帳 4%）', 'Rule name (e.g. Online Spend 4%)')}" />
          <div class="form-grid-2">
            <input class="input" name="category" placeholder="${tr(lang, '分類（選填，如 飲食）', 'Category (Optional, e.g. Dining)')}" />
            <input class="input" name="keywords" placeholder="${tr(lang, '商戶關鍵字（逗號分隔）', 'Merchant keywords (comma-separated)')}" />
          </div>
          <div class="form-grid-2">
            <input class="input tabular-nums" name="val" type="number" step="0.01" required placeholder="${isMiles ? tr(lang, 'HK$/里（如 2）', 'HK$/mile (e.g. 2)') : tr(lang, '回贈率 %（如 4）', 'Rebate % (e.g. 4)')}" />
            <input class="input tabular-nums" name="cap" type="number" step="100" placeholder="${tr(lang, '每月簽帳上限 HKD（選填）', 'Monthly spend cap HKD (Optional)')}" />
          </div>
          <button type="submit" class="btn btn-primary btn-block">${tr(lang, '新增規則', 'Add Rule')}</button>
        </form>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-del-rule]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          c.rules = c.rules.filter((r) => r.id !== btn.dataset.delRule);
          c.updatedAt = new Date().toISOString();
          await ctx.persist();
          openCardRulesSheet(ctx, cardId);
        });
      });
      panel.querySelector<HTMLFormElement>('#sheet-add-rule')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const val = parseFormAmount(fd.get('val'), 0);
        const cap = parseFormAmount(fd.get('cap'), 0);
        c.rules.push({
          id: createUniqueId('rule'),
          name: String(fd.get('name') || '').trim(),
          category: String(fd.get('category') || '').trim() || undefined,
          merchantKeywords: String(fd.get('keywords') || '')
            .split(/[,，]/)
            .map((k) => k.trim())
            .filter(Boolean),
          rate: isMiles ? undefined : Math.max(0, val / 100),
          hkdPerMile: isMiles ? (val > 0 ? val : 5) : undefined,
          monthlyCap: cap > 0 ? financeMoney(cap) : undefined,
          isPromo: true,
        });
        c.updatedAt = new Date().toISOString();
        await ctx.persist();
        openCardRulesSheet(ctx, cardId);
        ctx.showToast(tr(lang, '已新增信用卡回贈規則', 'Added card reward rule'));
      });
    }
  );
}

export function openRedeemRebateSheet(ctx: AppContext, cardId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const c = s.creditCards.find((x) => x.id === cardId);
  if (!c) return;
  const cardDisplay = formatCardName(c.name, lang);
  const defaultRedeem = Math.min(c.rebateBalance, c.billedAmount + c.unbilledAmount);
  ctx.openSheet(
    tr(lang, `兌換現金回贈 · ${c.name}`, `Redeem Cash Rebate · ${cardDisplay}`),
    `
      <form id="sheet-redeem-form" class="stack-md">
        <div class="muted">${tr(lang, `可用回贈：<strong>$${c.rebateBalance.toFixed(2)}</strong> · 總卡數欠款：<strong>$${(c.billedAmount + c.unbilledAmount).toFixed(2)}</strong>`, `Available rebate: <strong>$${c.rebateBalance.toFixed(2)}</strong> · Total card debt: <strong>$${(c.billedAmount + c.unbilledAmount).toFixed(2)}</strong>`)}</div>
        <label class="field">
          <span class="field-label">${tr(lang, '兌換抵銷卡數金額 (HKD)', 'Rebate Amount to Offset Card Balance (HKD)')}</span>
          <input class="input tabular-nums" name="amt" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${defaultRedeem > 0 ? defaultRedeem.toFixed(2) : ''}" required />
        </label>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '確認兌換抵銷卡數', 'Redeem Against Card Balance')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-redeem-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const amt = financeMoney(parseFormAmount(new FormData(ev.target as HTMLFormElement).get('amt'), 0));
        const res = commitTransaction(ctx.getState(), {
          id: createUniqueId('txrdm'),
          date: getLocalDateStr(),
          type: 'rebate_redeem',
          title: tr(lang, `兌換 ${c.name} 回贈抵銷卡數`, `Redeem ${cardDisplay} Rebate`),
          category: '回贈兌換',
          amountHKD: amt,
          cardId: c.id,
          accountName: c.name,
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '兌換失敗', 'Redemption failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(lang, `已兌換 $${amt.toFixed(2)} 回贈抵銷卡數`, `Redeemed $${amt.toFixed(2)} rebate against card balance`)
        );
      });
    }
  );
}

export function openAddInstallmentSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  if (s.creditCards.length === 0) {
    ctx.showToast(tr(lang, '請先新增信用卡再建立免息分期', 'Please add a credit card before creating an installment plan'), {
      isError: true,
    });
    return;
  }
  ctx.openSheet(
    tr(lang, '新增信用卡免息分期', 'Add 0% Card Installment'),
    `
      <form id="sheet-add-inst" class="stack-sm">
        <label class="field"><span class="field-label">${tr(lang, '信用卡', 'Credit Card')}</span><select class="select" name="cardId">${s.creditCards.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(formatCardName(c.name, lang))}</option>`).join('')}</select></label>
        <label class="field"><span class="field-label">${tr(lang, '項目名稱', 'Plan Title')}</span><input class="input" name="title" required placeholder="${tr(lang, '例如：iPhone 17 Pro 12期免息', 'e.g. iPhone 17 Pro 12-Month 0% Plan')}" /></label>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '分期總額 (HKD)', 'Total Amount (HKD)')}</span><input class="input tabular-nums" name="total" type="text" inputmode="none" data-open-calc placeholder="0.00" required /></label>
          <label class="field"><span class="field-label">${tr(lang, '總期數（月）', 'Total Months')}</span><input class="input tabular-nums" name="months" type="number" min="2" max="60" value="12" required /></label>
        </div>
        <label class="field"><span class="field-label">${tr(lang, '首期扣款日期', 'First Billing Date')}</span><input class="input" name="startDate" type="date" value="${getLocalDateStr()}" required /></label>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '建立分期計劃', 'Create Installment Plan')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-add-inst')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const total = financeMoney(parseFormAmount(fd.get('total'), 0));
        const months = Math.max(2, parseInt(String(fd.get('months') || '12'), 10));
        const startDate = String(fd.get('startDate') || getLocalDateStr());
        s.installmentPlans.push({
          id: createUniqueId('inst'),
          cardId: String(fd.get('cardId') || ''),
          title: String(fd.get('title') || '').trim(),
          category: '服飾',
          totalAmountHKD: total,
          totalMonths: months,
          postedMonths: 0,
          monthlyAmountHKD: financeMoney(total / months),
          startDate,
          nextDate: startDate,
          enabled: true,
          updatedAt: new Date().toISOString(),
        });
        processDueSchedules(s);
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(lang, '已建立信用卡免息分期並同步扣減可用信用額', 'Installment plan created and credit limit reserved')
        );
      });
    }
  );
}

export function openEarlySettleInstallmentSheet(ctx: AppContext, planId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const plan = s.installmentPlans.find((p) => p.id === planId);
  if (!plan) return;
  const remMonths = Math.max(0, plan.totalMonths - plan.postedMonths);
  const remHKD = Math.max(0, financeMoney(plan.totalAmountHKD - plan.monthlyAmountHKD * plan.postedMonths));
  ctx.openSheet(
    tr(lang, `提早清還／取消分期 · ${plan.title}`, `Early Settle / Cancel Plan · ${plan.title}`),
    `
      <div class="stack-md">
        <p class="muted" style="margin:0">${tr(lang, `尚餘 <strong>${remMonths} 期</strong>（餘額約 <strong>$${remHKD.toFixed(2)}</strong>）。你可選擇一次過入帳清還，或僅取消後續自動扣期（釋放信用額）。`, `<strong>${remMonths}</strong> month(s) left (approx. <strong>$${remHKD.toFixed(2)}</strong> remaining). Choose a lump-sum payoff or cancel future installments to release credit limit.`)}</p>
        <button type="button" class="btn btn-primary btn-block" data-settle-lump>${tr(lang, `一次過入帳清還 $${remHKD.toFixed(2)} 並結束分期`, `Pay Off $${remHKD.toFixed(2)} in Full & Close Plan`)}</button>
        <button type="button" class="btn btn-danger-soft btn-block" data-settle-cancel>${tr(lang, '僅取消餘下分期（不產生新帳項）', 'Cancel Remaining Months Only (No New Charge)')}</button>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-settle-lump]')?.addEventListener('click', async () => {
        const res = settleInstallmentPlanEarly(ctx.getState(), plan.id, true);
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '操作失敗', 'Operation failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已一次過清還 $${Number(res.settledHKD || 0).toFixed(2)} 並結束分期`,
            `Settled $${Number(res.settledHKD || 0).toFixed(2)} in full and closed plan`
          )
        );
      });
      panel.querySelector('[data-settle-cancel]')?.addEventListener('click', async () => {
        settleInstallmentPlanEarly(ctx.getState(), plan.id, false);
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(lang, '已取消餘下分期並釋放預留信用額', 'Cancelled remaining installments and released credit limit')
        );
      });
    }
  );
}

export function openEditHoldingSheet(ctx: AppContext, ticker: string, accountId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const h = s.holdings.find((x) => x.ticker === ticker && x.accountId === accountId);
  if (!h) return;
  const isForeign = h.currency !== 'HKD';
  const defaultFx = Number(h.costBasisFxRate || getCurrencyRate(h.currency, s.fxRates, s.fxManualOverrides) || 1);

  ctx.openSheet(
    tr(lang, `管理證券持倉 · ${h.ticker}`, `Manage Holding · ${h.ticker}`),
    `
      <div class="sheet-quick-actions">
        <div class="sheet-quick-primary">
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-update-price>${tr(lang, '更新現價', 'Update Price')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-stock-split>${tr(lang, '拆股／合股', 'Stock Split')}</button>
          <button type="button" class="btn btn-sm btn-danger-soft" data-sheet-zero-holding>${tr(lang, '歸零', 'Zero Out')}</button>
        </div>
      </div>

      <form id="sheet-edit-holding-form" class="stack-sm">
        <label class="field">
          <span class="field-label">${tr(lang, '股票名稱', 'Stock Name')}</span>
          <input class="input" name="name" value="${escapeHtml(h.name || h.ticker)}" required />
        </label>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '持股數量', 'Shares Held')}</span>
            <input class="input tabular-nums" name="shares" type="text" inputmode="none" data-open-calc placeholder="100" value="${h.shares > 0 ? h.shares : ''}" required />
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, `每股平均成本（${escapeHtml(h.currency)}）`, `Avg Cost per Share (${escapeHtml(h.currency)})`)}</span>
            <input class="input tabular-nums" name="avgCost" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${(h.weightedAvgCost ?? h.avgCost) > 0 ? (h.weightedAvgCost ?? h.avgCost) : ''}" required />
          </label>
        </div>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, `現價（${escapeHtml(h.currency)}）`, `Current Price (${escapeHtml(h.currency)})`)}</span>
            <input class="input tabular-nums" name="currentPrice" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${h.currentPrice > 0 ? h.currentPrice : ''}" required />
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, `購入時匯率（HKD / ${escapeHtml(h.currency)}）`, `Cost Basis FX Rate (HKD / ${escapeHtml(h.currency)})`)}</span>
            <input class="input tabular-nums" name="fxRate" type="number" step="0.0001" min="0.0001" value="${defaultFx.toFixed(4)}" ${isForeign ? '' : 'readonly'} required />
          </label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '調整生效日期', 'Effective Date')}</span>
          <input class="input" name="date" type="date" value="${getLocalDateStr()}" required />
        </label>
        <p class="muted" style="margin:0">
          ${tr(lang, '儲存會建立一筆可追溯的「持倉調整」紀錄（不影響銀行現金，亦不會刪除過去股票交易）；日後如刪除該筆調整紀錄，即可回復先前重播結果。', 'Saving creates a traceable holding adjustment entry without affecting cash balances or deleting past trades. Deleting the adjustment later restores prior state.')}
        </p>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存持倉調整', 'Save Holding Adjustment')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector('[data-sheet-update-price]')?.addEventListener('click', () => {
        openUpdateHoldingPriceSheet(ctx, h.ticker, h.accountId);
      });
      panel.querySelector('[data-sheet-stock-split]')?.addEventListener('click', () => {
        openStockSplitSheet(ctx, h.ticker, h.accountId);
      });
      panel.querySelector('[data-sheet-zero-holding]')?.addEventListener('click', () => {
        ctx.openConfirmSheet({
          title: tr(lang, `確認將「${h.ticker}」持倉歸零？`, `Zero out "${h.ticker}" position?`),
          message: tr(
            lang,
            '此操作屬於帳面持倉調整，不會把任何金額加回銀行或證券戶口；原交易歷史會完整保留。',
            'This is a book-only holding adjustment. No cash is returned to any account, and trade history is preserved.'
          ),
          confirmLabel: tr(lang, '確認歸零', 'Confirm Zero Out'),
          danger: true,
          onConfirm: async () => {
            const cur = ctx.getState().holdings.find((x) => x.ticker === h.ticker && x.accountId === h.accountId);
            if (!cur) return;
            const res = commitTransaction(ctx.getState(), {
              id: createUniqueId('txadj'),
              date: getLocalDateStr(),
              type: 'holding_adjustment',
              stockAction: 'adjust',
              ticker: cur.ticker,
              accountId: cur.accountId,
              stockName: cur.name,
              targetShares: 0,
              targetAvgCost: 0,
              targetCurrentPrice: cur.currentPrice,
              targetCostBasisHKD: 0,
              targetFxRate: cur.costBasisFxRate,
              currency: cur.currency,
              amountHKD: 0,
              title: tr(lang, `持倉歸零：${cur.ticker}`, `Zero out holding: ${cur.ticker}`),
              category: '持倉調整',
            });
            if (res.ok) {
              await ctx.persist();
              ctx.render();
              ctx.showToast(tr(lang, `已將 ${cur.ticker} 調整為零股數`, `Adjusted ${cur.ticker} to 0 shares`));
            } else {
              ctx.showToast(res.error || tr(lang, '歸零失敗', 'Failed to zero out holding'), { isError: true });
            }
          },
        });
      });

      panel.querySelector<HTMLFormElement>('#sheet-edit-holding-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const name = String(fd.get('name') || h.name || h.ticker).trim();
        rememberStockName(ctx.getState(), h.ticker, name);
        const targetShares = Math.max(0, parseFormAmount(fd.get('shares'), 0, { precision: 6 }));
        const targetAvgCost = Math.max(0, parseFormAmount(fd.get('avgCost'), 0, { precision: 6 }));
        const targetCurrentPrice = Math.max(0.0001, parseFormAmount(fd.get('currentPrice'), h.currentPrice || targetAvgCost, { precision: 6 }));
        const targetFxRate = isForeign ? Math.max(0.0001, parseFormAmount(fd.get('fxRate'), defaultFx, { precision: 6 })) : 1;
        const targetCostBasisHKD = financeMoney(targetShares * targetAvgCost * targetFxRate);
        const res = commitTransaction(ctx.getState(), {
          id: createUniqueId('txadj'),
          date: String(fd.get('date') || getLocalDateStr()),
          type: 'holding_adjustment',
          stockAction: 'adjust',
          ticker: h.ticker,
          accountId: h.accountId,
          stockName: name,
          targetShares,
          targetAvgCost,
          targetCurrentPrice,
          targetCostBasisHKD,
          targetFxRate,
          currency: h.currency,
          costBasisSource: 'user_adjusted',
          amountHKD: 0,
          title: tr(
            lang,
            `編輯持倉：${h.ticker} (${targetShares} 股 @ ${h.currency} ${targetAvgCost})`,
            `Adjust holding: ${h.ticker} (${targetShares} sh @ ${h.currency} ${targetAvgCost})`
          ),
          category: '持倉調整',
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '持倉調整失敗', 'Holding adjustment failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已更新「${h.ticker}」持倉（${targetShares} 股 · 均價 ${h.currency} ${targetAvgCost}）`,
            `Updated "${h.ticker}" (${targetShares} shares · Avg ${h.currency} ${targetAvgCost})`
          )
        );
      });
    }
  );
}

export function openUpdateHoldingPriceSheet(ctx: AppContext, ticker: string, accountId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const h = s.holdings.find((x) => x.ticker === ticker && x.accountId === accountId);
  if (!h) return;
  const allowLiveQuotes = isFeatureEnabled(s, 'liveStockQuotes');
  let fetchedPrevClose: number | undefined;
  let fetchedQuoteUpdatedAt: string | undefined;

  ctx.openSheet(
    tr(lang, `更新現價 · ${h.name} (${h.ticker})`, `Update Price · ${h.name} (${h.ticker})`),
    `
      <form id="sheet-price-form" class="stack-md">
        <div class="field">
          <div class="row-between" style="gap:6px">
            <span class="field-label">${tr(lang, `最新市價（${escapeHtml(h.currency)}）`, `Latest Market Price (${escapeHtml(h.currency)})`)}</span>
            ${allowLiveQuotes ? `<button type="button" class="btn btn-sm btn-secondary" data-fetch-single-quote>${svgIcon('refresh', 'xs')}<span>${tr(lang, '自動抓取現價', 'Fetch Live Price')}</span></button>` : ''}
          </div>
          <input class="input input-lg tabular-nums" name="price" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${h.currentPrice > 0 ? h.currentPrice : ''}" required />
        </div>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '更新市價與浮盈', 'Update Price & P&L')}</button>
      </form>
    `,
    (panel) => {
      const priceInput = panel.querySelector<HTMLInputElement>('input[name="price"]')!;
      panel.querySelector<HTMLButtonElement>('[data-fetch-single-quote]')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        const quote = await fetchLiveStockQuote(h.ticker);
        btn.disabled = false;
        if (quote && quote.price > 0) {
          priceInput.value = String(quote.price);
          fetchedPrevClose = quote.prevClose;
          fetchedQuoteUpdatedAt = new Date().toISOString();
          ctx.showToast(
            tr(
              lang,
              `已抓取 ${h.ticker} 最新市價：${h.currency} ${quote.price}`,
              `Fetched ${h.ticker} price: ${h.currency} ${quote.price}`
            )
          );
        } else {
          ctx.showToast(
            tr(
              lang,
              `未能自動抓取 ${h.ticker} 報價，請手動輸入`,
              `Unable to fetch quote for ${h.ticker}; please enter manually`
            ),
            { isError: true }
          );
        }
      });

      panel.querySelector<HTMLFormElement>('#sheet-price-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const price = parseFormAmount(new FormData(ev.target as HTMLFormElement).get('price'), 0, { precision: 6 });
        const res = updateHoldingPrice(ctx.getState(), ticker, accountId, price, {
          prevClose: fetchedPrevClose,
          quoteUpdatedAt: fetchedQuoteUpdatedAt || new Date().toISOString(),
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '更新失敗', 'Update failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(lang, `已更新 ${ticker} 現價為 ${h.currency} ${price}`, `Updated ${ticker} price to ${h.currency} ${price}`)
        );
      });
    }
  );
}

export function openStockSplitSheet(ctx: AppContext, ticker: string, accountId: string): void {
  const lang = resolveLanguage(ctx.getState().generalSettings?.language);
  ctx.openSheet(
    tr(lang, `拆股／合股公司行動 · ${ticker}`, `Stock Split / Consolidation · ${ticker}`),
    `
      <form id="sheet-split-form" class="stack-md">
        <label class="field">
          <span class="field-label">${tr(lang, '拆股倍數（例：1 拆 10 填 10；10 合 1 填 0.1）', 'Split Ratio (e.g. 10 for 10-for-1 split; 0.1 for 1-for-10 reverse split)')}</span>
          <input class="input tabular-nums" name="ratio" type="text" inputmode="none" data-open-calc placeholder="10" value="10" required />
        </label>
        <label class="field">
          <span class="field-label">${tr(lang, '生效日期', 'Effective Date')}</span>
          <input class="input" name="date" type="date" value="${getLocalDateStr()}" required />
        </label>
        <p class="muted" style="margin:0">${tr(lang, '總持股成本與現金不變，系統會自動按比例重算股數、會計均價及攤薄回本價。', 'Total cost basis and cash remain unchanged; share count, average cost, and breakeven price recalculate proportionally.')}</p>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '套用拆股／合股', 'Apply Split / Consolidation')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-split-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const ratio = parseFormAmount(fd.get('ratio'), 0, { precision: 6 });
        const res = commitTransaction(ctx.getState(), {
          id: createUniqueId('txsplit'),
          date: String(fd.get('date') || getLocalDateStr()),
          type: 'stock_split',
          stockAction: 'split',
          ticker,
          accountId,
          splitRatio: ratio,
          amountHKD: 0,
          title: tr(
            lang,
            `公司行動：${ticker} (${ratio >= 1 ? `1拆${ratio}` : `合股×${ratio}`})`,
            `Corporate action: ${ticker} (${ratio >= 1 ? `${ratio}:1 split` : `consolidate ×${ratio}`})`
          ),
          category: '投資',
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '拆股失敗', 'Stock split failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(lang, `已為 ${ticker} 套用 ×${ratio} 拆股／合股調整`, `Applied ×${ratio} split adjustment to ${ticker}`)
        );
      });
    }
  );
}

export function openBatchHoldingPricesSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const active = s.holdings.filter((h) => h.shares > 0);
  if (active.length === 0) {
    ctx.showToast(tr(lang, '目前未有持股倉位', 'No active stock holdings'), { isError: true });
    return;
  }
  const allowLiveQuotes = isFeatureEnabled(s, 'liveStockQuotes');
  const fetchedPrevCloseMap = new Map<string, number>();

  ctx.openSheet(
    tr(lang, `批次更新全部持股現價（${active.length} 隻）`, `Batch Update Stock Prices (${active.length})`),
    `
      <form id="sheet-batch-prices-form" class="stack-md">
        <div class="row-between" style="flex-wrap:wrap;gap:8px">
          <p class="muted" style="margin:0;flex:1">${
            allowLiveQuotes
              ? tr(lang, '可一鍵自動抓取港／美／A 股最新市價，或逐隻微調後儲存。', 'Fetch live prices for HK/US/A-share holdings in one tap, or adjust manually before saving.')
              : tr(lang, '逐隻填入最新市價後按下方儲存（即時自動報價已於設定關閉）。', 'Enter latest market prices below and save (live auto-quotes are disabled in Settings).')
          }</p>
          ${allowLiveQuotes ? `<button type="button" class="btn btn-sm btn-secondary" data-batch-auto-fetch>${svgIcon('refresh', 'xs')}<span>${tr(lang, '自動抓取現價', 'Fetch Live Prices')}</span></button>` : ''}
        </div>
        <div class="stack-sm">
          ${active
            .map(
              (h, idx) => `
            <div class="row-between card" style="padding:10px 12px;gap:10px">
              <div style="min-width:0;flex:1">
                <strong style="font-size:13px">${escapeHtml(h.ticker)}</strong>
                <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(h.name)} · ${h.shares} ${tr(lang, '股', 'sh')} (${escapeHtml(h.currency)})</div>
              </div>
              <input class="input tabular-nums" style="width:120px" name="hp_${idx}" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${h.currentPrice > 0 ? h.currentPrice : ''}" required />
            </div>`
            )
            .join('')}
        </div>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '確認更新全部市價', 'Update All Prices')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLButtonElement>('[data-batch-auto-fetch]')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        ctx.showToast(tr(lang, '正在抓取全部持股最新市價…', 'Fetching live quotes for all holdings...'));
        const res = await fetchLiveStockQuotes(
          active.map((h) => h.ticker),
          globalThis.fetch,
          { bypassCache: true }
        );
        btn.disabled = false;
        let filled = 0;
        active.forEach((h, idx) => {
          const norm = normalizeTicker(h.ticker);
          const q = res.quotes.get(norm);
          const inp = panel.querySelector<HTMLInputElement>(`input[name="hp_${idx}"]`);
          if (q && q.price > 0 && inp) {
            inp.value = String(q.price);
            if (q.prevClose && q.prevClose > 0) fetchedPrevCloseMap.set(norm, q.prevClose);
            filled++;
          }
        });
        if (filled > 0) {
          ctx.showToast(
            res.unsupported.length > 0
              ? tr(
                  lang,
                  `已填入 ${filled} 隻最新市價（${res.unsupported.join('、')} 請手動輸入），按下方確認儲存`,
                  `Filled ${filled} live price(s) (enter ${res.unsupported.join(', ')} manually), then tap Update All Prices`
                )
              : tr(
                  lang,
                  `已自動填入 ${filled} 隻最新市價，請按下方「確認更新全部市價」儲存`,
                  `Filled ${filled} live price(s) — tap "Update All Prices" below to save`
                )
          );
        } else {
          ctx.showToast(res.networkError || tr(lang, '未能自動取得報價，請手動輸入', 'Unable to fetch quotes; please enter manually'), {
            isError: true,
          });
        }
      });

      panel.querySelector<HTMLFormElement>('#sheet-batch-prices-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        let updated = 0;
        const nowIso = new Date().toISOString();
        active.forEach((h, idx) => {
          const nextPrice = parseFormAmount(fd.get(`hp_${idx}`), 0, { precision: 6 });
          const prevClose = fetchedPrevCloseMap.get(normalizeTicker(h.ticker));
          if (Number.isFinite(nextPrice) && nextPrice > 0 && (nextPrice !== h.currentPrice || prevClose != null)) {
            const res = updateHoldingPrice(ctx.getState(), h.ticker, h.accountId, nextPrice, {
              prevClose,
              quoteUpdatedAt: nowIso,
            });
            if (res.ok) updated++;
          }
        });
        if (updated > 0) {
          ctx.getState().stockQuotesUpdatedAt = nowIso;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          updated > 0
            ? tr(lang, `已批次更新 ${updated} 隻持股最新市價與浮盈`, `Updated prices & P&L for ${updated} holding(s)`)
            : tr(lang, '未偵測到股價變動', 'No price changes detected')
        );
      });
    }
  );
}

export function openReconcileSheet(ctx: AppContext, accountRef: string, targetCurrency?: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const isCard = accountRef.startsWith('card:');
  const id = accountRef.slice(isCard ? 5 : 4);
  const acc = !isCard ? s.accounts.find((a) => a.id === id) : undefined;
  const multiCcys = acc && isMultiCurrencyAccount(acc) ? getAccountCurrencies(acc) : [];
  const selectedCcy =
    targetCurrency && multiCcys.includes(targetCurrency.toUpperCase())
      ? targetCurrency.toUpperCase()
      : undefined;
  const rec = computeReconcileSummary(s, accountRef, undefined, selectedCcy);
  const ccy = rec.currency || 'HKD';
  const unreconciledTxs = s.transactions
    .filter((tx) => {
      if (tx.reconciled) return false;
      return (
        tx.accountRef === accountRef ||
        (isCard && tx.cardId === id) ||
        (!isCard && (tx.fromAccountId === id || tx.toAccountId === id || tx.destinationAccountId === id))
      );
    })
    .slice(0, 30);

  ctx.openSheet(
    tr(lang, '月結單對帳與餘額校準', 'Statement Reconciliation & Calibration'),
    `
      <div class="stack-md">
        ${
          multiCcys.length > 1
            ? `<div class="stack-sm">
                <span class="field-label" style="margin:0">${tr(lang, '選擇對帳幣種子倉', 'Select Currency Pocket to Reconcile')}</span>
                <div class="seg-tabs" style="width:100%;flex-wrap:wrap">
                  ${multiCcys
                    .map(
                      (code) =>
                        `<button type="button" class="seg-tab ${code === ccy ? 'active' : ''}" data-reconcile-ccy="${escapeHtml(code)}" style="flex:1">${escapeHtml(code)}</button>`
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
        <div class="card" style="background:var(--bg-surface-muted);padding:12px">
          <div class="row-between"><span>${tr(lang, '帳面結餘', 'Book Balance')} (${escapeHtml(ccy)})</span><strong class="tabular-nums">${escapeHtml(ccy)} ${rec.bookBalanceHKD.toFixed(2)}</strong></div>
          <div class="row-between muted" style="margin-top:4px"><span>${tr(lang, `已核對 ${rec.reconciledCount} 筆`, `Reconciled: ${rec.reconciledCount}`)}</span><span>${tr(lang, `未對帳 ${rec.unreconciledCount} 筆`, `Unreconciled: ${rec.unreconciledCount}`)}</span></div>
        </div>

        ${
          unreconciledTxs.length > 0
            ? `<div class="stack-sm" style="padding-bottom:10px;border-bottom:1px solid var(--border-subtle)">
                <div class="row-between">
                  <strong style="font-size:13px">${tr(lang, `批量勾選未對帳流水（${unreconciledTxs.length} 筆）`, `Select Unreconciled Transactions (${unreconciledTxs.length})`)}</strong>
                  <button type="button" class="btn btn-sm btn-secondary" data-batch-select-all>${tr(lang, '全選', 'Select All')}</button>
                </div>
                <div class="stack-sm" style="max-height:200px;overflow-y:auto;padding-right:2px">
                  ${unreconciledTxs
                    .map(
                      (t) => `
                    <label class="row-between card" style="padding:8px 10px;cursor:pointer;gap:8px;font-size:12.5px">
                      <span class="row-gap" style="min-width:0">
                        <input type="checkbox" data-batch-rec-tx="${escapeHtml(t.id)}" />
                        <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(t.date)} · ${escapeHtml(t.title)}</span>
                      </span>
                      <strong class="tabular-nums" style="flex-shrink:0">$${t.amountHKD.toFixed(2)}</strong>
                    </label>`
                    )
                    .join('')}
                </div>
                <button type="button" class="btn btn-secondary btn-block" data-batch-mark-reconciled>${tr(lang, '標記已勾選為「已核對」', 'Mark Selected as Reconciled')}</button>
              </div>`
            : ''
        }

        <form id="sheet-reconcile-form" class="stack-sm">
          <label class="field">
            <span class="field-label">${tr(lang, `銀行／信用卡／貸款月結單實際餘額 (${escapeHtml(ccy)}，支援負數)`, `Actual Statement Balance (${escapeHtml(ccy)}, negative allowed)`)}</span>
            <input class="input tabular-nums" name="stmtBalance" type="text" inputmode="none" data-open-calc data-allow-negative="1" required placeholder="${rec.bookBalanceHKD.toFixed(2)}" />
          </label>
          <p class="muted" style="margin:0">${tr(lang, `儲存後會按原幣 (${escapeHtml(ccy)}) 自動建立「對帳餘額校準」紀錄並標記已核對，令帳面與結單完全吻合，且不會污染本月支出與預算統計。`, `Creates a reconciled balance calibration entry in ${escapeHtml(ccy)} to match your statement without affecting monthly spend or budget stats.`)}</p>
          <button type="submit" class="btn btn-primary btn-block">${tr(lang, `確認校準 ${escapeHtml(ccy)} 餘額`, `Calibrate ${escapeHtml(ccy)} Balance`)}</button>
        </form>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-reconcile-ccy]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openReconcileSheet(ctx, accountRef, btn.dataset.reconcileCcy || ccy);
        });
      });

      panel.querySelector('[data-batch-select-all]')?.addEventListener('click', () => {
        const boxes = Array.from(panel.querySelectorAll<HTMLInputElement>('[data-batch-rec-tx]'));
        const allChecked = boxes.every((b) => b.checked);
        boxes.forEach((b) => {
          b.checked = !allChecked;
        });
      });

      panel.querySelector('[data-batch-mark-reconciled]')?.addEventListener('click', async () => {
        const checkedIds = Array.from(panel.querySelectorAll<HTMLInputElement>('[data-batch-rec-tx]:checked'))
          .map((b) => b.dataset.batchRecTx || '')
          .filter(Boolean);
        if (checkedIds.length === 0) {
          ctx.showToast(tr(lang, '請先勾選最少一筆待核對交易', 'Please select at least one transaction to reconcile'), {
            isError: true,
          });
          return;
        }
        const idSet = new Set(checkedIds);
        const nowIso = new Date().toISOString();
        for (const tx of ctx.getState().transactions) {
          if (idSet.has(tx.id)) {
            tx.reconciled = true;
            tx.updatedAt = nowIso;
          }
        }
        await ctx.persist();
        ctx.render();
        openReconcileSheet(ctx, accountRef, ccy);
        ctx.showToast(
          tr(lang, `已批量標記 ${checkedIds.length} 筆交易為「已核對」`, `Marked ${checkedIds.length} transaction(s) as reconciled`)
        );
      });

      panel.querySelector<HTMLFormElement>('#sheet-reconcile-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const val = parseFormAmount(new FormData(ev.target as HTMLFormElement).get('stmtBalance'), NaN, { allowNegative: true });
        if (!Number.isFinite(val)) {
          ctx.showToast(tr(lang, '請輸入有效的月結單餘額', 'Please enter a valid statement balance'), { isError: true });
          return;
        }
        const res = createCalibrationTransaction(
          ctx.getState(),
          accountRef,
          val,
          getLocalDateStr(),
          multiCcys.length > 1 ? ccy : undefined
        );
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '校準失敗', 'Calibration failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          Math.abs(res.diff || 0) < 0.005
            ? tr(lang, `${ccy} 帳面與月結單已完全相符！`, `${ccy} book balance already matches your statement!`)
            : tr(
                lang,
                `已完成 ${res.currency || ccy} 對帳校準（差額 ${res.currency || ccy} ${Number(res.diff).toFixed(2)}）`,
                `Calibrated ${res.currency || ccy} balance (diff ${res.currency || ccy} ${Number(res.diff).toFixed(2)})`
              )
        );
      });
    }
  );
}

export function openCardAdvisorSheet(
  ctx: AppContext,
  onPickCardToRecord?: (cardId: string, amountOrig: number, currency: string, category: string, merchant: string) => void,
  prefill?: { amount?: number; currency?: string; category?: string; merchant?: string }
): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  if (s.creditCards.length === 0) {
    ctx.showToast(
      tr(
        lang,
        '請先於「資產 → 信用卡」新增最少一張信用卡再使用精明揀卡軍師',
        'Add at least one credit card under Assets -> Cards to use Smart Card Advisor'
      ),
      { isError: true }
    );
    return;
  }
  const cats = Object.keys(s.customCategories);
  const initAmt = prefill?.amount != null && Number.isFinite(prefill.amount) && prefill.amount > 0 ? String(prefill.amount) : '500';
  const initCcy = String(prefill?.currency || 'HKD').toUpperCase();
  const initCat = prefill?.category && cats.includes(prefill.category) ? prefill.category : cats[0] || '';
  const initMerch = String(prefill?.merchant || '').trim();
  const curOpts = getActiveCurrencies(s.enabledCurrencies, initCcy ? [initCcy] : [])
    .map(
      (c) =>
        `<option value="${c.code}" ${c.code === initCcy ? 'selected' : ''}>${c.code} ${escapeHtml(displayCurrencyName(c.code, c.name, lang))}</option>`
    )
    .join('');

  ctx.openSheet(
    tr(lang, '精明揀卡軍師 · 今餐碌邊張卡？', 'Smart Card Advisor · Best Card'),
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '預計消費金額', 'Estimated Spend')}</span>
              <input class="input tabular-nums" data-adv-amt type="text" inputmode="none" data-open-calc placeholder="500" value="${escapeHtml(initAmt)}" />
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '簽帳幣種', 'Currency')}</span>
              <select class="select" data-adv-ccy>${curOpts}</select>
            </label>
          </div>
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '消費分類', 'Category')}</span>
              <select class="select" data-adv-cat>${cats.map((c) => `<option value="${escapeHtml(c)}" ${c === initCat ? 'selected' : ''}>${escapeHtml(displayCategory(c, lang))}</option>`).join('')}</select>
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '商戶關鍵字（選填）', 'Merchant Keyword (Optional)')}</span>
              <input class="input" data-adv-merch placeholder="${tr(lang, '如：百佳、Starbucks、HKTVmall', 'e.g. PARKnSHOP, Starbucks, HKTVmall')}" value="${escapeHtml(initMerch)}" />
            </label>
          </div>
          <label class="field">
            <span class="field-label">${tr(lang, '里數估值（HK$ / 里，預設 $0.10）', 'Miles Valuation (HK$/mile, default $0.10)')}</span>
            <input class="input tabular-nums" data-adv-mile-val type="number" step="0.01" min="0.01" value="0.10" />
          </label>
        </div>

        <div data-adv-results class="stack-sm"></div>
      </div>
    `,
    (panel) => {
      const amtEl = panel.querySelector<HTMLInputElement>('[data-adv-amt]')!;
      const ccyEl = panel.querySelector<HTMLSelectElement>('[data-adv-ccy]')!;
      const catEl = panel.querySelector<HTMLSelectElement>('[data-adv-cat]')!;
      const merchEl = panel.querySelector<HTMLInputElement>('[data-adv-merch]')!;
      const mileEl = panel.querySelector<HTMLInputElement>('[data-adv-mile-val]')!;
      const listEl = panel.querySelector<HTMLElement>('[data-adv-results]')!;

      const renderRanking = () => {
        const st = ctx.getState();
        const amt = Math.max(0, parseFormAmount(amtEl.value, 0));
        const ccy = ccyEl.value || 'HKD';
        const fx = getCurrencyRate(ccy, st.fxRates, st.fxManualOverrides) || 1;
        const ranked = recommendBestCards(st.creditCards, st.transactions, {
          amountOrig: amt,
          currency: ccy,
          fxRateToHKD: fx,
          category: catEl.value || '飲食',
          merchant: merchEl.value.trim(),
          hkdPerMileValuation: parseFormAmount(mileEl.value, 0.1),
        });

        listEl.innerHTML = ranked
          .map((item, idx) => {
            const rewardLabel =
              item.rewardUnit === '飛行里數'
                ? tr(
                    lang,
                    `+${item.rewardAmount.toFixed(0)} 里（值 $${item.rewardValueHKD.toFixed(2)}）`,
                    `+${item.rewardAmount.toFixed(0)} mi (worth $${item.rewardValueHKD.toFixed(2)})`
                  )
                : tr(lang, `+$${item.rewardAmount.toFixed(2)} 回贈`, `+$${item.rewardAmount.toFixed(2)} rebate`);
            return `
              <div class="card stack-sm" style="padding:12px;${idx === 0 ? 'border-color:var(--brand-emerald);box-shadow:0 0 0 1px var(--brand-emerald)' : ''}">
                <div class="row-between" style="gap:8px">
                  <div>
                    <div class="row-gap" style="gap:6px">
                      <span class="badge ${idx === 0 ? 'positive' : ''}">#${idx + 1}${idx === 0 ? tr(lang, ' 最抵推薦', ' Best Pick') : ''}</span>
                      <strong>${escapeHtml(formatCardName(item.card.name, lang))}</strong>
                    </div>
                    <div class="muted" style="margin-top:3px">${escapeHtml(formatAdvisorRuleName(item.ruleName, lang))}${item.capNote ? ` · ${escapeHtml(formatAdvisorCapNote(item.capNote, lang))}` : ''}</div>
                  </div>
                  <div style="text-align:right">
                    <div class="tabular-nums" style="font-size:15px;font-weight:800;color:${item.netBenefitHKD >= 0 ? 'var(--positive)' : 'var(--danger)'}">
                      ${tr(lang, '淨賺', 'Net')} ${item.netBenefitHKD >= 0 ? '+' : '-'}$${Math.abs(item.netBenefitHKD).toFixed(2)}
                    </div>
                    <div class="muted tabular-nums" style="font-size:11px">${tr(lang, '實質淨回報', 'Effective net return')} ${item.effectiveNetRatePct}%</div>
                  </div>
                </div>
                <div class="row-between muted" style="font-size:11.5px;padding-top:6px;border-top:1px solid var(--border-subtle);flex-wrap:wrap;gap:6px">
                  <span>${rewardLabel}${item.fxFeeHKD > 0 ? tr(lang, ` · 扣外幣費 -$${item.fxFeeHKD.toFixed(2)}`, ` · FX fee -$${item.fxFeeHKD.toFixed(2)}`) : ccy !== 'HKD' ? tr(lang, ' · 0% 外幣費', ' · 0% FX fee') : ''}</span>
                  ${onPickCardToRecord ? `<button type="button" class="btn btn-sm btn-primary" data-adv-use-card="${escapeHtml(item.card.id)}">${tr(lang, '用此卡記帳', 'Use This Card')}</button>` : ''}
                </div>
              </div>`;
          })
          .join('');

        if (onPickCardToRecord) {
          listEl.querySelectorAll<HTMLElement>('[data-adv-use-card]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const cid = btn.dataset.advUseCard || '';
              if (cid) onPickCardToRecord(cid, amt, ccy, catEl.value || '飲食', merchEl.value.trim());
            });
          });
        }
      };

      [amtEl, ccyEl, catEl, merchEl, mileEl].forEach((el) => {
        el.addEventListener('input', renderRanking);
        el.addEventListener('change', renderRanking);
      });
      renderRanking();
    }
  );
}

export function openSettleDepositSheet(ctx: AppContext, depositAccountId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const dep = s.accounts.find((a) => a.id === depositAccountId && a.type === 'deposit');
  if (!dep) return;
  const destAccounts = sortAccountsByType(s.accounts.filter((a) => a.id !== dep.id && a.type !== 'loan' && a.type !== 'mpf'));
  if (destAccounts.length === 0) {
    ctx.showToast(
      tr(lang, '請先建立至少一個收款銀行／現金戶口', 'Please create at least one bank or cash account to receive funds'),
      { isError: true }
    );
    return;
  }

  // Estimate default interest using APR & term days (default 90 days if createdDate unavailable)
  const todayISO = getLocalDateStr();
  let estInterest = 0;
  if (dep.interestRateApr && dep.interestRateApr > 0 && dep.balance > 0) {
    const startISO = dep.createdDate || todayISO;
    const endISO = dep.maturityDate || todayISO;
    const diffDays = Math.round((new Date(endISO).getTime() - new Date(startISO).getTime()) / 86_400_000);
    const termDays = diffDays > 0 ? diffDays : 90;
    estInterest = financeMoney(dep.balance * (dep.interestRateApr / 100) * (termDays / 365));
  }

  ctx.openSheet(
    tr(lang, `定期到期結算 · ${dep.name}`, `Settle Matured Deposit · ${dep.name}`),
    `
      <form id="sheet-settle-deposit" class="stack-md">
        <div class="card" style="background:var(--bg-surface-muted);padding:12px;font-size:13px">
          <div>${tr(lang, '定期本金：', 'Principal: ')}<strong class="tabular-nums">${escapeHtml(dep.currency)} ${dep.balance.toFixed(2)}</strong>${dep.interestRateApr ? ` · ${dep.interestRateApr}% APR` : ''}</div>
          <div class="muted" style="margin-top:4px">${tr(lang, '確認後將自動建立「本金轉回銀行戶口」及「定期存款利息收入」兩筆正式紀錄。', 'Automatically creates two records: principal transfer back to bank and time deposit interest income.')}</div>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '本息收款銀行／現金戶口', 'Destination Bank / Cash Account')}</span>
          <select class="select" name="destId" required>
            ${destAccounts.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}${a.note ? tr(lang, `（${escapeHtml(a.note)}）`, ` (${escapeHtml(a.note)})`) : ''} (${escapeHtml(a.currency)})</option>`).join('')}
          </select>
        </label>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '轉回本金', 'Principal to Return')} (${escapeHtml(dep.currency)})</span>
            <input class="input tabular-nums" name="principalOrig" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${dep.balance > 0 ? dep.balance.toFixed(2) : ''}" required />
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, '實收定期利息', 'Interest Earned')} (${escapeHtml(dep.currency)})</span>
            <input class="input tabular-nums" name="interestOrig" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${estInterest > 0 ? estInterest.toFixed(2) : ''}" />
          </label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '結算入帳日期', 'Settlement Date')}</span>
          <input class="input" name="dateISO" type="date" value="${escapeHtml(dep.maturityDate || todayISO)}" required />
        </label>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '一鍵本息轉回銀行戶口', 'Transfer Principal & Interest to Bank')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-settle-deposit')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const res = settleMaturedDeposit(ctx.getState(), {
          depositAccountId: dep.id,
          destinationAccountId: String(fd.get('destId') || ''),
          principalOrig: parseFormAmount(fd.get('principalOrig'), 0),
          interestOrig: parseFormAmount(fd.get('interestOrig'), 0),
          dateISO: String(fd.get('dateISO') || todayISO),
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '定期結算失敗', 'Deposit settlement failed'), { isError: true });
          return;
        }
        await ctx.persist(tr(lang, `定期到期結算：${dep.name}`, `Deposit maturity settlement: ${dep.name}`));
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已完成定期結算：本金 ${dep.currency} ${Number(res.principalMovedOrig || 0).toFixed(2)} 已轉回銀行，利息 $${Number(res.interestHKD || 0).toFixed(2)} HKD 已入帳`,
            `Deposit settled: ${dep.currency} ${Number(res.principalMovedOrig || 0).toFixed(2)} principal returned, $${Number(res.interestHKD || 0).toFixed(2)} HKD interest recorded`
          )
        );
      });
    }
  );
}

export function openNotificationsSheet(
  ctx: AppContext,
  health: StorageHealthReport | null,
  callbacks: {
    onGotoTab: (tab: 'analytics' | 'assets' | 'settings') => void;
    onExportVault: () => Promise<void> | void;
  }
): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const summary = buildAppNotifications(s, health);

  const cardsHtml =
    summary.items.length > 0
      ? summary.items
          .map(
            (item) => `
          <div class="alert-banner ${item.severity}" style="flex-direction:column;align-items:stretch;gap:8px">
            <div class="row-between" style="align-items:flex-start;gap:10px">
              <div style="min-width:0;flex:1">
                <strong class="inline-icon-label">${svgIcon(item.icon, 'sm')}<span>${escapeHtml(item.title)}</span></strong>
                <div style="margin-top:4px;line-height:1.45">${escapeHtml(item.body)}</div>
              </div>
            </div>
            ${
              item.subItems && item.subItems.length > 0
                ? `<div class="stack-sm" style="gap:4px;padding-top:6px;border-top:1px solid var(--border-subtle);font-size:11.5px;color:var(--text-secondary)">
                    ${item.subItems.map((line) => `<div class="tabular-nums">• ${escapeHtml(line)}</div>`).join('')}
                  </div>`
                : ''
            }
            ${
              item.actionLabel && item.actionType
                ? `<div style="display:flex;justify-content:flex-end">
                    <button type="button" class="btn btn-sm ${item.severity === 'danger' ? 'btn-danger-soft' : 'btn-secondary'}" data-notif-action="${escapeHtml(item.actionType)}">${escapeHtml(item.actionLabel)}</button>
                  </div>`
                : ''
            }
          </div>`
          )
          .join('')
      : `<div class="empty-state-card">
          <div class="empty-state-icon">${svgIcon('check', 'md')}</div>
          <strong>${tr(lang, '目前一切正常，沒有待處理提醒', 'All clear — no pending alerts')}</strong>
          <div class="muted">${tr(lang, '未來 30 日現金流與加密備份狀態均為最新。', 'Your 30-day cashflow forecast and encrypted backups are up to date.')}</div>
        </div>`;

  ctx.openSheet(
    tr(lang, '通知與提醒中心', 'Notifications & Alerts'),
    `
      <div class="stack-sm">
        ${cardsHtml}
        <div class="muted" style="font-size:11px;text-align:center;padding-top:4px">
          ${tr(lang, '首頁已精簡隱藏例行提示，讓你一開 App 即見最新流水帳。', 'Routine alerts are kept here so your Dashboard opens straight to your latest transactions.')}
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-notif-action]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = btn.dataset.notifAction;
          ctx.closeSheet();
          if (act === 'goto-analytics') callbacks.onGotoTab('analytics');
          else if (act === 'goto-settings') callbacks.onGotoTab('settings');
          else if (act === 'goto-assets') callbacks.onGotoTab('assets');
          else if (act === 'export-vault') await callbacks.onExportVault();
        });
      });
    }
  );
}

export function openSortCardsSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  if (s.creditCards.length < 2) {
    ctx.showToast(tr(lang, '需要最少 2 張信用卡才可調整排列次序', 'At least 2 credit cards are required to reorder'));
    return;
  }

  const renderRowsHtml = (cards: LedgerState['creditCards']) =>
    cards
      .map((c, idx) => {
        const title = formatCardName(stripBankPrefixFromCardName(c.bank, c.name), lang);
        const debt = financeMoney(c.billedAmount + c.unbilledAmount);
        return `
          <div class="cc-sort-item" data-sort-card-id="${escapeHtml(c.id)}">
            <span class="cc-sort-handle" data-sort-handle role="button" tabindex="0" aria-label="${tr(lang, `按住拖曳排序 ${escapeHtml(title)}`, `Drag to reorder ${escapeHtml(title)}`)}" title="${tr(lang, '按住上下拖曳', 'Drag up or down')}">${svgIcon('grip', 'sm')}</span>
            <span class="cc-sort-dot ${escapeHtml(c.theme || 'card-indigo')}" aria-hidden="true"></span>
            <div style="min-width:0;flex:1">
              <div style="font-size:13.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(title)} <span class="muted tabular-nums" style="font-size:11.5px;font-weight:600">•••• ${escapeHtml(c.last4)}</span></div>
              <div class="muted tabular-nums" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(displayBankName(c.bank, lang))} · ${tr(lang, `還款 ${c.dueDay} 號`, `Due day ${c.dueDay}`)} · ${tr(lang, '結欠', 'Debt')} $${debt.toLocaleString('en-HK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</div>
            </div>
            <div class="row-gap" style="gap:4px;flex-shrink:0">
              <button type="button" class="icon-btn" style="width:30px;height:30px" data-sort-up aria-label="${tr(lang, '上移', 'Move up')}" ${idx === 0 ? 'disabled' : ''}>${svgIcon('arrowUp', 'xs')}</button>
              <button type="button" class="icon-btn" style="width:30px;height:30px" data-sort-down aria-label="${tr(lang, '下移', 'Move down')}" ${idx === cards.length - 1 ? 'disabled' : ''}>${svgIcon('arrowDown', 'xs')}</button>
            </div>
          </div>`;
      })
      .join('');

  ctx.openSheet(
    tr(lang, '自訂信用卡排序', 'Reorder Credit Cards'),
    `
      <div class="stack-md">
        <div class="row-gap" style="flex-wrap:wrap;gap:6px">
          <span class="muted" style="font-size:11.5px;font-weight:700">${tr(lang, '一鍵快排：', 'Quick sort:')}</span>
          <button type="button" class="btn btn-sm btn-secondary" data-quick-sort="due">${tr(lang, '按還款日', 'By Due Day')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-quick-sort="stmt">${tr(lang, '按截數日', 'By Statement Day')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-quick-sort="debt">${tr(lang, '按欠款由高至低', 'Highest Debt First')}</button>
        </div>
        <div class="cc-sort-list" data-cc-sort-list>
          ${renderRowsHtml(s.creditCards)}
        </div>
        <div class="muted" style="font-size:11.5px;text-align:center">${tr(lang, '按住左側「=」拖曳或點按 ↑ ↓ 調整次序', 'Drag the handle on the left or tap up/down to reorder')}</div>
        <button type="button" class="btn btn-primary btn-block" data-save-card-order>${tr(lang, '儲存排序', 'Save Order')}</button>
      </div>
    `,
    (panel) => {
      const listEl = panel.querySelector<HTMLElement>('[data-cc-sort-list]')!;

      const syncUpDownStates = () => {
        const items = Array.from(listEl.querySelectorAll<HTMLElement>('.cc-sort-item'));
        items.forEach((item, i) => {
          const upBtn = item.querySelector<HTMLButtonElement>('[data-sort-up]');
          const downBtn = item.querySelector<HTMLButtonElement>('[data-sort-down]');
          if (upBtn) upBtn.disabled = i === 0;
          if (downBtn) downBtn.disabled = i === items.length - 1;
        });
      };

      const bindItemEvents = () => {
        listEl.querySelectorAll<HTMLElement>('.cc-sort-item').forEach((item) => {
          const handle = item.querySelector<HTMLElement>('[data-sort-handle]');
          if (handle) {
            let activePointerId: number | null = null;
            handle.addEventListener('pointerdown', (e) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              e.preventDefault();
              activePointerId = e.pointerId;
              try {
                handle.setPointerCapture(e.pointerId);
              } catch {
                // Ignore pointer capture errors on synthetic events
              }
              item.classList.add('dragging');
            });
            handle.addEventListener('pointermove', (e) => {
              if (activePointerId !== e.pointerId) return;
              const siblings = Array.from(listEl.querySelectorAll<HTMLElement>('.cc-sort-item')).filter(
                (el) => el !== item
              );
              const y = e.clientY;
              for (const sib of siblings) {
                const rect = sib.getBoundingClientRect();
                const mid = rect.top + rect.height / 2;
                const itemRect = item.getBoundingClientRect();
                if (itemRect.top < rect.top && y > mid) {
                  listEl.insertBefore(item, sib.nextElementSibling);
                  syncUpDownStates();
                  break;
                }
                if (itemRect.top > rect.top && y < mid) {
                  listEl.insertBefore(item, sib);
                  syncUpDownStates();
                  break;
                }
              }
            });
            const endDrag = (e: PointerEvent) => {
              if (activePointerId !== e.pointerId) return;
              activePointerId = null;
              item.classList.remove('dragging');
              try {
                handle.releasePointerCapture(e.pointerId);
              } catch {
                // Ignore
              }
              syncUpDownStates();
            };
            handle.addEventListener('pointerup', endDrag);
            handle.addEventListener('pointercancel', endDrag);
          }

          item.querySelector('[data-sort-up]')?.addEventListener('click', () => {
            const prev = item.previousElementSibling;
            if (prev) {
              listEl.insertBefore(item, prev);
              syncUpDownStates();
            }
          });
          item.querySelector('[data-sort-down]')?.addEventListener('click', () => {
            const next = item.nextElementSibling;
            if (next) {
              listEl.insertBefore(next, item);
              syncUpDownStates();
            }
          });
        });
      };

      bindItemEvents();

      panel.querySelectorAll<HTMLElement>('[data-quick-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.quickSort;
          const byId = new Map(ctx.getState().creditCards.map((c) => [c.id, c]));
          const currentIds = Array.from(listEl.querySelectorAll<HTMLElement>('.cc-sort-item'))
            .map((el) => el.dataset.sortCardId || '')
            .filter(Boolean);
          const cards = currentIds.map((id) => byId.get(id)).filter((c): c is NonNullable<typeof c> => Boolean(c));
          if (mode === 'due') {
            cards.sort((a, b) => a.dueDay - b.dueDay || a.statementDay - b.statementDay);
          } else if (mode === 'stmt') {
            cards.sort((a, b) => a.statementDay - b.statementDay || a.dueDay - b.dueDay);
          } else if (mode === 'debt') {
            cards.sort((a, b) => b.billedAmount + b.unbilledAmount - (a.billedAmount + a.unbilledAmount));
          }
          listEl.innerHTML = renderRowsHtml(cards);
          bindItemEvents();
          syncUpDownStates();
        });
      });

      panel.querySelector('[data-save-card-order]')?.addEventListener('click', async () => {
        const orderedIds = Array.from(listEl.querySelectorAll<HTMLElement>('.cc-sort-item'))
          .map((el) => el.dataset.sortCardId || '')
          .filter(Boolean);
        const st = ctx.getState();
        st.creditCards = reorderCreditCards(st.creditCards, orderedIds);
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(tr(lang, '已更新信用卡排列次序', 'Credit card order saved'));
      });
    }
  );
}


