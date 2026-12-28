import type { LedgerState, ThemeMode } from '../../types/ledger.ts';
import type { LocalSnapshotRecord, StorageHealthReport } from '../../core/storage.ts';
import { findDuplicateAccounts, isFeatureEnabled } from '../../core/ledger.ts';
import { getBoundVaultFilename, getPlatformCapabilities, hasBoundVaultHandle } from '../../platform/bridge.ts';
import { ALL_CURRENCIES, escapeHtml, formatMoney, getActiveCurrencies } from '../../core/money.ts';
import { resolveLanguage, t } from '../../core/i18n.ts';
import { svgIcon } from '../icons.ts';

export function renderSettingsView(
  state: LedgerState,
  opts: { health: StorageHealthReport | null; snapshots: LocalSnapshotRecord[]; canInstallPwa: boolean }
): string {
  const health = opts.health;
  const kb = health ? (health.bytes / 1024).toFixed(1) : '0.0';
  const caps = getPlatformCapabilities();
  const boundName = getBoundVaultFilename();
  const lang = resolveLanguage(state.generalSettings.language);
  const tagsEnabled = isFeatureEnabled(state, 'tags');
  const subEnabled = isFeatureEnabled(state, 'subscription');
  const holidayEnabled = isFeatureEnabled(state, 'calendarHoliday');
  const activeCurrenciesCount = getActiveCurrencies(state.enabledCurrencies).length;
  const dupCount = findDuplicateAccounts(state).length;

  return `
    <div class="stack-md">
      <div class="row-between" style="flex-wrap:wrap">
        <h1 style="margin:0;font-size:20px;font-weight:800">${escapeHtml(t(lang, 'settingsTitle'))}</h1>
        <button type="button" class="btn btn-sm btn-secondary" data-action="open-privacy-sheet">${svgIcon('shield', 'xs')}<span>${escapeHtml(t(lang, 'privacySupportBtn'))}</span></button>
      </div>

      ${
        opts.canInstallPwa
          ? `<div class="alert-banner info">
              <div><strong class="inline-icon-label">${svgIcon('smartphone', 'sm')}<span>安裝睇數到主畫面（離線 PWA）</span></strong><div class="muted">安裝後可全屏開啟並支援完全離線使用。</div></div>
              <button type="button" class="btn btn-primary btn-sm" data-action="install-pwa">立即安裝</button>
            </div>`
          : caps.isIOS && !caps.isStandalonePwa
          ? `<div class="alert-banner info">
              <div><strong class="inline-icon-label">${svgIcon('smartphone', 'sm')}<span>iPhone / iPad 安裝提示</span></strong><div class="muted">點擊 Safari 底部「分享」圖示 → 選擇「加入主畫面」，即可獲得獨立 App 體驗與離線快取。</div></div>
            </div>`
          : ''
      }

      <div class="grid-2">
        <!-- Appearance & General Finance Preferences -->
        <section class="card stack-sm">
          <h2 class="section-title">介面外觀與一般財務偏好</h2>
          <div class="row-between" style="flex-wrap:wrap;gap:8px">
            <span class="muted">${escapeHtml(t(lang, 'themeLabel'))}</span>
            <div class="seg-tabs">
              ${(['system', 'light', 'dark'] as ThemeMode[])
                .map(
                  (m) =>
                    `<button type="button" class="seg-tab ${state.generalSettings.theme === m ? 'active' : ''}" data-set-theme="${m}">${m === 'system' ? '跟隨系統' : m === 'light' ? '淺色' : '深色'}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="row-between" style="flex-wrap:wrap;gap:8px;padding-top:6px;border-top:1px solid var(--border-subtle)">
            <span class="muted">${escapeHtml(t(lang, 'languageLabel'))}</span>
            <div class="seg-tabs">
              <button type="button" class="seg-tab ${lang === 'zh-HK' ? 'active' : ''}" data-set-lang="zh-HK">繁體中文</button>
              <button type="button" class="seg-tab ${lang === 'en' ? 'active' : ''}" data-set-lang="en">English</button>
            </div>
          </div>
          <div class="form-grid-2" style="padding-top:8px;border-top:1px solid var(--border-subtle)">
            <label class="field">
              <span class="field-label">每月糧期起始日（預算週期）</span>
              <select class="select" data-setting-select="monthStartDay">
                ${Array.from({ length: 31 }, (_, i) => i + 1)
                  .map(
                    (d) =>
                      `<option value="${d}" ${Number(state.generalSettings.monthStartDay || 1) === d ? 'selected' : ''}>每月 ${d} 號${d === 1 ? '（預設）' : d === 25 ? '（常見出糧日）' : ''}</option>`
                  )
                  .join('')}
              </select>
            </label>
            <label class="field">
              <span class="field-label">日期顯示格式</span>
              <select class="select" data-setting-select="dateFormat">
                <option value="YYYY-MM-DD" ${state.generalSettings.dateFormat === 'YYYY-MM-DD' ? 'selected' : ''}>YYYY-MM-DD</option>
                <option value="DD/MM/YYYY" ${state.generalSettings.dateFormat === 'DD/MM/YYYY' ? 'selected' : ''}>DD/MM/YYYY（香港常用）</option>
              </select>
            </label>
          </div>
          <label class="field">
            <span class="field-label">股票持倉成本計法</span>
            <select class="select" data-setting-select="stockCostMethod">
              <option value="diluted" ${state.generalSettings.stockCostMethod === 'diluted' ? 'selected' : ''}>攤薄成本法（已計股息／賣出回本）</option>
              <option value="average" ${state.generalSettings.stockCostMethod === 'average' ? 'selected' : ''}>移動加權平均成本法</option>
            </select>
          </label>
          <label class="row-between" style="cursor:pointer">
            <span style="font-size:13px;font-weight:600">流水帳顯示交易紀錄時間（HH:mm）</span>
            <input type="checkbox" data-toggle-setting="showTxTime" ${state.generalSettings.showTxTime ? 'checked' : ''} />
          </label>
          <label class="row-between" style="cursor:pointer">
            <span style="font-size:13px;font-weight:600">將投資買入金額計入現金流支出</span>
            <input type="checkbox" data-toggle-setting="includeInvestInExpense" ${state.generalSettings.includeInvestInExpense ? 'checked' : ''} />
          </label>
          ${
            holidayEnabled
              ? `<label class="row-between" style="cursor:pointer">
                  <span style="font-size:13px;font-weight:600">於流水日期列標註香港公眾假期</span>
                  <input type="checkbox" data-toggle-setting="showHkHolidays" ${state.generalSettings.showHkHolidays !== false ? 'checked' : ''} />
                </label>`
              : ''
          }
          <label class="row-between" style="cursor:pointer">
            <span style="font-size:13px;font-weight:600">代墊待報銷支出不計入個人預算</span>
            <input type="checkbox" data-toggle-setting="hideReimbursableFromBudget" ${state.generalSettings.hideReimbursableFromBudget ? 'checked' : ''} />
          </label>
          <label class="row-between" style="cursor:pointer">
            <span style="font-size:13px;font-weight:600">將銀行 CSV 匯入紀錄計入收支摘要</span>
            <input type="checkbox" data-toggle-setting="includeCsvInSummary" ${state.generalSettings.includeCsvInSummary ? 'checked' : ''} />
          </label>
          <label class="row-between" style="cursor:pointer">
            <span style="font-size:13px;font-weight:600">切出背景時自動模糊畫面保護私隱</span>
            <input type="checkbox" data-toggle-security="blurOnBackground" ${state.security.blurOnBackground ? 'checked' : ''} />
          </label>
        </section>

        <!-- Security Lock -->
        <section class="card stack-sm">
          <div class="row-between">
            <h2 class="section-title">App 安全密碼鎖（PBKDF2-SHA256）</h2>
            <span class="badge ${state.security.pinEnabled ? 'positive' : 'warning'}">${state.security.pinEnabled ? `已啟用（閒置 ${state.security.autoLockMinutes} 分鐘鎖）` : '未啟用'}</span>
          </div>
          <p class="muted" style="margin:0">為本機帳本加上 6 位數字密碼鎖、5 次錯誤防暴力冷卻與閒置自動上鎖；支援本機 WebAuthn Face ID／指紋解鎖。</p>
          <div class="row-gap" style="flex-wrap:wrap">
            <button type="button" class="btn btn-primary btn-sm" data-action="open-pin-setup">${state.security.pinEnabled ? '更改密碼／閒置時間' : '設定 6 位密碼鎖'}</button>
            ${
              state.security.pinEnabled && isFeatureEnabled(state, 'webAuthnUnlock') && caps.supportsWebAuthn
                ? `<button type="button" class="btn btn-secondary btn-sm" data-action="toggle-webauthn">${svgIcon('fingerprint', 'xs')}<span>${state.security.biometricEnabled ? '已啟用 Face ID／指紋' : '啟用 Face ID／指紋'}</span></button>`
                : ''
            }
            ${state.security.pinEnabled ? `<button type="button" class="btn btn-danger-soft btn-sm" data-action="disable-pin">停用密碼鎖</button>` : ''}
            ${state.security.pinEnabled ? `<button type="button" class="btn btn-secondary btn-sm" data-action="lock-now">${svgIcon('lock', 'xs')}<span>立即上鎖</span></button>` : ''}
          </div>
        </section>

        <!-- E2E Encrypted Personal Cloud Sync Vault -->
        <section class="card stack-sm">
          <div class="row-between">
            <h2 class="section-title">個人雲端端對端加密同步（iCloud / Drive）</h2>
            <div class="row-gap" style="gap:6px">
              ${isFeatureEnabled(state, 'syncReminder') && Number(state.cloudSync?.unsyncedChangesCount || 0) > 0 ? `<span class="badge warning">未同步 ${state.cloudSync.unsyncedChangesCount} 筆</span>` : ''}
              <span class="badge accent">AES-GCM 256</span>
            </div>
          </div>
          <p class="muted" style="margin:0">
            零後端伺服器、零月費。把帳本加密成 <code>.t2s.enc</code> Vault 存至 iCloud Drive 或 Google Drive；支援 File System Access API 持久綁定同一檔案並兼容 v3.0 舊備份。
          </p>
          <div class="muted">
            主儲存：IndexedDB v3（${kb} KB · ${health?.persisted ? '持久儲存已獲准' : '標準本機儲存'}） · 上次備份：${state.lastBackupAt ? state.lastBackupAt.slice(0, 10) : '未有紀錄'}
            ${hasBoundVaultHandle() ? `<br/>已持久綁定同步檔：<strong>${escapeHtml(boundName || '')}</strong>` : ''}
          </div>
          <div class="row-gap" style="margin-top:4px;flex-wrap:wrap">
            <button type="button" class="btn btn-primary btn-sm" data-action="export-encrypted-vault">${svgIcon('keyLock', 'xs')}<span>${hasBoundVaultHandle() ? '一鍵加密同步' : '匯出加密 Vault'}</span></button>
            ${hasBoundVaultHandle() ? `<button type="button" class="btn btn-secondary btn-sm" data-action="rebind-encrypted-vault">更改同步檔</button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-plain-json">明文 JSON</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="trigger-import-vault">${svgIcon('upload', 'xs')}<span>匯入／還原</span></button>
            <input id="vault-file-input" type="file" accept=".enc,.json" class="hidden" />
          </div>
        </section>

        <!-- Personalization: Feature Toggles, Categories, Tags, Templates, Brokers, Currencies, Apple Pay, Duplicate Check, CSV -->
        <section class="card stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <h2 class="section-title">個人化設定、模組開關與資料工具</h2>
            <button type="button" class="btn btn-primary btn-sm" data-action="open-feature-toggles-sheet">${svgIcon('sliders', 'xs')}<span>${escapeHtml(t(lang, 'featureTogglesBtn'))}</span></button>
          </div>
          <p class="muted" style="margin:0">所有進階功能均可於「功能模組開關」自由啟閉（支援一鍵「精簡記帳」新手試用模式）。</p>
          <div class="row-gap" style="margin-top:4px;flex-wrap:wrap">
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-categories-sheet">${svgIcon('tag', 'xs')}<span>${lang === 'en' ? 'Categories' : '分類與子分類'}</span></button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-account-groups-sheet">${svgIcon('wallet', 'xs')}<span>${lang === 'en' ? `Account Groups (${(state.accountGroups || []).length})` : `戶口群組 (${(state.accountGroups || []).length})`}</span></button>
            ${tagsEnabled ? `<button type="button" class="btn btn-secondary btn-sm" data-action="open-tags-sheet">${svgIcon('tag', 'xs')}<span>${lang === 'en' ? `Tags (${state.tags.length})` : `常用標籤 (${state.tags.length})`}</span></button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-templates-sheet">${svgIcon('bolt', 'xs')}<span>${lang === 'en' ? `Templates (${state.quickTemplates.length})` : `常用範本 (${state.quickTemplates.length})`}</span></button>
            ${isFeatureEnabled(state, 'stocks') ? `<button type="button" class="btn btn-secondary btn-sm" data-action="open-brokers-sheet">${svgIcon('broker', 'xs')}<span>${lang === 'en' ? `Brokers (${state.brokers.length})` : `券商費率 (${state.brokers.length})`}</span></button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-action="sync-public-catalog">${svgIcon('refresh', 'xs')}<span>${lang === 'en' ? 'Sync HK Card/Broker Rules' : '同步香港卡／券商範本'}</span></button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-currencies-sheet">${svgIcon('globe', 'xs')}<span>${lang === 'en' ? `Currencies (${activeCurrenciesCount}/${ALL_CURRENCIES.length})` : `啟用貨幣 (${activeCurrenciesCount}/${ALL_CURRENCIES.length})`}</span></button>
            ${isFeatureEnabled(state, 'applePayShortcut') ? `<button type="button" class="btn btn-secondary btn-sm" data-action="open-apple-pay-sheet">${svgIcon('smartphone', 'xs')}<span>${escapeHtml(t(lang, 'applePayBtn'))}</span></button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-duplicate-accounts-sheet">${svgIcon('check', 'xs')}<span>${lang === 'en' ? 'Duplicate Check' : '檢查重複戶口'}${dupCount > 0 ? ` (${dupCount})` : ''}</span></button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="trigger-csv-import">${svgIcon('file', 'xs')}<span>${lang === 'en' ? 'Import CSV' : 'CSV 匯入'}</span></button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-all-csv">${svgIcon('table', 'xs')}<span>${lang === 'en' ? 'Export All CSV' : '匯出全部流水 CSV'}</span></button>
            <input id="csv-file-input" type="file" accept=".csv,text/csv" class="hidden" />
          </div>
        </section>

        <!-- Recurring Schedules -->
        ${
          subEnabled
            ? `<section class="card stack-sm">
                <div class="row-between">
                  <h2 class="section-title">${lang === 'en' ? `Recurring Schedules (${state.recurringTransactions.length})` : `定期交易排程（${state.recurringTransactions.length}）`}</h2>
                  <button type="button" class="btn btn-primary btn-sm" data-action="open-add-recurring">${lang === 'en' ? '+ Add Recurring' : '+ 新增定期'}</button>
                </div>
                ${
                  state.recurringTransactions.length === 0
                    ? `<div class="muted">${lang === 'en' ? 'No recurring transactions yet (supports daily, weekly, monthly, yearly & repeat counts).' : '尚未設定定期交易（支援每日／每週／每月／每年及指定重覆次數）。'}</div>`
                    : state.recurringTransactions
                        .map(
                          (r) => `
                        <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border-subtle);font-size:13px;flex-wrap:wrap">
                          <div>
                            <strong>${escapeHtml(r.title)}</strong>${r.paused ? ` <span class="badge warning">${lang === 'en' ? 'Paused' : '已暫停'}</span>` : ''}
                            <div class="muted">${r.frequency} · ${lang === 'en' ? 'Next' : '下次'} ${r.nextDate || (lang === 'en' ? 'Done' : '已完成')}${r.endMode === 'count' ? ` · ${r.postedCount}/${r.totalCount}` : ''}</div>
                          </div>
                          <div class="row-gap">
                            <span class="tabular-nums" style="font-weight:700">${formatMoney(r.amount, { respectPrivacy: false })}</span>
                            <button type="button" class="btn btn-sm btn-secondary" data-edit-recurring="${escapeHtml(r.id)}">${lang === 'en' ? 'Edit' : '編輯'}</button>
                            <button type="button" class="btn btn-sm btn-secondary" data-toggle-recurring="${escapeHtml(r.id)}">${r.paused ? (lang === 'en' ? 'Resume' : '恢復') : (lang === 'en' ? 'Pause' : '暫停')}</button>
                            <button type="button" class="btn btn-sm btn-danger-soft" data-delete-recurring="${escapeHtml(r.id)}">${lang === 'en' ? 'Delete' : '刪除'}</button>
                          </div>
                        </div>`
                        )
                        .join('')
                }
              </section>`
            : ''
        }

        <!-- FX Manual Locks & Live Sync -->
        <section class="card stack-sm">
          <div class="row-between">
            <h2 class="section-title">${lang === 'en' ? 'Live FX Rates & Manual Locks' : '即時匯率與手動鎖定'}</h2>
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-fx-sheet">${svgIcon('globe', 'xs')}<span>${lang === 'en' ? 'Sync / Lock FX' : '同步／鎖定匯率'}</span></button>
          </div>
          <div class="row-gap">
            ${(['USD', 'CNY', 'JPY', 'EUR', 'GBP', 'CHF'] as const)
              .map((ccy) => {
                const locked = Number(state.fxManualOverrides[ccy] || 0) > 0;
                const val = locked ? state.fxManualOverrides[ccy] : state.fxRates[ccy];
                return `<span class="badge ${locked ? 'warning' : ''}">${locked ? svgIcon('lock', 'xs') : ''}<span>${ccy} ${Number(val || 0).toFixed(4)}</span></span>`;
              })
              .join('')}
          </div>
        </section>
      </div>

      <!-- 30-day Recycle Bin & 7 Rolling Local Snapshots -->
      <div class="grid-2">
        <section class="card stack-sm">
          <div class="row-between" style="flex-wrap:wrap;gap:6px">
            <h2 class="section-title inline-icon-label">${svgIcon('trash', 'sm')}<span>${lang === 'en' ? `30-Day Recycle Bin (${state.deletedTransactions.length})` : `30 日交易回收筒（${state.deletedTransactions.length}）`}</span></h2>
            ${state.deletedTransactions.length > 0 ? `<button type="button" class="btn btn-sm btn-danger-soft" data-action="clear-trash">${lang === 'en' ? 'Empty Trash' : '清空回收筒'}</button>` : ''}
          </div>
          ${
            state.deletedTransactions.length === 0
              ? `<div class="muted">${lang === 'en' ? 'Recycle bin is empty. Soft-deleted transactions can be restored here within 30 days.' : '回收筒為空。誤刪任何交易均可在此一鍵還原。'}</div>`
              : state.deletedTransactions
                  .slice(0, 8)
                  .map(
                    (d) => `
                  <div class="row-between" style="padding:7px 0;border-bottom:1px solid var(--border-subtle);font-size:13px">
                    <div>
                      <strong>${escapeHtml(d.title)}</strong>
                      <div class="muted">${escapeHtml(d.date)} · ${formatMoney(d.amountHKD, { respectPrivacy: false })}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-restore-tx="${escapeHtml(d.id)}">${lang === 'en' ? 'Restore' : '還原'}</button>
                  </div>`
                  )
                  .join('')
          }
        </section>

        <section class="card stack-sm">
          <h2 class="section-title inline-icon-label">${svgIcon('clock', 'sm')}<span>${lang === 'en' ? `Local Auto Snapshots (${opts.snapshots.length})` : `本機自動還原點（近 ${opts.snapshots.length} 個快照）`}</span></h2>
          ${
            opts.snapshots.length === 0
              ? `<div class="muted">${lang === 'en' ? 'Snapshots are saved automatically before imports, wipes, and encrypted backups.' : '每次重大變動（匯入、清空前、加密備份）會自動保留本機快照。'}</div>`
              : opts.snapshots
                  .map(
                    (s) => `
                  <div class="row-between" style="padding:7px 0;border-bottom:1px solid var(--border-subtle);font-size:12px">
                    <div>
                      <strong>${escapeHtml(s.reason)}</strong>
                      <div class="muted">${escapeHtml(s.savedAt.replace('T', ' ').slice(0, 16))} · ${s.txCount} ${lang === 'en' ? 'tx' : '筆交易'}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-secondary" data-restore-snapshot="${escapeHtml(s.id)}">${lang === 'en' ? 'Rollback' : '回復此點'}</button>
                  </div>`
                  )
                  .join('')
          }
        </section>
      </div>

      <section class="card row-between" style="flex-wrap:wrap">
        <div>
          <strong style="color:var(--danger)">${lang === 'en' ? 'Danger Zone: Reset or Demo Data' : '危險區域：清空或重置示範數據'}</strong>
          <div class="muted">${lang === 'en' ? 'Every destructive action creates a local snapshot first and requires confirmation.' : '所有危險操作均會先建立本機快照並使用 App 內二次確認。'}</div>
        </div>
        <div class="row-gap">
          <button type="button" class="btn btn-secondary btn-sm" data-action="load-demo">${lang === 'en' ? 'Load HK Demo' : '載入示範帳本'}</button>
          <button type="button" class="btn btn-danger-soft btn-sm" data-action="clear-all-data">${lang === 'en' ? 'Clear All Data' : '清空全部資料'}</button>
        </div>
      </section>
    </div>
  `;
}
