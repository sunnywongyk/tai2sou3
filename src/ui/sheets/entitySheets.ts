import type { LedgerState } from '../../types/ledger.ts';
import type { AppContext } from './sheetManager.ts';
import {
  type AppLanguage,
  displayAccountGroupName,
  displayCurrencyName,
  displayPresetGroupLabel,
  displayPresetOptionLabel,
  resolveLanguage,
  tr,
} from '../../core/i18n.ts';
import {
  createUniqueId,
  escapeHtml,
  financeMoney,
  getActiveCurrencies,
  getLocalDateStr,
  parseFormAmount,
} from '../../core/money.ts';
import {
  accountCurrency,
  deleteAccountSafely,
  getAccountCurrencyBalances,
  getAccountOpeningBalances,
  isFeatureEnabled,
  registerBaseAccount,
  updateAccountOpeningBalances,
} from '../../core/ledger.ts';
import {
  HK_ACCOUNT_PRESET_GROUPS,
  addInitialHoldingsToBrokerAccount,
  findAccountPresetById,
  type InitialHoldingInput,
} from '../../core/accountCatalog.ts';
import { getTickerInfo, lookupStockName, normalizeTicker } from '../../core/stocks.ts';
import { fetchLiveStockQuote } from '../../core/liveQuotes.ts';
import { computeReconcileSummary } from '../../core/reconcile.ts';
import { svgIcon } from '../icons.ts';
import { openReconcileSheet, openSettleDepositSheet } from './portfolioEntitySheets.ts';

export {
  openAddCardSheet,
  openCardAdvisorSheet,
  openCardRulesSheet,
  openEarlySettleInstallmentSheet,
  openEditCardSheet,
  openAddInstallmentSheet,
  openRedeemRebateSheet,
  openSortCardsSheet,
} from './cardEntitySheets.ts';

export {
  openBatchHoldingPricesSheet,
  openEditHoldingSheet,
  openNotificationsSheet,
  openReconcileSheet,
  openSettleDepositSheet,
  openStockSplitSheet,
  openUpdateHoldingPriceSheet,
} from './portfolioEntitySheets.ts';

function formatMarketLabel(market: string, zhLabel: string, lang: AppLanguage): string {
  return lang === 'en' ? `${market} Stocks` : zhLabel;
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
        <div style="display:grid;grid-template-columns:minmax(0,1fr) 92px;gap:10px">
          <label class="field"><span class="field-label">${tr(lang, '戶口名稱', 'Account Name')}</span><input class="input" name="name" value="${escapeHtml(acc.name)}" required /></label>
          <label class="field"><span class="field-label">${tr(lang, '主幣種', 'Currency')}</span><input class="input mono" style="text-align:center" value="${escapeHtml(primaryCcy)}" readonly /></label>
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

