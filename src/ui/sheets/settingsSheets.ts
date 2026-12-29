import type { LedgerState, RecurringFrequency, RecurringTransaction } from '../../types/ledger.ts';
import type { AppContext } from './sheetManager.ts';
import {
  ALL_CURRENCIES,
  createUniqueId,
  escapeHtml,
  financeMoney,
  formatMoney,
  getLocalDateStr,
  parseFormAmount,
} from '../../core/money.ts';
import {
  collectReferencedAttachmentIds,
  type LocalSnapshotRecord,
  type StorageHealthReport,
} from '../../core/storage.ts';
import { processDueSchedules, saveRecurringSchedule } from '../../core/recurring.ts';
import { hashPin, verifyPin } from '../../core/crypto.ts';
import { buildEncryptedCloudVault, computeStateFingerprint, inspectAndImportVault, mergeVaultStates } from '../../core/cloudSync.ts';
import {
  DEFAULT_FEATURE_TOGGLES,
  applyFeatureTogglePreset,
  buildDeidentifiedDiagnostics,
  findDuplicateAccounts,
  isFeatureEnabled,
  renameMainCategory,
  restoreDeletedTransaction,
  type FeaturePresetId,
  type FeatureToggleKey,
} from '../../core/ledger.ts';
import { fetchLiveFxRates } from '../../core/liveFx.ts';
import { parsePaymentNotificationText } from '../../core/notificationParser.ts';
import { importStatementCsv, previewStatementCsv, type CsvBankPreset } from '../../core/reconcile.ts';
import {
  getBoundVaultFilename,
  getPlatformCapabilities,
  hasBoundVaultHandle,
  saveVaultToPersonalCloud,
} from '../../platform/bridge.ts';
import { svgIcon } from '../icons.ts';
import { openEditAccountSheet } from './entitySheets.ts';

export function openBudgetAndSinkingSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const cats = Object.keys(s.customCategories);
  ctx.openSheet(
    '每月預算、分類結轉與年度儲備基金',
    `
      <div class="stack-md">
        <form id="sheet-budget-form" class="stack-sm">
          <label class="field">
            <span class="field-label">每月總消費預算 (HKD)</span>
            <input class="input tabular-nums" name="monthlyTotal" type="text" inputmode="none" data-open-calc value="${s.budgets.monthlyTotal > 0 ? s.budgets.monthlyTotal : ''}" placeholder="0.00" />
          </label>
          <div class="stack-sm">
            ${cats
              .slice(0, 10)
              .map(
                (c) => `
              <div class="row-between" style="gap:10px">
                <span style="font-size:13px;font-weight:700;min-width:68px">${escapeHtml(c)}</span>
                <input class="input tabular-nums" style="flex:1" name="cat_${escapeHtml(c)}" type="text" inputmode="none" data-open-calc value="${s.budgets.categories[c] || ''}" placeholder="不設限" />
                <label style="font-size:11px;display:flex;align-items:center;gap:4px"><input type="checkbox" name="roll_${escapeHtml(c)}" ${s.budgets.rolloverCategories?.[c] ? 'checked' : ''} /> 結轉</label>
              </div>`
              )
              .join('')}
          </div>
          <button type="submit" class="btn btn-primary btn-block">儲存預算設定</button>
        </form>

        <div class="stack-sm" style="padding-top:12px;border-top:1px solid var(--border-subtle)">
          <strong style="font-size:13px">年度儲備基金（Sinking Funds，如交稅／旅行／保險）</strong>
          ${s.budgets.sinkingFunds
            .map(
              (sf) => `
            <div class="row-between card" style="padding:10px 12px">
              <div>
                <strong style="font-size:13px">${escapeHtml(sf.name)}</strong>
                <div class="muted tabular-nums">已儲 $${sf.savedHKD.toFixed(0)} / 目標 $${sf.targetHKD.toFixed(0)} · 月供 $${sf.monthlyContributionHKD.toFixed(0)}</div>
              </div>
              <button type="button" class="btn btn-sm btn-danger-soft" data-del-sf="${escapeHtml(sf.id)}">刪除</button>
            </div>`
            )
            .join('')}
          <form id="sheet-add-sf" class="stack-sm">
            <input class="input" name="name" required placeholder="目標名稱（如：2027 交稅儲備）" />
            <div class="form-grid-2">
              <input class="input tabular-nums" name="target" type="text" inputmode="none" data-open-calc required placeholder="目標金額 HKD" />
              <input class="input tabular-nums" name="saved" type="text" inputmode="none" data-open-calc value="" placeholder="現已儲備 HKD（選填）" />
            </div>
            <div class="form-grid-2">
              <input class="input tabular-nums" name="monthly" type="text" inputmode="none" data-open-calc required placeholder="每月預留 HKD" />
              <input class="input" name="targetDate" type="date" value="2027-01-31" required />
            </div>
            <button type="submit" class="btn btn-secondary btn-block">+ 新增年度儲備目標</button>
          </form>
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-budget-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        s.budgets.monthlyTotal = Math.max(0, financeMoney(parseFormAmount(fd.get('monthlyTotal'), 0)));
        const nextCats: Record<string, number> = {};
        const nextRoll: Record<string, boolean> = {};
        for (const c of cats.slice(0, 10)) {
          const v = parseFormAmount(fd.get(`cat_${c}`), 0);
          if (v > 0) nextCats[c] = financeMoney(v);
          if (fd.get(`roll_${c}`) === 'on') nextRoll[c] = true;
        }
        s.budgets.categories = nextCats;
        s.budgets.rolloverCategories = nextRoll;
        s.budgets.updatedAt = new Date().toISOString();
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast('已更新每月預算與結轉規則');
      });

      panel.querySelectorAll<HTMLElement>('[data-del-sf]').forEach((b) => {
        b.addEventListener('click', async () => {
          const sfId = b.dataset.delSf || '';
          s.budgets.sinkingFunds = s.budgets.sinkingFunds.filter((x) => x.id !== sfId);
          if (sfId) {
            s.entityTombstones = { ...(s.entityTombstones || {}), [`sf:${sfId}`]: new Date().toISOString() };
          }
          s.budgets.updatedAt = new Date().toISOString();
          await ctx.persist();
          openBudgetAndSinkingSheet(ctx);
          ctx.render();
        });
      });

      panel.querySelector<HTMLFormElement>('#sheet-add-sf')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const nowIso = new Date().toISOString();
        s.budgets.sinkingFunds.push({
          id: createUniqueId('sf'),
          name: String(fd.get('name') || '').trim(),
          targetHKD: financeMoney(parseFormAmount(fd.get('target'), 0)),
          savedHKD: financeMoney(parseFormAmount(fd.get('saved'), 0)),
          monthlyContributionHKD: financeMoney(parseFormAmount(fd.get('monthly'), 0)),
          targetDate: String(fd.get('targetDate') || '2027-01-31'),
          updatedAt: nowIso,
        });
        s.budgets.updatedAt = nowIso;
        await ctx.persist();
        openBudgetAndSinkingSheet(ctx);
        ctx.render();
        ctx.showToast('已新增年度儲備基金目標');
      });
    }
  );
}

export function openRecurringSheet(ctx: AppContext, editItem?: RecurringTransaction): void {
  const s = ctx.getState();
  const srcOpts = [
    ...s.accounts
      .filter((a) => a.type !== 'loan')
      .map((a) => `<option value="acc:${escapeHtml(a.id)}" ${editItem?.accountRef === `acc:${a.id}` ? 'selected' : ''}>${escapeHtml(a.name)}</option>`),
    ...s.creditCards.map((c) => `<option value="card:${escapeHtml(c.id)}" ${editItem?.accountRef === `card:${c.id}` ? 'selected' : ''}>[信用卡] ${escapeHtml(c.name)}</option>`),
  ].join('');

  ctx.openSheet(
    editItem ? `編輯定期交易 · ${editItem.title}` : '新增定期交易排程',
    `
      <form id="sheet-rec-form" class="stack-sm">
        <label class="field"><span class="field-label">名稱</span><input class="input" name="title" required value="${escapeHtml(editItem?.title || '')}" placeholder="例如：屋租、Netflix、每日咖啡" /></label>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">金額 (HKD)</span><input class="input tabular-nums" name="amount" type="text" inputmode="none" data-open-calc placeholder="0.00" required value="${editItem && editItem.amountOriginal > 0 ? editItem.amountOriginal : ''}" /></label>
          <label class="field">
            <span class="field-label">重複頻率</span>
            <select class="select" name="frequency">
              ${(['每日', '每週', '每月', '每年'] as RecurringFrequency[])
                .map((f) => `<option value="${f}" ${(editItem?.frequency || '每月') === f ? 'selected' : ''}>${f}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">下次入帳日期</span><input class="input" name="nextDate" type="date" value="${escapeHtml(editItem?.nextDate || getLocalDateStr())}" required /></label>
          <label class="field">
            <span class="field-label">結束方式</span>
            <select class="select" name="endMode">
              <option value="indefinite" ${(editItem?.endMode || 'indefinite') === 'indefinite' ? 'selected' : ''}>無限期</option>
              <option value="count" ${editItem?.endMode === 'count' ? 'selected' : ''}>指定重覆次數</option>
              <option value="date" ${editItem?.endMode === 'date' ? 'selected' : ''}>指定結束日期</option>
            </select>
          </label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">重覆次數（選填）</span><input class="input tabular-nums" name="totalCount" type="number" min="1" value="${editItem?.totalCount || 12}" /></label>
          <label class="field"><span class="field-label">結束日期（選填）</span><input class="input" name="endDate" type="date" value="${escapeHtml(editItem?.endDate || '')}" /></label>
        </div>
        <label class="field"><span class="field-label">付款／入帳來源</span><select class="select" name="accountRef">${srcOpts}</select></label>
        ${editItem ? `<div class="muted">目前月底日期錨點：每月 ${editItem.dayOfMonth} 號（若不改日期會自動保留）</div>` : ''}
        <button type="submit" class="btn btn-primary btn-block">${editItem ? '儲存修改' : '建立定期交易'}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-rec-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const amt = financeMoney(parseFormAmount(fd.get('amount'), 0));
        const ref = String(fd.get('accountRef') || '');
        const accName = ref.startsWith('card:')
          ? s.creditCards.find((c) => c.id === ref.slice(5))?.name || ''
          : s.accounts.find((a) => a.id === ref.slice(4))?.name || '';
        const endMode = String(fd.get('endMode') || 'indefinite') as 'indefinite' | 'count' | 'date';
        const res = saveRecurringSchedule(s, {
          id: editItem?.id,
          title: String(fd.get('title') || ''),
          amount: amt,
          amountOriginal: amt,
          originalCurrency: editItem?.originalCurrency || 'HKD',
          frequency: String(fd.get('frequency') || '每月') as RecurringFrequency,
          nextDate: String(fd.get('nextDate') || getLocalDateStr()),
          category: editItem?.category || '居住',
          flowType: editItem?.flowType || 'expense',
          type: editItem?.type || 'expense',
          accountRef: ref,
          accountName: accName,
          endMode,
          indefinite: endMode === 'indefinite',
          totalCount: endMode === 'count' ? parseInt(String(fd.get('totalCount') || '12'), 10) : 0,
          endDate: endMode === 'date' ? String(fd.get('endDate') || '') : '',
          enabled: true,
        });
        if (!res.ok) {
          ctx.showToast(res.error || '儲存失敗', { isError: true });
          return;
        }
        processDueSchedules(s);
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(editItem ? '已更新定期交易排程' : '已建立定期交易排程');
      });
    }
  );
}

export function openCategoriesManagerSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const renderSection = (flow: 'expense' | 'income', map: Record<string, string[]>) =>
    Object.entries(map)
      .map(
        ([cat, subs]) => `
        <div class="card stack-sm" style="padding:10px 12px;gap:8px">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <strong>${escapeHtml(cat)} <span class="badge">${flow === 'income' ? '收入' : '支出'}</span></strong>
            <div class="row-gap" style="gap:6px">
              <button type="button" class="btn btn-sm btn-secondary" data-rename-cat="${flow}|${escapeHtml(cat)}">重命名</button>
              <button type="button" class="btn btn-sm btn-danger-soft" data-del-cat="${flow}|${escapeHtml(cat)}">刪除</button>
            </div>
          </div>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px">
            ${
              subs.length
                ? subs
                    .map(
                      (sub) => `
                  <span class="badge" style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px">
                    <span>${escapeHtml(sub)}</span>
                    <button type="button" data-del-subcat="${flow}|${escapeHtml(cat)}|${escapeHtml(sub)}" aria-label="刪除子分類 ${escapeHtml(sub)}" style="background:none;border:0;color:var(--danger);cursor:pointer;padding:0;line-height:1;display:inline-flex">${svgIcon('close', 'xs')}</button>
                  </span>`
                    )
                    .join('')
                : `<span class="muted">無子分類</span>`
            }
          </div>
          <form class="row-gap" style="gap:6px" data-add-subcat-form="${flow}|${escapeHtml(cat)}">
            <input class="input" name="newSub" placeholder="新增「${escapeHtml(cat)}」子分類..." style="flex:1;padding:6px 10px" required />
            <button type="submit" class="btn btn-sm btn-secondary">+ 加入</button>
          </form>
        </div>`
      )
      .join('');

  ctx.openSheet(
    '自訂主分類與子分類管理',
    `
      <div class="stack-md">
        <form id="sheet-add-cat" class="stack-sm">
          <div class="form-grid-2">
            <select class="select" name="flow">
              <option value="expense">支出分類</option>
              <option value="income">收入分類</option>
            </select>
            <input class="input" name="mainCat" required placeholder="主分類名稱（如：寵物）" />
          </div>
          <input class="input" name="subCats" placeholder="子分類（以逗號分隔，如：糧食, 醫療）" />
          <button type="submit" class="btn btn-primary btn-block">+ 新增／追加分類</button>
        </form>
        <div class="stack-sm">
          ${renderSection('expense', s.customCategories)}
          ${renderSection('income', s.customIncomeCategories)}
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-add-cat')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const flow = fd.get('flow') === 'income' ? 'income' : 'expense';
        const mainCat = String(fd.get('mainCat') || '').trim();
        const subs = String(fd.get('subCats') || '')
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean);
        const map = flow === 'income' ? s.customIncomeCategories : s.customCategories;
        map[mainCat] = [...new Set([...(map[mainCat] || []), ...subs])];
        await ctx.persist();
        openCategoriesManagerSheet(ctx);
        ctx.showToast(`已更新分類「${mainCat}」`);
      });

      panel.querySelectorAll<HTMLFormElement>('[data-add-subcat-form]').forEach((f) => {
        f.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const [flow, cat] = (f.dataset.addSubcatForm || '').split('|');
          const fd = new FormData(f);
          const newSub = String(fd.get('newSub') || '').trim();
          if (!newSub) return;
          const map = flow === 'income' ? s.customIncomeCategories : s.customCategories;
          map[cat] = [...new Set([...(map[cat] || []), newSub])];
          await ctx.persist();
          openCategoriesManagerSheet(ctx);
          ctx.showToast(`已新增子分類「${cat} · ${newSub}」`);
        });
      });

      panel.querySelectorAll<HTMLElement>('[data-del-subcat]').forEach((b) => {
        b.addEventListener('click', async () => {
          const [flow, cat, sub] = (b.dataset.delSubcat || '').split('|');
          const map = flow === 'income' ? s.customIncomeCategories : s.customCategories;
          if (!map[cat]) return;
          map[cat] = map[cat].filter((x) => x !== sub);
          await ctx.persist();
          openCategoriesManagerSheet(ctx);
          ctx.showToast(`已刪除子分類「${sub}」`);
        });
      });

      panel.querySelectorAll<HTMLElement>('[data-rename-cat]').forEach((b) => {
        b.addEventListener('click', () => {
          const [flowRaw, oldName] = (b.dataset.renameCat || '').split('|');
          const flow = flowRaw === 'income' ? 'income' : 'expense';
          ctx.openSheet(
            `重命名主分類 · ${oldName}`,
            `
              <form id="sheet-rename-cat-form" class="stack-md">
                <p class="muted" style="margin:0">所有使用「${escapeHtml(oldName)}」的歷史交易、拆單項目、預算與定期排程將會自動同步更新。</p>
                <label class="field">
                  <span class="field-label">新分類名稱</span>
                  <input class="input" name="newName" value="${escapeHtml(oldName)}" required />
                </label>
                <button type="submit" class="btn btn-primary btn-block">確認重命名</button>
              </form>
            `,
            (rPanel) => {
              rPanel.querySelector<HTMLFormElement>('#sheet-rename-cat-form')?.addEventListener('submit', async (ev) => {
                ev.preventDefault();
                const nextName = String(new FormData(ev.target as HTMLFormElement).get('newName') || '').trim();
                const res = renameMainCategory(ctx.getState(), flow, oldName, nextName);
                if (!res.ok) {
                  ctx.showToast(res.error || '重命名失敗', { isError: true });
                  return;
                }
                await ctx.persist();
                ctx.render();
                openCategoriesManagerSheet(ctx);
                ctx.showToast(`已將「${oldName}」改名為「${nextName}」（同步更新 ${res.updatedTxCount || 0} 筆交易）`);
              });
            }
          );
        });
      });

      panel.querySelectorAll<HTMLElement>('[data-del-cat]').forEach((b) => {
        b.addEventListener('click', async () => {
          const [flowRaw, name] = (b.dataset.delCat || '').split('|');
          const flow = flowRaw === 'income' ? 'income' : 'expense';
          const map = flow === 'income' ? s.customIncomeCategories : s.customCategories;
          if (Object.keys(map).length <= 1) {
            ctx.showToast('至少須保留一個主分類', { isError: true });
            return;
          }
          const fallback = Object.keys(map).find((k) => k === '其他' && k !== name) || Object.keys(map).find((k) => k !== name) || '其他';
          const affected = s.transactions.filter((t) => (flow === 'income' ? t.type === 'income' : t.type === 'expense') && t.category === name).length;
          ctx.openConfirmSheet({
            title: `確定刪除主分類「${name}」？`,
            message: affected > 0 ? `共有 ${affected} 筆歷史交易使用此分類，刪除後將安全歸類至「${fallback}」。` : '刪除後可隨時重新新增。',
            confirmLabel: '確認刪除',
            danger: true,
            onConfirm: async () => {
              if (affected > 0) {
                for (const t of s.transactions) {
                  if ((flow === 'income' ? t.type === 'income' : t.type === 'expense') && t.category === name) {
                    t.category = fallback;
                  }
                }
              }
              delete map[name];
              if (flow === 'expense') delete s.budgets.categories[name];
              await ctx.persist();
              ctx.render();
              openCategoriesManagerSheet(ctx);
              ctx.showToast(`已刪除分類「${name}」`);
            },
          });
        });
      });
    }
  );
}

export function openTemplatesManagerSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const srcOpts = [
    ...s.accounts.filter((a) => a.type !== 'loan').map((a) => `<option value="acc:${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`),
    ...s.creditCards.map((c) => `<option value="card:${escapeHtml(c.id)}">[信用卡] ${escapeHtml(c.name)}</option>`),
  ].join('');
  ctx.openSheet(
    '常用快速記帳範本管理',
    `
      <div class="stack-md">
        <div class="stack-sm">
          ${
            s.quickTemplates.length === 0
              ? `<div class="muted">暫無自訂範本。新增後會在總覽頁顯示一鍵記帳膠囊。</div>`
              : s.quickTemplates
                  .map(
                    (t) => `
                <div class="row-between card" style="padding:10px 12px">
                  <div>
                    <strong>${escapeHtml(t.name)}</strong>
                    <div class="muted">${escapeHtml(t.title)} · ${escapeHtml(t.category)} · $${t.amountOriginal}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-danger-soft" data-del-tpl="${escapeHtml(t.id)}">刪除</button>
                </div>`
                  )
                  .join('')
          }
        </div>
        <form id="sheet-add-tpl" class="stack-sm" style="padding-top:10px;border-top:1px solid var(--border-subtle)">
          <strong style="font-size:13px">+ 新增常用範本</strong>
          <div class="form-grid-2">
            <input class="input" name="name" required placeholder="按鈕短名（如：早餐咖啡）" />
            <input class="input tabular-nums" name="amount" type="text" inputmode="none" data-open-calc required placeholder="預設金額 HKD" />
          </div>
          <div class="form-grid-2">
            <input class="input" name="title" required placeholder="商戶／描述" />
            <select class="select" name="category">${Object.keys(s.customCategories).map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}</select>
          </div>
          <select class="select" name="accountRef">${srcOpts}</select>
          <button type="submit" class="btn btn-primary btn-block">新增範本</button>
        </form>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-del-tpl]').forEach((b) => {
        b.addEventListener('click', async () => {
          const tplId = b.dataset.delTpl || '';
          s.quickTemplates = s.quickTemplates.filter((t) => t.id !== tplId);
          if (tplId) {
            s.entityTombstones = { ...(s.entityTombstones || {}), [`tpl:${tplId}`]: new Date().toISOString() };
          }
          await ctx.persist();
          openTemplatesManagerSheet(ctx);
          ctx.render();
        });
      });
      panel.querySelector<HTMLFormElement>('#sheet-add-tpl')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        s.quickTemplates.push({
          id: createUniqueId('tpl'),
          name: String(fd.get('name') || '').trim(),
          flowType: 'expense',
          title: String(fd.get('title') || '').trim(),
          category: String(fd.get('category') || '飲食'),
          amountOriginal: financeMoney(parseFormAmount(fd.get('amount'), 0)),
          originalCurrency: 'HKD',
          accountRef: String(fd.get('accountRef') || ''),
          updatedAt: new Date().toISOString(),
        });
        await ctx.persist();
        openTemplatesManagerSheet(ctx);
        ctx.render();
        ctx.showToast('已新增常用記帳範本');
      });
    }
  );
}

export function openBrokersFeeSheet(ctx: AppContext): void {
  const s = ctx.getState();
  ctx.openSheet(
    '券商港股／美股專屬費率管理',
    `
      <div class="stack-md">
        <form id="sheet-add-broker-form" class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <strong style="font-size:13px">+ 新增自訂券商</strong>
          <label class="field">
            <span class="field-label">券商名稱</span>
            <input class="input" name="newBrokerName" required placeholder="例如：輝立證券 Phillip / uSMART 盈立 / Charles Schwab" />
          </label>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">港股平台費 (HKD)</span><input class="input tabular-nums" name="newHkPlat" type="text" inputmode="none" data-open-calc value="15" placeholder="15" /></label>
            <label class="field"><span class="field-label">港股最低佣金 (HKD)</span><input class="input tabular-nums" name="newHkMinComm" type="text" inputmode="none" data-open-calc value="" placeholder="0" /></label>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">美股每股佣金 (USD)</span><input class="input tabular-nums" name="newUsShare" type="number" step="0.0001" min="0" value="0.0049" /></label>
            <label class="field"><span class="field-label">美股最低佣金 (USD)</span><input class="input tabular-nums" name="newUsMin" type="number" step="0.01" min="0" value="0.99" /></label>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">新增自訂券商</button>
        </form>

        <form id="sheet-brokers-form" class="stack-md">
          ${s.brokers
            .map((b) => {
              const u = b.usFeeProfile || {};
              return `
              <section class="card stack-sm" style="padding:12px">
                <div class="row-between">
                  <strong>${escapeHtml(b.name)}${b.isDefault ? '' : ' <span class="badge accent">自訂</span>'}</strong>
                  ${!b.isDefault ? `<button type="button" class="btn btn-sm btn-danger-soft" data-del-broker="${escapeHtml(b.id)}">刪除</button>` : ''}
                </div>
                <div class="form-grid-2">
                  <label class="field"><span class="field-label">港股平台費 (HKD)</span><input class="input tabular-nums" name="hk_plat_${escapeHtml(b.id)}" type="number" step="0.01" value="${b.platformFee}" /></label>
                  <label class="field"><span class="field-label">美股每股佣金 (USD)</span><input class="input tabular-nums" name="us_share_${escapeHtml(b.id)}" type="number" step="0.0001" value="${u.perShareFee ?? 0}" /></label>
                </div>
                <div class="form-grid-2">
                  <label class="field"><span class="field-label">美股最低佣金 (USD)</span><input class="input tabular-nums" name="us_min_${escapeHtml(b.id)}" type="number" step="0.01" value="${u.minCommission ?? 0}" /></label>
                  <label class="field"><span class="field-label">美股單筆上限 (%)</span><input class="input tabular-nums" name="us_cap_${escapeHtml(b.id)}" type="number" step="0.01" value="${u.maxPctOfNotional ? (u.maxPctOfNotional * 100).toFixed(2) : ''}" placeholder="如 0.5" /></label>
                </div>
              </section>`;
            })
            .join('')}
          <button type="submit" class="btn btn-primary btn-block">儲存所有券商費率</button>
        </form>
      </div>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-add-broker-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const name = String(fd.get('newBrokerName') || '').trim();
        if (!name) return;
        const hkPlat = Math.max(0, parseFormAmount(fd.get('newHkPlat'), 0));
        const hkMinComm = Math.max(0, parseFormAmount(fd.get('newHkMinComm'), 0));
        const usShare = Math.max(0, parseFormAmount(fd.get('newUsShare'), 0, { precision: 6 }));
        const usMin = Math.max(0, parseFormAmount(fd.get('newUsMin'), 0));
        s.brokers.push({
          id: createUniqueId('brk'),
          name,
          platformFee: hkPlat,
          minComm: hkMinComm,
          commRate: hkMinComm > 0 ? 0.0003 : 0,
          stampRate: 0.001,
          levyRate: 0.000085,
          isDefault: false,
          usFeeProfile: {
            configured: true,
            perShareFee: usShare,
            minCommission: usMin,
            platformFee: 0,
            maxPctOfNotional: 0.005,
          },
        });
        await ctx.persist();
        ctx.render();
        openBrokersFeeSheet(ctx);
        ctx.showToast(`已新增自訂券商「${name}」`);
      });

      panel.querySelectorAll<HTMLElement>('[data-del-broker]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const brokerId = btn.dataset.delBroker || '';
          const inUse = s.accounts.some((a) => a.brokerId === brokerId);
          if (inUse) {
            ctx.showToast('尚有證券戶口套用此券商費率，請先切換該戶口的券商再刪除', { isError: true });
            return;
          }
          s.brokers = s.brokers.filter((b) => b.id !== brokerId);
          await ctx.persist();
          ctx.render();
          openBrokersFeeSheet(ctx);
          ctx.showToast('已刪除自訂券商');
        });
      });

      panel.querySelector<HTMLFormElement>('#sheet-brokers-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        for (const b of s.brokers) {
          b.platformFee = Math.max(0, parseFormAmount(fd.get(`hk_plat_${b.id}`), 0));
          const capPct = parseFormAmount(fd.get(`us_cap_${b.id}`), 0);
          b.usFeeProfile = {
            ...(b.usFeeProfile || {}),
            configured: true,
            perShareFee: Math.max(0, parseFormAmount(fd.get(`us_share_${b.id}`), 0, { precision: 6 })),
            minCommission: Math.max(0, parseFormAmount(fd.get(`us_min_${b.id}`), 0)),
            maxPctOfNotional: capPct > 0 ? capPct / 100 : 0,
          };
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.showToast('已更新券商港股與美股費率設定');
      });
    }
  );
}

export function openFxSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const codes = ['USD', 'CNY', 'JPY', 'EUR', 'GBP', 'CHF', 'AUD', 'CAD', 'SGD'];
  ctx.openSheet(
    '即時匯率同步與手動鎖定（1 外幣 → HKD）',
    `
      <div class="stack-md">
        <div class="row-between">
          <span class="muted">上次同步：${s.fxUpdatedAt ? s.fxUpdatedAt.replace('T', ' ').slice(0, 16) : '內建離線匯率'}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-sync-live-fx>${svgIcon('globe', 'xs')}<span>立即同步即時匯率</span></button>
        </div>
        <form id="sheet-fx-form" class="stack-sm">
          <p class="muted" style="margin:0">填入數值即鎖定該幣種（同步即時匯率時不會覆蓋）；留空則跟隨自動匯率。</p>
          ${codes
            .map(
              (c) => `
            <div class="row-between" style="gap:10px">
              <strong style="min-width:52px">${c}</strong>
              <input class="input tabular-nums" name="fx_${c}" type="number" step="0.0001" value="${s.fxManualOverrides[c] || ''}" placeholder="參考：${(s.fxRates[c] || 0).toFixed(4)}" />
            </div>`
            )
            .join('')}
          <button type="submit" class="btn btn-primary btn-block">儲存手動匯率鎖定</button>
        </form>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-sync-live-fx]')?.addEventListener('click', async () => {
        const res = await fetchLiveFxRates(s);
        if (!res.ok) {
          ctx.showToast(res.error || '同步失敗', { isError: true });
          return;
        }
        await ctx.persist();
        openFxSheet(ctx);
        ctx.render();
        ctx.showToast(
          `已更新 ${res.updatedCount} 種匯率${res.skippedLocked.length ? `（已保留鎖定：${res.skippedLocked.join(', ')}）` : ''}`
        );
      });

      panel.querySelector<HTMLFormElement>('#sheet-fx-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        for (const c of codes) {
          const val = Number(fd.get(`fx_${c}`) || 0);
          if (val > 0) s.fxManualOverrides[c] = val;
          else delete s.fxManualOverrides[c];
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast('已更新手動匯率鎖定設定');
      });
    }
  );
}

export function openPinSetupSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const hasExisting = Boolean(s.security.pinEnabled && s.security.pinHash);
  ctx.openSheet(
    hasExisting ? '更改安全密碼鎖與閒置時間' : '設定安全密碼鎖與閒置自動上鎖',
    `
      <form id="sheet-pin-form" class="stack-md">
        ${
          hasExisting
            ? `<label class="field"><span class="field-label">請先輸入目前 6 位數字密碼</span><input class="input mono" name="currentPin" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="目前 6 位數字" /></label>`
            : ''
        }
        <label class="field"><span class="field-label">${hasExisting ? '輸入新 6 位數字密碼' : '輸入 6 位數字密碼'}</span><input class="input mono" name="pin1" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="6 位數字" /></label>
        <label class="field"><span class="field-label">再次確認 6 位數字密碼</span><input class="input mono" name="pin2" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="再次輸入" /></label>
        <label class="field">
          <span class="field-label">閒置／背景自動上鎖時間（分鐘，0 = 僅啟動時鎖）</span>
          <input class="input tabular-nums" name="autoLock" type="number" min="0" max="60" value="${s.security.autoLockMinutes ?? 5}" />
        </label>
        <p class="muted" style="margin:0">安全說明：密碼經 PBKDF2-SHA256（150,000 次疊代）雜湊保護，用以提供本機 App 介面解鎖防護。</p>
        <button type="submit" class="btn btn-primary btn-block">${hasExisting ? '驗證並更新密碼鎖' : '啟用並儲存密碼鎖'}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-pin-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        if (hasExisting) {
          const cur = String(fd.get('currentPin') || '');
          const ok = await verifyPin(cur, s.security.pinHash, s.security.pinSalt, s.security.pinKdf);
          if (!ok) {
            ctx.showToast('目前密碼不正確，未能更改密碼鎖', { isError: true });
            return;
          }
        }
        const p1 = String(fd.get('pin1') || '');
        const p2 = String(fd.get('pin2') || '');
        if (!/^\d{6}$/.test(p1) || p1 !== p2) {
          ctx.showToast('請輸入兩次相符的 6 位數字密碼', { isError: true });
          return;
        }
        const { hash, salt, kdf } = await hashPin(p1);
        s.security.pinEnabled = true;
        s.security.pinHash = hash;
        s.security.pinSalt = salt;
        s.security.pinKdf = kdf;
        s.security.autoLockMinutes = Math.max(0, parseInt(String(fd.get('autoLock') || '5'), 10));
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(`已啟用 6 位密碼鎖（PBKDF2 保護 · 閒置 ${s.security.autoLockMinutes} 分鐘自動上鎖）`);
      });
    }
  );
}

export function openDisablePinSheet(ctx: AppContext): void {
  const s = ctx.getState();
  ctx.openSheet(
    '停用 App 安全密碼鎖',
    `
      <form id="sheet-disable-pin-form" class="stack-md">
        <p class="muted" style="margin:0">為防止他人趁手機未鎖屏時關閉保護，請先輸入目前的 6 位數字密碼以確認停用。</p>
        <label class="field">
          <span class="field-label">目前 6 位數字密碼</span>
          <input class="input mono" name="currentPin" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="請輸入現行密碼" />
        </label>
        <button type="submit" class="btn btn-danger btn-block">驗證並停用密碼鎖</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-disable-pin-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const cur = String(new FormData(ev.target as HTMLFormElement).get('currentPin') || '');
        const ok = await verifyPin(cur, s.security.pinHash, s.security.pinSalt, s.security.pinKdf);
        if (!ok) {
          ctx.showToast('密碼不正確，未能停用密碼鎖', { isError: true });
          return;
        }
        s.security.pinEnabled = false;
        delete s.security.pinHash;
        delete s.security.pinSalt;
        delete s.security.pinKdf;
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast('已驗證並停用安全密碼鎖');
      });
    }
  );
}

let sessionVaultPassphrase = '';

export function clearSessionVaultPassphrase(): void {
  sessionVaultPassphrase = '';
}

export function openExportEncryptedVaultSheet(ctx: AppContext, rebind = false): void {
  const s = ctx.getState();
  const boundName = getBoundVaultFilename();
  const useExistingBound = hasBoundVaultHandle() && !rebind;
  const receiptCount = s.transactions.filter((t) => Boolean(t.receiptAttachmentId)).length;
  ctx.openSheet(
    '個人雲端端對端加密備份',
    `
      <form id="sheet-vault-exp" class="stack-md">
        <p class="muted" style="margin:0">
          資料將在本機以 AES-GCM-256 加密並存成 <code>.lookupbackup</code> 備份檔，可安全存於 iCloud Drive 或 Google Drive。
        </p>
        ${useExistingBound ? `<div class="badge positive">已綁定雲端檔案：${escapeHtml(boundName || '')}</div>` : ''}
        <label class="field">
          <span class="field-label">加密密碼（至少 4 字元；上鎖或關閉頁籤立即清除記憶體）</span>
          <input class="input" name="pass" type="password" minlength="4" value="${escapeHtml(sessionVaultPassphrase)}" required />
        </label>
        <label class="row-between" style="font-size:13px;cursor:pointer;gap:10px">
          <span>連同本機收據相片一併加密打包（目前 ${receiptCount} 張）</span>
          <input type="checkbox" class="toggle-switch" name="includeAttachments" checked />
        </label>
        <button type="submit" class="btn btn-primary btn-block">${svgIcon('keyLock', 'xs')}<span>${useExistingBound ? '一鍵加密覆寫同步' : '加密並儲存 .lookupbackup'}</span></button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-vault-exp')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const pass = String(fd.get('pass') || '');
        const includeAttachments = fd.get('includeAttachments') === 'on';
        try {
          if (includeAttachments) {
            await ctx.storage.pruneOrphanAttachments(collectReferencedAttachmentIds(s));
          }
          const attachments = includeAttachments ? await ctx.storage.exportAllAttachments() : undefined;
          const out = await buildEncryptedCloudVault(s, pass, attachments);
          const saved = await saveVaultToPersonalCloud(out.filename, out.jsonString, rebind);
          sessionVaultPassphrase = pass;
          s.lastBackupAt = new Date().toISOString();
          s.cloudSync.lastSyncAt = s.lastBackupAt;
          s.cloudSync.unsyncedChangesCount = 0;
          s.cloudSync.lastVaultHash = await computeStateFingerprint(s);
          await ctx.persist('匯出加密備份');
          ctx.closeSheet();
          ctx.render();
          const attNote = attachments && Object.keys(attachments).length > 0 ? `（含 ${Object.keys(attachments).length} 張收據）` : '';
          ctx.showToast(
            saved.mode === 'fs-access'
              ? `已直接加密同步至檔案：${saved.filename}${attNote}`
              : saved.mode === 'capacitor-share' || saved.mode === 'web-share'
              ? `已透過原生分享匯出加密備份：${saved.filename}${attNote}`
              : `已下載加密備份：${saved.filename}${attNote}`
          );
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') return;
          ctx.showToast((err as Error).message, { isError: true });
        }
      });
    }
  );
}

export async function handleVaultFileImport(ctx: AppContext, rawText: string): Promise<void> {
  const confirmRestore = (preview: Awaited<ReturnType<typeof inspectAndImportVault>>) => {
    const local = ctx.getState();
    const hasLocalData = local.transactions.length > 0 || local.accounts.length > 0 || local.creditCards.length > 0;
    const conflictNote = preview.isOlderThanLocal
      ? `<div class="badge warning" style="align-self:flex-start">注意：此備份時間早於本機上次同步時間</div>`
      : '';

    ctx.openSheet(
      `還原或合併${preview.isEncrypted ? '加密 Vault' : 'JSON 備份'}`,
      `
        <div class="stack-md">
          ${conflictNote}
          <div class="card" style="background:var(--bg-surface-muted);padding:12px;font-size:13px">
            <strong>備份檔內容預覽</strong>
            <div class="muted" style="margin-top:4px">${preview.accountCount} 個戶口 · ${preview.cardCount} 張信用卡 · ${preview.txCount} 筆交易 · ${preview.holdingCount} 隻持倉${preview.attachmentCount > 0 ? ` · ${preview.attachmentCount} 張收據相片` : ''}</div>
            <div class="muted" style="margin-top:2px">匯出時間：${escapeHtml(preview.exportedAt.replace('T', ' ').slice(0, 16))}</div>
          </div>
          <p class="muted" style="margin:0">操作前會自動為現有本機帳本建立一個還原點快照。</p>
          ${
            hasLocalData
              ? `<button type="button" class="btn btn-primary btn-block" data-vault-merge>智慧合併兩機紀錄（保留本機＋併入新交易，推薦）</button>`
              : ''
          }
          <button type="button" class="btn ${hasLocalData ? 'btn-secondary' : 'btn-primary'} btn-block" data-vault-overwrite>完整覆蓋還原（以備份檔完全取代本機）</button>
        </div>
      `,
      (panel) => {
        panel.querySelector('[data-vault-merge]')?.addEventListener('click', async () => {
          ctx.storage.unlockWrites();
          await ctx.storage.createRollingSnapshot(ctx.getState(), '智慧合併備份前自動快照');
          const res = mergeVaultStates(ctx.getState(), preview.state);
          const restoredAtt = await ctx.storage.importAttachments(preview.attachments, false);
          res.merged.cloudSync.lastSyncAt = new Date().toISOString();
          res.merged.cloudSync.unsyncedChangesCount = 0;
          ctx.setState(res.merged);
          ctx.applyTheme(res.merged.generalSettings.theme);
          await ctx.persist('完成雙機 Vault 智慧合併');
          ctx.closeSheet();
          ctx.render();
          ctx.showToast(
            `智慧合併完成：新增 ${res.addedTx} 筆、更新 ${res.updatedTx} 筆交易${restoredAtt > 0 ? `、匯入 ${restoredAtt} 張收據` : ''}`
          );
        });

        panel.querySelector('[data-vault-overwrite]')?.addEventListener('click', async () => {
          ctx.storage.unlockWrites();
          await ctx.storage.createRollingSnapshot(ctx.getState(), '匯入備份前自動快照');
          const restoredAtt = await ctx.storage.importAttachments(preview.attachments, preview.attachmentCount > 0);
          preview.state.cloudSync.lastSyncAt = new Date().toISOString();
          preview.state.cloudSync.unsyncedChangesCount = 0;
          ctx.setState(preview.state);
          ctx.applyTheme(preview.state.generalSettings.theme);
          await ctx.persist('完成 Vault 備份還原', true);
          ctx.closeSheet();
          ctx.render();
          ctx.showToast(
            `已成功還原 ${preview.txCount} 筆交易${restoredAtt > 0 ? `與 ${restoredAtt} 張收據相片` : ''}（兼容 v3/v4/v5 格式）`
          );
        });
      }
    );
  };

  try {
    const preview = await inspectAndImportVault(rawText, null, ctx.getState());
    confirmRestore(preview);
  } catch (err) {
    if ((err as Error).message === 'NEEDS_PASSPHRASE') {
      ctx.openSheet(
        '解密 .lookupbackup 加密備份',
        `
          <form id="sheet-vault-dec" class="stack-md">
            <label class="field"><span class="field-label">請輸入此 Vault 的解密密碼</span><input class="input" name="pass" type="password" required /></label>
            <button type="submit" class="btn btn-primary btn-block">解密並預覽內容</button>
          </form>
        `,
        (panel) => {
          panel.querySelector<HTMLFormElement>('#sheet-vault-dec')?.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const pass = String(new FormData(ev.target as HTMLFormElement).get('pass') || '');
            try {
              const preview = await inspectAndImportVault(rawText, pass, ctx.getState());
              confirmRestore(preview);
            } catch (decErr) {
              ctx.showToast((decErr as Error).message, { isError: true });
            }
          });
        }
      );
    } else {
      ctx.showToast((err as Error).message, { isError: true });
    }
  }
}

export function openCsvImportOptionsSheet(ctx: AppContext, csvText: string): void {
  const s = ctx.getState();
  const srcOpts = [
    `<option value="">僅匯入歷史紀錄（不變動結餘）</option>`,
    ...s.accounts.filter((a) => a.type !== 'loan').map((a) => `<option value="acc:${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`),
    ...s.creditCards.map((c) => `<option value="card:${escapeHtml(c.id)}">[信用卡] ${escapeHtml(c.name)}</option>`),
  ].join('');

  ctx.openSheet(
    '確認銀行 CSV 匯入設定',
    `
      <form id="sheet-csv-form" class="stack-md">
        <label class="field">
          <span class="field-label">香港銀行月結單格式範本</span>
          <select class="select" name="preset">
            <option value="generic">自動偵測（標準／通用 CSV）</option>
            <option value="hsbc">滙豐 HSBC（支援 DD MMM YYYY / CR / DR）</option>
            <option value="bochk">中銀香港 BOCHK</option>
            <option value="hangseng">恒生銀行 Hang Seng</option>
            <option value="scb">渣打香港 SCB</option>
            <option value="citi">花旗銀行 Citi HK</option>
            <option value="za">眾安銀行 ZA Bank</option>
            <option value="mox">Mox Bank</option>
          </select>
        </label>
        <label class="field"><span class="field-label">對應戶口／信用卡</span><select class="select" name="accountRef">${srcOpts}</select></label>
        <div class="stack-sm">
          <label class="row-gap" style="font-size:13px;cursor:pointer"><input type="checkbox" name="invertSign" /> 反轉正負號（若信用卡帳單將消費匯出為正數請勾選）</label>
          <label class="row-gap" style="font-size:13px;cursor:pointer"><input type="checkbox" name="adjustBalance" /> 同時將匯入紀錄計入所選戶口／信用卡結餘</label>
        </div>
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px" data-csv-preview-box>
          <strong style="font-size:12.5px">匯入前明細預覽（前 5 筆）</strong>
          <div class="muted" style="font-size:12px">載入預覽中…</div>
        </div>
        <p class="muted" style="margin:0">系統會自動偵測 UTF-8 BOM、英文月份日期及 ±2 日內相同金額的重複交易並略過。</p>
        <button type="submit" class="btn btn-primary btn-block">開始智慧匯入</button>
      </form>
    `,
    (panel) => {
      const form = panel.querySelector<HTMLFormElement>('#sheet-csv-form')!;
      const presetSel = form.querySelector<HTMLSelectElement>('select[name="preset"]')!;
      const accSel = form.querySelector<HTMLSelectElement>('select[name="accountRef"]')!;
      const invertCb = form.querySelector<HTMLInputElement>('input[name="invertSign"]')!;
      const previewBox = panel.querySelector<HTMLElement>('[data-csv-preview-box]')!;

      const renderPreview = () => {
        const preview = previewStatementCsv(s, csvText, {
          accountRef: accSel.value || undefined,
          preset: (presetSel.value || 'generic') as CsvBankPreset,
          invertSign: invertCb.checked,
        });
        const warnHtml = preview.recommendedInvertSign
          ? `<div class="badge warning" style="align-self:flex-start">偵測到信用卡單欄多為正數，建議勾選「反轉正負號」或選擇對應銀行範本</div>`
          : '';
        const rowsHtml =
          preview.sampleRows.length === 0
            ? `<div class="muted" style="font-size:12px">未能解析任何有效列，請檢查 CSV 欄位標題（需含日期與金額）。</div>`
            : preview.sampleRows
                .map(
                  (r) => `
              <div class="row-between" style="font-size:12px;padding:4px 0;border-top:1px solid var(--border-subtle);gap:8px">
                <div style="min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                  <span class="mono muted">${escapeHtml(r.date)}</span> · ${escapeHtml(r.title)}${r.isDuplicate ? ' <span class="badge warning">重複略過</span>' : ''}
                </div>
                <strong class="tabular-nums" style="color:${r.type === 'expense' ? 'var(--danger)' : 'var(--positive)'}">
                  ${r.type === 'expense' ? '-' : '+'}$${r.amountHKD.toFixed(2)}
                </strong>
              </div>`
                )
                .join('');

        previewBox.innerHTML = `
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <strong style="font-size:12.5px">匯入前明細預覽（將匯入 ${preview.validCount} 筆 · 重複 ${preview.duplicateCount} 筆）</strong>
            <span class="muted tabular-nums" style="font-size:11.5px">支 -$${preview.expenseTotalHKD.toFixed(2)} · 收 +$${preview.incomeTotalHKD.toFixed(2)}</span>
          </div>
          ${warnHtml}
          <div class="stack-sm" style="gap:2px">${rowsHtml}</div>
        `;
      };

      [presetSel, accSel, invertCb].forEach((el) => el.addEventListener('change', renderPreview));
      renderPreview();

      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(form);
        const ref = String(fd.get('accountRef') || '');
        const preset = String(fd.get('preset') || 'generic') as CsvBankPreset;
        const accName = ref.startsWith('card:')
          ? s.creditCards.find((c) => c.id === ref.slice(5))?.name
          : ref.startsWith('acc:')
          ? s.accounts.find((a) => a.id === ref.slice(4))?.name
          : 'CSV 歷史匯入';
        const res = importStatementCsv(s, csvText, {
          accountRef: ref || undefined,
          accountName: accName,
          preset,
          invertSign: fd.get('invertSign') === 'on',
          adjustBalance: fd.get('adjustBalance') === 'on' && !!ref,
        });
        await ctx.persist('CSV 帳單匯入');
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(`CSV 匯入完成：新增 ${res.imported} 筆、去重略過 ${res.duplicates} 筆、無效 ${res.skipped} 筆`);
      });
    }
  );
}

export function openPrivacyAndLegalSheet(ctx: AppContext): void {
  const s = ctx.getState();
  ctx.openSheet(
    '私隱承諾、資料歸屬與診斷支援',
    `
      <div class="stack-md" style="font-size:13px;line-height:1.65">
        <div class="card" style="background:var(--bg-surface-muted);padding:14px">
          <strong class="inline-icon-label">${svgIcon('shield', 'sm')}<span>Local-First 零追蹤私隱承諾（App Store / Play Store 聲明）</span></strong>
          <ul style="margin:8px 0 0;padding-left:18px">
            <li><strong>本機優先儲存</strong>：你的所有戶口、信用卡、股票與交易流水只儲存在本機 IndexedDB，不會上傳至任何開發者伺服器。</li>
            <li><strong>零廣告、零行為追蹤</strong>：不包含第三方分析 SDK、廣告追蹤器或用戶帳號系統。</li>
            <li><strong>個人雲端端對端加密</strong>：匯出之 <code>.lookupbackup</code> 檔案於本機以 AES-GCM-256 加密，密鑰由你自行掌控。</li>
            <li><strong>非金融中介聲明</strong>：睇數純屬個人記帳與資產整理工具，不涉及證券交易執行、投資建議或資金託管。</li>
          </ul>
        </div>
        <div class="row-gap" style="flex-wrap:wrap">
          <a class="btn btn-secondary btn-sm" href="./privacy.html" target="_blank" rel="noopener">完整私隱政策網頁 (Privacy Policy)</a>
          <a class="btn btn-secondary btn-sm" href="./support.html" target="_blank" rel="noopener">使用教學與支援 (Support)</a>
        </div>
        <div class="row-gap">
          <button type="button" class="btn btn-secondary btn-block" data-export-diag>${svgIcon('activity', 'xs')}<span>匯出去識別化診斷檔（不含金額與私隱）</span></button>
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-export-diag]')?.addEventListener('click', () => {
        const diag = buildDeidentifiedDiagnostics(s);
        ctx.downloadTextFile(`tai2sou3_diagnostics_${getLocalDateStr()}.json`, JSON.stringify(diag, null, 2), 'application/json');
        ctx.showToast('已匯出去識別化診斷檔（零金額、零個人資料）');
      });
    }
  );
}

export function openTagsManagerSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const usageCount = (tg: string) => s.transactions.filter((t) => (t.tags || []).includes(tg)).length;
  ctx.openSheet(
    '常用 #標籤管理',
    `
      <div class="stack-md">
        <form id="sheet-add-tag-form" class="row-gap" style="gap:8px">
          <input class="input" name="tagName" placeholder="輸入新常用標籤（如：日本旅行、裝修）" style="flex:1" required />
          <button type="submit" class="btn btn-primary btn-sm">+ 新增</button>
        </form>
        <p class="muted" style="margin:0">常用標籤會在快速記帳與編輯交易頁下方顯示為一鍵點選膠囊。</p>
        <div class="stack-sm">
          ${
            s.tags.length === 0
              ? `<div class="muted">尚未建立常用標籤。</div>`
              : s.tags
                  .map(
                    (tg) => `
                  <div class="row-between card" style="padding:10px 12px">
                    <div>
                      <strong>#${escapeHtml(tg)}</strong>
                      <span class="muted" style="margin-left:6px">已用於 ${usageCount(tg)} 筆交易</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-danger-soft" data-del-tag="${escapeHtml(tg)}">刪除</button>
                  </div>`
                  )
                  .join('')
          }
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-add-tag-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const raw = String(new FormData(ev.target as HTMLFormElement).get('tagName') || '')
          .replace(/^#+/, '')
          .trim();
        if (!raw) return;
        if (!s.tags.includes(raw)) {
          s.tags.push(raw);
          await ctx.persist();
          ctx.render();
          ctx.showToast(`已新增常用標籤 #${raw}`);
        }
        openTagsManagerSheet(ctx);
      });
      panel.querySelectorAll<HTMLElement>('[data-del-tag]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const tg = btn.dataset.delTag || '';
          s.tags = s.tags.filter((x) => x !== tg);
          await ctx.persist();
          ctx.render();
          openTagsManagerSheet(ctx);
          ctx.showToast(`已由常用清單移除 #${tg}（舊交易紀錄不受影響）`);
        });
      });
    }
  );
}

export function openCurrenciesSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const enabled = s.enabledCurrencies || { HKD: true };
  ctx.openSheet(
    '啟用貨幣篩選',
    `
      <div class="stack-md">
        <p class="muted" style="margin:0">只勾選常用貨幣，讓記帳與新增戶口時的幣種下拉選單更精簡（HKD 港幣為基準貨幣，永久啟用）。</p>
        <div class="stack-sm">
          ${ALL_CURRENCIES.map((c) => {
            const isChecked = c.base || enabled[c.code] !== false;
            const rate = Number(s.fxManualOverrides[c.code] || s.fxRates[c.code] || 1);
            return `
              <label class="row-between card" style="padding:10px 12px;cursor:${c.base ? 'default' : 'pointer'}">
                <div>
                  <strong>${escapeHtml(c.code)}</strong> <span class="muted">${escapeHtml(c.name)}</span>
                  <div class="muted tabular-nums" style="font-size:11px">${c.base ? '基準貨幣（1.0000）' : `1 ${c.code} ≈ ${rate.toFixed(4)} HKD`}</div>
                </div>
                <input type="checkbox" data-toggle-currency="${escapeHtml(c.code)}" ${isChecked ? 'checked' : ''} ${c.base ? 'disabled' : ''} />
              </label>`;
          }).join('')}
        </div>
        <button type="button" class="btn btn-secondary btn-block" data-goto-fx-from-ccy>${svgIcon('globe', 'xs')}<span>前往同步／手動鎖定匯率</span></button>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLInputElement>('[data-toggle-currency]').forEach((cb) => {
        cb.addEventListener('change', async () => {
          const code = cb.dataset.toggleCurrency || '';
          if (!code || code === 'HKD') return;
          s.enabledCurrencies = { HKD: true, ...(s.enabledCurrencies || {}), [code]: cb.checked };
          await ctx.persist();
          ctx.render();
          ctx.showToast(cb.checked ? `已啟用貨幣 ${code}` : `已隱藏貨幣 ${code}`);
        });
      });
      panel.querySelector('[data-goto-fx-from-ccy]')?.addEventListener('click', () => openFxSheet(ctx));
    }
  );
}

export function openFeatureTogglesSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const ft = { ...DEFAULT_FEATURE_TOGGLES, ...(s.featureToggles || {}) };
  const groups: Array<{
    title: string;
    items: Array<{ key: FeatureToggleKey; label: string; desc: string }>;
  }> = [
    {
      title: '日常記帳與習慣模組',
      items: [
        { key: 'budget', label: '月度預算與超支提醒', desc: '總覽預算進度條及分析頁「預算與預測」分頁' },
        { key: 'safeToSpend', label: '今日安全可花金額（Safe-to-Spend）', desc: '按糧期剩餘日數計算每日建議可花額與無消費日統計' },
        { key: 'calendarView', label: '月曆流水視圖與無消費日打卡', desc: '總覽流水切換「清單／月曆」模式，一目了然每日支出' },
        { key: 'calendarHoliday', label: '香港公眾假期標註', desc: '於流水日期列與月曆顯示 2025–2027 香港公眾假期' },
        { key: 'tags', label: '交易標籤與標籤專案統計', desc: '記帳標籤膠囊、常用標籤管理與報銷追蹤' },
        { key: 'notes', label: '交易備註欄位', desc: '編輯交易時顯示文字備註欄' },
      ],
    },
    {
      title: '進階記帳與自動化模組',
      items: [
        { key: 'cardAdvisor', label: '精明揀卡軍師（「今餐碌邊張卡？」）', desc: '輸入消費即排行錢包內淨回贈最高的信用卡（扣外幣費＋計上限）' },
        { key: 'applePayShortcut', label: 'Apple Pay / iOS 捷徑快速記帳', desc: '設定頁顯示 iOS 捷徑 Deep-Link 產生器與 3 步設定教學' },
        { key: 'splitCategory', label: '單筆多分類拆帳（Split Category）', desc: '同一張單拆成多個分類（如超市飲食＋日用品），對帳仍為單筆' },
        { key: 'receiptPhotos', label: '收據相片附件（本機 WebP）', desc: '於記帳與編輯時附加壓縮收據相片，適合 Claim 錢與保養留單' },
        { key: 'subscription', label: '訂閱篩選與定期交易排程', desc: '總覽「訂閱」篩選、自動定期入帳與排程管理' },
        { key: 'recurringBurnRate', label: '固定訂閱年度透視（Burn Rate）', desc: '於分析頁折算每月固定底薪開支與年度訂閱總額' },
      ],
    },
    {
      title: '投資、香港資產與專業工具',
      items: [
        { key: 'stocks', label: '港美歐多券商證券持倉', desc: '資產頁「證券持倉」、記帳頁「股票」分頁與浮盈匯兌拆解' },
        { key: 'liveStockQuotes', label: '股票即時自動報價（港／美／A 股）', desc: '輸入代號自動抓取名稱與市價，並啟用「一鍵更新現價」（可關閉以達 100% 零外部連線）' },
        { key: 'mpfAndDeposit', label: 'MPF 強積金、定期存款與資產配置圖', desc: '支援定期到期息自動回流現金流、MPF 獨立資產顯示與配置圓餅圖' },
        { key: 'pdfReport', label: '一鍵列印／匯出月結財務報告 PDF', desc: '於分析頁產生乾淨的離線列印／存成 PDF 財務報表' },
        { key: 'syncReminder', label: '未同步雲端變更提醒徽章', desc: '累積 5 筆以上本機變更時於總覽與設定頁提示加密同步' },
        { key: 'webAuthnUnlock', label: 'Face ID／指紋（WebAuthn）快速解鎖', desc: '於 PWA 支援裝置啟用生物辨識一鍵解鎖密碼鎖' },
      ],
    },
  ];

  ctx.openSheet(
    '功能模組開關（按需要自由簡化）',
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <strong style="font-size:13px">一鍵切換使用模式（照顧新手試用與進階理財）</strong>
          <p class="muted" style="margin:0">關閉任何模組只會隱藏介面入口，不會刪除資料或影響結餘，隨時可單獨再開。</p>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-apply-preset="lite">精簡記帳（新手試用）</button>
            <button type="button" class="btn btn-sm btn-secondary" data-apply-preset="standard">標準理財</button>
            <button type="button" class="btn btn-sm btn-primary" data-apply-preset="full">全功能專業版</button>
          </div>
        </div>
        ${groups
          .map(
            (g) => `
          <div class="stack-sm">
            <strong style="font-size:12.5px;color:var(--text-secondary)">${escapeHtml(g.title)}</strong>
            ${g.items
              .map(
                (r) => `
              <label class="row-between card" style="padding:10px 12px;cursor:pointer;gap:12px">
                <div>
                  <strong style="font-size:13px">${escapeHtml(r.label)}</strong>
                  <div class="muted" style="font-size:11.5px;margin-top:2px">${escapeHtml(r.desc)}</div>
                </div>
                <input type="checkbox" class="toggle-switch" data-feature-toggle="${r.key}" ${ft[r.key] !== false ? 'checked' : ''} />
              </label>`
              )
              .join('')}
          </div>`
          )
          .join('')}
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-apply-preset]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const preset = btn.dataset.applyPreset as FeaturePresetId;
          applyFeatureTogglePreset(s, preset);
          await ctx.persist();
          ctx.render();
          openFeatureTogglesSheet(ctx);
          const label = preset === 'lite' ? '精簡記帳模式' : preset === 'standard' ? '標準理財模式' : '全功能專業模式';
          ctx.showToast(`已切換至「${label}」（所有歷史資料完整保留）`);
        });
      });

      panel.querySelectorAll<HTMLInputElement>('[data-feature-toggle]').forEach((cb) => {
        cb.addEventListener('change', async () => {
          const key = cb.dataset.featureToggle as FeatureToggleKey;
          s.featureToggles = { ...DEFAULT_FEATURE_TOGGLES, ...(s.featureToggles || {}), [key]: cb.checked };
          if (key === 'stocks' && !cb.checked && s.txTypeFilter === 'stock') s.txTypeFilter = 'all';
          if (key === 'subscription' && !cb.checked && s.txTypeFilter === 'subscription') s.txTypeFilter = 'all';
          await ctx.persist();
          ctx.render();
          ctx.showToast(cb.checked ? '已啟用該功能模組' : '已隱藏該功能入口（資料完整保留）');
        });
      });
    }
  );
}

export function openApplePayShortcutSheet(ctx: AppContext, initialStep = 1): void {
  const s = ctx.getState();
  const baseUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://sunnywongyk.github.io/tai2sou3/';
  const sources = [
    ...s.creditCards.map((c) => ({ ref: `card:${c.id}`, label: `[信用卡] ${c.name}` })),
    ...s.accounts
      .filter((a) => a.type !== 'loan' && a.type !== 'mpf')
      .map((a) => ({ ref: `acc:${a.id}`, label: `[戶口] ${a.name}` })),
  ];
  const defaultSource = sources[0]?.ref || 'card:HSBC';
  let currentStep = Math.min(5, Math.max(1, initialStep));
  let triggerMode: 'applepay' | 'notification' = 'applepay';
  let selectedSource = defaultSource;
  let autoCommitMode: '0' | '1' = '0';
  let sandboxText = 'HSBC HK: 你的尾號 3941 信用卡於 STARBUCKS COFFEE 簽帳 HKD 48.00';

  const getTestedAt = () => {
    try {
      return localStorage.getItem('lookup_shortcut_tested_at') || '';
    } catch {
      return '';
    }
  };

  const buildShortcutUrl = () => {
    const src = encodeURIComponent(selectedSource || '');
    if (triggerMode === 'notification') {
      return `${baseUrl}?action=parse-text&text=NOTIFICATION_TEXT&source=${src}&auto=${autoCommitMode}`;
    }
    return `${baseUrl}?action=quick-add&amount=AMOUNT&title=MERCHANT&card=CARD&source=${src}&auto=${autoCommitMode}`;
  };

  const renderStep = (panel: HTMLElement) => {
    const body = panel.querySelector<HTMLElement>('[data-ap-wizard-body]');
    if (!body) return;
    const testedAt = getTestedAt();
    const dotsHtml = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `<span class="wizard-dot ${n === currentStep ? 'active' : n < currentStep ? 'done' : ''}" aria-hidden="true"></span>`
      )
      .join('');

    let stepContent = '';
    if (currentStep === 1) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">選擇自動記帳觸發方式</strong>
          <p class="muted" style="margin:0;font-size:12.5px">
            支援兩種免交銀行密碼的 iPhone 捷徑觸發，可只設一種或兩者並用：
          </p>
          <div class="seg-tabs seg-tabs-full">
            <button type="button" class="seg-tab ${triggerMode === 'applepay' ? 'active' : ''}" data-ap-mode="applepay">① Apple Pay 拍卡</button>
            <button type="button" class="seg-tab ${triggerMode === 'notification' ? 'active' : ''}" data-ap-mode="notification">② 銀行／八達通通知</button>
          </div>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
            <div class="form-grid-2">
              <label class="field">
                <span class="field-label">預設付款卡／戶口</span>
                <select class="select" data-sc-source>
                  ${
                    sources.length
                      ? sources
                          .map(
                            (x) =>
                              `<option value="${escapeHtml(x.ref)}" ${x.ref === selectedSource ? 'selected' : ''}>${escapeHtml(x.label)}</option>`
                          )
                          .join('')
                      : `<option value="${escapeHtml(defaultSource)}">預設來源</option>`
                  }
                </select>
              </label>
              <label class="field">
                <span class="field-label">開啟模式</span>
                <select class="select" data-sc-auto>
                  <option value="0" ${autoCommitMode === '0' ? 'selected' : ''}>預填表單確認（建議）</option>
                  <option value="1" ${autoCommitMode === '1' ? 'selected' : ''}>直接自動入帳</option>
                </select>
              </label>
            </div>
            <label class="field">
              <span class="field-label">${triggerMode === 'applepay' ? 'Apple Pay 捷徑網址範本' : '銀行／八達通／PayMe 通知解析網址範本'}</span>
              <input class="input mono" data-sc-url readonly value="${escapeHtml(buildShortcutUrl())}" style="font-size:11px" />
            </label>
            <button type="button" class="btn btn-primary btn-sm btn-block" data-sc-copy>${svgIcon('copy', 'xs')}<span>複製此捷徑網址範本</span></button>
          </div>
        </div>
      `;
    } else if (currentStep === 2) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">在「捷徑」建立動作</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px;font-size:12.5px;line-height:1.6">
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">1</span>
              <div>打開 iPhone「<strong>捷徑</strong>」App，於自動化或新捷徑中加入動作「<strong>URL</strong>」，貼上剛才複製的網址。</div>
            </div>
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">2</span>
              <div>
                ${
                  triggerMode === 'applepay'
                    ? `把網址中的 <code>AMOUNT</code> 換成「捷徑輸入 → <strong>金額</strong>」、<code>MERCHANT</code> 換成「<strong>商戶</strong>」、<code>CARD</code> 換成「<strong>卡片名稱</strong>」（先加一個「編碼 URL」動作效果更穩）。`
                    : `把網址中的 <code>NOTIFICATION_TEXT</code> 換成「<strong>編碼 URL（通知內容）</strong>」變數，LookUp$ 會自動抽出金額、幣種、商戶及卡尾 4 位。`
                }
              </div>
            </div>
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">3</span>
              <div>再加入動作「<strong>打開 URL</strong>」（會開啟 LookUp$ 睇數並自動套用商戶分類與信用卡回贈）。</div>
            </div>
          </div>
          <div class="row-gap">
            <button type="button" class="btn btn-secondary btn-sm" style="flex:1" data-sc-copy>${svgIcon('copy', 'xs')}<span>再複製網址</span></button>
            <a class="btn btn-primary btn-sm" style="flex:1;text-align:center" href="shortcuts://">打開「捷徑」App</a>
          </div>
        </div>
      `;
    } else if (currentStep === 3) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">開啟兩個自動化觸發</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px;font-size:12.5px;line-height:1.55">
            <div>
              <strong>觸發 ①：Apple Pay 拍卡</strong>
              <div class="muted" style="margin-top:2px">於「捷徑 → 自動化 → 新增」選擇「<strong>交易（點一下任何卡時）</strong>」，勾選常用信用卡並開啟「<strong>立即執行</strong>」。</div>
            </div>
            <div style="padding-top:8px;border-top:1px solid var(--border-subtle)">
              <strong>觸發 ②：收到銀行／電子錢包通知時</strong>
              <div class="muted" style="margin-top:2px">
                於支援通知觸發的 iOS 版本加入「<strong>收到來自…的通知時</strong>」，建議勾選：
                <strong>銀包</strong>（八達通付款通知是由「銀包」發出！）、<strong>八達通</strong>、<strong>HSBC HK</strong>、<strong>BOCHK 中銀香港</strong>、<strong>PayMe</strong>、<strong>AlipayHK</strong>。
              </div>
            </div>
            <div class="alert-banner warning" style="padding:8px 10px;font-size:12px">
              <div><strong>重要提醒：</strong>切勿留下空白的「過濾條件（如 標題包含）」，如有空白篩選行請直接刪除，否則 iOS 不會觸發自動化。</div>
            </div>
          </div>
          <a class="btn btn-primary btn-sm btn-block" style="text-align:center" href="shortcuts://">前往「捷徑」開啟自動化</a>
        </div>
      `;
    } else if (currentStep === 4) {
      const parsed = parsePaymentNotificationText(sandboxText, ctx.getState(), {
        fallbackSourceRef: selectedSource,
      });
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">實測香港通知自動解析引擎</strong>
          <p class="muted" style="margin:0;font-size:12px">點選下方香港常見銀行／錢包範例，或直接貼上你手機收到的真實通知，即時檢視辨識結果：</p>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="hsbc">HSBC 簽帳</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="octopus">八達通（銀包）</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="payme">PayMe 付款</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="alipay">AlipayHK</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="jpy">日本旅行 JPY</button>
          </div>
          <textarea class="input" rows="2" data-sandbox-input style="font-size:12.5px;resize:vertical">${escapeHtml(sandboxText)}</textarea>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:11px 12px;font-size:12.5px">
            <div class="row-between">
              <span class="muted">辨識金額與類型</span>
              <strong class="tabular-nums">${parsed.amount > 0 ? `${parsed.txType === 'income' ? '收入 +' : '支出 -'}${escapeHtml(parsed.currency)} ${parsed.amount.toFixed(2)}` : '未偵測到金額'}</strong>
            </div>
            <div class="row-between">
              <span class="muted">商戶／摘要</span>
              <strong>${escapeHtml(parsed.merchant)}</strong>
            </div>
            <div class="row-between">
              <span class="muted">自動配對付款工具</span>
              <strong>${escapeHtml(parsed.matchedSourceLabel || '將使用預設戶口／卡')}</strong>
            </div>
            <div class="row-between">
              <span class="muted">預測分類</span>
              <span class="badge positive">${escapeHtml(parsed.suggestedCategory)}</span>
            </div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm btn-block" data-sandbox-run>以這則通知開啟記帳預填測試</button>
        </div>
      `;
    } else {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">檢查捷徑連線設定</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:13px">
            <div class="row-gap" style="gap:8px">
              <span class="settings-status-dot ${testedAt ? 'ok' : 'warn'}"></span>
              <strong style="font-size:13.5px">${testedAt ? `已通過連線測試（${escapeHtml(testedAt.replace('T', ' ').slice(0, 16))}）` : '尚未確認捷徑連線'}</strong>
            </div>
            <p class="muted" style="margin:0;font-size:12px">
              按下「測試設定」會以真實 Deep-Link 呼叫 LookUp$ 睇數，確認此裝置的瀏覽器／PWA 能順利接手捷徑跳轉。
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-block" data-sc-test-conn>測試設定</button>
          <button type="button" class="btn btn-secondary btn-sm btn-block" data-sc-test-sample>模擬拍 Apple Pay（Starbucks $48）</button>
          <div class="muted" style="font-size:11.5px;line-height:1.5;padding-top:4px">
            提示：網頁 PWA 版觸發時會短暫開啟畫面寫入帳本；日後以 Capacitor 打包上架原生 iOS App 時，將升級為系統級 App Intent 實現鎖屏背景靜默全自動記帳。
          </div>
        </div>
      `;
    }

    body.innerHTML = `
      <div class="stack-md">
        <div class="wizard-header">
          <div class="wizard-dots">${dotsHtml}</div>
          <span class="muted tabular-nums" style="font-size:12px;font-weight:700">第 ${currentStep} 步，共 5 步</span>
        </div>
        ${stepContent}
        <div class="row-between" style="padding-top:8px;border-top:1px solid var(--border-subtle)">
          <button type="button" class="btn btn-ghost btn-sm" data-ap-prev ${currentStep === 1 ? 'disabled' : ''}>‹ 上一步</button>
          ${
            currentStep < 5
              ? `<button type="button" class="btn btn-primary btn-sm" data-ap-next>下一步 ›</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" data-sheet-close>完成</button>`
          }
        </div>
      </div>
    `;

    body.querySelectorAll<HTMLElement>('[data-ap-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        triggerMode = btn.dataset.apMode === 'notification' ? 'notification' : 'applepay';
        renderStep(panel);
      });
    });

    body.querySelector<HTMLSelectElement>('[data-sc-source]')?.addEventListener('change', (e) => {
      selectedSource = (e.target as HTMLSelectElement).value;
      const inp = body.querySelector<HTMLInputElement>('[data-sc-url]');
      if (inp) inp.value = buildShortcutUrl();
    });
    body.querySelector<HTMLSelectElement>('[data-sc-auto]')?.addEventListener('change', (e) => {
      autoCommitMode = (e.target as HTMLSelectElement).value === '1' ? '1' : '0';
      const inp = body.querySelector<HTMLInputElement>('[data-sc-url]');
      if (inp) inp.value = buildShortcutUrl();
    });

    body.querySelectorAll<HTMLElement>('[data-sc-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const url = buildShortcutUrl();
        try {
          await navigator.clipboard.writeText(url);
          ctx.showToast('已複製捷徑網址範本');
        } catch {
          ctx.showToast('請長按上方網址欄位手動複製');
        }
      });
    });

    const SAMPLES: Record<string, string> = {
      hsbc: 'HSBC HK: 你的尾號 3941 信用卡於 STARBUCKS COFFEE 簽帳 HKD 48.00',
      octopus: '銀包 · 八達通已扣除 HK$24.50 · 港鐵 MTR',
      payme: 'PayMe: 你已支付 HK$68.00 給 譚仔三哥',
      alipay: 'AlipayHK：你已成功付款 HK$132.80 予 百佳超級市場',
      jpy: 'HSBC HK: Card ending 2196 spent JPY 3,200 at DON QUIJOTE',
    };
    body.querySelectorAll<HTMLElement>('[data-sample-notif]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sandboxText = SAMPLES[btn.dataset.sampleNotif || 'hsbc'] || sandboxText;
        renderStep(panel);
      });
    });
    body.querySelector<HTMLTextAreaElement>('[data-sandbox-input]')?.addEventListener('change', (e) => {
      sandboxText = (e.target as HTMLTextAreaElement).value;
      renderStep(panel);
    });
    body.querySelector('[data-sandbox-run]')?.addEventListener('click', () => {
      const inp = body.querySelector<HTMLTextAreaElement>('[data-sandbox-input]');
      const textVal = inp ? inp.value : sandboxText;
      const testUrl = `${baseUrl}?action=parse-text&text=${encodeURIComponent(textVal)}&source=${encodeURIComponent(selectedSource)}&auto=0`;
      window.location.href = testUrl;
    });

    body.querySelector('[data-sc-test-conn]')?.addEventListener('click', () => {
      window.location.href = `${baseUrl}?action=test-shortcut`;
    });
    body.querySelector('[data-sc-test-sample]')?.addEventListener('click', () => {
      window.location.href = `${baseUrl}?action=quick-add&amount=48&title=Starbucks&source=${encodeURIComponent(selectedSource)}&auto=0`;
    });

    body.querySelector('[data-ap-prev]')?.addEventListener('click', () => {
      if (currentStep > 1) {
        currentStep -= 1;
        renderStep(panel);
      }
    });
    body.querySelector('[data-ap-next]')?.addEventListener('click', () => {
      if (currentStep < 5) {
        currentStep += 1;
        renderStep(panel);
      }
    });
  };

  ctx.openSheet(
    'iPhone 自動記帳設定指南',
    `<div data-ap-wizard-body></div>`,
    (panel) => {
      renderStep(panel);
    }
  );
}

export function openDuplicateAccountsSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const groups = findDuplicateAccounts(s);
  ctx.openSheet(
    '疑似重複戶口檢查',
    `
      <div class="stack-md">
        ${
          groups.length === 0
            ? `<div class="alert-banner info"><div><strong class="inline-icon-label">${svgIcon('check', 'sm')}<span>未發現重複戶口</span></strong><div class="muted" style="margin-top:2px">目前全部 ${s.accounts.length} 個戶口名稱均為唯一。</div></div></div>`
            : `<p class="muted" style="margin:0">發現 <strong>${groups.length} 組</strong>同名的疑似重複戶口。你可點「管理」更名區分，或刪除無交易紀錄的空戶口。</p>
               <div class="stack-sm">
                 ${groups
                   .map(
                     (g) => `
                   <div class="card stack-sm" style="padding:12px">
                     <strong style="color:var(--warning)">重複名稱：${escapeHtml(g.accounts[0]?.account.name || g.normalizedName)}（共 ${g.accounts.length} 個）</strong>
                     ${g.accounts
                       .map(
                         ({ account, txCount }) => `
                       <div class="row-between" style="padding-top:6px;border-top:1px solid var(--border-subtle);font-size:13px">
                         <div>
                           <strong>${escapeHtml(account.name)}</strong> <span class="badge">${escapeHtml(account.currency)}</span>
                           <div class="muted tabular-nums">結餘 ${formatMoney(account.balance, { currency: account.currency, respectPrivacy: false })} · ${txCount} 筆關聯交易</div>
                         </div>
                         <button type="button" class="btn btn-sm btn-secondary" data-manage-dup-acc="${escapeHtml(account.id)}">管理</button>
                       </div>`
                       )
                       .join('')}
                   </div>`
                   )
                   .join('')}
               </div>`
        }
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-manage-dup-acc]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const accId = btn.dataset.manageDupAcc || '';
          if (accId) openEditAccountSheet(ctx, accId);
        });
      });
    }
  );
}

export function openAccountGroupsSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const groups = s.accountGroups || [];
  const countInGroup = (gid: string) => s.accounts.filter((a) => a.groupId === gid).length;

  ctx.openSheet(
    '自訂戶口群組管理',
    `
      <div class="stack-md">
        <p class="muted" style="margin:0">自訂資產頁的戶口分組（例如：香港日常、離岸戶口、家庭共同儲蓄），再於各戶口「管理」頁指定所屬群組。</p>
        <form id="sheet-add-acc-group" class="row-gap" style="gap:8px">
          <input class="input" name="groupName" placeholder="輸入新群組名稱（如：離岸資產）" style="flex:1" required />
          <button type="submit" class="btn btn-primary btn-sm">+ 新增</button>
        </form>
        <div class="stack-sm">
          ${groups
            .map(
              (g) => `
            <div class="row-between card" style="padding:10px 12px">
              <div>
                <strong>${escapeHtml(g.name)}</strong>
                <span class="muted" style="margin-left:6px">${countInGroup(g.id)} 個戶口</span>
              </div>
              ${
                groups.length > 1
                  ? `<button type="button" class="btn btn-sm btn-danger-soft" data-del-acc-group="${escapeHtml(g.id)}">刪除</button>`
                  : `<span class="badge">預設</span>`
              }
            </div>`
            )
            .join('')}
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-add-acc-group')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const name = String(new FormData(ev.target as HTMLFormElement).get('groupName') || '').trim();
        if (!name) return;
        if (!s.accountGroups.some((g) => g.name === name)) {
          s.accountGroups.push({ id: createUniqueId('grp'), name });
          await ctx.persist();
          ctx.render();
          ctx.showToast(`已新增戶口群組「${name}」`);
        }
        openAccountGroupsSheet(ctx);
      });

      panel.querySelectorAll<HTMLElement>('[data-del-acc-group]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gid = btn.dataset.delAccGroup || '';
          if (s.accountGroups.length <= 1) return;
          s.accountGroups = s.accountGroups.filter((g) => g.id !== gid);
          for (const a of s.accounts) {
            if (a.groupId === gid) delete a.groupId;
          }
          await ctx.persist();
          ctx.render();
          openAccountGroupsSheet(ctx);
          ctx.showToast('已刪除戶口群組（原戶口已回歸預設分類）');
        });
      });
    }
  );
}

export function openFinancePrefsSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const g = s.generalSettings;
  const holidayEnabled = isFeatureEnabled(s, 'calendarHoliday');

  ctx.openSheet(
    '記帳與計算偏好',
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">每月糧期起始日</span>
              <select class="select" data-pref-select="monthStartDay">
                ${Array.from({ length: 31 }, (_, i) => i + 1)
                  .map(
                    (d) =>
                      `<option value="${d}" ${Number(g.monthStartDay || 1) === d ? 'selected' : ''}>每月 ${d} 號${d === 1 ? '（預設）' : d === 25 ? '（常見出糧日）' : ''}</option>`
                  )
                  .join('')}
              </select>
            </label>
            <label class="field">
              <span class="field-label">日期顯示格式</span>
              <select class="select" data-pref-select="dateFormat">
                <option value="YYYY-MM-DD" ${g.dateFormat === 'YYYY-MM-DD' ? 'selected' : ''}>YYYY-MM-DD</option>
                <option value="DD/MM/YYYY" ${g.dateFormat === 'DD/MM/YYYY' ? 'selected' : ''}>DD/MM/YYYY</option>
              </select>
            </label>
          </div>
          <label class="field">
            <span class="field-label">股票持倉成本計法</span>
            <select class="select" data-pref-select="stockCostMethod">
              <option value="diluted" ${g.stockCostMethod === 'diluted' ? 'selected' : ''}>攤薄成本法（已計股息／賣出回本）</option>
              <option value="average" ${g.stockCostMethod === 'average' ? 'selected' : ''}>移動加權平均成本法</option>
            </select>
          </label>
        </div>

        <div class="settings-list">
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">流水帳顯示交易時間（HH:mm）</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="showTxTime" ${g.showTxTime ? 'checked' : ''} />
          </label>
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">將投資買入金額計入現金流支出</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="includeInvestInExpense" ${g.includeInvestInExpense ? 'checked' : ''} />
          </label>
          ${
            holidayEnabled
              ? `<label class="settings-row clickable">
                  <div class="settings-row-text">
                    <div class="settings-row-title">於流水日期列標註香港公眾假期</div>
                  </div>
                  <input type="checkbox" class="toggle-switch" data-pref-toggle="showHkHolidays" ${g.showHkHolidays !== false ? 'checked' : ''} />
                </label>`
              : ''
          }
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">代墊待報銷支出不計入個人預算</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="hideReimbursableFromBudget" ${g.hideReimbursableFromBudget ? 'checked' : ''} />
          </label>
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">將銀行 CSV 匯入紀錄計入收支摘要</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="includeCsvInSummary" ${g.includeCsvInSummary ? 'checked' : ''} />
          </label>
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">切出背景時自動模糊畫面保護私隱</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-security="blurOnBackground" ${s.security.blurOnBackground ? 'checked' : ''} />
          </label>
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLSelectElement>('[data-pref-select]').forEach((sel) => {
        sel.addEventListener('change', async () => {
          const key = sel.dataset.prefSelect;
          const st = ctx.getState();
          if (key === 'monthStartDay') {
            st.generalSettings.monthStartDay = Math.min(31, Math.max(1, Number(sel.value) || 1));
          } else if (key === 'dateFormat' && (sel.value === 'YYYY-MM-DD' || sel.value === 'DD/MM/YYYY')) {
            st.generalSettings.dateFormat = sel.value;
          } else if (key === 'stockCostMethod' && (sel.value === 'diluted' || sel.value === 'average')) {
            st.generalSettings.stockCostMethod = sel.value;
          }
          await ctx.persist();
          ctx.render();
          ctx.showToast('已更新記帳偏好設定');
        });
      });

      panel.querySelectorAll<HTMLInputElement>('[data-pref-toggle]').forEach((cb) => {
        cb.addEventListener('change', async () => {
          const key = cb.dataset.prefToggle as keyof LedgerState['generalSettings'] | undefined;
          if (!key) return;
          const st = ctx.getState();
          (st.generalSettings as unknown as Record<string, unknown>)[key] = cb.checked;
          await ctx.persist();
          ctx.render();
        });
      });

      panel.querySelector<HTMLInputElement>('[data-pref-security="blurOnBackground"]')?.addEventListener('change', async (e) => {
        ctx.getState().security.blurOnBackground = (e.target as HTMLInputElement).checked;
        await ctx.persist();
        ctx.render();
      });
    }
  );
}

export function openRecurringListSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const list = s.recurringTransactions;

  ctx.openSheet(
    `定期交易排程（${list.length}）`,
    `
      <div class="stack-md">
        <button type="button" class="btn btn-primary btn-block" data-sheet-add-rec>+ 新增定期交易</button>
        ${
          list.length === 0
            ? `<div class="empty-state-card">
                <div class="empty-state-icon">${svgIcon('calendar', 'md')}</div>
                <strong>尚未設定定期交易</strong>
                <div class="muted">支援每日、每週、每月、每年及指定重覆次數，例如出糧、租金、Netflix、Gym。</div>
              </div>`
            : `<div class="stack-sm">
                ${list
                  .map(
                    (r) => `
                  <div class="card stack-sm" style="padding:11px 12px">
                    <div class="row-between" style="gap:8px">
                      <div style="min-width:0">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                          <strong style="font-size:13.5px">${escapeHtml(r.title)}</strong>
                          ${r.paused ? `<span class="badge warning">已暫停</span>` : ''}
                        </div>
                        <div class="muted" style="font-size:11.5px;margin-top:2px">${escapeHtml(r.frequency)} · 下次 ${escapeHtml(r.nextDate || '已完成')}${r.endMode === 'count' ? ` · ${r.postedCount}/${r.totalCount}` : ''}</div>
                      </div>
                      <strong class="tabular-nums" style="flex-shrink:0">${formatMoney(r.amount, { respectPrivacy: false })}</strong>
                    </div>
                    <div class="row-gap" style="justify-content:flex-end;gap:6px">
                      <button type="button" class="btn btn-sm btn-secondary" data-sheet-edit-rec="${escapeHtml(r.id)}">編輯</button>
                      <button type="button" class="btn btn-sm btn-secondary" data-sheet-toggle-rec="${escapeHtml(r.id)}">${r.paused ? '恢復' : '暫停'}</button>
                      <button type="button" class="btn btn-sm btn-danger-soft" data-sheet-del-rec="${escapeHtml(r.id)}">刪除</button>
                    </div>
                  </div>`
                  )
                  .join('')}
              </div>`
        }
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-sheet-add-rec]')?.addEventListener('click', () => {
        openRecurringSheet(ctx);
      });
      panel.querySelectorAll<HTMLElement>('[data-sheet-edit-rec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = ctx.getState().recurringTransactions.find((r) => r.id === btn.dataset.sheetEditRec);
          if (item) openRecurringSheet(ctx, item);
        });
      });
      panel.querySelectorAll<HTMLElement>('[data-sheet-toggle-rec]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = ctx.getState().recurringTransactions.find((r) => r.id === btn.dataset.sheetToggleRec);
          if (!item) return;
          item.paused = !item.paused;
          item.updatedAt = new Date().toISOString();
          await ctx.persist();
          ctx.render();
          openRecurringListSheet(ctx);
          ctx.showToast(item.paused ? `已暫停「${item.title}」` : `已恢復「${item.title}」`);
        });
      });
      panel.querySelectorAll<HTMLElement>('[data-sheet-del-rec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.sheetDelRec || '';
          const item = ctx.getState().recurringTransactions.find((r) => r.id === id);
          if (!item) return;
          ctx.openConfirmSheet({
            title: `刪除定期排程「${item.title}」？`,
            message: '刪除後不會影響過去已自動入帳的歷史流水。',
            confirmLabel: '確認刪除',
            danger: true,
            onConfirm: async () => {
              const st = ctx.getState();
              st.recurringTransactions = st.recurringTransactions.filter((r) => r.id !== id);
              await ctx.persist();
              ctx.render();
              openRecurringListSheet(ctx);
              ctx.showToast(`已刪除定期排程「${item.title}」`);
            },
          });
        });
      });
    }
  );
}

export function openCloudBackupHubSheet(
  ctx: AppContext,
  health: StorageHealthReport | null,
  callbacks: {
    onTriggerImport: () => Promise<void> | void;
    onExportPlainJson: () => void;
  }
): void {
  const s = ctx.getState();
  const kb = health ? (health.bytes / 1024).toFixed(1) : '0.0';
  const boundName = getBoundVaultFilename();
  const unsynced = Number(s.cloudSync?.unsyncedChangesCount || 0);

  ctx.openSheet(
    '個人雲端加密備份',
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <div class="row-between">
            <strong style="font-size:13px">零伺服器・個人雲端端對端加密</strong>
            ${unsynced > 0 ? `<span class="badge warning">未同步 ${unsynced} 筆</span>` : `<span class="badge positive">已同步</span>`}
          </div>
          <p class="muted" style="margin:0;font-size:12px">
            將帳本以個人密碼加密存成 <code>.lookupbackup</code> 檔案並放於 iCloud Drive 或 Google Drive，跨裝置隨時匯入合併並向下兼容舊版備份。
          </p>
          <div class="muted tabular-nums" style="font-size:11.5px">
            上次備份：${s.lastBackupAt ? escapeHtml(s.lastBackupAt.slice(0, 10)) : '未有紀錄'} · 本機容量 ${kb} KB
            ${hasBoundVaultHandle() ? `<br/>已綁定同步檔：<strong>${escapeHtml(boundName || '')}</strong>` : ''}
          </div>
        </div>

        <div class="stack-sm">
          <button type="button" class="btn btn-primary btn-block" data-hub-export-vault>${svgIcon('keyLock', 'xs')}<span>${hasBoundVaultHandle() ? '一鍵加密同步至已綁定檔案' : '匯出加密備份 (.lookupbackup)'}</span></button>
          ${hasBoundVaultHandle() ? `<button type="button" class="btn btn-secondary btn-block" data-hub-rebind-vault>更改已綁定同步檔案</button>` : ''}
          <button type="button" class="btn btn-secondary btn-block" data-hub-import-vault>${svgIcon('upload', 'xs')}<span>匯入／合併 .lookupbackup 或舊版備份</span></button>
          <button type="button" class="btn btn-ghost btn-block" data-hub-export-json>匯出未加密明文 JSON（緊急用途）</button>
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-hub-export-vault]')?.addEventListener('click', () => {
        openExportEncryptedVaultSheet(ctx, false);
      });
      panel.querySelector('[data-hub-rebind-vault]')?.addEventListener('click', () => {
        openExportEncryptedVaultSheet(ctx, true);
      });
      panel.querySelector('[data-hub-import-vault]')?.addEventListener('click', async () => {
        ctx.closeSheet();
        await callbacks.onTriggerImport();
      });
      panel.querySelector('[data-hub-export-json]')?.addEventListener('click', () => {
        callbacks.onExportPlainJson();
      });
    }
  );
}

export function openSecurityHubSheet(
  ctx: AppContext,
  callbacks: {
    onToggleBiometric: () => Promise<void> | void;
    onLockNow: () => void;
  }
): void {
  const s = ctx.getState();
  const caps = getPlatformCapabilities();
  const webAuthnAllowed = isFeatureEnabled(s, 'webAuthnUnlock') && caps.supportsWebAuthn;

  ctx.openSheet(
    '密碼鎖與生物辨識',
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <div class="row-between">
            <strong style="font-size:13px">App 安全保護</strong>
            <span class="badge ${s.security.pinEnabled ? 'positive' : 'warning'}">${s.security.pinEnabled ? `已啟用（閒置 ${s.security.autoLockMinutes} 分鐘）` : '未啟用'}</span>
          </div>
          <p class="muted" style="margin:0;font-size:12px">為本機帳本加上 6 位數字密碼鎖、5 次錯誤防暴力冷卻與閒置自動上鎖；支援本機 Face ID／指紋快速解鎖。</p>
        </div>

        <div class="stack-sm">
          <button type="button" class="btn btn-primary btn-block" data-sec-pin-setup>${s.security.pinEnabled ? '更改 6 位密碼／閒置時間' : '設定 6 位數字密碼鎖'}</button>
          ${
            s.security.pinEnabled && webAuthnAllowed
              ? `<button type="button" class="btn btn-secondary btn-block" data-sec-biometric>${svgIcon('fingerprint', 'xs')}<span>${s.security.biometricEnabled ? '已啟用 Face ID／指紋（點擊停用）' : '啟用 Face ID／指紋快速解鎖'}</span></button>`
              : ''
          }
          ${s.security.pinEnabled ? `<button type="button" class="btn btn-secondary btn-block" data-sec-lock-now>${svgIcon('lock', 'xs')}<span>立即上鎖</span></button>` : ''}
          ${s.security.pinEnabled ? `<button type="button" class="btn btn-danger-soft btn-block" data-sec-disable-pin>停用密碼鎖</button>` : ''}
        </div>

        <div class="settings-list">
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">切出背景時自動模糊畫面</div>
              <div class="settings-row-sub">防止切換 App 預覽畫面洩露資產數字</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-sec-blur ${s.security.blurOnBackground ? 'checked' : ''} />
          </label>
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-sec-pin-setup]')?.addEventListener('click', () => openPinSetupSheet(ctx));
      panel.querySelector('[data-sec-biometric]')?.addEventListener('click', async () => {
        await callbacks.onToggleBiometric();
        openSecurityHubSheet(ctx, callbacks);
      });
      panel.querySelector('[data-sec-lock-now]')?.addEventListener('click', () => {
        ctx.closeSheet();
        callbacks.onLockNow();
      });
      panel.querySelector('[data-sec-disable-pin]')?.addEventListener('click', () => openDisablePinSheet(ctx));
      panel.querySelector<HTMLInputElement>('[data-sec-blur]')?.addEventListener('change', async (e) => {
        ctx.getState().security.blurOnBackground = (e.target as HTMLInputElement).checked;
        await ctx.persist();
        ctx.render();
      });
    }
  );
}

export function openCsvToolsSheet(
  ctx: AppContext,
  callbacks: {
    onTriggerCsvImport: () => void;
    onExportAllCsv: () => void;
  }
): void {
  ctx.openSheet(
    '銀行 CSV 匯入與匯出',
    `
      <div class="stack-md">
        <div class="card stack-sm" style="padding:13px">
          <strong style="font-size:13.5px">匯入銀行／信用卡月結單 CSV</strong>
          <p class="muted" style="margin:0;font-size:12px">支援香港常見銀行（HSBC、恒生、渣打、中銀、Mox、ZA 等）CSV 格式，自動去重並可逐筆預覽分類。</p>
          <button type="button" class="btn btn-primary btn-block" data-csv-import-btn>${svgIcon('file', 'xs')}<span>選擇 CSV 檔案匯入</span></button>
        </div>
        <div class="card stack-sm" style="padding:13px">
          <strong style="font-size:13.5px">匯出全部交易流水 CSV</strong>
          <p class="muted" style="margin:0;font-size:12px">匯出含 UTF-8 BOM 之標準試算表，可直接於 Excel、Numbers 或 Google Sheets 開啟而不亂碼。</p>
          <button type="button" class="btn btn-secondary btn-block" data-csv-export-btn>${svgIcon('table', 'xs')}<span>下載全部流水 CSV</span></button>
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-csv-import-btn]')?.addEventListener('click', () => {
        ctx.closeSheet();
        callbacks.onTriggerCsvImport();
      });
      panel.querySelector('[data-csv-export-btn]')?.addEventListener('click', () => {
        ctx.closeSheet();
        callbacks.onExportAllCsv();
      });
    }
  );
}

export function openRecycleBinSheet(
  ctx: AppContext,
  callbacks: { onClearTrash: () => void }
): void {
  const s = ctx.getState();
  const list = s.deletedTransactions;

  ctx.openSheet(
    `30 日交易回收筒（${list.length}）`,
    `
      <div class="stack-md">
        ${
          list.length === 0
            ? `<div class="empty-state-card">
                <div class="empty-state-icon">${svgIcon('trash', 'md')}</div>
                <strong>回收筒為空</strong>
                <div class="muted">誤刪任何交易均可於 30 日內在此一鍵還原。</div>
              </div>`
            : `<div class="stack-sm">
                ${list
                  .map(
                    (d) => `
                  <div class="row-between card" style="padding:10px 12px;gap:8px">
                    <div style="min-width:0">
                      <strong style="font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(d.title)}</strong>
                      <div class="muted tabular-nums" style="font-size:11.5px">${escapeHtml(d.date)} · ${formatMoney(d.amountHKD, { respectPrivacy: false })}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" style="flex-shrink:0" data-bin-restore="${escapeHtml(d.id)}">還原</button>
                  </div>`
                  )
                  .join('')}
              </div>
              <button type="button" class="btn btn-danger-soft btn-block" data-bin-clear>永久清空回收筒</button>`
        }
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-bin-restore]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const res = restoreDeletedTransaction(ctx.getState(), btn.dataset.binRestore || '');
          if (!res.ok) {
            ctx.showToast(res.error || '未能還原交易', { isError: true });
            return;
          }
          await ctx.persist();
          ctx.render();
          openRecycleBinSheet(ctx, callbacks);
          ctx.showToast('已從回收筒還原交易並重算結餘');
        });
      });
      panel.querySelector('[data-bin-clear]')?.addEventListener('click', () => {
        callbacks.onClearTrash();
      });
    }
  );
}

export function openSnapshotsSheet(
  ctx: AppContext,
  snapshots: LocalSnapshotRecord[],
  callbacks: { onRestoreSnapshot: (snapId: string) => Promise<void> | void }
): void {
  ctx.openSheet(
    `本機自動還原點（近 ${snapshots.length} 個）`,
    `
      <div class="stack-md">
        <p class="muted" style="margin:0;font-size:12px">每次進行重大操作（匯入資料、清空前、加密同步）前，系統都會自動保留本機快照，方便隨時時光倒流。</p>
        ${
          snapshots.length === 0
            ? `<div class="empty-state-card">
                <div class="empty-state-icon">${svgIcon('clock', 'md')}</div>
                <strong>尚未建立本機快照</strong>
                <div class="muted">下次執行備份或匯入時會自動保存還原點。</div>
              </div>`
            : `<div class="stack-sm">
                ${snapshots
                  .map(
                    (snap) => `
                  <div class="row-between card" style="padding:10px 12px;gap:8px">
                    <div style="min-width:0">
                      <strong style="font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(snap.reason)}</strong>
                      <div class="muted tabular-nums" style="font-size:11.5px">${escapeHtml(snap.savedAt.replace('T', ' ').slice(0, 16))} · ${snap.txCount} 筆交易</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-secondary" style="flex-shrink:0" data-snap-rollback="${escapeHtml(snap.id)}">回復此點</button>
                  </div>`
                  )
                  .join('')}
              </div>`
        }
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-snap-rollback]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await callbacks.onRestoreSnapshot(btn.dataset.snapRollback || '');
        });
      });
    }
  );
}


