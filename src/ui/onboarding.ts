import type { LedgerState } from '../types/ledger.ts';
import { HK_CARD_CATALOG } from '../core/cards.ts';
import { createUniqueId, escapeHtml, financeMoney } from '../core/money.ts';
import { registerBaseAccount, registerBaseCard } from '../core/ledger.ts';

export function renderOnboardingView(state: LedgerState): string {
  return `
    <div class="stack-lg" style="max-width:640px;margin:12px auto">
      <div class="hero-card">
        <div class="row-gap" style="margin-bottom:8px">
          <div class="brand-mark" style="width:42px;height:42px;border-radius:11px"><img class="brand-mark-img" src="./icons/icon-192.png" alt="LookUp$ 睇數" /></div>
          <div>
            <div class="hero-label">歡迎使用 LookUp$ 睇數 v4.5</div>
            <div style="font-size:11.5px;color:var(--text-on-hero-muted)">記賬．卡數．股票．個人理財．睇實自己盤數</div>
          </div>
        </div>
        <h1 style="margin:6px 0 8px;font-size:23px;font-weight:800">60 秒建立你的香港個人帳本</h1>
        <p style="margin:0;font-size:13px;color:var(--text-on-hero-muted)">所有資料只儲存於本機 IndexedDB，支援離線操作、個人雲端端對端加密備份及零追蹤私隱保護。</p>
      </div>

      <form id="onboarding-form" class="card stack-md">
        <h2 class="section-title">第一步：建立主力戶口與期初餘額</h2>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">主力銀行戶口名稱</span>
            <input class="input" name="bankName" value="HSBC 綜合理財" required />
          </label>
          <label class="field">
            <span class="field-label">現時結餘 (HKD)</span>
            <input class="input tabular-nums" name="bankBalance" type="number" step="0.01" value="50000" required />
          </label>
        </div>
        <label class="field">
          <span class="field-label">八達通／常用錢包結餘 (HKD，留空略過)</span>
          <input class="input tabular-nums" name="octopusBalance" type="number" step="0.01" value="500" />
        </label>

        <h2 class="section-title" style="margin-top:6px">第二步：勾選常用香港信用卡（可複選）</h2>
        <div class="grid-2">
          ${HK_CARD_CATALOG.slice(0, 4)
            .map(
              (c, i) => `
            <label class="card" style="padding:12px;display:flex;align-items:center;gap:10px;cursor:pointer">
              <input type="checkbox" name="pickCards" value="${i}" ${i === 0 ? 'checked' : ''} />
              <div>
                <div style="font-size:13px;font-weight:700">${escapeHtml(c.name)}</div>
                <div class="muted">${c.rewardUnit === '飛行里數' ? `$${c.hkdPerMile}/里` : `基本 ${(c.baseRate * 100).toFixed(1)}%`}</div>
              </div>
            </label>`
            )
            .join('')}
        </div>

        <h2 class="section-title" style="margin-top:6px">第三步：設定每月總消費預算（選填）</h2>
        <label class="field">
          <span class="field-label">每月總預算上限 (HKD)</span>
          <input class="input tabular-nums" name="monthlyBudget" type="number" step="100" value="15000" />
        </label>

        <div class="row-gap" style="margin-top:6px">
          <button type="submit" class="btn btn-primary" style="flex:1">完成設定並開始記帳</button>
          <button type="button" class="btn btn-secondary" data-action="load-demo">先載入示範帳本體驗</button>
        </div>
        ${state.transactions.length === 0 ? `<button type="button" class="btn btn-secondary btn-block" data-action="goto-import">已有 v3.0 備份或加密 Vault？直接還原</button>` : ''}
      </form>
    </div>
  `;
}

export function applyOnboardingForm(state: LedgerState, form: HTMLFormElement): void {
  const fd = new FormData(form);
  const bankName = String(fd.get('bankName') || '主力銀行戶口').trim();
  const bankBalance = financeMoney(Number(fd.get('bankBalance') || 0));
  const bankAcc = {
    id: createUniqueId('acc'),
    name: bankName,
    type: 'bank' as const,
    balance: bankBalance,
    currency: 'HKD',
    icon: 'bank',
    groupId: 'grp_bank',
  };
  state.accounts.push(bankAcc);
  registerBaseAccount(state, bankAcc);

  const octVal = Number(fd.get('octopusBalance') || 0);
  if (Number.isFinite(octVal) && octVal > 0) {
    const oct = {
      id: createUniqueId('acc'),
      name: '八達通 Octopus',
      type: 'wallet' as const,
      balance: financeMoney(octVal),
      currency: 'HKD',
      icon: 'wallet',
      groupId: 'grp_wallet',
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
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);
  }

  const budget = financeMoney(Number(fd.get('monthlyBudget') || 0));
  if (budget > 0) state.budgets.monthlyTotal = budget;
  state.onboardingCompleted = true;
}
