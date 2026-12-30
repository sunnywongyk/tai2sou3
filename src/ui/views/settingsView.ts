import type { LedgerState, ThemeMode } from '../../types/ledger.ts';
import type { LocalSnapshotRecord, StorageHealthReport } from '../../core/storage.ts';
import { DEFAULT_FEATURE_TOGGLES, findDuplicateAccounts, isFeatureEnabled } from '../../core/ledger.ts';
import { getBoundVaultFilename, getPlatformCapabilities, hasBoundVaultHandle } from '../../platform/bridge.ts';
import { ALL_CURRENCIES, escapeHtml, getActiveCurrencies } from '../../core/money.ts';
import { resolveLanguage, t, tr } from '../../core/i18n.ts';
import { svgIcon, type IconName } from '../icons.ts';

function settingsRow(opts: {
  icon: IconName;
  tone?: 'emerald' | 'amber' | 'indigo' | 'danger';
  title: string;
  subtitle?: string;
  valueHtml?: string;
  action: string;
  danger?: boolean;
}): string {
  const toneClass = opts.tone ? ` tone-${opts.tone}` : '';
  return `
    <button type="button" class="settings-row clickable${opts.danger ? ' danger' : ''}" data-action="${escapeHtml(opts.action)}">
      <div class="settings-row-left">
        <span class="settings-row-icon${toneClass}" aria-hidden="true">${svgIcon(opts.icon, 'sm')}</span>
        <div class="settings-row-text">
          <div class="settings-row-title">${escapeHtml(opts.title)}</div>
          ${opts.subtitle ? `<div class="settings-row-sub">${escapeHtml(opts.subtitle)}</div>` : ''}
        </div>
      </div>
      <div class="settings-row-right">
        ${opts.valueHtml || ''}
        <span aria-hidden="true" style="display:inline-flex;opacity:0.65">${svgIcon('chevronRight', 'xs')}</span>
      </div>
    </button>
  `;
}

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
  const stocksEnabled = isFeatureEnabled(state, 'stocks');
  const applePayEnabled = isFeatureEnabled(state, 'applePayShortcut');
  const syncReminderEnabled = isFeatureEnabled(state, 'syncReminder');
  const activeCurrenciesCount = getActiveCurrencies(state.enabledCurrencies).length;
  const dupCount = findDuplicateAccounts(state).length;
  const unsyncedCount = Number(state.cloudSync?.unsyncedChangesCount || 0);
  const lockedFxCount = Object.values(state.fxManualOverrides || {}).filter((v) => Number(v || 0) > 0).length;
  const monthStart = Number(state.generalSettings.monthStartDay || 1);
  const costMethodShort =
    state.generalSettings.stockCostMethod === 'average'
      ? tr(lang, '移動平均', 'Weighted')
      : tr(lang, '攤薄成本', 'Diluted');

  const ft = { ...DEFAULT_FEATURE_TOGGLES, ...(state.featureToggles || {}) };
  const totalModules = Object.keys(DEFAULT_FEATURE_TOGGLES).length;
  const enabledModules = Object.values(ft).filter((v) => v !== false).length;
  const moduleSummary =
    enabledModules === totalModules
      ? tr(lang, '全功能', 'Full')
      : `${enabledModules}/${totalModules}`;

  const backupOk = Boolean(state.lastBackupAt) && (!syncReminderEnabled || unsyncedCount === 0);
  const backupStatusText = hasBoundVaultHandle()
    ? tr(
        lang,
        `已綁定 ${boundName || '同步檔'}${unsyncedCount > 0 ? ` · 未同步 ${unsyncedCount} 筆` : ''}`,
        `Bound ${boundName || 'vault'}${unsyncedCount > 0 ? ` · ${unsyncedCount} unsynced` : ''}`
      )
    : state.lastBackupAt
    ? tr(
        lang,
        `上次備份 ${state.lastBackupAt.slice(0, 10)}${unsyncedCount > 0 ? ` · 未同步 ${unsyncedCount} 筆` : ''}`,
        `Last backup ${state.lastBackupAt.slice(0, 10)}${unsyncedCount > 0 ? ` · ${unsyncedCount} unsynced` : ''}`
      )
    : tr(lang, '尚未匯出加密備份（建議定期備份）', 'No encrypted backup yet');

  const lockStatusText = state.security.pinEnabled
    ? tr(
        lang,
        `閒置 ${state.security.autoLockMinutes} 分鐘自動上鎖${state.security.biometricEnabled ? ' · Face ID' : ''}`,
        `Auto-lock ${state.security.autoLockMinutes}m${state.security.biometricEnabled ? ' · Biometrics' : ''}`
      )
    : tr(lang, '未設定 6 位數字密碼鎖', '6-digit PIN lock off');

  return `
    <div class="stack-md">
      <div class="row-between">
        <h1 style="margin:0;font-size:20px;font-weight:800">${escapeHtml(t(lang, 'settingsTitle'))}</h1>
      </div>

      ${
        opts.canInstallPwa
          ? `<div class="alert-banner info">
              <div><strong class="inline-icon-label">${svgIcon('smartphone', 'sm')}<span>${tr(lang, '安裝睇數到主畫面（離線 PWA）', 'Install LookUp$ to Home Screen')}</span></strong><div class="muted">${tr(lang, '安裝後可全屏開啟並支援完全離線使用。', 'Full-screen offline experience on your device.')}</div></div>
              <button type="button" class="btn btn-primary btn-sm" data-action="install-pwa">${tr(lang, '立即安裝', 'Install')}</button>
            </div>`
          : caps.isIOS && !caps.isStandalonePwa
          ? `<div class="alert-banner info">
              <div><strong class="inline-icon-label">${svgIcon('smartphone', 'sm')}<span>${tr(lang, 'iPhone / iPad 安裝提示', 'Install on iPhone / iPad')}</span></strong><div class="muted">${tr(lang, '點擊 Safari 底部「分享」→「加入主畫面」，即享獨立 App 離線體驗。', 'Tap Safari Share → Add to Home Screen for full offline app mode.')}</div></div>
            </div>`
          : ''
      }

      <!-- Top Quick Status Summary -->
      <section class="settings-list" aria-label="${tr(lang, '備份與安全狀態', 'Backup & security status')}">
        <div class="settings-row">
          <div class="settings-row-left">
            <span class="settings-status-dot ${backupOk ? 'ok' : 'warn'}" aria-hidden="true"></span>
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, '加密雲端備份', 'Encrypted Cloud Backup')}</div>
              <div class="settings-row-sub">${escapeHtml(backupStatusText)}</div>
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-action="export-encrypted-vault" style="flex-shrink:0">
            ${svgIcon('keyLock', 'xs')}<span>${hasBoundVaultHandle() ? tr(lang, '一鍵同步', 'Sync Now') : tr(lang, '立即備份', 'Back Up')}</span>
          </button>
        </div>
        <div class="settings-row">
          <div class="settings-row-left">
            <span class="settings-status-dot ${state.security.pinEnabled ? 'ok' : 'off'}" aria-hidden="true"></span>
            <div class="settings-row-text">
              <div class="settings-row-title">${tr(lang, 'App 安全密碼鎖', 'App Passcode Lock')}</div>
              <div class="settings-row-sub">${escapeHtml(lockStatusText)}</div>
            </div>
          </div>
          ${
            state.security.pinEnabled
              ? `<button type="button" class="btn btn-secondary btn-sm" data-action="lock-now" style="flex-shrink:0">${svgIcon('lock', 'xs')}<span>${tr(lang, '立即上鎖', 'Lock')}</span></button>`
              : `<button type="button" class="btn btn-secondary btn-sm" data-action="open-pin-setup" style="flex-shrink:0">${tr(lang, '設定密碼', 'Set PIN')}</button>`
          }
        </div>
      </section>

      <div class="grid-2">
        <!-- Left Column: Appearance + Ledger & Personalization -->
        <div class="stack-md">
          <section class="settings-group">
            <div class="settings-group-label">${tr(lang, '外觀與記帳偏好', 'Appearance & Preferences')}</div>
            <div class="settings-list">
              <div class="settings-row">
                <div class="settings-row-left">
                  <span class="settings-row-icon" aria-hidden="true">${svgIcon(state.generalSettings.theme === 'light' ? 'sun' : 'moon', 'sm')}</span>
                  <div class="settings-row-title">${escapeHtml(t(lang, 'themeLabel'))}</div>
                </div>
                <div class="seg-tabs">
                  ${(['system', 'light', 'dark'] as ThemeMode[])
                    .map(
                      (m) =>
                        `<button type="button" class="seg-tab ${state.generalSettings.theme === m ? 'active' : ''}" data-set-theme="${m}">${
                          m === 'system'
                            ? tr(lang, '系統', 'Auto')
                            : m === 'light'
                            ? tr(lang, '淺色', 'Light')
                            : tr(lang, '深色', 'Dark')
                        }</button>`
                    )
                    .join('')}
                </div>
              </div>
              <div class="settings-row">
                <div class="settings-row-left">
                  <span class="settings-row-icon" aria-hidden="true">${svgIcon('globe', 'sm')}</span>
                  <div class="settings-row-title">${escapeHtml(t(lang, 'languageLabel'))}</div>
                </div>
                <div class="seg-tabs">
                  <button type="button" class="seg-tab ${lang === 'zh-HK' ? 'active' : ''}" data-set-lang="zh-HK" data-no-i18n="1">繁體中文</button>
                  <button type="button" class="seg-tab ${lang === 'en' ? 'active' : ''}" data-set-lang="en">English</button>
                </div>
              </div>
              ${settingsRow({
                icon: 'sliders',
                tone: 'indigo',
                title: tr(lang, '記帳與計算偏好', 'Ledger & Calc Prefs'),
                valueHtml: `<span class="tabular-nums">${tr(lang, `每月 ${monthStart} 號 · ${costMethodShort}`, `Day ${monthStart} · ${costMethodShort}`)}</span>`,
                action: 'open-finance-prefs-sheet',
              })}
            </div>
          </section>

          <section class="settings-group">
            <div class="settings-group-label">${tr(lang, '帳本與個人化', 'Ledger & Personalization')}</div>
            <div class="settings-list">
              ${settingsRow({
                icon: 'sliders',
                tone: 'emerald',
                title: t(lang, 'featureTogglesBtn'),
                valueHtml: `<span class="badge">${escapeHtml(moduleSummary)}</span>`,
                action: 'open-feature-toggles-sheet',
              })}
              ${settingsRow({
                icon: 'tag',
                title: tr(lang, '分類與子分類', 'Categories & Subcategories'),
                valueHtml: `<span class="tabular-nums">${Object.keys(state.customCategories).length} ${tr(lang, '類', Object.keys(state.customCategories).length === 1 ? 'group' : 'groups')}</span>`,
                action: 'open-categories-sheet',
              })}
              ${
                subEnabled
                  ? settingsRow({
                      icon: 'calendar',
                      title: tr(lang, '定期交易排程', 'Recurring Schedules'),
                      valueHtml: `<span class="tabular-nums">${state.recurringTransactions.length} ${tr(lang, '項', state.recurringTransactions.length === 1 ? 'item' : 'items')}</span>`,
                      action: 'open-recurring-list-sheet',
                    })
                  : ''
              }
              ${settingsRow({
                icon: 'wallet',
                title: tr(lang, '戶口群組', 'Account Groups'),
                valueHtml: `<span class="tabular-nums">${(state.accountGroups || []).length} ${tr(lang, '組', (state.accountGroups || []).length === 1 ? 'group' : 'groups')}</span>`,
                action: 'open-account-groups-sheet',
              })}
              ${
                tagsEnabled
                  ? settingsRow({
                      icon: 'tag',
                      title: tr(lang, '常用標籤', 'Saved Tags'),
                      valueHtml: `<span class="tabular-nums">${state.tags.length}</span>`,
                      action: 'open-tags-sheet',
                    })
                  : ''
              }
              ${settingsRow({
                icon: 'bolt',
                title: tr(lang, '常用快速範本', 'Quick Templates'),
                valueHtml: `<span class="tabular-nums">${state.quickTemplates.length}</span>`,
                action: 'open-templates-sheet',
              })}
              ${settingsRow({
                icon: 'globe',
                title: tr(lang, '啟用貨幣', 'Active Currencies'),
                valueHtml: `<span class="tabular-nums">${activeCurrenciesCount}/${ALL_CURRENCIES.length}</span>`,
                action: 'open-currencies-sheet',
              })}
              ${settingsRow({
                icon: 'activity',
                title: tr(lang, '即時匯率與手動鎖定', 'Live FX & Manual Locks'),
                valueHtml:
                  lockedFxCount > 0
                    ? `<span class="badge warning tabular-nums">${tr(lang, `已鎖 ${lockedFxCount}`, `${lockedFxCount} locked`)}</span>`
                    : '',
                action: 'open-fx-sheet',
              })}
              ${
                stocksEnabled
                  ? settingsRow({
                      icon: 'broker',
                      title: tr(lang, '券商費率範本', 'Broker Fee Presets'),
                      valueHtml: `<span class="tabular-nums">${state.brokers.length} ${tr(lang, '間', state.brokers.length === 1 ? 'broker' : 'brokers')}</span>`,
                      action: 'open-brokers-sheet',
                    })
                  : ''
              }
              ${settingsRow({
                icon: 'refresh',
                title: tr(lang, '同步香港卡／券商公開範本', 'Sync HK Card & Broker Rules'),
                action: 'sync-public-catalog',
              })}
              ${
                applePayEnabled
                  ? settingsRow({
                      icon: 'smartphone',
                      title: t(lang, 'applePayBtn'),
                      action: 'open-apple-pay-sheet',
                    })
                  : ''
              }
            </div>
          </section>
        </div>

        <!-- Right Column: Backup, Security, Data & Support -->
        <div class="stack-md">
          <section class="settings-group">
            <div class="settings-group-label">${tr(lang, '備份、安全與資料管理', 'Backup, Security & Data')}</div>
            <div class="settings-list">
              ${settingsRow({
                icon: 'keyLock',
                tone: 'emerald',
                title: tr(lang, '個人雲端加密備份', 'Encrypted Cloud Sync'),
                subtitle: tr(lang, 'iCloud Drive / Google Drive · 匯出與還原', 'iCloud / Google Drive · Export & Restore'),
                valueHtml:
                  syncReminderEnabled && unsyncedCount > 0
                    ? `<span class="badge warning tabular-nums">${tr(lang, `未同步 ${unsyncedCount}`, `${unsyncedCount} pending`)}</span>`
                    : state.lastBackupAt
                    ? `<span class="tabular-nums">${escapeHtml(state.lastBackupAt.slice(5, 10))}</span>`
                    : '',
                action: 'open-cloud-backup-hub',
              })}
              ${settingsRow({
                icon: 'lock',
                tone: state.security.pinEnabled ? 'emerald' : 'amber',
                title: tr(lang, '密碼鎖與生物辨識', 'Passcode & Biometrics'),
                valueHtml: state.security.pinEnabled
                  ? `<span class="badge positive">${tr(lang, '已啟用', 'On')}</span>`
                  : `<span>${tr(lang, '未啟用', 'Off')}</span>`,
                action: 'open-security-hub',
              })}
              ${settingsRow({
                icon: 'table',
                title: tr(lang, '銀行 CSV 匯入與匯出', 'Bank CSV Import & Export'),
                action: 'open-csv-tools-sheet',
              })}
              ${settingsRow({
                icon: 'check',
                tone: dupCount > 0 ? 'amber' : undefined,
                title: tr(lang, '檢查重複戶口', 'Duplicate Account Check'),
                valueHtml:
                  dupCount > 0
                    ? `<span class="badge warning tabular-nums">${dupCount}</span>`
                    : `<span>${tr(lang, '正常', 'OK')}</span>`,
                action: 'open-duplicate-accounts-sheet',
              })}
              ${settingsRow({
                icon: 'trash',
                title: tr(lang, '30 日交易回收筒', '30-Day Recycle Bin'),
                valueHtml: `<span class="tabular-nums">${state.deletedTransactions.length} ${tr(lang, '筆', 'tx')}</span>`,
                action: 'open-recycle-bin-sheet',
              })}
              ${settingsRow({
                icon: 'clock',
                title: tr(lang, '本機自動還原點', 'Local Auto Snapshots'),
                valueHtml: `<span class="tabular-nums">${opts.snapshots.length} ${tr(lang, '個', 'saved')}</span>`,
                action: 'open-snapshots-sheet',
              })}
            </div>
          </section>

          <section class="settings-group">
            <div class="settings-group-label">${tr(lang, '支援與重置', 'Support & Reset')}</div>
            <div class="settings-list">
              ${settingsRow({
                icon: 'shield',
                title: t(lang, 'privacySupportBtn'),
                action: 'open-privacy-sheet',
              })}
              ${settingsRow({
                icon: 'sparkles',
                title: tr(lang, '載入香港示範帳本', 'Load HK Demo Ledger'),
                action: 'load-demo',
              })}
              ${settingsRow({
                icon: 'trash',
                tone: 'danger',
                title: tr(lang, '清空全部帳本資料', 'Clear All Ledger Data'),
                danger: true,
                action: 'clear-all-data',
              })}
            </div>
          </section>
        </div>
      </div>

      <input id="vault-file-input" type="file" class="hidden" />
      <input id="csv-file-input" type="file" accept=".csv,text/csv" class="hidden" />

      <div class="settings-footer tabular-nums">
        ${escapeHtml(t(lang, 'brandTitle'))} v5.7 · ${tr(lang, `本機儲存 ${kb} KB`, `Local ${kb} KB`)}${health?.persisted ? ` · ${tr(lang, '持久保護已啟用', 'Persistent')}` : ''}
      </div>
    </div>
  `;
}
