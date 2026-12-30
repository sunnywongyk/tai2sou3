import './styles/tokens.css';
import './styles/layout.css';
import './styles/components.css';
import { Tai2Sou3App } from './ui/app.ts';
import { LedgerStorage } from './core/storage.ts';
import { escapeHtml } from './core/money.ts';

function installGlobalCrashGuard(): void {
  const showEmergencyRecovery = (errMsg: string) => {
    if (document.getElementById('tai2sou3-crash-guard')) return;
    const isEn = document.documentElement.lang === 'en';
    const trCrash = (zh: string, en: string) => (isEn ? en : zh);
    const banner = document.createElement('div');
    banner.id = 'tai2sou3-crash-guard';
    banner.setAttribute('role', 'alert');
    banner.style.cssText =
      'position:fixed;inset:16px;z-index:200;display:flex;align-items:center;justify-content:center;pointer-events:none';
    const safeErr = escapeHtml(String(errMsg || 'Unknown error').slice(0, 180));
    banner.innerHTML = `
      <div style="pointer-events:auto;max-width:440px;width:100%;background:#1e293b;color:#f8fafc;border-radius:18px;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,0.5);font-family:system-ui,sans-serif">
        <strong style="font-size:15px;display:inline-flex;align-items:center;gap:6px"><svg style="width:16px;height:16px;flex-shrink:0" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg><span>${trCrash('LookUp$ 睇數偵測到未預期錯誤（你的本機資料完全安全）', 'LookUp$ encountered an unexpected error (your local data is safe)')}</span></strong>
        <p style="font-size:12px;color:#cbd5e1;margin:8px 0 10px;word-break:break-word">${safeErr}</p>
        <p id="crash-status-msg" style="display:none;font-size:12px;color:#fbbf24;margin:0 0 12px;line-height:1.45" aria-live="polite"></p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="crash-export-btn" type="button" style="flex:1;padding:10px;border:none;border-radius:10px;background:#10b981;color:#020617;font-weight:800;cursor:pointer">${trCrash('立即匯出緊急備份', 'Export Emergency Backup')}</button>
          <button id="crash-rollback-btn" type="button" style="padding:10px 12px;border:none;border-radius:10px;background:#f59e0b;color:#020617;font-weight:700;cursor:pointer">${trCrash('回復上一個快照', 'Restore Last Snapshot')}</button>
          <button id="crash-reload-btn" type="button" style="padding:10px 14px;border:none;border-radius:10px;background:#334155;color:#fff;font-weight:700;cursor:pointer">${trCrash('重新載入', 'Reload')}</button>
        </div>
      </div>
    `;
    document.body.appendChild(banner);
    const setCrashStatus = (msg: string) => {
      const el = document.getElementById('crash-status-msg');
      if (!el) return;
      el.textContent = msg;
      el.style.display = 'block';
    };
    document.getElementById('crash-reload-btn')?.addEventListener('click', () => window.location.reload());
    document.getElementById('crash-rollback-btn')?.addEventListener('click', async () => {
      try {
        const storage = new LedgerStorage();
        const snaps = await storage.listSnapshots();
        if (!snaps.length) {
          setCrashStatus(
            trCrash(
              '本機尚無歷史快照可回復，請先按「立即匯出緊急備份」。',
              'No local snapshots available. Please tap "Export Emergency Backup" first.'
            )
          );
          return;
        }
        const parsed = JSON.parse(snaps[0].payload);
        await storage.save(parsed, { allowEmptyOverwrite: true });
        window.location.reload();
      } catch {
        setCrashStatus(
          trCrash(
            '回復快照失敗，請先按「立即匯出緊急備份」。',
            'Snapshot restore failed. Please tap "Export Emergency Backup" first.'
          )
        );
      }
    });
    document.getElementById('crash-export-btn')?.addEventListener('click', async () => {
      const storage = new LedgerStorage();
      const { raw } = await storage.loadRaw();
      const blob = new Blob([raw || '{}'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lookup_emergency_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setCrashStatus(trCrash('已下載緊急備份檔案。', 'Emergency backup downloaded.'));
    });
  };

  window.addEventListener('error', (e) => showEmergencyRecovery(e.message));
  window.addEventListener('unhandledrejection', (e) => showEmergencyRecovery(String(e.reason || 'Unhandled promise rejection')));
}

function registerOfflineServiceWorker(app: Tai2Sou3App): void {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js')
        .then((reg) => {
          if (reg.waiting) app.notifyUpdateAvailable(reg.waiting);
          reg.addEventListener('updatefound', () => {
            const next = reg.installing;
            if (!next) return;
            next.addEventListener('statechange', () => {
              if (next.state === 'installed' && navigator.serviceWorker.controller) {
                app.notifyUpdateAvailable(next);
              }
            });
          });
        })
        .catch(() => {
          // Ignore in restricted dev sandboxes
        });
    });
  }
}

installGlobalCrashGuard();

const mountEl = document.getElementById('app');
if (mountEl) {
  const app = new Tai2Sou3App(mountEl);
  void app.init();
  registerOfflineServiceWorker(app);
}
