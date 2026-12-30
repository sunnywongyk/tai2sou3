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
  mergeDefaultCategories,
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
import {
  type AppLanguage,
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

const CORE_ERROR_EN_MAP: Record<string, string> = {
  '請輸入有效名稱、正數金額與下次入帳日期': 'Please enter a valid title, positive amount, and next due date',
  '請輸入至少 1 次的有效重覆次數': 'Please enter a valid repeat count of at least 1',
  '結束日期必須有效且不能早於下次入帳日期': 'End date must be valid and not earlier than the next due date',
  '分類名稱不可為空': 'Category name cannot be empty',
  '找不到原有分類': 'Original category not found',
  '目前環境不支援網絡請求': 'Network requests are not supported in this environment',
  '主備匯率服務暫時無法連線，已維持現有離線匯率': 'Live FX services are temporarily unavailable; keeping offline rates',
  '加密密碼至少需要 4 個字元': 'Passphrase must be at least 4 characters',
  '無效的睇數加密備份格式': 'Invalid LookUp$ encrypted backup format',
  '請輸入解密密碼': 'Please enter the decryption passphrase',
  '加密備份的 PBKDF2 參數異常，已拒絕解密以防安全風險': 'Rejected backup due to unsafe PBKDF2 parameters',
  '密碼錯誤或加密檔案已損毀': 'Incorrect passphrase or corrupted backup file',
  '備份完整性校驗失敗（SHA-256 不符）': 'Backup integrity check failed (SHA-256 mismatch)',
  '備份檔案不是有效的 JSON 或加密 Vault 格式': 'File is not valid JSON or an encrypted Vault backup',
  '回收筒中找不到此交易': 'Transaction not found in Recycle Bin',
  '無法還原此交易（與後續交易衝突）': 'Unable to restore transaction (conflicts with later entries)',
};

function localizeCoreError(
  lang: AppLanguage,
  errMsg: string | undefined,
  fallbackZh: string,
  fallbackEn: string
): string {
  if (lang !== 'en') return errMsg || fallbackZh;
  if (!errMsg) return fallbackEn;
  if (CORE_ERROR_EN_MAP[errMsg]) return CORE_ERROR_EN_MAP[errMsg];
  const existsMatch = errMsg.match(/^分類「(.+)」已存在$/);
  if (existsMatch?.[1]) return `Category "${displayCategory(existsMatch[1], lang)}" already exists`;
  if (!/[\u4e00-\u9fff]/.test(errMsg)) return errMsg;
  return fallbackEn;
}

const SNAPSHOT_REASON_EN_MAP: Record<string, string> = {
  '匯出加密備份': 'Exported encrypted backup',
  '智慧合併備份前自動快照': 'Auto-snapshot before Smart Merge',
  '完成雙機 Vault 智慧合併': 'Completed Vault Smart Merge',
  '匯入備份前自動快照': 'Auto-snapshot before backup restore',
  '完成 Vault 備份還原': 'Completed Vault backup restore',
  'CSV 帳單匯入': 'Bank CSV statement import',
  '完成初次開帳設定': 'Completed initial ledger setup',
  '由安全恢復模式重設全新帳本': 'Reset ledger from safe recovery mode',
  '載入香港示範帳本': 'Loaded HK demo ledger',
  '同步香港公開卡／券商範本': 'Synced HK card & broker templates',
  '清空全部資料前自動備份': 'Auto-backup before clearing all data',
  '回復快照前自動備份': 'Auto-backup before restoring snapshot',
  '自動快照': 'Auto-snapshot',
};

function displaySnapshotReason(reason: string, lang: AppLanguage): string {
  if (lang !== 'en' || !reason) return reason;
  if (SNAPSHOT_REASON_EN_MAP[reason]) return SNAPSHOT_REASON_EN_MAP[reason];
  if (reason.startsWith('定期到期結算：')) {
    return `Fixed deposit maturity: ${reason.slice('定期到期結算：'.length)}`;
  }
  return reason;
}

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

export function openPinSetupSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const hasExisting = Boolean(s.security.pinEnabled && s.security.pinHash);
  ctx.openSheet(
    hasExisting
      ? tr(lang, '更改安全密碼鎖與閒置時間', 'Change PIN & Auto-Lock')
      : tr(lang, '設定安全密碼鎖與閒置自動上鎖', 'Set PIN Lock & Auto-Lock'),
    `
      <form id="sheet-pin-form" class="stack-md">
        ${
          hasExisting
            ? `<label class="field"><span class="field-label">${tr(lang, '請先輸入目前 6 位數字密碼', 'Enter Current 6-Digit PIN')}</span><input class="input mono" name="currentPin" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="${tr(lang, '目前 6 位數字', 'Current 6 digits')}" /></label>`
            : ''
        }
        <label class="field"><span class="field-label">${hasExisting ? tr(lang, '輸入新 6 位數字密碼', 'Enter New 6-Digit PIN') : tr(lang, '輸入 6 位數字密碼', 'Enter 6-Digit PIN')}</span><input class="input mono" name="pin1" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="${tr(lang, '6 位數字', '6 digits')}" /></label>
        <label class="field"><span class="field-label">${tr(lang, '再次確認 6 位數字密碼', 'Confirm 6-Digit PIN')}</span><input class="input mono" name="pin2" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="${tr(lang, '再次輸入', 'Re-enter PIN')}" /></label>
        <label class="field">
          <span class="field-label">${tr(lang, '閒置／背景自動上鎖時間（分鐘，0 = 僅啟動時鎖）', 'Idle / Background Auto-Lock (minutes, 0 = on launch only)')}</span>
          <input class="input tabular-nums" name="autoLock" type="number" min="0" max="60" value="${s.security.autoLockMinutes ?? 5}" />
        </label>
        <p class="muted" style="margin:0">${tr(lang, '安全說明：密碼經 PBKDF2-SHA256（150,000 次疊代）雜湊保護，用以提供本機 App 介面解鎖防護。', 'Security note: Your PIN is hashed with PBKDF2-SHA256 (150,000 iterations) to protect local app access.')}</p>
        <button type="submit" class="btn btn-primary btn-block">${hasExisting ? tr(lang, '驗證並更新密碼鎖', 'Verify & Update PIN') : tr(lang, '啟用並儲存密碼鎖', 'Enable & Save PIN')}</button>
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
            ctx.showToast(tr(lang, '目前密碼不正確，未能更改密碼鎖', 'Incorrect current PIN — unable to update'), { isError: true });
            return;
          }
        }
        const p1 = String(fd.get('pin1') || '');
        const p2 = String(fd.get('pin2') || '');
        if (!/^\d{6}$/.test(p1) || p1 !== p2) {
          ctx.showToast(tr(lang, '請輸入兩次相符的 6 位數字密碼', 'Please enter two matching 6-digit PINs'), { isError: true });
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
        ctx.showToast(
          tr(
            lang,
            `已啟用 6 位密碼鎖（PBKDF2 保護 · 閒置 ${s.security.autoLockMinutes} 分鐘自動上鎖）`,
            `6-digit PIN lock enabled (PBKDF2 · auto-lock after ${s.security.autoLockMinutes} min)`
          )
        );
      });
    }
  );
}

export function openDisablePinSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  ctx.openSheet(
    tr(lang, '停用 App 安全密碼鎖', 'Disable PIN Lock'),
    `
      <form id="sheet-disable-pin-form" class="stack-md">
        <p class="muted" style="margin:0">${tr(lang, '為防止他人趁手機未鎖屏時關閉保護，請先輸入目前的 6 位數字密碼以確認停用。', 'To prevent unauthorized changes while your device is unlocked, enter your current 6-digit PIN to disable lock protection.')}</p>
        <label class="field">
          <span class="field-label">${tr(lang, '目前 6 位數字密碼', 'Current 6-Digit PIN')}</span>
          <input class="input mono" name="currentPin" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" required placeholder="${tr(lang, '請輸入現行密碼', 'Enter current PIN')}" />
        </label>
        <button type="submit" class="btn btn-danger btn-block">${tr(lang, '驗證並停用密碼鎖', 'Verify & Disable PIN Lock')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-disable-pin-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const cur = String(new FormData(ev.target as HTMLFormElement).get('currentPin') || '');
        const ok = await verifyPin(cur, s.security.pinHash, s.security.pinSalt, s.security.pinKdf);
        if (!ok) {
          ctx.showToast(tr(lang, '密碼不正確，未能停用密碼鎖', 'Incorrect PIN — lock remains enabled'), { isError: true });
          return;
        }
        s.security.pinEnabled = false;
        delete s.security.pinHash;
        delete s.security.pinSalt;
        delete s.security.pinKdf;
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(tr(lang, '已驗證並停用安全密碼鎖', 'PIN lock verified and disabled'));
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
  const lang = resolveLanguage(s.generalSettings.language);
  const boundName = getBoundVaultFilename();
  const useExistingBound = hasBoundVaultHandle() && !rebind;
  const receiptCount = s.transactions.filter((t) => Boolean(t.receiptAttachmentId)).length;
  ctx.openSheet(
    tr(lang, '個人雲端端對端加密備份', 'E2E Encrypted Cloud Backup'),
    `
      <form id="sheet-vault-exp" class="stack-md">
        <p class="muted" style="margin:0">
          ${tr(
            lang,
            '資料將在本機以 AES-GCM-256 加密並存成 <code>.lookupbackup</code> 備份檔，可安全存於 iCloud Drive 或 Google Drive。',
            'Your data is encrypted locally with AES-GCM-256 into a <code>.lookupbackup</code> file, safe to store in iCloud Drive or Google Drive.'
          )}
        </p>
        ${useExistingBound ? `<div class="badge positive">${tr(lang, '已綁定雲端檔案：', 'Bound cloud file: ')}${escapeHtml(boundName || '')}</div>` : ''}
        <label class="field">
          <span class="field-label">${tr(lang, '加密密碼（至少 4 字元；上鎖或關閉頁籤立即清除記憶體）', 'Encryption Passphrase (min 4 chars; cleared on lock or tab close)')}</span>
          <input class="input" name="pass" type="password" minlength="4" value="${escapeHtml(sessionVaultPassphrase)}" required />
        </label>
        <label class="row-between" style="font-size:13px;cursor:pointer;gap:10px">
          <span>${tr(lang, `連同本機收據相片一併加密打包（目前 ${receiptCount} 張）`, `Include local receipt photos in encrypted bundle (${receiptCount} photos)`)}</span>
          <input type="checkbox" class="toggle-switch" name="includeAttachments" checked />
        </label>
        <button type="submit" class="btn btn-primary btn-block">${svgIcon('keyLock', 'xs')}<span>${useExistingBound ? tr(lang, '一鍵加密覆寫同步', 'One-Tap Encrypted Sync') : tr(lang, '加密並儲存 .lookupbackup', 'Encrypt & Save .lookupbackup')}</span></button>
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
          await ctx.persist(tr(lang, '匯出加密備份', 'Exported encrypted backup'));
          ctx.closeSheet();
          ctx.render();
          const attCount = attachments ? Object.keys(attachments).length : 0;
          const attNote = attCount > 0 ? tr(lang, `（含 ${attCount} 張收據）`, ` (${attCount} receipts)`) : '';
          ctx.showToast(
            saved.mode === 'fs-access'
              ? tr(lang, `已直接加密同步至檔案：${saved.filename}${attNote}`, `Encrypted & synced directly to ${saved.filename}${attNote}`)
              : saved.mode === 'capacitor-share' || saved.mode === 'web-share'
              ? tr(lang, `已透過原生分享匯出加密備份：${saved.filename}${attNote}`, `Shared encrypted backup: ${saved.filename}${attNote}`)
              : tr(lang, `已下載加密備份：${saved.filename}${attNote}`, `Downloaded encrypted backup: ${saved.filename}${attNote}`)
          );
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') return;
          ctx.showToast(localizeCoreError(lang, (err as Error).message, '匯出失敗', 'Backup export failed'), { isError: true });
        }
      });
    }
  );
}

export async function handleVaultFileImport(ctx: AppContext, rawText: string): Promise<void> {
  const lang = resolveLanguage(ctx.getState().generalSettings.language);
  const confirmRestore = (preview: Awaited<ReturnType<typeof inspectAndImportVault>>) => {
    const local = ctx.getState();
    const hasLocalData = local.transactions.length > 0 || local.accounts.length > 0 || local.creditCards.length > 0;
    const conflictNote = preview.isOlderThanLocal
      ? `<div class="badge warning" style="align-self:flex-start">${tr(lang, '注意：此備份時間早於本機上次同步時間', 'Warning: This backup is older than your last local sync')}</div>`
      : '';

    ctx.openSheet(
      preview.isEncrypted
        ? tr(lang, '還原或合併加密 Vault', 'Restore or Merge Encrypted Vault')
        : tr(lang, '還原或合併 JSON 備份', 'Restore or Merge JSON Backup'),
      `
        <div class="stack-md">
          ${conflictNote}
          <div class="card" style="background:var(--bg-surface-muted);padding:12px;font-size:13px">
            <strong>${tr(lang, '備份檔內容預覽', 'Backup Preview')}</strong>
            <div class="muted" style="margin-top:4px">${tr(
              lang,
              `${preview.accountCount} 個戶口 · ${preview.cardCount} 張信用卡 · ${preview.txCount} 筆交易 · ${preview.holdingCount} 隻持倉${preview.attachmentCount > 0 ? ` · ${preview.attachmentCount} 張收據相片` : ''}`,
              `${preview.accountCount} accounts · ${preview.cardCount} cards · ${preview.txCount} transactions · ${preview.holdingCount} holdings${preview.attachmentCount > 0 ? ` · ${preview.attachmentCount} receipts` : ''}`
            )}</div>
            <div class="muted" style="margin-top:2px">${tr(lang, '匯出時間：', 'Exported: ')}${escapeHtml(preview.exportedAt.replace('T', ' ').slice(0, 16))}</div>
          </div>
          <p class="muted" style="margin:0">${tr(lang, '操作前會自動為現有本機帳本建立一個還原點快照。', 'An automatic local snapshot will be created before applying changes.')}</p>
          ${
            hasLocalData
              ? `<button type="button" class="btn btn-primary btn-block" data-vault-merge>${tr(lang, '智慧合併兩機紀錄（保留本機＋併入新交易，推薦）', 'Smart Merge Both Devices (Recommended)')}</button>`
              : ''
          }
          <button type="button" class="btn ${hasLocalData ? 'btn-secondary' : 'btn-primary'} btn-block" data-vault-overwrite>${tr(lang, '完整覆蓋還原（以備份檔完全取代本機）', 'Overwrite Local Data with Backup')}</button>
        </div>
      `,
      (panel) => {
        panel.querySelector('[data-vault-merge]')?.addEventListener('click', async () => {
          ctx.storage.unlockWrites();
          await ctx.storage.createRollingSnapshot(ctx.getState(), tr(lang, '智慧合併備份前自動快照', 'Auto-snapshot before Smart Merge'));
          const res = mergeVaultStates(ctx.getState(), preview.state);
          const restoredAtt = await ctx.storage.importAttachments(preview.attachments, false);
          res.merged.cloudSync.lastSyncAt = new Date().toISOString();
          res.merged.cloudSync.unsyncedChangesCount = 0;
          ctx.setState(res.merged);
          ctx.applyTheme(res.merged.generalSettings.theme);
          const afterLang = resolveLanguage(res.merged.generalSettings.language);
          await ctx.persist(tr(afterLang, '完成雙機 Vault 智慧合併', 'Completed Vault Smart Merge'));
          ctx.closeSheet();
          ctx.render();
          ctx.showToast(
            tr(
              afterLang,
              `智慧合併完成：新增 ${res.addedTx} 筆、更新 ${res.updatedTx} 筆交易${restoredAtt > 0 ? `、匯入 ${restoredAtt} 張收據` : ''}`,
              `Smart Merge complete: ${res.addedTx} added, ${res.updatedTx} updated${restoredAtt > 0 ? `, ${restoredAtt} receipts imported` : ''}`
            )
          );
        });

        panel.querySelector('[data-vault-overwrite]')?.addEventListener('click', async () => {
          ctx.storage.unlockWrites();
          await ctx.storage.createRollingSnapshot(ctx.getState(), tr(lang, '匯入備份前自動快照', 'Auto-snapshot before backup restore'));
          const restoredAtt = await ctx.storage.importAttachments(preview.attachments, preview.attachmentCount > 0);
          preview.state.cloudSync.lastSyncAt = new Date().toISOString();
          preview.state.cloudSync.unsyncedChangesCount = 0;
          ctx.setState(preview.state);
          ctx.applyTheme(preview.state.generalSettings.theme);
          const afterLang = resolveLanguage(preview.state.generalSettings.language);
          await ctx.persist(tr(afterLang, '完成 Vault 備份還原', 'Completed Vault backup restore'), true);
          ctx.closeSheet();
          ctx.render();
          ctx.showToast(
            tr(
              afterLang,
              `已成功還原 ${preview.txCount} 筆交易${restoredAtt > 0 ? `與 ${restoredAtt} 張收據相片` : ''}（兼容 v3/v4/v5 格式）`,
              `Restored ${preview.txCount} transactions${restoredAtt > 0 ? ` & ${restoredAtt} receipts` : ''} (v3/v4/v5 compatible)`
            )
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
        tr(lang, '解密 .lookupbackup 加密備份', 'Decrypt .lookupbackup Backup'),
        `
          <form id="sheet-vault-dec" class="stack-md">
            <label class="field"><span class="field-label">${tr(lang, '請輸入此 Vault 的解密密碼', 'Enter Vault Decryption Passphrase')}</span><input class="input" name="pass" type="password" required /></label>
            <button type="submit" class="btn btn-primary btn-block">${tr(lang, '解密並預覽內容', 'Decrypt & Preview')}</button>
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
              ctx.showToast(localizeCoreError(lang, (decErr as Error).message, '解密失敗', 'Decryption failed'), { isError: true });
            }
          });
        }
      );
    } else {
      ctx.showToast(localizeCoreError(lang, (err as Error).message, '匯入失敗', 'Import failed'), { isError: true });
    }
  }
}

export function openCsvImportOptionsSheet(ctx: AppContext, csvText: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const cardTag = tr(lang, '信用卡', 'Card');
  const srcOpts = [
    `<option value="">${tr(lang, '僅匯入歷史紀錄（不變動結餘）', 'Import history only (do not alter balances)')}</option>`,
    ...s.accounts.filter((a) => a.type !== 'loan').map((a) => `<option value="acc:${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`),
    ...s.creditCards.map((c) => `<option value="card:${escapeHtml(c.id)}">[${cardTag}] ${escapeHtml(displayCardName(c.name, lang))}</option>`),
  ].join('');

  ctx.openSheet(
    tr(lang, '確認銀行 CSV 匯入設定', 'Bank CSV Import Options'),
    `
      <form id="sheet-csv-form" class="stack-md">
        <label class="field">
          <span class="field-label">${tr(lang, '香港銀行月結單格式範本', 'HK Bank Statement Format Preset')}</span>
          <select class="select" name="preset">
            <option value="generic">${tr(lang, '自動偵測（標準／通用 CSV）', 'Auto-Detect (Standard / Generic CSV)')}</option>
            <option value="hsbc">${tr(lang, '滙豐 HSBC（支援 DD MMM YYYY / CR / DR）', 'HSBC (supports DD MMM YYYY / CR / DR)')}</option>
            <option value="bochk">${tr(lang, '中銀香港 BOCHK', 'BOCHK (Bank of China HK)')}</option>
            <option value="hangseng">${tr(lang, '恒生銀行 Hang Seng', 'Hang Seng Bank')}</option>
            <option value="scb">${tr(lang, '渣打香港 SCB', 'Standard Chartered HK (SCB)')}</option>
            <option value="citi">${tr(lang, '花旗銀行 Citi HK', 'Citibank HK')}</option>
            <option value="za">${tr(lang, '眾安銀行 ZA Bank', 'ZA Bank')}</option>
            <option value="mox">Mox Bank</option>
          </select>
        </label>
        <label class="field"><span class="field-label">${tr(lang, '對應戶口／信用卡', 'Target Account / Card')}</span><select class="select" name="accountRef">${srcOpts}</select></label>
        <div class="stack-sm">
          <label class="row-gap" style="font-size:13px;cursor:pointer"><input type="checkbox" name="invertSign" /> ${tr(lang, '反轉正負號（若信用卡帳單將消費匯出為正數請勾選）', 'Invert signs (check if card statement exports spending as positive)')}</label>
          <label class="row-gap" style="font-size:13px;cursor:pointer"><input type="checkbox" name="adjustBalance" /> ${tr(lang, '同時將匯入紀錄計入所選戶口／信用卡結餘', 'Also adjust selected account / card balance with imported rows')}</label>
        </div>
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px" data-csv-preview-box>
          <strong style="font-size:12.5px">${tr(lang, '匯入前明細預覽（前 5 筆）', 'Import Preview (First 5 Rows)')}</strong>
          <div class="muted" style="font-size:12px">${tr(lang, '載入預覽中…', 'Loading preview...')}</div>
        </div>
        <p class="muted" style="margin:0">${tr(lang, '系統會自動偵測 UTF-8 BOM、英文月份日期及 ±2 日內相同金額的重複交易並略過。', 'Automatically handles UTF-8 BOM, English month dates, and skips duplicate entries with the same amount within ±2 days.')}</p>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '開始智慧匯入', 'Start Smart Import')}</button>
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
          ? `<div class="badge warning" style="align-self:flex-start">${tr(lang, '偵測到信用卡單欄多為正數，建議勾選「反轉正負號」或選擇對應銀行範本', 'Detected mostly positive single-column card amounts — consider checking "Invert signs" or selecting a bank preset')}</div>`
          : '';
        const rowsHtml =
          preview.sampleRows.length === 0
            ? `<div class="muted" style="font-size:12px">${tr(lang, '未能解析任何有效列，請檢查 CSV 欄位標題（需含日期與金額）。', 'No valid rows detected. Check CSV headers (must include Date and Amount).')}</div>`
            : preview.sampleRows
                .map(
                  (r) => `
              <div class="row-between" style="font-size:12px;padding:4px 0;border-top:1px solid var(--border-subtle);gap:8px">
                <div style="min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                  <span class="mono muted">${escapeHtml(r.date)}</span> · ${escapeHtml(r.title)}${r.isDuplicate ? ` <span class="badge warning">${tr(lang, '重複略過', 'Duplicate')}</span>` : ''}
                </div>
                <strong class="tabular-nums" style="color:${r.type === 'expense' ? 'var(--danger)' : 'var(--positive)'}">
                  ${r.type === 'expense' ? '-' : '+'}$${r.amountHKD.toFixed(2)}
                </strong>
              </div>`
                )
                .join('');

        previewBox.innerHTML = `
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <strong style="font-size:12.5px">${tr(
              lang,
              `匯入前明細預覽（將匯入 ${preview.validCount} 筆 · 重複 ${preview.duplicateCount} 筆）`,
              `Import Preview (${preview.validCount} to import · ${preview.duplicateCount} duplicates)`
            )}</strong>
            <span class="muted tabular-nums" style="font-size:11.5px">${tr(
              lang,
              `支 -$${preview.expenseTotalHKD.toFixed(2)} · 收 +$${preview.incomeTotalHKD.toFixed(2)}`,
              `Out -$${preview.expenseTotalHKD.toFixed(2)} · In +$${preview.incomeTotalHKD.toFixed(2)}`
            )}</span>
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
          : tr(lang, 'CSV 歷史匯入', 'CSV History Import');
        const res = importStatementCsv(s, csvText, {
          accountRef: ref || undefined,
          accountName: accName,
          preset,
          invertSign: fd.get('invertSign') === 'on',
          adjustBalance: fd.get('adjustBalance') === 'on' && !!ref,
        });
        await ctx.persist(tr(lang, 'CSV 帳單匯入', 'Bank CSV statement import'));
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `CSV 匯入完成：新增 ${res.imported} 筆、去重略過 ${res.duplicates} 筆、無效 ${res.skipped} 筆`,
            `CSV import complete: ${res.imported} added, ${res.duplicates} duplicates skipped, ${res.skipped} invalid`
          )
        );
      });
    }
  );
}

export function openPrivacyAndLegalSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  ctx.openSheet(
    tr(lang, '私隱承諾、資料歸屬與診斷支援', 'Privacy Pledge & Diagnostics'),
    `
      <div class="stack-md" style="font-size:13px;line-height:1.65">
        <div class="card" style="background:var(--bg-surface-muted);padding:14px">
          <strong class="inline-icon-label">${svgIcon('shield', 'sm')}<span>${tr(lang, 'Local-First 零追蹤私隱承諾（App Store / Play Store 聲明）', 'Local-First Zero-Tracking Privacy Pledge')}</span></strong>
          <ul style="margin:8px 0 0;padding-left:18px">
            <li>${tr(lang, '<strong>本機優先儲存</strong>：你的所有戶口、信用卡、股票與交易流水只儲存在本機 IndexedDB，不會上傳至任何開發者伺服器。', '<strong>Local-First Storage</strong>: All accounts, credit cards, holdings, and transactions stay exclusively in your device IndexedDB — never uploaded to any developer server.')}</li>
            <li>${tr(lang, '<strong>零廣告、零行為追蹤</strong>：不包含第三方分析 SDK、廣告追蹤器或用戶帳號系統。', '<strong>Zero Ads & Zero Tracking</strong>: No third-party analytics SDKs, ad trackers, or user account logins.')}</li>
            <li>${tr(lang, '<strong>個人雲端端對端加密</strong>：匯出之 <code>.lookupbackup</code> 檔案於本機以 AES-GCM-256 加密，密鑰由你自行掌控。', '<strong>E2E Encrypted Cloud Vault</strong>: Exported <code>.lookupbackup</code> files are encrypted locally with AES-GCM-256 using a passphrase only you control.')}</li>
            <li>${tr(lang, '<strong>非金融中介聲明</strong>：睇數純屬個人記帳與資產整理工具，不涉及證券交易執行、投資建議或資金託管。', '<strong>Not a Financial Intermediary</strong>: LookUp$ is strictly a personal finance tracker and does not execute trades, offer investment advice, or hold custody of funds.')}</li>
          </ul>
        </div>
        <div class="row-gap" style="flex-wrap:wrap">
          <a class="btn btn-secondary btn-sm" href="./privacy.html" target="_blank" rel="noopener">${tr(lang, '完整私隱政策網頁 (Privacy Policy)', 'Full Privacy Policy')}</a>
          <a class="btn btn-secondary btn-sm" href="./support.html" target="_blank" rel="noopener">${tr(lang, '使用教學與支援 (Support)', 'Guide & Support')}</a>
        </div>
        <div class="row-gap">
          <button type="button" class="btn btn-secondary btn-block" data-export-diag>${svgIcon('activity', 'xs')}<span>${tr(lang, '匯出去識別化診斷檔（不含金額與私隱）', 'Export De-Identified Diagnostics (Zero Amounts / PII)')}</span></button>
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelector('[data-export-diag]')?.addEventListener('click', () => {
        const diag = buildDeidentifiedDiagnostics(s);
        ctx.downloadTextFile(`tai2sou3_diagnostics_${getLocalDateStr()}.json`, JSON.stringify(diag, null, 2), 'application/json');
        ctx.showToast(tr(lang, '已匯出去識別化診斷檔（零金額、零個人資料）', 'Exported de-identified diagnostics (zero amounts, zero PII)'));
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
          desc: tr(lang, '於分析頁折算每月固定底薪開支與年度訂閱總額', 'Projects monthly fixed commitments and annualized subscription totals'),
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

export function openApplePayShortcutSheet(ctx: AppContext, initialStep = 1): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const cardTag = tr(lang, '信用卡', 'Card');
  const accTag = tr(lang, '戶口', 'Account');
  const baseUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://sunnywongyk.github.io/tai2sou3/';
  const sources = [
    ...s.creditCards.map((c) => ({ ref: `card:${c.id}`, label: `[${cardTag}] ${displayCardName(c.name, lang)}` })),
    ...s.accounts
      .filter((a) => a.type !== 'loan' && a.type !== 'mpf')
      .map((a) => ({ ref: `acc:${a.id}`, label: `[${accTag}] ${a.name}` })),
  ];
  const defaultSource = sources[0]?.ref || 'card:HSBC';
  let currentStep = Math.min(5, Math.max(1, initialStep));
  let triggerMode: 'applepay' | 'notification' = 'applepay';
  let selectedSource = defaultSource;
  let autoCommitMode: '0' | '1' = '0';
  let sandboxText =
    lang === 'en'
      ? 'HSBC HK: Card ending 3941 spent HKD 48.00 at STARBUCKS COFFEE'
      : 'HSBC HK: 你的尾號 3941 信用卡於 STARBUCKS COFFEE 簽帳 HKD 48.00';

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

  const formatParsedMerchant = (merchant: string): string => {
    if (lang !== 'en') return merchant;
    if (merchant === '通知自動記帳') return 'Auto-Recorded Alert';
    if (merchant.endsWith(' 消費')) {
      const app = merchant.slice(0, -3).trim();
      const appEn = app === '八達通' ? 'Octopus' : displayBankName(app, lang);
      return `${appEn} Spend`;
    }
    return merchant;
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
          <strong style="font-size:16px">${tr(lang, '選擇自動記帳觸發方式', 'Choose Auto-Record Trigger')}</strong>
          <p class="muted" style="margin:0;font-size:12.5px">
            ${tr(lang, '支援兩種免交銀行密碼的 iPhone 捷徑觸發，可只設一種或兩者並用：', 'Supports two password-free iPhone Shortcuts triggers — set up either or both:')}
          </p>
          <div class="seg-tabs seg-tabs-full">
            <button type="button" class="seg-tab ${triggerMode === 'applepay' ? 'active' : ''}" data-ap-mode="applepay">${tr(lang, '① Apple Pay 拍卡', '1. Apple Pay Tap')}</button>
            <button type="button" class="seg-tab ${triggerMode === 'notification' ? 'active' : ''}" data-ap-mode="notification">${tr(lang, '② 銀行／八達通通知', '2. Bank / Octopus Alert')}</button>
          </div>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
            <div class="form-grid-2">
              <label class="field">
                <span class="field-label">${tr(lang, '預設付款卡／戶口', 'Default Card / Account')}</span>
                <select class="select" data-sc-source>
                  ${
                    sources.length
                      ? sources
                          .map(
                            (x) =>
                              `<option value="${escapeHtml(x.ref)}" ${x.ref === selectedSource ? 'selected' : ''}>${escapeHtml(x.label)}</option>`
                          )
                          .join('')
                      : `<option value="${escapeHtml(defaultSource)}">${tr(lang, '預設來源', 'Default Source')}</option>`
                  }
                </select>
              </label>
              <label class="field">
                <span class="field-label">${tr(lang, '開啟模式', 'Launch Mode')}</span>
                <select class="select" data-sc-auto>
                  <option value="0" ${autoCommitMode === '0' ? 'selected' : ''}>${tr(lang, '預填表單確認（建議）', 'Pre-fill Form for Review (Recommended)')}</option>
                  <option value="1" ${autoCommitMode === '1' ? 'selected' : ''}>${tr(lang, '直接自動入帳', 'Auto-Commit Immediately')}</option>
                </select>
              </label>
            </div>
            <label class="field">
              <span class="field-label">${
                triggerMode === 'applepay'
                  ? tr(lang, 'Apple Pay 捷徑網址範本', 'Apple Pay Shortcut URL Template')
                  : tr(lang, '銀行／八達通／PayMe 通知解析網址範本', 'Bank / Octopus / PayMe Alert Parser URL Template')
              }</span>
              <input class="input mono" data-sc-url readonly value="${escapeHtml(buildShortcutUrl())}" style="font-size:11px" />
            </label>
            <button type="button" class="btn btn-primary btn-sm btn-block" data-sc-copy>${svgIcon('copy', 'xs')}<span>${tr(lang, '複製此捷徑網址範本', 'Copy Shortcut URL Template')}</span></button>
          </div>
        </div>
      `;
    } else if (currentStep === 2) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '在「捷徑」建立動作', 'Build Actions in Apple Shortcuts')}</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px;font-size:12.5px;line-height:1.6">
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">1</span>
              <div>${tr(
                lang,
                '打開 iPhone「<strong>捷徑</strong>」App，於自動化或新捷徑中加入動作「<strong>URL</strong>」，貼上剛才複製的網址。',
                'Open the iPhone <strong>Shortcuts</strong> app, add the <strong>URL</strong> action to a new automation or shortcut, and paste the copied URL template.'
              )}</div>
            </div>
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">2</span>
              <div>
                ${
                  triggerMode === 'applepay'
                    ? tr(
                        lang,
                        '把網址中的 <code>AMOUNT</code> 換成「捷徑輸入 → <strong>金額</strong>」、<code>MERCHANT</code> 換成「<strong>商戶</strong>」、<code>CARD</code> 換成「<strong>卡片名稱</strong>」（先加一個「編碼 URL」動作效果更穩）。',
                        'Replace <code>AMOUNT</code> with <strong>Shortcut Input → Amount</strong>, <code>MERCHANT</code> with <strong>Merchant</strong>, and <code>CARD</code> with <strong>Card Name</strong> (add a "URL Encode" action first for best reliability).'
                      )
                    : tr(
                        lang,
                        '把網址中的 <code>NOTIFICATION_TEXT</code> 換成「<strong>編碼 URL（通知內容）</strong>」變數，LookUp$ 會自動抽出金額、幣種、商戶及卡尾 4 位。',
                        'Replace <code>NOTIFICATION_TEXT</code> with the <strong>URL Encoded (Notification Text)</strong> variable. LookUp$ automatically extracts amount, currency, merchant, and card last 4 digits.'
                      )
                }
              </div>
            </div>
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">3</span>
              <div>${tr(
                lang,
                '再加入動作「<strong>打開 URL</strong>」（會開啟 LookUp$ 睇數並自動套用商戶分類與信用卡回贈）。',
                'Add the <strong>Open URLs</strong> action (launches LookUp$ with auto-matched category and credit card rebate).'
              )}</div>
            </div>
          </div>
          <div class="row-gap">
            <button type="button" class="btn btn-secondary btn-sm" style="flex:1" data-sc-copy>${svgIcon('copy', 'xs')}<span>${tr(lang, '再複製網址', 'Copy URL Again')}</span></button>
            <a class="btn btn-primary btn-sm" style="flex:1;text-align:center" href="shortcuts://">${tr(lang, '打開「捷徑」App', 'Open Shortcuts App')}</a>
          </div>
        </div>
      `;
    } else if (currentStep === 3) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '開啟兩個自動化觸發', 'Enable Automation Triggers')}</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px;font-size:12.5px;line-height:1.55">
            <div>
              <strong>${tr(lang, '觸發 ①：Apple Pay 拍卡', 'Trigger 1: Apple Pay Tap')}</strong>
              <div class="muted" style="margin-top:2px">${tr(
                lang,
                '於「捷徑 → 自動化 → 新增」選擇「<strong>交易（點一下任何卡時）</strong>」，勾選常用信用卡並開啟「<strong>立即執行</strong>」。',
                'In <strong>Shortcuts → Automation → New</strong>, choose <strong>Transaction (When I tap any card)</strong>, select your cards, and enable <strong>Run Immediately</strong>.'
              )}</div>
            </div>
            <div style="padding-top:8px;border-top:1px solid var(--border-subtle)">
              <strong>${tr(lang, '觸發 ②：收到銀行／電子錢包通知時', 'Trigger 2: Bank / E-Wallet Notifications')}</strong>
              <div class="muted" style="margin-top:2px">
                ${tr(
                  lang,
                  '於支援通知觸發的 iOS 版本加入「<strong>收到來自…的通知時</strong>」，建議勾選：<strong>銀包</strong>（八達通付款通知是由「銀包」發出！）、<strong>八達通</strong>、<strong>HSBC HK</strong>、<strong>BOCHK 中銀香港</strong>、<strong>PayMe</strong>、<strong>AlipayHK</strong>。',
                  'On iOS versions supporting notification triggers, add <strong>When Receiving Notification From</strong> and select: <strong>Wallet</strong> (Octopus alerts come from Apple Wallet!), <strong>Octopus</strong>, <strong>HSBC HK</strong>, <strong>BOCHK</strong>, <strong>PayMe</strong>, and <strong>AlipayHK</strong>.'
                )}
              </div>
            </div>
            <div class="alert-banner warning" style="padding:8px 10px;font-size:12px">
              <div>${tr(
                lang,
                '<strong>重要提醒：</strong>切勿留下空白的「過濾條件（如 標題包含）」，如有空白篩選行請直接刪除，否則 iOS 不會觸發自動化。',
                '<strong>Important:</strong> Never leave an empty filter row (such as "Title Contains"). Delete any blank filter conditions or iOS will not trigger the automation.'
              )}</div>
            </div>
          </div>
          <a class="btn btn-primary btn-sm btn-block" style="text-align:center" href="shortcuts://">${tr(lang, '前往「捷徑」開啟自動化', 'Open Shortcuts Automation')}</a>
        </div>
      `;
    } else if (currentStep === 4) {
      const parsed = parsePaymentNotificationText(sandboxText, ctx.getState(), {
        fallbackSourceRef: selectedSource,
      });
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '實測香港通知自動解析引擎', 'Test HK Notification Parser Sandbox')}</strong>
          <p class="muted" style="margin:0;font-size:12px">${tr(lang, '點選下方香港常見銀行／錢包範例，或直接貼上你手機收到的真實通知，即時檢視辨識結果：', 'Tap an example HK bank/wallet alert below or paste a real notification to preview parsed fields:')}</p>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="hsbc">${tr(lang, 'HSBC 簽帳', 'HSBC Card')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="octopus">${tr(lang, '八達通（銀包）', 'Octopus (Wallet)')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="payme">${tr(lang, 'PayMe 付款', 'PayMe')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="alipay">AlipayHK</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="jpy">${tr(lang, '日本旅行 JPY', 'Japan Travel JPY')}</button>
          </div>
          <textarea class="input" rows="2" data-sandbox-input style="font-size:12.5px;resize:vertical">${escapeHtml(sandboxText)}</textarea>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:11px 12px;font-size:12.5px">
            <div class="row-between">
              <span class="muted">${tr(lang, '辨識金額與類型', 'Detected Amount & Type')}</span>
              <strong class="tabular-nums">${
                parsed.amount > 0
                  ? `${parsed.txType === 'income' ? tr(lang, '收入 +', 'Income +') : tr(lang, '支出 -', 'Expense -')}${escapeHtml(parsed.currency)} ${parsed.amount.toFixed(2)}`
                  : tr(lang, '未偵測到金額', 'No amount detected')
              }</strong>
            </div>
            <div class="row-between">
              <span class="muted">${tr(lang, '商戶／摘要', 'Merchant / Summary')}</span>
              <strong>${escapeHtml(formatParsedMerchant(parsed.merchant))}</strong>
            </div>
            <div class="row-between">
              <span class="muted">${tr(lang, '自動配對付款工具', 'Matched Payment Source')}</span>
              <strong>${escapeHtml(
                parsed.matchedSourceLabel
                  ? displayCardName(parsed.matchedSourceLabel, lang)
                  : tr(lang, '將使用預設戶口／卡', 'Will use default account / card')
              )}</strong>
            </div>
            <div class="row-between">
              <span class="muted">${tr(lang, '預測分類', 'Predicted Category')}</span>
              <span class="badge positive">${escapeHtml(displayCategory(parsed.suggestedCategory, lang))}</span>
            </div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm btn-block" data-sandbox-run>${tr(lang, '以這則通知開啟記帳預填測試', 'Test Pre-Fill Entry with This Alert')}</button>
        </div>
      `;
    } else {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '檢查捷徑連線設定', 'Verify Shortcut Connection')}</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:13px">
            <div class="row-gap" style="gap:8px">
              <span class="settings-status-dot ${testedAt ? 'ok' : 'warn'}"></span>
              <strong style="font-size:13.5px">${
                testedAt
                  ? tr(
                      lang,
                      `已通過連線測試（${escapeHtml(testedAt.replace('T', ' ').slice(0, 16))}）`,
                      `Connection verified (${escapeHtml(testedAt.replace('T', ' ').slice(0, 16))})`
                    )
                  : tr(lang, '尚未確認捷徑連線', 'Shortcut connection not tested yet')
              }</strong>
            </div>
            <p class="muted" style="margin:0;font-size:12px">
              ${tr(
                lang,
                '按下「測試設定」會以真實 Deep-Link 呼叫 LookUp$ 睇數，確認此裝置的瀏覽器／PWA 能順利接手捷徑跳轉。',
                'Tap "Test Connection" to launch LookUp$ via a live Deep-Link and verify your browser/PWA handles Shortcuts handoff.'
              )}
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-block" data-sc-test-conn>${tr(lang, '測試設定', 'Test Connection')}</button>
          <button type="button" class="btn btn-secondary btn-sm btn-block" data-sc-test-sample>${tr(lang, '模擬拍 Apple Pay（Starbucks $48）', 'Simulate Apple Pay Tap (Starbucks $48)')}</button>
          <div class="muted" style="font-size:11.5px;line-height:1.5;padding-top:4px">
            ${tr(
              lang,
              '提示：網頁 PWA 版觸發時會短暫開啟畫面寫入帳本；日後以 Capacitor 打包上架原生 iOS App 時，將升級為系統級 App Intent 實現鎖屏背景靜默全自動記帳。',
              'Tip: The web PWA briefly opens to save the entry. Native iOS builds with Capacitor upgrade this to system App Intents for silent background logging.'
            )}
          </div>
        </div>
      `;
    }

    body.innerHTML = `
      <div class="stack-md">
        <div class="wizard-header">
          <div class="wizard-dots">${dotsHtml}</div>
          <span class="muted tabular-nums" style="font-size:12px;font-weight:700">${tr(lang, `第 ${currentStep} 步，共 5 步`, `Step ${currentStep} of 5`)}</span>
        </div>
        ${stepContent}
        <div class="row-between" style="padding-top:8px;border-top:1px solid var(--border-subtle)">
          <button type="button" class="btn btn-ghost btn-sm" data-ap-prev ${currentStep === 1 ? 'disabled' : ''}>${tr(lang, '‹ 上一步', '‹ Back')}</button>
          ${
            currentStep < 5
              ? `<button type="button" class="btn btn-primary btn-sm" data-ap-next>${tr(lang, '下一步 ›', 'Next ›')}</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" data-sheet-close>${tr(lang, '完成', 'Done')}</button>`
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
          ctx.showToast(tr(lang, '已複製捷徑網址範本', 'Shortcut URL template copied'));
        } catch {
          ctx.showToast(tr(lang, '請長按上方網址欄位手動複製', 'Press and hold the URL field above to copy manually'));
        }
      });
    });

    const SAMPLES: Record<string, string> =
      lang === 'en'
        ? {
            hsbc: 'HSBC HK: Card ending 3941 spent HKD 48.00 at STARBUCKS COFFEE',
            octopus: 'Wallet · Octopus deducted HK$24.50 · MTR',
            payme: 'PayMe: You paid HK$68.00 to Cafe de Coral',
            alipay: 'AlipayHK: You paid HK$132.80 to PARKnSHOP Supermarket',
            jpy: 'HSBC HK: Card ending 2196 spent JPY 3,200 at DON QUIJOTE',
          }
        : {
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
    tr(lang, 'iPhone 自動記帳設定指南', 'iPhone Auto-Record Setup Guide'),
    `<div data-ap-wizard-body></div>`,
    (panel) => {
      renderStep(panel);
    }
  );
}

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

export function openCloudBackupHubSheet(
  ctx: AppContext,
  health: StorageHealthReport | null,
  callbacks: {
    onTriggerImport: () => Promise<void> | void;
    onExportPlainJson: () => void;
  }
): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const kb = health ? (health.bytes / 1024).toFixed(1) : '0.0';
  const boundName = getBoundVaultFilename();
  const unsynced = Number(s.cloudSync?.unsyncedChangesCount || 0);

  ctx.openSheet(
    tr(lang, '個人雲端加密備份', 'Encrypted Cloud Vault'),
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <div class="row-between">
            <strong style="font-size:13px">${tr(lang, '零伺服器・個人雲端端對端加密', 'Zero-Server · E2E Encrypted Personal Cloud')}</strong>
            ${unsynced > 0 ? `<span class="badge warning">${tr(lang, `未同步 ${unsynced} 筆`, `${unsynced} unsynced`)}</span>` : `<span class="badge positive">${tr(lang, '已同步', 'Synced')}</span>`}
          </div>
          <p class="muted" style="margin:0;font-size:12px">
            ${tr(
              lang,
              '將帳本以個人密碼加密存成 <code>.lookupbackup</code> 檔案並放於 iCloud Drive 或 Google Drive，跨裝置隨時匯入合併並向下兼容舊版備份。',
              'Encrypt your ledger with a personal passphrase into a <code>.lookupbackup</code> file in iCloud Drive or Google Drive. Import and smart-merge across devices anytime.'
            )}
          </p>
          <div class="muted tabular-nums" style="font-size:11.5px">
            ${tr(lang, '上次備份：', 'Last backup: ')}${s.lastBackupAt ? escapeHtml(s.lastBackupAt.slice(0, 10)) : tr(lang, '未有紀錄', 'Never')} · ${tr(lang, '本機容量', 'Local size')} ${kb} KB
            ${hasBoundVaultHandle() ? `<br/>${tr(lang, '已綁定同步檔：', 'Bound vault file: ')}<strong>${escapeHtml(boundName || '')}</strong>` : ''}
          </div>
        </div>

        <div class="stack-sm">
          <button type="button" class="btn btn-primary btn-block" data-hub-export-vault>${svgIcon('keyLock', 'xs')}<span>${hasBoundVaultHandle() ? tr(lang, '一鍵加密同步至已綁定檔案', 'One-Tap Encrypted Sync to Bound File') : tr(lang, '匯出加密備份 (.lookupbackup)', 'Export Encrypted Backup (.lookupbackup)')}</span></button>
          ${hasBoundVaultHandle() ? `<button type="button" class="btn btn-secondary btn-block" data-hub-rebind-vault>${tr(lang, '更改已綁定同步檔案', 'Change Bound Vault File')}</button>` : ''}
          <button type="button" class="btn btn-secondary btn-block" data-hub-import-vault>${svgIcon('upload', 'xs')}<span>${tr(lang, '匯入／合併 .lookupbackup 或舊版備份', 'Import / Merge .lookupbackup or Legacy Backup')}</span></button>
          <button type="button" class="btn btn-ghost btn-block" data-hub-export-json>${tr(lang, '匯出未加密明文 JSON（緊急用途）', 'Export Unencrypted Plain JSON (Emergency)')}</button>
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
  const lang = resolveLanguage(s.generalSettings.language);
  const caps = getPlatformCapabilities();
  const webAuthnAllowed = isFeatureEnabled(s, 'webAuthnUnlock') && caps.supportsWebAuthn;

  ctx.openSheet(
    tr(lang, '密碼鎖與生物辨識', 'PIN Lock & Biometrics'),
    `
      <div class="stack-md">
        <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
          <div class="row-between">
            <strong style="font-size:13px">${tr(lang, 'App 安全保護', 'App Security Protection')}</strong>
            <span class="badge ${s.security.pinEnabled ? 'positive' : 'warning'}">${
              s.security.pinEnabled
                ? tr(lang, `已啟用（閒置 ${s.security.autoLockMinutes} 分鐘）`, `Enabled (Idle ${s.security.autoLockMinutes}m)`)
                : tr(lang, '未啟用', 'Off')
            }</span>
          </div>
          <p class="muted" style="margin:0;font-size:12px">${tr(lang, '為本機帳本加上 6 位數字密碼鎖、5 次錯誤防暴力冷卻與閒置自動上鎖；支援本機 Face ID／指紋快速解鎖。', 'Protect your local ledger with a 6-digit PIN, 5-attempt lockout cooldown, idle auto-lock, and Face ID / Touch ID quick unlock.')}</p>
        </div>

        <div class="stack-sm">
          <button type="button" class="btn btn-primary btn-block" data-sec-pin-setup>${s.security.pinEnabled ? tr(lang, '更改 6 位密碼／閒置時間', 'Change 6-Digit PIN / Auto-Lock') : tr(lang, '設定 6 位數字密碼鎖', 'Set Up 6-Digit PIN Lock')}</button>
          ${
            s.security.pinEnabled && webAuthnAllowed
              ? `<button type="button" class="btn btn-secondary btn-block" data-sec-biometric>${svgIcon('fingerprint', 'xs')}<span>${s.security.biometricEnabled ? tr(lang, '已啟用 Face ID／指紋（點擊停用）', 'Face ID / Touch ID Enabled (Tap to Disable)') : tr(lang, '啟用 Face ID／指紋快速解鎖', 'Enable Face ID / Touch ID Unlock')}</span></button>`
              : ''
          }
          ${s.security.pinEnabled ? `<button type="button" class="btn btn-secondary btn-block" data-sec-lock-now>${svgIcon('lock', 'xs')}<span>${tr(lang, '立即上鎖', 'Lock Now')}</span></button>` : ''}
          ${s.security.pinEnabled ? `<button type="button" class="btn btn-danger-soft btn-block" data-sec-disable-pin>${tr(lang, '停用密碼鎖', 'Disable PIN Lock')}</button>` : ''}
        </div>

        <div class="settings-list">
          <label class="settings-row clickable">
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, '切出背景時自動模糊畫面', 'Blur screen in background')}</div>
              <div class="settings-row-sub">${tr(lang, '防止切換 App 預覽畫面洩露資產數字', 'Hides balances in the app switcher preview')}</div>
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
  const lang = resolveLanguage(ctx.getState().generalSettings.language);
  ctx.openSheet(
    tr(lang, '銀行 CSV 匯入與匯出', 'Bank CSV Import & Export'),
    `
      <div class="stack-md">
        <div class="card stack-sm" style="padding:13px">
          <strong style="font-size:13.5px">${tr(lang, '匯入銀行／信用卡月結單 CSV', 'Import Bank / Credit Card Statement CSV')}</strong>
          <p class="muted" style="margin:0;font-size:12px">${tr(lang, '支援香港常見銀行（HSBC、恒生、渣打、中銀、Mox、ZA 等）CSV 格式，自動去重並可逐筆預覽分類。', 'Supports major Hong Kong bank CSV formats (HSBC, Hang Seng, SCB, BOCHK, Mox, ZA, etc.) with auto-dedup and row-by-row preview.')}</p>
          <button type="button" class="btn btn-primary btn-block" data-csv-import-btn>${svgIcon('file', 'xs')}<span>${tr(lang, '選擇 CSV 檔案匯入', 'Choose CSV File to Import')}</span></button>
        </div>
        <div class="card stack-sm" style="padding:13px">
          <strong style="font-size:13.5px">${tr(lang, '匯出全部交易流水 CSV', 'Export All Transactions CSV')}</strong>
          <p class="muted" style="margin:0;font-size:12px">${tr(lang, '匯出含 UTF-8 BOM 之標準試算表，可直接於 Excel、Numbers 或 Google Sheets 開啟而不亂碼。', 'Exports a UTF-8 BOM spreadsheet ready for Excel, Apple Numbers, or Google Sheets with no garbled characters.')}</p>
          <button type="button" class="btn btn-secondary btn-block" data-csv-export-btn>${svgIcon('table', 'xs')}<span>${tr(lang, '下載全部流水 CSV', 'Download Full Ledger CSV')}</span></button>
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
  const lang = resolveLanguage(s.generalSettings.language);
  const list = s.deletedTransactions;

  ctx.openSheet(
    tr(lang, `30 日交易回收筒（${list.length}）`, `30-Day Recycle Bin (${list.length})`),
    `
      <div class="stack-md">
        ${
          list.length === 0
            ? `<div class="empty-state-card">
                <div class="empty-state-icon">${svgIcon('trash', 'md')}</div>
                <strong>${tr(lang, '回收筒為空', 'Recycle Bin is Empty')}</strong>
                <div class="muted">${tr(lang, '誤刪任何交易均可於 30 日內在此一鍵還原。', 'Deleted transactions can be restored here with one tap within 30 days.')}</div>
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
                    <button type="button" class="btn btn-sm btn-primary" style="flex-shrink:0" data-bin-restore="${escapeHtml(d.id)}">${tr(lang, '還原', 'Restore')}</button>
                  </div>`
                  )
                  .join('')}
              </div>
              <button type="button" class="btn btn-danger-soft btn-block" data-bin-clear>${tr(lang, '永久清空回收筒', 'Empty Recycle Bin Permanently')}</button>`
        }
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-bin-restore]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const res = restoreDeletedTransaction(ctx.getState(), btn.dataset.binRestore || '');
          if (!res.ok) {
            ctx.showToast(localizeCoreError(lang, res.error, '未能還原交易', 'Failed to restore transaction'), { isError: true });
            return;
          }
          await ctx.persist();
          ctx.render();
          openRecycleBinSheet(ctx, callbacks);
          ctx.showToast(tr(lang, '已從回收筒還原交易並重算結餘', 'Restored from Recycle Bin and recalculated balances'));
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
  const lang = resolveLanguage(ctx.getState().generalSettings.language);
  ctx.openSheet(
    tr(lang, `本機自動還原點（近 ${snapshots.length} 個）`, `Local Auto-Snapshots (${snapshots.length} recent)`),
    `
      <div class="stack-md">
        <p class="muted" style="margin:0;font-size:12px">${tr(lang, '每次進行重大操作（匯入資料、清空前、加密同步）前，系統都會自動保留本機快照，方便隨時時光倒流。', 'An automatic local snapshot is saved before major operations (imports, resets, encrypted syncs) so you can roll back anytime.')}</p>
        ${
          snapshots.length === 0
            ? `<div class="empty-state-card">
                <div class="empty-state-icon">${svgIcon('clock', 'md')}</div>
                <strong>${tr(lang, '尚未建立本機快照', 'No Local Snapshots Yet')}</strong>
                <div class="muted">${tr(lang, '下次執行備份或匯入時會自動保存還原點。', 'A restore point will be saved automatically on your next backup or import.')}</div>
              </div>`
            : `<div class="stack-sm">
                ${snapshots
                  .map(
                    (snap) => `
                  <div class="row-between card" style="padding:10px 12px;gap:8px">
                    <div style="min-width:0">
                      <strong style="font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(displaySnapshotReason(snap.reason, lang))}</strong>
                      <div class="muted tabular-nums" style="font-size:11.5px">${escapeHtml(snap.savedAt.replace('T', ' ').slice(0, 16))} · ${tr(lang, `${snap.txCount} 筆交易`, `${snap.txCount} transactions`)}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-secondary" style="flex-shrink:0" data-snap-rollback="${escapeHtml(snap.id)}">${tr(lang, '回復此點', 'Restore')}</button>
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


