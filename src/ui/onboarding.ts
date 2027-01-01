import type { LedgerState } from '../types/ledger.ts';
import { HK_CARD_CATALOG } from '../core/cards.ts';
import { HK_ACCOUNT_PRESET_GROUPS, findAccountPresetById } from '../core/accountCatalog.ts';
import {
  displayBankName,
  displayCardName,
  displayPresetGroupLabel,
  displayPresetOptionLabel,
  resolveLanguage,
  tr,
} from '../core/i18n.ts';
import { createUniqueId, escapeHtml, financeMoney, parseFormAmount } from '../core/money.ts';
import { applyFeatureTogglePreset, registerBaseAccount, registerBaseCard } from '../core/ledger.ts';

function buildOnboardingBankPresetOptionsHtml(lang: 'zh-HK' | 'en', selectedPresetId = 'bank_004'): string {
  const bankGroups = HK_ACCOUNT_PRESET_GROUPS.filter((g) =>
    g.options.some((opt) => opt.type === 'bank' || opt.type === 'wallet')
  );
  const groupsHtml = bankGroups
    .map(
      (g) => `
      <optgroup label="${escapeHtml(displayPresetGroupLabel(g.label, lang))}">
        ${g.options
          .map(
            (opt) =>
              `<option value="${escapeHtml(opt.id)}" ${opt.id === selectedPresetId ? 'selected' : ''}>${escapeHtml(displayPresetOptionLabel(opt.label, lang))}</option>`
          )
          .join('')}
      </optgroup>`
    )
    .join('');

  return `
    <option value="__skip__">${tr(lang, '暫不開設銀行戶口（稍後於資產新增）', 'Skip bank account for now (add later under Assets)')}</option>
    ${groupsHtml}
    <option value="__custom__">${tr(lang, '自行輸入其他銀行／戶口名稱…', 'Enter custom bank / account name…')}</option>
  `;
}

export function renderOnboardingView(state: LedgerState): string {
  const lang = resolveLanguage(state.generalSettings?.language);
  const defaultPreset = findAccountPresetById('bank_004');
  const defaultBankName = defaultPreset
    ? displayPresetOptionLabel(defaultPreset.name, lang)
    : tr(lang, '香港上海滙豐銀行 HSBC', 'HSBC Hong Kong');

  return `
    <div class="stack-lg" style="max-width:640px;margin:12px auto">
      <div class="hero-card">
        <div class="row-gap" style="margin-bottom:8px">
          <div class="brand-mark" style="width:42px;height:42px;border-radius:11px"><img class="brand-mark-img" src="./icons/icon-192.png" alt="${tr(lang, 'LookUp$ 睇數', 'LookUp$')}" /></div>
          <div>
            <div class="hero-label">${tr(lang, '歡迎使用 LookUp$ 睇數 v5.7', 'Welcome to LookUp$ v5.7')}</div>
            <div style="font-size:11.5px;color:var(--text-on-hero-muted)">${tr(lang, '記賬．卡數．股票．個人理財．睇實自己盤數', 'Spend · Cards · Stocks · Wealth')}</div>
          </div>
        </div>
        <h1 style="margin:6px 0 8px;font-size:23px;font-weight:800">${tr(lang, '60 秒建立你的香港個人帳本', 'Set Up Your Personal Ledger in 60s')}</h1>
        <p style="margin:0;font-size:13px;color:var(--text-on-hero-muted)">${tr(lang, '所有資料只儲存於本機 IndexedDB，支援離線操作、個人雲端端對端加密備份及零追蹤私隱保護。', 'All data stays locally in IndexedDB with full offline support, E2E encrypted personal cloud backup, and zero tracking.')}</p>
      </div>

      <form id="onboarding-form" class="card stack-md">
        <h2 class="section-title">${tr(lang, '第一步：選擇使用模式（日後可隨時於設定微調）', 'Step 1: Choose Experience Mode (Customizable Anytime)')}</h2>
        <div class="stack-sm">
          <label class="card" style="padding:10px 12px;display:flex;align-items:flex-start;gap:10px;cursor:pointer">
            <input type="radio" name="featurePreset" value="pure" style="margin-top:3px" />
            <div>
              <div style="font-size:13px;font-weight:700">${tr(lang, '純記帳模式（無需開設銀行戶口）', 'Pure Expense Tracker (No Bank Account Needed)')}</div>
              <div class="muted">${tr(lang, '只記錄日常支出、收入與預算，無需填寫銀行餘額或信用卡，立即開始記帳（日後可隨時到「資產」補加戶口）', 'Track daily expenses, income, and budget right away without setting up bank balances or credit cards (add accounts anytime later).')}</div>
            </div>
          </label>
          <label class="card" style="padding:10px 12px;display:flex;align-items:flex-start;gap:10px;cursor:pointer">
            <input type="radio" name="featurePreset" value="lite" style="margin-top:3px" />
            <div>
              <div style="font-size:13px;font-weight:700">${tr(lang, '精簡記帳（基礎戶口＋收支預算）', 'Lite Mode (Starter Account + Budget)')}</div>
              <div class="muted">${tr(lang, '專注日常收支、餘額與預算，隱藏股票、MPF、拆單與進階報表，介面零負擔', 'Focus on daily income/expenses, balances, and budget. Hides stocks, MPF, splits, and advanced reports.')}</div>
            </div>
          </label>
          <label class="card" style="padding:10px 12px;display:flex;align-items:flex-start;gap:10px;cursor:pointer">
            <input type="radio" name="featurePreset" value="standard" checked style="margin-top:3px" />
            <div>
              <div style="font-size:13px;font-weight:700">${tr(lang, '標準理財（推薦）', 'Standard Finance (Recommended)')}</div>
              <div class="muted">${tr(lang, '開啟精明揀卡、今日可花額度、月曆視圖、定期訂閱與個人雲端備份提醒', 'Includes Smart Card Advisor, Safe-to-Spend, Calendar view, recurring bills, and cloud backup reminders.')}</div>
            </div>
          </label>
          <label class="card" style="padding:10px 12px;display:flex;align-items:flex-start;gap:10px;cursor:pointer">
            <input type="radio" name="featurePreset" value="full" style="margin-top:3px" />
            <div>
              <div style="font-size:13px;font-weight:700">${tr(lang, '全功能專業版', 'Full Pro Mode')}</div>
              <div class="muted">${tr(lang, '一次啟用全部 18 項模組（含港美歐股即時報價、定期存款／MPF、拆單多分類、收據相片與 PDF 報表）', 'Enable all 18 modules including live HK/US/EU stock quotes, deposits/MPF, split categories, receipt photos, and PDF reports.')}</div>
            </div>
          </label>
        </div>

        <div class="stack-md" data-onb-accounts-section>
          <h2 class="section-title" style="margin-top:6px">${tr(lang, '第二步：建立主力戶口與期初餘額（可選預設銀行或略過）', 'Step 2: Primary Bank Account & Balance (Preset or Optional)')}</h2>
          <label class="field">
            <span class="field-label">${tr(lang, '選擇預設銀行／電子錢包', 'Choose Preset Bank / E-Wallet')}</span>
            <select class="select" name="bankPreset">
              ${buildOnboardingBankPresetOptionsHtml(lang, 'bank_004')}
            </select>
          </label>
          <div class="form-grid-2" data-onb-bank-fields>
            <label class="field">
              <span class="field-label">${tr(lang, '戶口顯示名稱（可自訂）', 'Account Display Name')}</span>
              <input class="input" name="bankName" value="${escapeHtml(defaultBankName)}" placeholder="${tr(lang, '例如：HSBC 出糧戶口', 'e.g. HSBC Payroll')}" required />
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '現時結餘 (HKD，可留空)', 'Current Balance (HKD, optional)')}</span>
              <input class="input tabular-nums" name="bankBalance" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '例如：50000', 'e.g. 50000')}" value="" />
            </label>
          </div>
          <label class="field">
            <span class="field-label">${tr(lang, '八達通／常用錢包結餘 (HKD，留空略過)', 'Octopus / E-Wallet Balance (HKD, optional)')}</span>
            <input class="input tabular-nums" name="octopusBalance" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '例如：500', 'e.g. 500')}" value="" />
          </label>

          <h2 class="section-title" style="margin-top:6px">${tr(lang, '第三步：勾選常用香港信用卡（可複選或全不選）', 'Step 3: Select Your Hong Kong Credit Cards (Optional)')}</h2>
          <div class="grid-2">
            ${HK_CARD_CATALOG.slice(0, 4)
              .map(
                (c, i) => `
              <label class="card" style="padding:12px;display:flex;align-items:center;gap:10px;cursor:pointer">
                <input type="checkbox" name="pickCards" value="${i}" ${i === 0 ? 'checked' : ''} />
                <div>
                  <div style="font-size:13px;font-weight:700">${escapeHtml(displayCardName(c.name, lang))}</div>
                  <div class="muted">${escapeHtml(displayBankName(c.bank, lang))} · ${
                    c.rewardUnit === '飛行里數'
                      ? `$${c.hkdPerMile}/${tr(lang, '里', 'mi')}`
                      : `${tr(lang, '基本', 'Base')} ${(c.baseRate * 100).toFixed(1)}%`
                  }</div>
                </div>
              </label>`
              )
              .join('')}
          </div>
        </div>

        <h2 class="section-title" style="margin-top:6px" data-onb-budget-title>${tr(lang, '第四步：設定每月總消費預算（選填）', 'Step 4: Monthly Spending Budget (Optional)')}</h2>
        <label class="field">
          <span class="field-label">${tr(lang, '每月總預算上限 (HKD)', 'Monthly Budget Limit (HKD)')}</span>
          <input class="input tabular-nums" name="monthlyBudget" type="text" inputmode="none" data-open-calc placeholder="${tr(lang, '例如：15000', 'e.g. 15000')}" value="15000" />
        </label>

        <div class="row-gap" style="margin-top:6px">
          <button type="submit" class="btn btn-primary" style="flex:1" data-onb-submit-btn>${tr(lang, '完成設定並開始記帳', 'Finish Setup & Start')}</button>
          <button type="button" class="btn btn-secondary" data-action="load-demo">${tr(lang, '先載入示範帳本體驗', 'Try Demo Ledger')}</button>
        </div>
        ${state.transactions.length === 0 ? `<button type="button" class="btn btn-secondary btn-block" data-action="goto-import">${tr(lang, '已有備份或加密 Vault？直接還原', 'Have a backup or encrypted Vault? Restore now')}</button>` : ''}
      </form>
    </div>
  `;
}

export function syncOnboardingFormUI(
  form: HTMLFormElement,
  state: LedgerState,
  changedEl?: EventTarget | null
): void {
  const lang = resolveLanguage(state.generalSettings?.language);
  const modeChecked = form.querySelector<HTMLInputElement>('input[name="featurePreset"]:checked')?.value || 'standard';
  const isPure = modeChecked === 'pure';
  const accountsSec = form.querySelector<HTMLElement>('[data-onb-accounts-section]');
  const bankPresetSel = form.querySelector<HTMLSelectElement>('select[name="bankPreset"]');
  const bankFieldsWrap = form.querySelector<HTMLElement>('[data-onb-bank-fields]');
  const bankNameInput = form.querySelector<HTMLInputElement>('input[name="bankName"]');
  const budgetTitle = form.querySelector<HTMLElement>('[data-onb-budget-title]');
  const submitBtn = form.querySelector<HTMLButtonElement>('[data-onb-submit-btn]');

  accountsSec?.classList.toggle('hidden', isPure);

  const presetVal = bankPresetSel?.value || 'bank_004';
  const skipBank = isPure || presetVal === '__skip__';
  bankFieldsWrap?.classList.toggle('hidden', skipBank);

  if (bankNameInput) {
    bankNameInput.required = !skipBank;
    if (changedEl === bankPresetSel) {
      if (presetVal === '__custom__') {
        bankNameInput.value = '';
        bankNameInput.focus();
      } else if (presetVal !== '__skip__') {
        const preset = findAccountPresetById(presetVal);
        if (preset) {
          bankNameInput.value = displayPresetOptionLabel(preset.name, lang);
        }
      }
    }
  }

  if (budgetTitle) {
    budgetTitle.textContent = isPure
      ? tr(lang, '第二步：設定每月總消費預算（選填）', 'Step 2: Monthly Spending Budget (Optional)')
      : tr(lang, '第四步：設定每月總消費預算（選填）', 'Step 4: Monthly Spending Budget (Optional)');
  }
  if (submitBtn) {
    submitBtn.textContent = isPure
      ? tr(lang, '立即開始純記帳', 'Start Simple Expense Tracking')
      : tr(lang, '完成設定並開始記帳', 'Finish Setup & Start');
  }
}

export function applyOnboardingForm(state: LedgerState, form: HTMLFormElement): void {
  const lang = resolveLanguage(state.generalSettings?.language);
  const fd = new FormData(form);
  const presetVal = String(fd.get('featurePreset') || 'standard');
  const isPure = presetVal === 'pure';

  if (isPure) {
    applyFeatureTogglePreset(state, 'lite');
  } else if (presetVal === 'lite' || presetVal === 'standard' || presetVal === 'full') {
    applyFeatureTogglePreset(state, presetVal);
  }

  if (!isPure) {
    const bankPresetId = String(fd.get('bankPreset') || 'bank_004');
    if (bankPresetId !== '__skip__') {
      const matchedPreset = findAccountPresetById(bankPresetId);
      const fallbackName = matchedPreset
        ? displayPresetOptionLabel(matchedPreset.name, lang)
        : tr(lang, '主力銀行戶口', 'Primary Bank Account');
      const bankName = String(fd.get('bankName') || fallbackName).trim();
      if (bankName) {
        const accType = matchedPreset?.type === 'wallet' ? 'wallet' : 'bank';
        const bankBalance = financeMoney(parseFormAmount(fd.get('bankBalance'), 0, { allowNegative: true }));
        const bankAcc = {
          id: createUniqueId('acc'),
          name: bankName,
          type: accType as 'bank' | 'wallet',
          balance: bankBalance,
          currency: matchedPreset?.defaultCurrency || 'HKD',
          icon: accType === 'wallet' ? 'wallet' : 'bank',
          groupId: accType === 'wallet' ? 'grp_wallet' : 'grp_bank',
          updatedAt: new Date().toISOString(),
        };
        state.accounts.push(bankAcc);
        registerBaseAccount(state, bankAcc);
      }
    }

    const octVal = parseFormAmount(fd.get('octopusBalance'), 0);
    if (Number.isFinite(octVal) && octVal > 0) {
      const oct = {
        id: createUniqueId('acc'),
        name: tr(lang, '八達通 Octopus', 'Octopus'),
        type: 'wallet' as const,
        balance: financeMoney(octVal),
        currency: 'HKD',
        icon: 'wallet',
        groupId: 'grp_wallet',
        updatedAt: new Date().toISOString(),
      };
      state.accounts.push(oct);
      registerBaseAccount(state, oct);
    }

    const picked = fd.getAll('pickCards').map((v) => Number(v));
    for (const idx of picked) {
      const tpl = HK_CARD_CATALOG[idx];
      if (!tpl) continue;
      const card = {
        id: createUniqueId('cc'),
        bank: tpl.bank,
        name: tpl.name,
        last4: '0000',
        limit: 50000,
        statementDay: 18,
        dueDay: 12,
        billedAmount: 0,
        unbilledAmount: 0,
        prepaidBalance: 0,
        rebateBalance: 0,
        milesBalance: 0,
        rewardUnit: tpl.rewardUnit,
        baseRate: tpl.baseRate,
        hkdPerMile: tpl.hkdPerMile,
        fxFeeRate: tpl.fxFeeRate,
        theme: tpl.theme,
        rules: tpl.defaultRules.map((r) => ({ ...r, id: createUniqueId('rule') })),
        updatedAt: new Date().toISOString(),
      };
      state.creditCards.push(card);
      registerBaseCard(state, card);
    }
  }

  const budget = financeMoney(parseFormAmount(fd.get('monthlyBudget'), 0));
  if (budget > 0) {
    state.budgets.monthlyTotal = budget;
    state.budgets.updatedAt = new Date().toISOString();
  }
  state.onboardingCompleted = true;
}
