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
import { processDueSchedules, saveRecurringSchedule } from '../../core/recurring.ts';
import {
  DEFAULT_FEATURE_TOGGLES,
  applyFeatureTogglePreset,
  findDuplicateAccounts,
  isFeatureEnabled,
  mergeDefaultCategories,
  renameMainCategory,
  type FeaturePresetId,
  type FeatureToggleKey,
} from '../../core/ledger.ts';
import { fetchLiveFxRates } from '../../core/liveFx.ts';
import { svgIcon } from '../icons.ts';
import {
  displayAccountGroupName,
  displayBankName,
  displayCardName,
  displayCategory,
  displayCurrencyName,
  displayFrequency,
  displaySubcategory,
  resolveLanguage,
  tr,
} from '../../core/i18n.ts';
import { openEditAccountSheet } from './entitySheets.ts';
import { localizeCoreError } from './backupSecuritySheets.ts';

export {
  clearSessionVaultPassphrase,
  handleVaultFileImport,
  openCloudBackupHubSheet,
  openCsvImportOptionsSheet,
  openCsvToolsSheet,
  openDisablePinSheet,
  openExportEncryptedVaultSheet,
  openPdfReportSheet,
  openPinSetupSheet,
  openPrivacyAndLegalSheet,
  openRecycleBinSheet,
  openSecurityHubSheet,
  openSnapshotsSheet,
} from './backupSecuritySheets.ts';

export function openBudgetAndSinkingSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const cats = Object.keys(s.customCategories);
  ctx.openSheet(
    tr(lang, '每月預算、分類結轉與年度儲備基金', 'Monthly Budget, Rollover & Sinking Funds'),
    `
      <div class="stack-md">
        <form id="sheet-budget-form" class="stack-sm">
          <label class="field">
            <span class="field-label">${tr(lang, '每月總消費預算 (HKD)', 'Monthly Total Spending Budget (HKD)')}</span>
            <input class="input tabular-nums" name="monthlyTotal" type="text" inputmode="none" data-open-calc value="${s.budgets.monthlyTotal > 0 ? s.budgets.monthlyTotal : ''}" placeholder="0.00" />
          </label>
          <div class="stack-sm">
            ${cats
              .slice(0, 10)
              .map(
                (c) => `
              <div class="row-between" style="gap:10px">
                <span style="font-size:13px;font-weight:700;min-width:68px">${escapeHtml(displayCategory(c, lang))}</span>
                <input class="input tabular-nums" style="flex:1" name="cat_${escapeHtml(c)}" type="text" inputmode="none" data-open-calc value="${s.budgets.categories[c] || ''}" placeholder="${tr(lang, '不設限', 'No limit')}" />
                <label style="font-size:11px;display:flex;align-items:center;gap:4px"><input type="checkbox" name="roll_${escapeHtml(c)}" ${s.budgets.rolloverCategories?.[c] ? 'checked' : ''} /> ${tr(lang, '結轉', 'Rollover')}</label>
              </div>`
              )
              .join('')}
          </div>
          <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存預算設定', 'Save Budget Settings')}</button>
        </form>

        <div class="stack-sm" style="padding-top:12px;border-top:1px solid var(--border-subtle)">
          <strong style="font-size:13px">${tr(lang, '年度儲備基金（Sinking Funds，如交稅／旅行／保險）', 'Annual Sinking Funds (e.g. Tax, Travel, Insurance)')}</strong>
          ${s.budgets.sinkingFunds
            .map(
              (sf) => `
            <div class="row-between card" style="padding:10px 12px">
              <div>
                <strong style="font-size:13px">${escapeHtml(sf.name)}</strong>
                <div class="muted tabular-nums">${tr(
                  lang,
                  `已儲 $${sf.savedHKD.toFixed(0)} / 目標 $${sf.targetHKD.toFixed(0)} · 月供 $${sf.monthlyContributionHKD.toFixed(0)}`,
                  `Saved $${sf.savedHKD.toFixed(0)} / Goal $${sf.targetHKD.toFixed(0)} · Monthly $${sf.monthlyContributionHKD.toFixed(0)}`
                )}</div>
              </div>
              <button type="button" class="btn btn-sm btn-danger-soft" data-del-sf="${escapeHtml(sf.id)}">${tr(lang, '刪除', 'Delete')}</button>
            </div>`
            )
            .join('')}
          <form id="sheet-add-sf" class="stack-sm">
            <input class="input" name="name" required placeholder="${tr(lang, '目標名稱（如：2027 交稅儲備）', 'Goal name (e.g. 2027 Tax Reserve)')}" />
            <div class="form-grid-2">
              <input class="input tabular-nums" name="target" type="text" inputmode="none" data-open-calc required placeholder="${tr(lang, '目標金額 HKD', 'Target amount (HKD)')}" />
              <input class="input tabular-nums" name="saved" type="text" inputmode="none" data-open-calc value="" placeholder="${tr(lang, '現已儲備 HKD（選填）', 'Saved so far (HKD, optional)')}" />
            </div>
            <div class="form-grid-2">
              <input class="input tabular-nums" name="monthly" type="text" inputmode="none" data-open-calc required placeholder="${tr(lang, '每月預留 HKD', 'Monthly contribution (HKD)')}" />
              <input class="input" name="targetDate" type="date" value="2027-01-31" required />
            </div>
            <button type="submit" class="btn btn-secondary btn-block">${tr(lang, '+ 新增年度儲備目標', '+ Add Sinking Fund Goal')}</button>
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
        ctx.showToast(tr(lang, '已更新每月預算與結轉規則', 'Monthly budget & rollover rules updated'));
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
        ctx.showToast(tr(lang, '已新增年度儲備基金目標', 'Sinking fund goal added'));
      });
    }
  );
}

export function openRecurringSheet(ctx: AppContext, editItem?: RecurringTransaction): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const cardTag = tr(lang, '信用卡', 'Card');
  const srcOpts = [
    ...s.accounts
      .filter((a) => a.type !== 'loan')
      .map((a) => `<option value="acc:${escapeHtml(a.id)}" ${editItem?.accountRef === `acc:${a.id}` ? 'selected' : ''}>${escapeHtml(a.name)}</option>`),
    ...s.creditCards.map((c) => `<option value="card:${escapeHtml(c.id)}" ${editItem?.accountRef === `card:${c.id}` ? 'selected' : ''}>[${cardTag}] ${escapeHtml(displayCardName(c.name, lang))}</option>`),
  ].join('');

  ctx.openSheet(
    editItem
      ? tr(lang, `編輯定期交易 · ${editItem.title}`, `Edit Recurring · ${editItem.title}`)
      : tr(lang, '新增定期交易排程', 'Add Recurring Schedule'),
    `
      <form id="sheet-rec-form" class="stack-sm">
        <label class="field"><span class="field-label">${tr(lang, '名稱', 'Title')}</span><input class="input" name="title" required value="${escapeHtml(editItem?.title || '')}" placeholder="${tr(lang, '例如：屋租、Netflix、每日咖啡', 'e.g. Rent, Netflix, Daily Coffee')}" /></label>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '金額 (HKD)', 'Amount (HKD)')}</span><input class="input tabular-nums" name="amount" type="text" inputmode="none" data-open-calc placeholder="0.00" required value="${editItem && editItem.amountOriginal > 0 ? editItem.amountOriginal : ''}" /></label>
          <label class="field">
            <span class="field-label">${tr(lang, '重複頻率', 'Frequency')}</span>
            <select class="select" name="frequency">
              ${(['每日', '每週', '每月', '每年'] as RecurringFrequency[])
                .map((f) => `<option value="${f}" ${(editItem?.frequency || '每月') === f ? 'selected' : ''}>${escapeHtml(displayFrequency(f, lang))}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '下次入帳日期', 'Next Due Date')}</span><input class="input" name="nextDate" type="date" value="${escapeHtml(editItem?.nextDate || getLocalDateStr())}" required /></label>
          <label class="field">
            <span class="field-label">${tr(lang, '結束方式', 'End Mode')}</span>
            <select class="select" name="endMode">
              <option value="indefinite" ${(editItem?.endMode || 'indefinite') === 'indefinite' ? 'selected' : ''}>${tr(lang, '無限期', 'Indefinite')}</option>
              <option value="count" ${editItem?.endMode === 'count' ? 'selected' : ''}>${tr(lang, '指定重覆次數', 'After N occurrences')}</option>
              <option value="date" ${editItem?.endMode === 'date' ? 'selected' : ''}>${tr(lang, '指定結束日期', 'On end date')}</option>
            </select>
          </label>
        </div>
        <div class="form-grid-2">
          <label class="field"><span class="field-label">${tr(lang, '重覆次數（選填）', 'Repeat Count (Optional)')}</span><input class="input tabular-nums" name="totalCount" type="number" min="1" value="${editItem?.totalCount || 12}" /></label>
          <label class="field"><span class="field-label">${tr(lang, '結束日期（選填）', 'End Date (Optional)')}</span><input class="input" name="endDate" type="date" value="${escapeHtml(editItem?.endDate || '')}" /></label>
        </div>
        <label class="field"><span class="field-label">${tr(lang, '付款／入帳來源', 'Account / Card')}</span><select class="select" name="accountRef">${srcOpts}</select></label>
        ${
          editItem
            ? `<div class="muted">${tr(
                lang,
                `目前月底日期錨點：每月 ${editItem.dayOfMonth} 號（若不改日期會自動保留）`,
                `Monthly anchor day: Day ${editItem.dayOfMonth} (preserved unless date changes)`
              )}</div>`
            : ''
        }
        <button type="submit" class="btn btn-primary btn-block">${editItem ? tr(lang, '儲存修改', 'Save Changes') : tr(lang, '建立定期交易', 'Create Schedule')}</button>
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
          category: editItem?.category || '家居',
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
          ctx.showToast(localizeCoreError(lang, res.error, '儲存失敗', 'Failed to save schedule'), { isError: true });
          return;
        }
        processDueSchedules(s);
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          editItem
            ? tr(lang, '已更新定期交易排程', 'Recurring schedule updated')
            : tr(lang, '已建立定期交易排程', 'Recurring schedule created')
        );
      });
    }
  );
}

export function openCategoriesManagerSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const renderSection = (flow: 'expense' | 'income', map: Record<string, string[]>) =>
    Object.entries(map)
      .map(([cat, subs]) => {
        const shownCat = displayCategory(cat, lang);
        return `
        <div class="card stack-sm" style="padding:10px 12px;gap:8px">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <strong>${escapeHtml(shownCat)} <span class="badge">${flow === 'income' ? tr(lang, '收入', 'Income') : tr(lang, '支出', 'Expense')}</span></strong>
            <div class="row-gap" style="gap:6px">
              <button type="button" class="btn btn-sm btn-secondary" data-rename-cat="${flow}|${escapeHtml(cat)}">${tr(lang, '重命名', 'Rename')}</button>
              <button type="button" class="btn btn-sm btn-danger-soft" data-del-cat="${flow}|${escapeHtml(cat)}">${tr(lang, '刪除', 'Delete')}</button>
            </div>
          </div>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px">
            ${
              subs.length
                ? subs
                    .map((sub) => {
                      const shownSub = displaySubcategory(sub, lang);
                      return `
                  <span class="badge" style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px">
                    <span>${escapeHtml(shownSub)}</span>
                    <button type="button" data-del-subcat="${flow}|${escapeHtml(cat)}|${escapeHtml(sub)}" aria-label="${escapeHtml(tr(lang, `刪除子分類 ${sub}`, `Delete subcategory ${shownSub}`))}" style="background:none;border:0;color:var(--danger);cursor:pointer;padding:0;line-height:1;display:inline-flex">${svgIcon('close', 'xs')}</button>
                  </span>`;
                    })
                    .join('')
                : `<span class="muted">${tr(lang, '無子分類', 'No subcategories')}</span>`
            }
          </div>
          <form class="row-gap" style="gap:6px" data-add-subcat-form="${flow}|${escapeHtml(cat)}">
            <input class="input" name="newSub" placeholder="${escapeHtml(tr(lang, `新增「${cat}」子分類...`, `Add subcategory to "${shownCat}"...`))}" style="flex:1;padding:6px 10px" required />
            <button type="submit" class="btn btn-sm btn-secondary">${tr(lang, '+ 加入', '+ Add')}</button>
          </form>
        </div>`;
      })
      .join('');

  ctx.openSheet(
    tr(lang, '自訂主分類與子分類管理', 'Categories & Subcategories'),
    `
      <div class="stack-md">
        <form id="sheet-add-cat" class="stack-sm">
          <div class="form-grid-2">
            <select class="select" name="flow">
              <option value="expense">${tr(lang, '支出分類', 'Expense Category')}</option>
              <option value="income">${tr(lang, '收入分類', 'Income Category')}</option>
            </select>
            <input class="input" name="mainCat" required placeholder="${tr(lang, '主分類名稱（如：寵物）', 'Category name (e.g. Pets)')}" />
          </div>
          <input class="input" name="subCats" placeholder="${tr(lang, '子分類（以逗號分隔，如：糧食, 醫療）', 'Subcategories (comma-separated, e.g. Food, Vet)')}" />
          <div class="row-gap">
            <button type="submit" class="btn btn-primary" style="flex:1">${tr(lang, '+ 新增／追加分類', '+ Add / Append Category')}</button>
            <button type="button" class="btn btn-secondary" data-merge-default-cats>${tr(lang, '補齊最新預設', 'Sync Defaults')}</button>
          </div>
        </form>
        <div class="stack-sm">
          ${renderSection('expense', s.customCategories)}
          ${renderSection('income', s.customIncomeCategories)}
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-merge-default-cats]')?.addEventListener('click', async () => {
        const res = mergeDefaultCategories(s);
        await ctx.persist();
        openCategoriesManagerSheet(ctx);
        if (res.addedCategories === 0 && res.addedSubcategories === 0) {
          ctx.showToast(tr(lang, '已包含全部最新預設分類與子分類', 'All latest default categories are already present'));
        } else {
          ctx.showToast(
            tr(
              lang,
              `已補齊 ${res.addedCategories} 個主分類及 ${res.addedSubcategories} 個子分類（現有自訂分類完全保留）`,
              `Added ${res.addedCategories} categories and ${res.addedSubcategories} subcategories (custom ones preserved)`
            )
          );
        }
      });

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
        ctx.showToast(tr(lang, `已更新分類「${mainCat}」`, `Updated category "${displayCategory(mainCat, lang)}"`));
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
          ctx.showToast(
            tr(
              lang,
              `已新增子分類「${cat} · ${newSub}」`,
              `Added subcategory "${displayCategory(cat, lang)} · ${displaySubcategory(newSub, lang)}"`
            )
          );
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
          ctx.showToast(tr(lang, `已刪除子分類「${sub}」`, `Deleted subcategory "${displaySubcategory(sub, lang)}"`));
        });
      });

      panel.querySelectorAll<HTMLElement>('[data-rename-cat]').forEach((b) => {
        b.addEventListener('click', () => {
          const [flowRaw, oldName] = (b.dataset.renameCat || '').split('|');
          const flow = flowRaw === 'income' ? 'income' : 'expense';
          const shownOld = displayCategory(oldName, lang);
          ctx.openSheet(
            tr(lang, `重命名主分類 · ${oldName}`, `Rename Category · ${shownOld}`),
            `
              <form id="sheet-rename-cat-form" class="stack-md">
                <p class="muted" style="margin:0">${tr(
                  lang,
                  `所有使用「${escapeHtml(oldName)}」的歷史交易、拆單項目、預算與定期排程將會自動同步更新。`,
                  `All historical transactions, splits, budgets, and recurring schedules using "${escapeHtml(shownOld)}" will be updated automatically.`
                )}</p>
                <label class="field">
                  <span class="field-label">${tr(lang, '新分類名稱', 'New Category Name')}</span>
                  <input class="input" name="newName" value="${escapeHtml(shownOld)}" required />
                </label>
                <button type="submit" class="btn btn-primary btn-block">${tr(lang, '確認重命名', 'Confirm Rename')}</button>
              </form>
            `,
            (rPanel) => {
              rPanel.querySelector<HTMLFormElement>('#sheet-rename-cat-form')?.addEventListener('submit', async (ev) => {
                ev.preventDefault();
                const nextName = String(new FormData(ev.target as HTMLFormElement).get('newName') || '').trim();
                const res = renameMainCategory(ctx.getState(), flow, oldName, nextName);
                if (!res.ok) {
                  ctx.showToast(localizeCoreError(lang, res.error, '重命名失敗', 'Rename failed'), { isError: true });
                  return;
                }
                await ctx.persist();
                ctx.render();
                openCategoriesManagerSheet(ctx);
                ctx.showToast(
                  tr(
                    lang,
                    `已將「${oldName}」改名為「${nextName}」（同步更新 ${res.updatedTxCount || 0} 筆交易）`,
                    `Renamed "${shownOld}" to "${nextName}" (${res.updatedTxCount || 0} transactions updated)`
                  )
                );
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
            ctx.showToast(tr(lang, '至少須保留一個主分類', 'At least one main category must remain'), { isError: true });
            return;
          }
          const fallback = Object.keys(map).find((k) => k === '其他' && k !== name) || Object.keys(map).find((k) => k !== name) || '其他';
          const affected = s.transactions.filter((t) => (flow === 'income' ? t.type === 'income' : t.type === 'expense') && t.category === name).length;
          const shownName = displayCategory(name, lang);
          const shownFallback = displayCategory(fallback, lang);
          ctx.openConfirmSheet({
            title: tr(lang, `確定刪除主分類「${name}」？`, `Delete category "${shownName}"?`),
            message:
              affected > 0
                ? tr(
                    lang,
                    `共有 ${affected} 筆歷史交易使用此分類，刪除後將安全歸類至「${fallback}」。`,
                    `${affected} historical transactions use this category and will be reassigned to "${shownFallback}".`
                  )
                : tr(lang, '刪除後可隨時重新新增。', 'You can recreate this category anytime.'),
            confirmLabel: tr(lang, '確認刪除', 'Confirm Delete'),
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
              ctx.showToast(tr(lang, `已刪除分類「${name}」`, `Deleted category "${shownName}"`));
            },
          });
        });
      });
    }
  );
}

export function openTemplatesManagerSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const cardTag = tr(lang, '信用卡', 'Card');
  const srcOpts = [
    ...s.accounts.filter((a) => a.type !== 'loan').map((a) => `<option value="acc:${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`),
    ...s.creditCards.map((c) => `<option value="card:${escapeHtml(c.id)}">[${cardTag}] ${escapeHtml(displayCardName(c.name, lang))}</option>`),
  ].join('');
  ctx.openSheet(
    tr(lang, '常用快速記帳範本管理', 'Quick Templates'),
    `
      <div class="stack-md">
        <div class="stack-sm">
          ${
            s.quickTemplates.length === 0
              ? `<div class="muted">${tr(lang, '暫無自訂範本。新增後會在總覽頁顯示一鍵記帳膠囊。', 'No custom templates yet. Added templates appear as one-tap pills on Home.')}</div>`
              : s.quickTemplates
                  .map(
                    (t) => `
                <div class="row-between card" style="padding:10px 12px">
                  <div>
                    <strong>${escapeHtml(t.name)}</strong>
                    <div class="muted">${escapeHtml(t.title)} · ${escapeHtml(displayCategory(t.category, lang))} · $${t.amountOriginal}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-danger-soft" data-del-tpl="${escapeHtml(t.id)}">${tr(lang, '刪除', 'Delete')}</button>
                </div>`
                  )
                  .join('')
          }
        </div>
        <form id="sheet-add-tpl" class="stack-sm" style="padding-top:10px;border-top:1px solid var(--border-subtle)">
          <strong style="font-size:13px">${tr(lang, '+ 新增常用範本', '+ Add Quick Template')}</strong>
          <div class="form-grid-2">
            <input class="input" name="name" required placeholder="${tr(lang, '按鈕短名（如：早餐咖啡）', 'Short label (e.g. Morning Coffee)')}" />
            <input class="input tabular-nums" name="amount" type="text" inputmode="none" data-open-calc required placeholder="${tr(lang, '預設金額 HKD', 'Default amount (HKD)')}" />
          </div>
          <div class="form-grid-2">
            <input class="input" name="title" required placeholder="${tr(lang, '商戶／描述', 'Merchant / Title')}" />
            <select class="select" name="category">${Object.keys(s.customCategories).map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(displayCategory(c, lang))}</option>`).join('')}</select>
          </div>
          <select class="select" name="accountRef">${srcOpts}</select>
          <button type="submit" class="btn btn-primary btn-block">${tr(lang, '新增範本', 'Add Template')}</button>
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
        ctx.showToast(tr(lang, '已新增常用記帳範本', 'Quick template added'));
      });
    }
  );
}

export function openBrokersFeeSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  ctx.openSheet(
    tr(lang, '券商港股／美股專屬費率管理', 'Broker HK / US Fee Schedules'),
    `
      <div class="stack-md">
        <form id="sheet-add-broker-form" class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <strong style="font-size:13px">${tr(lang, '+ 新增自訂券商', '+ Add Custom Broker')}</strong>
          <label class="field">
            <span class="field-label">${tr(lang, '券商名稱', 'Broker Name')}</span>
            <input class="input" name="newBrokerName" required placeholder="${tr(lang, '例如：輝立證券 Phillip / uSMART 盈立 / Charles Schwab', 'e.g. Phillip Securities / uSMART / Charles Schwab')}" />
          </label>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '港股平台費 (HKD)', 'HK Platform Fee (HKD)')}</span><input class="input tabular-nums" name="newHkPlat" type="text" inputmode="none" data-open-calc value="15" placeholder="15" /></label>
            <label class="field"><span class="field-label">${tr(lang, '港股最低佣金 (HKD)', 'HK Min Commission (HKD)')}</span><input class="input tabular-nums" name="newHkMinComm" type="text" inputmode="none" data-open-calc value="" placeholder="0" /></label>
          </div>
          <div class="form-grid-2">
            <label class="field"><span class="field-label">${tr(lang, '美股每股佣金 (USD)', 'US Per-Share Fee (USD)')}</span><input class="input tabular-nums" name="newUsShare" type="number" step="0.0001" min="0" value="0.0049" /></label>
            <label class="field"><span class="field-label">${tr(lang, '美股最低佣金 (USD)', 'US Min Commission (USD)')}</span><input class="input tabular-nums" name="newUsMin" type="number" step="0.01" min="0" value="0.99" /></label>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">${tr(lang, '新增自訂券商', 'Add Custom Broker')}</button>
        </form>

        <form id="sheet-brokers-form" class="stack-md">
          ${s.brokers
            .map((b) => {
              const u = b.usFeeProfile || {};
              return `
              <section class="card stack-sm" style="padding:12px">
                <div class="row-between">
                  <strong>${escapeHtml(displayBankName(b.name, lang))}${b.isDefault ? '' : ` <span class="badge accent">${tr(lang, '自訂', 'Custom')}</span>`}</strong>
                  ${!b.isDefault ? `<button type="button" class="btn btn-sm btn-danger-soft" data-del-broker="${escapeHtml(b.id)}">${tr(lang, '刪除', 'Delete')}</button>` : ''}
                </div>
                <div class="form-grid-2">
                  <label class="field"><span class="field-label">${tr(lang, '港股平台費 (HKD)', 'HK Platform Fee (HKD)')}</span><input class="input tabular-nums" name="hk_plat_${escapeHtml(b.id)}" type="number" step="0.01" value="${b.platformFee}" /></label>
                  <label class="field"><span class="field-label">${tr(lang, '美股每股佣金 (USD)', 'US Per-Share Fee (USD)')}</span><input class="input tabular-nums" name="us_share_${escapeHtml(b.id)}" type="number" step="0.0001" value="${u.perShareFee ?? 0}" /></label>
                </div>
                <div class="form-grid-2">
                  <label class="field"><span class="field-label">${tr(lang, '美股最低佣金 (USD)', 'US Min Commission (USD)')}</span><input class="input tabular-nums" name="us_min_${escapeHtml(b.id)}" type="number" step="0.01" value="${u.minCommission ?? 0}" /></label>
                  <label class="field"><span class="field-label">${tr(lang, '美股單筆上限 (%)', 'US Order Cap (%)')}</span><input class="input tabular-nums" name="us_cap_${escapeHtml(b.id)}" type="number" step="0.01" value="${u.maxPctOfNotional ? (u.maxPctOfNotional * 100).toFixed(2) : ''}" placeholder="${tr(lang, '如 0.5', 'e.g. 0.5')}" /></label>
                </div>
              </section>`;
            })
            .join('')}
          <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存所有券商費率', 'Save All Broker Fees')}</button>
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
        ctx.showToast(tr(lang, `已新增自訂券商「${name}」`, `Added custom broker "${name}"`));
      });

      panel.querySelectorAll<HTMLElement>('[data-del-broker]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const brokerId = btn.dataset.delBroker || '';
          const inUse = s.accounts.some((a) => a.brokerId === brokerId);
          if (inUse) {
            ctx.showToast(
              tr(
                lang,
                '尚有證券戶口套用此券商費率，請先切換該戶口的券商再刪除',
                'A brokerage account still uses this broker — switch its broker first'
              ),
              { isError: true }
            );
            return;
          }
          s.brokers = s.brokers.filter((b) => b.id !== brokerId);
          await ctx.persist();
          ctx.render();
          openBrokersFeeSheet(ctx);
          ctx.showToast(tr(lang, '已刪除自訂券商', 'Custom broker deleted'));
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
        ctx.showToast(tr(lang, '已更新券商港股與美股費率設定', 'Broker HK & US fee schedules updated'));
      });
    }
  );
}

export function openFxSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const codes = ['USD', 'CNY', 'JPY', 'EUR', 'GBP', 'CHF', 'AUD', 'CAD', 'SGD'];
  ctx.openSheet(
    tr(lang, '即時匯率同步與手動鎖定（1 外幣 → HKD）', 'Live FX Rates & Manual Locks (1 Foreign → HKD)'),
    `
      <div class="stack-md">
        <div class="row-between">
          <span class="muted">${tr(lang, '上次同步：', 'Last sync: ')}${s.fxUpdatedAt ? s.fxUpdatedAt.replace('T', ' ').slice(0, 16) : tr(lang, '內建離線匯率', 'Built-in offline rates')}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-sync-live-fx>${svgIcon('globe', 'xs')}<span>${tr(lang, '立即同步即時匯率', 'Sync Live FX')}</span></button>
        </div>
        <form id="sheet-fx-form" class="stack-sm">
          <p class="muted" style="margin:0">${tr(lang, '填入數值即鎖定該幣種（同步即時匯率時不會覆蓋）；留空則跟隨自動匯率。', 'Enter a value to lock a currency (preserved during live sync); leave blank to follow live rates.')}</p>
          ${codes
            .map(
              (c) => `
            <div class="row-between" style="gap:10px">
              <strong style="min-width:52px">${c}</strong>
              <input class="input tabular-nums" name="fx_${c}" type="number" step="0.0001" value="${s.fxManualOverrides[c] || ''}" placeholder="${tr(lang, '參考：', 'Ref: ')}${(s.fxRates[c] || 0).toFixed(4)}" />
            </div>`
            )
            .join('')}
          <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存手動匯率鎖定', 'Save Manual FX Locks')}</button>
        </form>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-sync-live-fx]')?.addEventListener('click', async () => {
        const res = await fetchLiveFxRates(s);
        if (!res.ok) {
          ctx.showToast(localizeCoreError(lang, res.error, '同步失敗', 'FX sync failed'), { isError: true });
          return;
        }
        await ctx.persist();
        openFxSheet(ctx);
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已更新 ${res.updatedCount} 種匯率${res.skippedLocked.length ? `（已保留鎖定：${res.skippedLocked.join(', ')}）` : ''}`,
            `Updated ${res.updatedCount} FX rates${res.skippedLocked.length ? ` (kept locked: ${res.skippedLocked.join(', ')})` : ''}`
          )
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
        ctx.showToast(tr(lang, '已更新手動匯率鎖定設定', 'Manual FX locks updated'));
      });
    }
  );
}


export function openTagsManagerSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const usageCount = (tg: string) => s.transactions.filter((t) => (t.tags || []).includes(tg)).length;
  ctx.openSheet(
    tr(lang, '常用 #標籤管理', 'Favorite #Tags'),
    `
      <div class="stack-md">
        <form id="sheet-add-tag-form" class="row-gap" style="gap:8px">
          <input class="input" name="tagName" placeholder="${tr(lang, '輸入新常用標籤（如：日本旅行、裝修）', 'Enter new favorite tag (e.g. JapanTrip, Reno)')}" style="flex:1" required />
          <button type="submit" class="btn btn-primary btn-sm">${tr(lang, '+ 新增', '+ Add')}</button>
        </form>
        <p class="muted" style="margin:0">${tr(lang, '常用標籤會在快速記帳與編輯交易頁下方顯示為一鍵點選膠囊。', 'Favorite tags appear as one-tap pills when recording or editing transactions.')}</p>
        <div class="stack-sm">
          ${
            s.tags.length === 0
              ? `<div class="muted">${tr(lang, '尚未建立常用標籤。', 'No favorite tags yet.')}</div>`
              : s.tags
                  .map(
                    (tg) => `
                  <div class="row-between card" style="padding:10px 12px">
                    <div>
                      <strong>#${escapeHtml(tg)}</strong>
                      <span class="muted" style="margin-left:6px">${tr(lang, `已用於 ${usageCount(tg)} 筆交易`, `Used in ${usageCount(tg)} transactions`)}</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-danger-soft" data-del-tag="${escapeHtml(tg)}">${tr(lang, '刪除', 'Delete')}</button>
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
          ctx.showToast(tr(lang, `已新增常用標籤 #${raw}`, `Added favorite tag #${raw}`));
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
          ctx.showToast(tr(lang, `已由常用清單移除 #${tg}（舊交易紀錄不受影響）`, `Removed #${tg} from favorites (existing transactions kept)`));
        });
      });
    }
  );
}

export function openCurrenciesSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const enabled = s.enabledCurrencies || { HKD: true };
  ctx.openSheet(
    tr(lang, '啟用貨幣篩選', 'Enabled Currencies'),
    `
      <div class="stack-md">
        <p class="muted" style="margin:0">${tr(lang, '只勾選常用貨幣，讓記帳與新增戶口時的幣種下拉選單更精簡（HKD 港幣為基準貨幣，永久啟用）。', 'Select only the currencies you use to keep currency pickers clean (HKD is the base currency and always enabled).')}</p>
        <div class="stack-sm">
          ${ALL_CURRENCIES.map((c) => {
            const isChecked = c.base || enabled[c.code] !== false;
            const rate = Number(s.fxManualOverrides[c.code] || s.fxRates[c.code] || 1);
            return `
              <label class="row-between card" style="padding:10px 12px;cursor:${c.base ? 'default' : 'pointer'}">
                <div>
                  <strong>${escapeHtml(c.code)}</strong> <span class="muted">${escapeHtml(displayCurrencyName(c.code, c.name, lang))}</span>
                  <div class="muted tabular-nums" style="font-size:11px">${c.base ? tr(lang, '基準貨幣（1.0000）', 'Base Currency (1.0000)') : `1 ${c.code} ≈ ${rate.toFixed(4)} HKD`}</div>
                </div>
                <input type="checkbox" data-toggle-currency="${escapeHtml(c.code)}" ${isChecked ? 'checked' : ''} ${c.base ? 'disabled' : ''} />
              </label>`;
          }).join('')}
        </div>
        <button type="button" class="btn btn-secondary btn-block" data-goto-fx-from-ccy>${svgIcon('globe', 'xs')}<span>${tr(lang, '前往同步／手動鎖定匯率', 'Manage Live FX & Manual Locks')}</span></button>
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
          ctx.showToast(cb.checked ? tr(lang, `已啟用貨幣 ${code}`, `Enabled currency ${code}`) : tr(lang, `已隱藏貨幣 ${code}`, `Hidden currency ${code}`));
        });
      });
      panel.querySelector('[data-goto-fx-from-ccy]')?.addEventListener('click', () => openFxSheet(ctx));
    }
  );
}

export function openFeatureTogglesSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const ft = { ...DEFAULT_FEATURE_TOGGLES, ...(s.featureToggles || {}) };
  const groups: Array<{
    title: string;
    items: Array<{ key: FeatureToggleKey; label: string; desc: string }>;
  }> = [
    {
      title: tr(lang, '日常記帳與習慣模組', 'Daily Recording & Habits'),
      items: [
        {
          key: 'budget',
          label: tr(lang, '月度預算與超支提醒', 'Monthly Budget & Overspend Alerts'),
          desc: tr(lang, '總覽預算進度條及分析頁「預算與預測」分頁', 'Home budget progress bar and Analytics "Budget & Forecast" tab'),
        },
        {
          key: 'safeToSpend',
          label: tr(lang, '今日安全可花金額（Safe-to-Spend）', 'Daily Safe-to-Spend'),
          desc: tr(lang, '按糧期剩餘日數計算每日建議可花額與無消費日統計', 'Calculates daily allowance until next payday plus no-spend day streaks'),
        },
        {
          key: 'calendarView',
          label: tr(lang, '月曆流水視圖與無消費日打卡', 'Calendar View & No-Spend Badges'),
          desc: tr(lang, '總覽流水切換「清單／月曆」模式，一目了然每日支出', 'Switch between List and Calendar modes on Home to inspect daily spend'),
        },
        {
          key: 'calendarHoliday',
          label: tr(lang, '香港公眾假期標註', 'Hong Kong Public Holidays'),
          desc: tr(lang, '於流水日期列與月曆顯示 2025–2027 香港公眾假期', 'Displays 2025–2027 HK public holidays on date headers and calendar'),
        },
        {
          key: 'tags',
          label: tr(lang, '交易標籤與標籤專案統計', 'Transaction #Tags & Claims Tracking'),
          desc: tr(lang, '記帳標籤膠囊、常用標籤管理與報銷追蹤', 'Tag pills when recording, favorite tag manager, and reimbursement views'),
        },
        {
          key: 'notes',
          label: tr(lang, '交易備註欄位', 'Transaction Notes Field'),
          desc: tr(lang, '編輯交易時顯示文字備註欄', 'Shows the optional text note field when adding or editing entries'),
        },
      ],
    },
    {
      title: tr(lang, '進階記帳與自動化模組', 'Advanced Recording & Automation'),
      items: [
        {
          key: 'cardAdvisor',
          label: tr(lang, '精明揀卡軍師（「今餐碌邊張卡？」）', 'Smart Card Advisor (Best Card Picker)'),
          desc: tr(lang, '輸入消費即排行錢包內淨回贈最高的信用卡（扣外幣費＋計上限）', 'Ranks your cards by net rebate after FX fees and monthly rebate caps'),
        },
        {
          key: 'applePayShortcut',
          label: tr(lang, 'Apple Pay / iOS 捷徑快速記帳', 'Apple Pay / iOS Shortcuts Auto-Record'),
          desc: tr(lang, '設定頁顯示 iOS 捷徑 Deep-Link 產生器與 3 步設定教學', 'Shows the iOS Shortcuts Deep-Link builder and setup wizard in Settings'),
        },
        {
          key: 'splitCategory',
          label: tr(lang, '單筆多分類拆帳（Split Category）', 'Split Categories'),
          desc: tr(lang, '同一張單拆成多個分類（如超市飲食＋日用品），對帳仍為單筆', 'Split one receipt across multiple categories while keeping one statement line'),
        },
        {
          key: 'receiptPhotos',
          label: tr(lang, '收據相片附件（本機 WebP）', 'Receipt Photo Attachments (Local WebP)'),
          desc: tr(lang, '於記帳與編輯時附加壓縮收據相片，適合 Claim 錢與保養留單', 'Attach compressed receipt photos locally for claims and warranties'),
        },
        {
          key: 'subscription',
          label: tr(lang, '訂閱篩選與定期交易排程', 'Subscriptions & Recurring Schedules'),
          desc: tr(lang, '總覽「訂閱」篩選、自動定期入帳與排程管理', 'Recurring filter on Home, auto-posting schedules, and schedule manager'),
        },
        {
          key: 'recurringBurnRate',
          label: tr(lang, '固定訂閱年度透視（Burn Rate）', 'Annual Subscription Burn Rate'),
          desc: tr(lang, '於分析頁折算每月固定開支與年度訂閱總額', 'Projects monthly fixed commitments and annualized subscription totals'),
        },
      ],
    },
    {
      title: tr(lang, '投資、香港資產與專業工具', 'Investing, HK Assets & Pro Tools'),
      items: [
        {
          key: 'stocks',
          label: tr(lang, '港美歐多券商證券持倉', 'Multi-Broker Stock Holdings (HK / US / Global)'),
          desc: tr(lang, '資產頁「證券持倉」、記帳頁「股票」分頁與浮盈匯兌拆解', 'Holdings tab, Stock trade entry mode, and unrealized P&L + FX breakdown'),
        },
        {
          key: 'liveStockQuotes',
          label: tr(lang, '股票即時自動報價（港／美／A 股）', 'Live Stock Quotes (HK / US / A-Shares)'),
          desc: tr(lang, '輸入代號自動抓取名稱與市價，並啟用「一鍵更新現價」（可關閉以達 100% 零外部連線）', 'Auto-fetches ticker names and live prices (disable for 100% offline mode)'),
        },
        {
          key: 'mpfAndDeposit',
          label: tr(lang, 'MPF 強積金、定期存款與資產配置圖', 'MPF, Time Deposits & Asset Allocation'),
          desc: tr(lang, '支援定期到期息自動回流現金流、MPF 獨立資產顯示與配置圓餅圖', 'Fixed deposit maturity settlement, MPF tracking, and allocation chart'),
        },
        {
          key: 'pdfReport',
          label: tr(lang, '一鍵列印／匯出月結財務報告 PDF', 'Print / Export Monthly PDF Report'),
          desc: tr(lang, '於分析頁產生乾淨的離線列印／存成 PDF 財務報表', 'Generates a clean offline print-to-PDF monthly statement in Analytics'),
        },
        {
          key: 'syncReminder',
          label: tr(lang, '未同步雲端變更提醒徽章', 'Unsynced Cloud Vault Reminder Badge'),
          desc: tr(lang, '累積 5 筆以上本機變更時於總覽與設定頁提示加密同步', 'Prompts to export an encrypted Vault after 5+ unsynced local changes'),
        },
        {
          key: 'webAuthnUnlock',
          label: tr(lang, 'Face ID／指紋（WebAuthn）快速解鎖', 'Face ID / Touch ID (WebAuthn) Unlock'),
          desc: tr(lang, '於 PWA 支援裝置啟用生物辨識一鍵解鎖密碼鎖', 'Enables biometric one-tap PIN unlock on supported PWA devices'),
        },
      ],
    },
  ];

  ctx.openSheet(
    tr(lang, '功能模組開關（按需要自由簡化）', 'Feature Modules (Customize UI)'),
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <strong style="font-size:13px">${tr(lang, '一鍵切換使用模式（照顧新手試用與進階理財）', 'One-Tap Mode Presets (Starter to Pro)')}</strong>
          <p class="muted" style="margin:0">${tr(lang, '關閉任何模組只會隱藏介面入口，不會刪除資料或影響結餘，隨時可單獨再開。', 'Turning off a module only hides its UI entry points — no data is deleted and balances remain intact.')}</p>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-apply-preset="lite">${tr(lang, '精簡記帳（新手試用）', 'Lite Mode (Starter)')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-apply-preset="standard">${tr(lang, '標準理財', 'Standard Finance')}</button>
            <button type="button" class="btn btn-sm btn-primary" data-apply-preset="full">${tr(lang, '全功能專業版', 'Full Pro Mode')}</button>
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
          const label =
            preset === 'lite'
              ? tr(lang, '精簡記帳模式', 'Lite Mode')
              : preset === 'standard'
              ? tr(lang, '標準理財模式', 'Standard Finance')
              : tr(lang, '全功能專業模式', 'Full Pro Mode');
          ctx.showToast(
            tr(
              lang,
              `已切換至「${label}」（所有歷史資料完整保留）`,
              `Switched to "${label}" (all historical data preserved)`
            )
          );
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
          ctx.showToast(
            cb.checked
              ? tr(lang, '已啟用該功能模組', 'Module enabled')
              : tr(lang, '已隱藏該功能入口（資料完整保留）', 'Module hidden (data preserved)')
          );
        });
      });
    }
  );
}

export { openApplePayShortcutSheet } from './applePaySheet.ts';

export function openDuplicateAccountsSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const groups = findDuplicateAccounts(s);
  ctx.openSheet(
    tr(lang, '疑似重複戶口檢查', 'Duplicate Account Check'),
    `
      <div class="stack-md">
        ${
          groups.length === 0
            ? `<div class="alert-banner info"><div><strong class="inline-icon-label">${svgIcon('check', 'sm')}<span>${tr(lang, '未發現重複戶口', 'No Duplicate Accounts Found')}</span></strong><div class="muted" style="margin-top:2px">${tr(lang, `目前全部 ${s.accounts.length} 個戶口名稱均為唯一。`, `All ${s.accounts.length} account names are unique.`)}</div></div></div>`
            : `<p class="muted" style="margin:0">${tr(
                lang,
                `發現 <strong>${groups.length} 組</strong>同名的疑似重複戶口。你可點「管理」更名區分，或刪除無交易紀錄的空戶口。`,
                `Found <strong>${groups.length} group(s)</strong> of accounts sharing a name. Tap "Manage" to rename them or remove unused empty accounts.`
              )}</p>
               <div class="stack-sm">
                 ${groups
                   .map(
                     (g) => `
                   <div class="card stack-sm" style="padding:12px">
                     <strong style="color:var(--warning)">${tr(
                       lang,
                       `重複名稱：${escapeHtml(g.accounts[0]?.account.name || g.normalizedName)}（共 ${g.accounts.length} 個）`,
                       `Duplicate name: ${escapeHtml(g.accounts[0]?.account.name || g.normalizedName)} (${g.accounts.length} total)`
                     )}</strong>
                     ${g.accounts
                       .map(
                         ({ account, txCount }) => `
                       <div class="row-between" style="padding-top:6px;border-top:1px solid var(--border-subtle);font-size:13px">
                         <div>
                           <strong>${escapeHtml(account.name)}</strong> <span class="badge">${escapeHtml(account.currency)}</span>
                           <div class="muted tabular-nums">${tr(
                             lang,
                             `結餘 ${formatMoney(account.balance, { currency: account.currency, respectPrivacy: false })} · ${txCount} 筆關聯交易`,
                             `Balance ${formatMoney(account.balance, { currency: account.currency, respectPrivacy: false })} · ${txCount} linked transactions`
                           )}</div>
                         </div>
                         <button type="button" class="btn btn-sm btn-secondary" data-manage-dup-acc="${escapeHtml(account.id)}">${tr(lang, '管理', 'Manage')}</button>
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
  const lang = resolveLanguage(s.generalSettings.language);
  const groups = s.accountGroups || [];
  const countInGroup = (gid: string) => s.accounts.filter((a) => a.groupId === gid).length;

  ctx.openSheet(
    tr(lang, '自訂戶口群組管理', 'Custom Account Groups'),
    `
      <div class="stack-md">
        <p class="muted" style="margin:0">${tr(
          lang,
          '自訂資產頁的戶口分組（例如：香港日常、離岸戶口、家庭共同儲蓄），再於各戶口「管理」頁指定所屬群組。',
          "Organize accounts on the Assets tab into custom groups (e.g. HK Daily, Offshore, Family Savings), then assign each account in its Manage sheet."
        )}</p>
        <form id="sheet-add-acc-group" class="row-gap" style="gap:8px">
          <input class="input" name="groupName" placeholder="${tr(lang, '輸入新群組名稱（如：離岸資產）', 'Enter new group name (e.g. Offshore Assets)')}" style="flex:1" required />
          <button type="submit" class="btn btn-primary btn-sm">${tr(lang, '+ 新增', '+ Add')}</button>
        </form>
        <div class="stack-sm">
          ${groups
            .map(
              (g) => `
            <div class="row-between card" style="padding:10px 12px">
              <div>
                <strong>${escapeHtml(displayAccountGroupName(g.name, lang))}</strong>
                <span class="muted" style="margin-left:6px">${tr(lang, `${countInGroup(g.id)} 個戶口`, `${countInGroup(g.id)} accounts`)}</span>
              </div>
              ${
                groups.length > 1
                  ? `<button type="button" class="btn btn-sm btn-danger-soft" data-del-acc-group="${escapeHtml(g.id)}">${tr(lang, '刪除', 'Delete')}</button>`
                  : `<span class="badge">${tr(lang, '預設', 'Default')}</span>`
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
          ctx.showToast(tr(lang, `已新增戶口群組「${name}」`, `Added account group "${name}"`));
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
          ctx.showToast(tr(lang, '已刪除戶口群組（原戶口已回歸預設分類）', 'Account group deleted (accounts moved back to default)'));
        });
      });
    }
  );
}

export function openFinancePrefsSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const g = s.generalSettings;
  const holidayEnabled = isFeatureEnabled(s, 'calendarHoliday');

  ctx.openSheet(
    tr(lang, '記帳與計算偏好', 'Finance & Ledger Preferences'),
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">${tr(lang, '每月糧期起始日', 'Monthly Payday Start')}</span>
              <select class="select" data-pref-select="monthStartDay">
                ${Array.from({ length: 31 }, (_, i) => i + 1)
                  .map(
                    (d) =>
                      `<option value="${d}" ${Number(g.monthStartDay || 1) === d ? 'selected' : ''}>${tr(
                        lang,
                        `每月 ${d} 號${d === 1 ? '（預設）' : d === 25 ? '（常見出糧日）' : ''}`,
                        `Day ${d}${d === 1 ? ' (Default)' : d === 25 ? ' (Common Payday)' : ''}`
                      )}</option>`
                  )
                  .join('')}
              </select>
            </label>
            <label class="field">
              <span class="field-label">${tr(lang, '日期顯示格式', 'Date Format')}</span>
              <select class="select" data-pref-select="dateFormat">
                <option value="YYYY-MM-DD" ${g.dateFormat === 'YYYY-MM-DD' ? 'selected' : ''}>YYYY-MM-DD</option>
                <option value="DD/MM/YYYY" ${g.dateFormat === 'DD/MM/YYYY' ? 'selected' : ''}>DD/MM/YYYY</option>
              </select>
            </label>
          </div>
          <label class="field">
            <span class="field-label">${tr(lang, '股票持倉成本計法', 'Stock Cost Basis Method')}</span>
            <select class="select" data-pref-select="stockCostMethod">
              <option value="diluted" ${g.stockCostMethod === 'diluted' ? 'selected' : ''}>${tr(lang, '攤薄成本法（已計股息／賣出回本）', 'Diluted Cost (Factors Dividends & Sales)')}</option>
              <option value="average" ${g.stockCostMethod === 'average' ? 'selected' : ''}>${tr(lang, '移動加權平均成本法', 'Weighted Average Cost')}</option>
            </select>
          </label>
        </div>

        <div class="settings-list">
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, '流水帳顯示交易時間（HH:mm）', 'Show transaction timestamp (HH:mm) in ledger')}</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="showTxTime" ${g.showTxTime ? 'checked' : ''} />
          </label>
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, '將投資買入金額計入現金流支出', 'Count stock buys as cashflow expenses')}</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="includeInvestInExpense" ${g.includeInvestInExpense ? 'checked' : ''} />
          </label>
          ${
            holidayEnabled
              ? `<label class="settings-row clickable">
                  <div class="settings-row-text">
                    <div class="settings-row-title">${tr(lang, '於流水日期列標註香港公眾假期', 'Show Hong Kong public holidays on date headers')}</div>
                  </div>
                  <input type="checkbox" class="toggle-switch" data-pref-toggle="showHkHolidays" ${g.showHkHolidays !== false ? 'checked' : ''} />
                </label>`
              : ''
          }
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, '代墊待報銷支出不計入個人預算', 'Exclude reimbursable claims from personal budget')}</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="hideReimbursableFromBudget" ${g.hideReimbursableFromBudget ? 'checked' : ''} />
          </label>
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, '將銀行 CSV 匯入紀錄計入收支摘要', 'Include imported bank CSV rows in cashflow summary')}</div>
            </div>
            <input type="checkbox" class="toggle-switch" data-pref-toggle="includeCsvInSummary" ${g.includeCsvInSummary ? 'checked' : ''} />
          </label>
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, '切出背景時自動模糊畫面保護私隱', 'Blur screen automatically when app moves to background')}</div>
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
          ctx.showToast(tr(lang, '已更新記帳偏好設定', 'Finance preferences updated'));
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
  const lang = resolveLanguage(s.generalSettings.language);
  const list = s.recurringTransactions;

  ctx.openSheet(
    tr(lang, `定期交易排程（${list.length}）`, `Recurring Schedules (${list.length})`),
    `
      <div class="stack-md">
        <button type="button" class="btn btn-primary btn-block" data-sheet-add-rec>${tr(lang, '+ 新增定期交易', '+ Add Recurring Schedule')}</button>
        ${
          list.length === 0
            ? `<div class="empty-state-card">
                <div class="empty-state-icon">${svgIcon('calendar', 'md')}</div>
                <strong>${tr(lang, '尚未設定定期交易', 'No Recurring Schedules Yet')}</strong>
                <div class="muted">${tr(lang, '支援每日、每週、每月、每年及指定重覆次數，例如出糧、租金、Netflix、Gym。', 'Supports daily, weekly, monthly, yearly, or fixed-count schedules such as salary, rent, Netflix, or gym.')}</div>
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
                          ${r.paused ? `<span class="badge warning">${tr(lang, '已暫停', 'Paused')}</span>` : ''}
                        </div>
                        <div class="muted" style="font-size:11.5px;margin-top:2px">${escapeHtml(displayFrequency(r.frequency, lang))} · ${tr(lang, '下次', 'Next')} ${escapeHtml(r.nextDate || tr(lang, '已完成', 'Completed'))}${r.endMode === 'count' ? ` · ${r.postedCount}/${r.totalCount}` : ''}</div>
                      </div>
                      <strong class="tabular-nums" style="flex-shrink:0">${formatMoney(r.amount, { respectPrivacy: false })}</strong>
                    </div>
                    <div class="row-gap" style="justify-content:flex-end;gap:6px">
                      <button type="button" class="btn btn-sm btn-secondary" data-sheet-edit-rec="${escapeHtml(r.id)}">${tr(lang, '編輯', 'Edit')}</button>
                      <button type="button" class="btn btn-sm btn-secondary" data-sheet-toggle-rec="${escapeHtml(r.id)}">${r.paused ? tr(lang, '恢復', 'Resume') : tr(lang, '暫停', 'Pause')}</button>
                      <button type="button" class="btn btn-sm btn-danger-soft" data-sheet-del-rec="${escapeHtml(r.id)}">${tr(lang, '刪除', 'Delete')}</button>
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
          ctx.showToast(
            item.paused
              ? tr(lang, `已暫停「${item.title}」`, `Paused "${item.title}"`)
              : tr(lang, `已恢復「${item.title}」`, `Resumed "${item.title}"`)
          );
        });
      });
      panel.querySelectorAll<HTMLElement>('[data-sheet-del-rec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.sheetDelRec || '';
          const item = ctx.getState().recurringTransactions.find((r) => r.id === id);
          if (!item) return;
          ctx.openConfirmSheet({
            title: tr(lang, `刪除定期排程「${item.title}」？`, `Delete recurring schedule "${item.title}"?`),
            message: tr(lang, '刪除後不會影響過去已自動入帳的歷史流水。', 'Previously posted transactions will not be affected.'),
            confirmLabel: tr(lang, '確認刪除', 'Confirm Delete'),
            danger: true,
            onConfirm: async () => {
              const st = ctx.getState();
              st.recurringTransactions = st.recurringTransactions.filter((r) => r.id !== id);
              await ctx.persist();
              ctx.render();
              openRecurringListSheet(ctx);
              ctx.showToast(tr(lang, `已刪除定期排程「${item.title}」`, `Deleted recurring schedule "${item.title}"`));
            },
          });
        });
      });
    }
  );
}

