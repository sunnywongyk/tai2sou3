import type { LedgerState } from '../types/ledger.ts';
import type { StorageHealthReport } from './storage.ts';
import { computeCashflowForecast } from './forecast.ts';
import { resolveLanguage, tr } from './i18n.ts';
import { isFeatureEnabled } from './ledger.ts';
import { formatMoney, getLocalDateStr } from './money.ts';

export type NotificationSeverity = 'danger' | 'warning' | 'info';

export interface AppNotificationItem {
  id: string;
  severity: NotificationSeverity;
  icon: 'alert' | 'calendar' | 'shield' | 'keyLock' | 'deposit';
  title: string;
  body: string;
  subItems?: string[];
  actionLabel?: string;
  actionType?: 'export-vault' | 'goto-analytics' | 'goto-settings' | 'goto-assets';
}

export interface AppNotificationSummary {
  items: AppNotificationItem[];
  urgentCount: number;
  hasDanger: boolean;
}

/**
 * Aggregates cashflow forecast, backup/sync reminders, storage health, and matured fixed deposits
 * for the top-right Notification Center bell so the Dashboard stays clean and focused.
 */
export function buildAppNotifications(
  state: LedgerState,
  health?: StorageHealthReport | null
): AppNotificationSummary {
  const lang = resolveLanguage(state.generalSettings?.language);
  const hide = Boolean(state.hideBalance);
  const items: AppNotificationItem[] = [];
  const todayISO = getLocalDateStr();

  if (health?.lastSaveFailed) {
    items.push({
      id: 'save-failed',
      severity: 'danger',
      icon: 'alert',
      title: tr(lang, '本機儲存寫入失敗警告', 'Local Storage Write Warning'),
      body: tr(
        lang,
        '瀏覽器目前未能寫入 IndexedDB（可能處於私密瀏覽模式或空間已滿）。請立即匯出加密 Vault 備份以免遺失資料。',
        'Unable to write to IndexedDB (private browsing or storage full). Please export an encrypted Vault backup now.'
      ),
      actionLabel: tr(lang, '立即備份', 'Backup Now'),
      actionType: 'export-vault',
    });
  }

  const forecast = computeCashflowForecast(state, 30, todayISO);
  if (forecast.shortfallEvents.length > 0) {
    const first = forecast.shortfallEvents[0];
    items.push({
      id: 'cashflow-shortfall',
      severity: 'danger',
      icon: 'alert',
      title: tr(lang, '未來 30 日現金流預警', '30-Day Cashflow Alert'),
      body: tr(
        lang,
        `預計於 ${first.date}（${first.label}）後流動資金降至 ${formatMoney(first.projectedLiquidHKD, { hideBalance: hide })}，請提前調撥資金。`,
        `Projected liquid cash drops to ${formatMoney(first.projectedLiquidHKD, { hideBalance: hide })} after ${first.date} (${first.label}). Please top up funds in advance.`
      ),
      subItems: forecast.events
        .slice(0, 3)
        .map((ev) => `${ev.date} · ${ev.label} (${formatMoney(ev.deltaHKD, { showSign: true, hideBalance: hide })})`),
      actionLabel: tr(lang, '查看 30 日預測', 'View 30-Day Forecast'),
      actionType: 'goto-analytics',
    });
  } else if (forecast.events.length > 0) {
    const nextEv = forecast.events[0];
    items.push({
      id: 'cashflow-calm',
      severity: 'info',
      icon: 'calendar',
      title: tr(lang, '未來 30 日現金流平穩', '30-Day Cashflow Stable'),
      body: tr(
        lang,
        `下一筆排程：${nextEv.date} ${nextEv.label}（${formatMoney(nextEv.deltaHKD, { showSign: true, hideBalance: hide })}）；預計月底流動資金 ${formatMoney(forecast.endingLiquidHKD, { hideBalance: hide })}。`,
        `Next upcoming: ${nextEv.date} ${nextEv.label} (${formatMoney(nextEv.deltaHKD, { showSign: true, hideBalance: hide })}). Projected month-end cash: ${formatMoney(forecast.endingLiquidHKD, { hideBalance: hide })}.`
      ),
      subItems: forecast.events
        .slice(1, 4)
        .map((ev) => `${ev.date} · ${ev.label} (${formatMoney(ev.deltaHKD, { showSign: true, hideBalance: hide })})`),
      actionLabel: tr(lang, '查看報表預測', 'View Forecast'),
      actionType: 'goto-analytics',
    });
  }

  const syncReminderEnabled = isFeatureEnabled(state, 'syncReminder');
  const unsyncedCount = Number(state.cloudSync?.unsyncedChangesCount || 0);
  if (syncReminderEnabled && unsyncedCount >= 5) {
    items.push({
      id: 'unsynced-changes',
      severity: 'warning',
      icon: 'keyLock',
      title: tr(lang, `尚有 ${unsyncedCount} 筆未同步變更`, `${unsyncedCount} Unsynced Local Changes`),
      body: tr(
        lang,
        '點一下即可匯出 AES-256 加密備份至 iCloud Drive / Google Drive，確保多裝置資料安全同步。',
        'Tap to export an AES-256 encrypted backup to iCloud Drive or Google Drive to keep your devices in sync.'
      ),
      actionLabel: tr(lang, '立即匯出備份', 'Export Backup'),
      actionType: 'export-vault',
    });
  } else if (health?.backupReminderDue) {
    const daysTxt =
      health.daysSinceBackup == null
        ? tr(lang, '尚未匯出加密備份', 'No encrypted backup exported yet')
        : tr(lang, `距離上次備份已 ${health.daysSinceBackup} 日`, `${health.daysSinceBackup} days since last backup`);
    items.push({
      id: 'backup-reminder',
      severity: 'warning',
      icon: 'shield',
      title: tr(lang, '資料備份提醒', 'Backup Reminder'),
      body: tr(
        lang,
        `${daysTxt}，建議匯出 AES-256 加密 Vault 存至 iCloud Drive 或 Google Drive。`,
        `${daysTxt}. We recommend exporting an AES-256 encrypted Vault to iCloud Drive or Google Drive.`
      ),
      actionLabel: tr(lang, '前往備份設定', 'Backup Settings'),
      actionType: 'goto-settings',
    });
  }

  if (isFeatureEnabled(state, 'mpfAndDeposit')) {
    const maturedDeposits = state.accounts.filter(
      (a) => a.type === 'deposit' && a.balance > 0 && Boolean(a.maturityDate && a.maturityDate <= todayISO)
    );
    if (maturedDeposits.length > 0) {
      items.push({
        id: 'matured-deposits',
        severity: 'warning',
        icon: 'deposit',
        title: tr(lang, `${maturedDeposits.length} 筆定期存款已到期`, `${maturedDeposits.length} Time Deposit(s) Matured`),
        body: tr(
          lang,
          `${maturedDeposits.map((d) => d.name).join('、')} 已屆到期日，可前往資產頁一鍵結算本息回流銀行戶口。`,
          `${maturedDeposits.map((d) => d.name).join(', ')} reached maturity. Open Assets to settle principal & interest into your bank account.`
        ),
        actionLabel: tr(lang, '前往資產結算', 'Go to Assets'),
        actionType: 'goto-assets',
      });
    }
  }

  const urgentCount = items.filter((it) => it.severity === 'danger' || it.severity === 'warning').length;
  const hasDanger = items.some((it) => it.severity === 'danger');
  return { items, urgentCount, hasDanger };
}
