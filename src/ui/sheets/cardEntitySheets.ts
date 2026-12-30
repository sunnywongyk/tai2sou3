import type { LedgerState, RewardUnit } from '../../types/ledger.ts';
import type { AppContext } from './sheetManager.ts';
import {
  type AppLanguage,
  displayBankName,
  displayCardName,
  displayCategory,
  displayCurrencyName,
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
  commitTransaction,
  deleteCardSafely,
  manualStatementRollover,
  registerBaseCard,
  settleInstallmentPlanEarly,
} from '../../core/ledger.ts';
import {
  HK_CARD_CATALOG,
  recommendBestCards,
  reorderCreditCards,
  stripBankPrefixFromCardName,
} from '../../core/cards.ts';
import { computeReconcileSummary } from '../../core/reconcile.ts';
import { processDueSchedules } from '../../core/recurring.ts';
import { svgIcon } from '../icons.ts';
import { openReconcileSheet } from './portfolioEntitySheets.ts';

function formatCardName(name: string, lang: AppLanguage): string {
  const mapped = displayCardName(name, lang);
  if (lang === 'en' && mapped === '銀聯雙幣白金卡') return 'UnionPay Dual Currency Platinum';
  return mapped;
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


export function openCardAdvisorSheet(
  ctx: AppContext,
  onPickCardToRecord?: (cardId: string, amountOrig: number, currency: string, category: string, merchant: string) => void,
  prefill?: { amount?: number; currency?: string; category?: string; merchant?: string },
  onBack?: () => void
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
        `<option value="${c.code}" ${c.code === initCcy ? 'selected' : ''}>${
          lang === 'en' ? c.code : `${c.code} ${escapeHtml(displayCurrencyName(c.code, c.name, lang))}`
        }</option>`
    )
    .join('');

  const backHeaderBtnHtml = onBack
    ? `<button type="button" class="btn btn-sm btn-secondary" data-adv-back style="border-radius:999px;padding:4px 10px;font-size:11.5px">${tr(lang, '返回記帳', 'Back')}</button>`
    : '';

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
              <span class="field-label">${tr(lang, '商戶關鍵字（選填）', 'Merchant (Optional)')}</span>
              <input class="input" data-adv-merch placeholder="${tr(lang, '如：百佳、Starbucks', 'e.g. PARKnSHOP, Starbucks')}" value="${escapeHtml(initMerch)}" />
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
      if (onBack) {
        panel.querySelector('[data-adv-back]')?.addEventListener('click', () => onBack());
        panel.querySelector('[data-sheet-close]')?.addEventListener(
          'click',
          (ev) => {
            ev.preventDefault();
            ev.stopImmediatePropagation();
            onBack();
          },
          true
        );
      }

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
    },
    backHeaderBtnHtml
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
              <div class="row-between muted tabular-nums" style="font-size:11px;gap:6px;margin-top:2px">
                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(displayBankName(c.bank, lang))} · ${tr(lang, `還款 ${c.dueDay} 號`, `Due ${c.dueDay}`)}</span>
                <strong style="flex-shrink:0;white-space:nowrap;color:var(--text-primary)">$${debt.toLocaleString('en-HK', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</strong>
              </div>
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



