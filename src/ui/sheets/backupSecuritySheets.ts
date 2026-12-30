import type { SummaryPeriod } from '../../types/ledger.ts';
import type { AppContext } from './sheetManager.ts';
import {
  escapeHtml,
  formatMoney,
  getLocalDateStr,
} from '../../core/money.ts';
import {
  collectReferencedAttachmentIds,
  type LocalSnapshotRecord,
  type StorageHealthReport,
} from '../../core/storage.ts';
import { hashPin, verifyPin } from '../../core/crypto.ts';
import {
  buildEncryptedCloudVault,
  computeStateFingerprint,
  inspectAndImportVault,
  mergeVaultStates,
} from '../../core/cloudSync.ts';
import {
  buildDeidentifiedDiagnostics,
  computeNetWorthSummary,
  isFeatureEnabled,
  restoreDeletedTransaction,
} from '../../core/ledger.ts';
import { computeCategoryBreakdown, computePeriodCashflowSummary } from '../../core/analytics.ts';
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
  displayCardName,
  displayCategory,
  resolveLanguage,
  tr,
} from '../../core/i18n.ts';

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

export function localizeCoreError(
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
  const ledgerEstKb = Math.max(1, Math.round(new Blob([JSON.stringify(s)]).size / 1024));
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
        <div class="card stack-sm" style="padding:10px 12px;background:var(--bg-surface-muted);font-size:12px">
          <div class="row-between">
            <span class="muted">${tr(lang, '預計備份容量拆解', 'Estimated Backup Size')}</span>
            <strong class="tabular-nums" data-vault-size-summary>${tr(lang, `帳本 ~${ledgerEstKb} KB · 計算收據中…`, `Ledger ~${ledgerEstKb} KB · Scanning receipts…`)}</strong>
          </div>
          <span class="muted" style="font-size:11px">${tr(lang, '如收據相片眾多，可關閉下方開關以匯出輕量純帳本備份。', 'Turn off receipt photos below to export a lightweight ledger-only backup.')}</span>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '加密密碼（建議至少 8 字元；上鎖或關閉頁籤自動清除記憶體）', 'Encryption Passphrase (8+ chars recommended; cleared on lock/close)')}</span>
          <input class="input" name="pass" type="password" minlength="4" value="${escapeHtml(sessionVaultPassphrase)}" required />
          <div class="stack-sm" style="gap:4px;margin-top:4px">
            <div class="progress-track" style="height:5px"><div class="progress-fill" data-pass-strength-bar style="width:0%"></div></div>
            <span class="muted" data-pass-strength-label style="font-size:11px">${tr(lang, '輸入密碼以評估安全強度', 'Enter a passphrase to check strength')}</span>
          </div>
        </label>
        <label class="row-between" style="font-size:13px;cursor:pointer;gap:10px">
          <span>${tr(lang, `連同本機收據相片一併加密打包（目前 ${receiptCount} 張）`, `Include local receipt photos in encrypted bundle (${receiptCount} photos)`)}</span>
          <input type="checkbox" class="toggle-switch" name="includeAttachments" checked />
        </label>
        <button type="submit" class="btn btn-primary btn-block">${svgIcon('keyLock', 'xs')}<span>${useExistingBound ? tr(lang, '一鍵加密覆寫同步', 'One-Tap Encrypted Sync') : tr(lang, '加密並儲存 .lookupbackup', 'Encrypt & Save .lookupbackup')}</span></button>
      </form>
    `,
    (panel) => {
      const passInput = panel.querySelector<HTMLInputElement>('input[name="pass"]');
      const barEl = panel.querySelector<HTMLElement>('[data-pass-strength-bar]');
      const labelEl = panel.querySelector<HTMLElement>('[data-pass-strength-label]');
      const sizeEl = panel.querySelector<HTMLElement>('[data-vault-size-summary]');

      const updateStrength = () => {
        const val = passInput?.value || '';
        let score = 0;
        if (val.length >= 4) score += 20;
        if (val.length >= 8) score += 30;
        if (val.length >= 12) score += 20;
        if (/[a-z]/.test(val) && /[A-Z]/.test(val)) score += 15;
        if (/\d/.test(val) && /[^a-zA-Z0-9]/.test(val)) score += 15;
        else if (/\d/.test(val)) score += 10;
        score = Math.min(100, score);
        if (barEl) {
          barEl.style.width = `${val ? Math.max(15, score) : 0}%`;
          barEl.style.background =
            score >= 75 ? 'var(--positive)' : score >= 50 ? 'var(--brand-emerald)' : score >= 30 ? 'var(--warning)' : 'var(--danger)';
        }
        if (labelEl) {
          labelEl.textContent = !val
            ? tr(lang, '輸入密碼以評估安全強度', 'Enter a passphrase to check strength')
            : score >= 75
            ? tr(lang, '密碼強度：強（適合長期雲端保存）', 'Strength: Strong (great for cloud storage)')
            : score >= 50
            ? tr(lang, '密碼強度：良好', 'Strength: Good')
            : score >= 30
            ? tr(lang, '密碼強度：一般（建議達 8 字元並混合英數）', 'Strength: Fair (8+ mixed chars recommended)')
            : tr(lang, '密碼強度：偏弱（建議改用更長密碼）', 'Strength: Weak (consider a longer passphrase)');
        }
      };
      updateStrength();
      passInput?.addEventListener('input', updateStrength);

      if (sizeEl) {
        void ctx.storage.exportAllAttachments().then((atts) => {
          const attBytes = Object.values(atts).reduce((sum, v) => sum + v.length, 0);
          const attKb = Math.round(attBytes / 1024);
          const attCount = Object.keys(atts).length;
          sizeEl.textContent =
            attCount > 0
              ? tr(lang, `帳本 ~${ledgerEstKb} KB · 收據 ~${attKb} KB（${attCount} 張）`, `Ledger ~${ledgerEstKb} KB · Receipts ~${attKb} KB (${attCount})`)
              : tr(lang, `帳本 ~${ledgerEstKb} KB · 無收據相片`, `Ledger ~${ledgerEstKb} KB · No receipts`);
        });
      }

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

export function openPdfReportSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const caps = getPlatformCapabilities();
  const isStandaloneMobile = caps.isIOS || caps.isStandalonePwa;
  let selectedPeriod: SummaryPeriod = s.summaryPeriod || 'month';
  let includeTxs = true;
  let maskAmounts = false;

  const periodTabs: Array<[SummaryPeriod, string]> = [
    ['month', tr(lang, '本月', 'Month')],
    ['lastMonth', tr(lang, '上月', 'Last Mo')],
    ['quarter', tr(lang, '本季', 'Quarter')],
    ['year', tr(lang, '本年', 'Year')],
    ['all', tr(lang, '全部', 'All')],
  ];

  const renderPreviewHtml = () => {
    const st = ctx.getState();
    const nw = computeNetWorthSummary(st);
    const cf = computePeriodCashflowSummary(st, selectedPeriod);
    const bd = computeCategoryBreakdown(st, selectedPeriod);
    const top3 = bd.items.slice(0, 3);
    const netFlow = cf.income - cf.expense;
    return `
      <div class="row-between" style="font-size:12px">
        <span class="muted">${tr(lang, '報表區間', 'Period')}</span>
        <strong>${escapeHtml(cf.periodLabel)}${cf.range.start && cf.range.end ? ` (${escapeHtml(cf.range.start)} – ${escapeHtml(cf.range.end)})` : ''}</strong>
      </div>
      <div class="form-grid-2" style="gap:8px">
        <div class="card" style="padding:9px 11px;background:var(--bg-surface)">
          <div class="muted" style="font-size:11px">${tr(lang, '總淨資產', 'Net Worth')}</div>
          <strong class="tabular-nums" style="font-size:14.5px">${formatMoney(nw.netWorthHKD, { hideBalance: maskAmounts })}</strong>
        </div>
        <div class="card" style="padding:9px 11px;background:var(--bg-surface)">
          <div class="muted" style="font-size:11px">${tr(lang, '期內淨收支', 'Net Cashflow')}</div>
          <strong class="tabular-nums" style="font-size:14.5px;color:${netFlow >= 0 ? 'var(--positive)' : 'var(--danger)'}">${formatMoney(netFlow, { showSign: true, hideBalance: maskAmounts })}</strong>
        </div>
      </div>
      <div class="row-between muted tabular-nums" style="font-size:12px;padding-top:4px;border-top:1px solid var(--border-subtle)">
        <span>${tr(lang, '收入', 'In')} <strong style="color:var(--positive)">${formatMoney(cf.income, { hideBalance: maskAmounts })}</strong></span>
        <span>${tr(lang, '淨支出', 'Out')} <strong style="color:var(--danger)">${formatMoney(cf.expense, { hideBalance: maskAmounts })}</strong></span>
      </div>
      ${
        top3.length > 0
          ? `<div class="muted" style="font-size:11.5px">${tr(lang, '主要支出：', 'Top spend: ')}${top3
              .map((it) => `${escapeHtml(displayCategory(it.category, lang))} ${formatMoney(it.amount, { hideBalance: maskAmounts })} (${it.pct.toFixed(0)}%)`)
              .join(' · ')}</div>`
          : `<div class="muted" style="font-size:11.5px">${tr(lang, '此區間暫無支出明細，仍會匯出完整資產負債摘要。', 'No spending in this period; Balance Sheet summary will still be exported.')}</div>`
      }
    `;
  };

  ctx.openSheet(
    tr(lang, '匯出／列印財務月報 PDF', 'Export / Print Monthly PDF Report'),
    `
      <div class="stack-md">
        <div class="stack-sm">
          <span class="field-label">${tr(lang, '選擇報表區間', 'Select Report Period')}</span>
          <div class="seg-tabs seg-tabs-full">
            ${periodTabs
              .map(
                ([p, label]) =>
                  `<button type="button" class="seg-tab ${selectedPeriod === p ? 'active' : ''}" data-pdf-period="${p}">${escapeHtml(label)}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="card stack-sm" style="padding:12px;background:var(--bg-surface-muted)" data-pdf-preview>
          ${renderPreviewHtml()}
        </div>

        <div class="settings-list">
          <label class="settings-row" style="cursor:pointer">
            <div class="settings-row-left">
              <div class="settings-row-text">
                <div class="settings-row-title">${tr(lang, '附帶交易明細表（第 2 頁，最多 32 筆）', 'Include Transaction Statement (Page 2, up to 32)')}</div>
                <div class="settings-row-sub">${tr(lang, '方便核對單月消費或提交報銷／會計留底', 'Useful for monthly reconciliation, claims, or archiving')}</div>
              </div>
            </div>
            <span class="toggle-switch"><input type="checkbox" data-pdf-include-tx checked /><span class="toggle-slider"></span></span>
          </label>
          <label class="settings-row" style="cursor:pointer">
            <div class="settings-row-left">
              <div class="settings-row-text">
                <div class="settings-row-title">${tr(lang, '隱藏實際金額（私隱遮罩）', 'Mask Monetary Figures (Privacy Mode)')}</div>
                <div class="settings-row-sub">${tr(lang, '僅展示分類佔比與結構，不公開銀碼', 'Show ratios and structure without revealing exact amounts')}</div>
              </div>
            </div>
            <span class="toggle-switch"><input type="checkbox" data-pdf-mask /><span class="toggle-slider"></span></span>
          </label>
        </div>

        <div class="stack-sm">
          <button type="button" class="btn btn-primary btn-block" data-pdf-generate>
            ${svgIcon('download', 'xs')}<span>${
              isStandaloneMobile
                ? tr(lang, '生成並分享／儲存 A4 PDF 報表', 'Generate & Share / Save A4 PDF')
                : tr(lang, '下載離線 A4 月報 PDF', 'Download Offline A4 PDF Report')
            }</span>
          </button>
          <button type="button" class="btn btn-secondary btn-block" data-pdf-browser-print>
            ${svgIcon('printer', 'xs')}<span>${tr(lang, '呼叫瀏覽器直接列印（桌面適用）', 'Browser Print Dialog (Desktop)')}</span>
          </button>
          ${
            isStandaloneMobile
              ? `<p class="muted" style="margin:0;font-size:11.5px;text-align:center">${tr(lang, '提示：iOS 主畫面 PWA 不支援直接呼叫系統列印，請點上方綠色按鈕生成真實 PDF 後於分享選單點「儲存到檔案」或「列印」。', 'Tip: iOS Home Screen PWAs ignore browser print; tap the primary button above to generate a real PDF and Print or Save to Files via Share Sheet.')}</p>`
              : ''
          }
        </div>
      </div>
    `,
    (panel) => {
      const previewEl = panel.querySelector<HTMLElement>('[data-pdf-preview]')!;
      const incTxEl = panel.querySelector<HTMLInputElement>('[data-pdf-include-tx]')!;
      const maskEl = panel.querySelector<HTMLInputElement>('[data-pdf-mask]')!;
      const genBtn = panel.querySelector<HTMLButtonElement>('[data-pdf-generate]')!;
      const printBtn = panel.querySelector<HTMLButtonElement>('[data-pdf-browser-print]')!;

      const refreshPreview = () => {
        previewEl.innerHTML = renderPreviewHtml();
      };

      panel.querySelectorAll<HTMLButtonElement>('[data-pdf-period]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedPeriod = (btn.dataset.pdfPeriod as SummaryPeriod) || 'month';
          panel.querySelectorAll<HTMLElement>('[data-pdf-period]').forEach((b) =>
            b.classList.toggle('active', b.dataset.pdfPeriod === selectedPeriod)
          );
          refreshPreview();
        });
      });

      incTxEl.addEventListener('change', () => {
        includeTxs = incTxEl.checked;
      });
      maskEl.addEventListener('change', () => {
        maskAmounts = maskEl.checked;
        refreshPreview();
      });

      genBtn.addEventListener('click', async () => {
        genBtn.disabled = true;
        const origHtml = genBtn.innerHTML;
        genBtn.textContent = tr(lang, '正在繪製 A4 月報 PDF…', 'Generating A4 PDF report…');
        try {
          const { exportMonthlyReportPdf } = await import('../../core/pdfReport.ts');
          const res = await exportMonthlyReportPdf(ctx.getState(), {
            period: selectedPeriod,
            includeTransactions: includeTxs,
            hideBalance: maskAmounts,
          });
          if (!res.ok) {
            ctx.showToast(res.error || tr(lang, 'PDF 生成失敗，請稍後再試', 'Failed to generate PDF'), { isError: true });
          } else if (res.method === 'share') {
            ctx.showToast(
              tr(lang, `已開啟分享／列印選單（共 ${res.pageCount} 頁 A4 PDF）`, `Opened Share / Print sheet (${res.pageCount}-page A4 PDF)`)
            );
          } else if (res.method === 'download') {
            ctx.showToast(
              tr(lang, `已下載月報 PDF：${res.filename}（共 ${res.pageCount} 頁）`, `Downloaded ${res.filename} (${res.pageCount} pages)`)
            );
          }
        } catch (err) {
          ctx.showToast((err as Error)?.message || tr(lang, 'PDF 生成失敗', 'Failed to generate PDF'), { isError: true });
        } finally {
          genBtn.disabled = false;
          genBtn.innerHTML = origHtml;
        }
      });

      printBtn.addEventListener('click', () => {
        if (caps.isIOS && caps.isStandalonePwa) {
          ctx.showToast(
            tr(lang, 'iOS 主畫面 App 不支援直接列印，請點上方「生成並分享／儲存 A4 PDF 報表」再按「列印」', 'iOS Home Screen PWA blocks window.print(); use the green Generate A4 PDF button above and choose Print from Share Sheet'),
            { isError: true }
          );
          return;
        }
        ctx.closeSheet();
        window.setTimeout(() => {
          try {
            window.print();
          } catch {
            ctx.showToast(tr(lang, '此瀏覽器不支援直接列印，請改用「下載離線 A4 月報 PDF」', 'Browser print unavailable; please use Download A4 PDF instead'), { isError: true });
          }
        }, 120);
      });
    }
  );
}




