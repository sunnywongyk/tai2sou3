import type { LedgerState } from '../types/ledger.ts';
import type { StorageHealthReport } from './storage.ts';
import { computeCashflowForecast } from './forecast.ts';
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
  const hide = Boolean(state.hideBalance);
  const items: AppNotificationItem[] = [];
  const todayISO = getLocalDateStr();

  if (health?.lastSaveFailed) {
    items.push({
      id: 'save-failed',
      severity: 'danger',
      icon: 'alert',
      title: '本機儲存寫入失敗警告',
      body: '瀏覽器目前未能寫入 IndexedDB（可能處於私密瀏覽模式或空間已滿）。請立即匯出加密 Vault 備份以免遺失資料。',
      actionLabel: '立即備份',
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
      title: '未來 30 日現金流預警',
      body: `預計於 ${first.date}（${first.label}）後流動資金降至 ${formatMoney(first.projectedLiquidHKD, { hideBalance: hide })}，請提前調撥資金。`,
      subItems: forecast.events
        .slice(0, 3)
        .map((ev) => `${ev.date} · ${ev.label}（${formatMoney(ev.deltaHKD, { showSign: true, hideBalance: hide })}）`),
      actionLabel: '查看 30 日預測',
      actionType: 'goto-analytics',
    });
  } else if (forecast.events.length > 0) {
    const nextEv = forecast.events[0];
    items.push({
      id: 'cashflow-calm',
      severity: 'info',
      icon: 'calendar',
      title: '未來 30 日現金流平穩',
      body: `下一筆排程：${nextEv.date} ${nextEv.label}（${formatMoney(nextEv.deltaHKD, { showSign: true, hideBalance: hide })}）；預計月底流動資金 ${formatMoney(forecast.endingLiquidHKD, { hideBalance: hide })}。`,
      subItems: forecast.events
        .slice(1, 4)
        .map((ev) => `${ev.date} · ${ev.label}（${formatMoney(ev.deltaHKD, { showSign: true, hideBalance: hide })}）`),
      actionLabel: '查看報表預測',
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
      title: `尚有 ${unsyncedCount} 筆未同步變更`,
      body: '點一下即可匯出 AES-256 加密備份至 iCloud Drive / Google Drive，確保多裝置資料安全同步。',
      actionLabel: '立即匯出備份',
      actionType: 'export-vault',
    });
  } else if (health?.backupReminderDue) {
    const daysTxt =
      health.daysSinceBackup == null ? '尚未匯出加密備份' : `距離上次備份已 ${health.daysSinceBackup} 日`;
    items.push({
      id: 'backup-reminder',
      severity: 'warning',
      icon: 'shield',
      title: '資料備份提醒',
      body: `${daysTxt}，建議匯出 AES-256 加密 Vault 存至 iCloud Drive 或 Google Drive。`,
      actionLabel: '前往備份設定',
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
        title: `${maturedDeposits.length} 筆定期存款已到期`,
        body: `${maturedDeposits.map((d) => d.name).join('、')} 已屆到期日，可前往資產頁一鍵結算本息回流銀行戶口。`,
        actionLabel: '前往資產結算',
        actionType: 'goto-assets',
      });
    }
  }

  const urgentCount = items.filter((it) => it.severity === 'danger' || it.severity === 'warning').length;
  const hasDanger = items.some((it) => it.severity === 'danger');
  return { items, urgentCount, hasDanger };
}
