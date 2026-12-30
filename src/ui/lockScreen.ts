import type { SecuritySettings } from '../types/ledger.ts';
import { verifyPin } from '../core/crypto.ts';
import { requestBiometricUnlock } from '../platform/bridge.ts';

const PIN_GUARD_KEY = 'tai2sou3_pin_guard';

interface PinGuardState {
  failedAttempts: number;
  lockoutUntil: number;
}

function loadPinGuard(): PinGuardState {
  const readFrom = (store: Storage | undefined): PinGuardState => {
    try {
      const raw = store?.getItem(PIN_GUARD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PinGuardState>;
        return {
          failedAttempts: Math.max(0, Number(parsed.failedAttempts || 0)),
          lockoutUntil: Math.max(0, Number(parsed.lockoutUntil || 0)),
        };
      }
    } catch {
      // Ignore storage error
    }
    return { failedAttempts: 0, lockoutUntil: 0 };
  };
  const ls = readFrom(typeof localStorage !== 'undefined' ? localStorage : undefined);
  const ss = readFrom(typeof sessionStorage !== 'undefined' ? sessionStorage : undefined);
  return {
    failedAttempts: Math.max(ls.failedAttempts, ss.failedAttempts),
    lockoutUntil: Math.max(ls.lockoutUntil, ss.lockoutUntil),
  };
}

function savePinGuard(guard: PinGuardState): void {
  const val = JSON.stringify(guard);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PIN_GUARD_KEY, val);
  } catch {
    // Ignore
  }
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(PIN_GUARD_KEY, val);
  } catch {
    // Ignore
  }
}

export function mountLockScreen(
  security: SecuritySettings,
  onUnlock: () => void,
  onForgotReset?: () => Promise<void>
): HTMLElement {
  const isEn = typeof document !== 'undefined' && document.documentElement.lang === 'en';
  const trLock = (zh: string, en: string) => (isEn ? en : zh);

  const overlay = document.createElement('div');
  overlay.className = 'lock-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', trLock('睇數安全密碼鎖', 'LookUp$ Security Lock'));

  let entered = '';
  let errorMsg = '';
  let showForgotConfirm = false;
  let isVerifying = false;
  let guard = loadPinGuard();
  let cooldownTimer: number | null = null;

  const getRemainingSec = () => Math.max(0, Math.ceil((guard.lockoutUntil - Date.now()) / 1000));

  const stopTimer = () => {
    if (cooldownTimer !== null) {
      window.clearInterval(cooldownTimer);
      cooldownTimer = null;
    }
  };

  const appEl = typeof document !== 'undefined' ? document.getElementById('app') : null;
  const prevAriaHidden = appEl?.getAttribute('aria-hidden') ?? null;
  const prevInert = appEl ? Boolean((appEl as HTMLElement & { inert?: boolean }).inert) : false;
  if (appEl) {
    appEl.setAttribute('aria-hidden', 'true');
    (appEl as HTMLElement & { inert?: boolean }).inert = true;
  }

  const restoreBackground = () => {
    if (!appEl) return;
    if (prevAriaHidden === null) appEl.removeAttribute('aria-hidden');
    else appEl.setAttribute('aria-hidden', prevAriaHidden);
    (appEl as HTMLElement & { inert?: boolean }).inert = prevInert;
  };

  const cleanupAndUnlock = () => {
    stopTimer();
    guard = { failedAttempts: 0, lockoutUntil: 0 };
    savePinGuard(guard);
    window.removeEventListener('keydown', keyListener);
    overlay.remove();
    restoreBackground();
    onUnlock();
  };

  const startCooldownTicker = () => {
    stopTimer();
    if (getRemainingSec() <= 0) return;
    cooldownTimer = window.setInterval(() => {
      if (getRemainingSec() <= 0) {
        stopTimer();
        errorMsg = '';
      }
      renderInner();
    }, 1000);
  };

  const renderInner = () => {
    const remSec = getRemainingSec();
    const lockedOut = remSec > 0;
    const dots = Array.from({ length: 6 }, (_, i) =>
      `<span class="pin-dot ${i < entered.length ? 'filled' : ''}"></span>`
    ).join('');

    const statusLine = lockedOut
      ? `<span style="color:var(--danger);font-weight:700">${trLock(`密碼錯誤次數過多，請於 ${remSec} 秒後重試`, `Too many attempts. Retry in ${remSec}s`)}</span>`
      : errorMsg
      ? `<span style="color:var(--danger)">${errorMsg}</span>`
      : trLock('輸入 6 位數字密碼解鎖帳本', 'Enter 6-digit PIN to unlock ledger');

    overlay.innerHTML = `
      <div class="lock-card" tabindex="-1">
        <div class="brand-mark" style="width:56px;height:56px;border-radius:14px"><img class="brand-mark-img" src="./icons/icon-192.png" alt="${trLock('LookUp$ 睇數', 'LookUp$')}" /></div>
        <div>
          <h1 style="margin:0;font-size:20px;font-weight:800">${trLock('LookUp$ 睇數', 'LookUp$')}</h1>
          <p class="muted" style="margin:4px 0 0" aria-live="polite">${statusLine}</p>
        </div>
        ${
          showForgotConfirm
            ? `<div class="card stack-sm" style="width:100%;text-align:left;background:var(--bg-surface-muted)">
                <div style="font-size:13px;font-weight:800;color:var(--danger)">${trLock('忘記密碼？Local-First 安全說明', 'Forgot PIN? Local-First Security')}</div>
                <p class="muted" style="margin:0;line-height:1.5">${trLock('「LookUp$ 睇數」絕不設有雲端伺服器，因此無法代為重設密碼。如確定忘記密碼，你可清除此裝置的本機資料，之後再重新匯入你的個人雲端加密 <code>.lookupbackup</code> 備份。', 'LookUp$ has no cloud servers and cannot reset your PIN remotely. You may clear local data on this device and restore from your encrypted <code>.lookupbackup</code> backup.')}</p>
                <div class="row-gap">
                  <button type="button" class="btn btn-sm btn-secondary" data-forgot-cancel style="flex:1">${trLock('返回輸入密碼', 'Back to PIN')}</button>
                  <button type="button" class="btn btn-sm btn-danger-soft" data-forgot-confirm style="flex:1">${trLock('確認清除本機並重設', 'Clear Local & Reset')}</button>
                </div>
              </div>`
            : `
              <div class="pin-dots" aria-live="polite">${dots}</div>
              <div class="pin-pad">
                ${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫']
                  .map(
                    (k) =>
                      `<button type="button" class="pin-key" data-pin-key="${k}" ${lockedOut || isVerifying ? 'disabled style="opacity:0.45;cursor:not-allowed"' : ''} aria-label="${k === 'C' ? trLock('清除', 'Clear') : k === '⌫' ? trLock('退格', 'Backspace') : k}">${k}</button>`
                  )
                  .join('')}
              </div>
              <div class="row-gap" style="width:100%;justify-content:center;margin-top:4px">
                ${security.biometricEnabled ? `<button type="button" class="btn btn-sm btn-secondary" data-bio-unlock>${trLock('Face ID / 生物辨識', 'Face ID / Biometrics')}</button>` : ''}
                ${onForgotReset ? `<button type="button" class="btn btn-sm btn-ghost" data-forgot-open>${trLock('忘記密碼？', 'Forgot PIN?')}</button>` : ''}
              </div>
            `
        }
      </div>
    `;
  };

  const handleDigit = async (k: string) => {
    if (showForgotConfirm || isVerifying || getRemainingSec() > 0) return;
    errorMsg = '';
    if (k === 'C') {
      entered = '';
    } else if (k === '⌫') {
      entered = entered.slice(0, -1);
    } else if (/^\d$/.test(k) && entered.length < 6) {
      entered += k;
    }
    renderInner();
    if (entered.length === 6) {
      isVerifying = true;
      renderInner();
      try {
        const ok = await verifyPin(entered, security.pinHash, security.pinSalt, security.pinKdf);
        if (ok) {
          cleanupAndUnlock();
          return;
        }
        entered = '';
        guard.failedAttempts += 1;
        if (guard.failedAttempts >= 5) {
          const step = guard.failedAttempts - 5;
          const cooldownSec = Math.min(120, 30 * Math.pow(2, step));
          guard.lockoutUntil = Date.now() + cooldownSec * 1000;
          errorMsg = trLock(
            `連續錯誤 ${guard.failedAttempts} 次，已鎖定 ${cooldownSec} 秒`,
            `${guard.failedAttempts} failed attempts. Locked for ${cooldownSec}s`
          );
          startCooldownTicker();
        } else {
          const left = 5 - guard.failedAttempts;
          errorMsg = trLock(`密碼不正確（尚餘 ${left} 次機會）`, `Incorrect PIN (${left} attempt${left > 1 ? 's' : ''} left)`);
        }
        savePinGuard(guard);
      } finally {
        isVerifying = false;
      }
      renderInner();
    }
  };

  overlay.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const pinBtn = target.closest<HTMLElement>('[data-pin-key]');
    if (pinBtn) {
      void handleDigit(pinBtn.dataset.pinKey || '');
      return;
    }
    if (target.closest('[data-bio-unlock]')) {
      void requestBiometricUnlock(trLock('解鎖 LookUp$ 睇數帳本', 'Unlock LookUp$ Ledger'), security.webAuthnCredentialId).then((res) => {
        if (res.verified) cleanupAndUnlock();
        else {
          errorMsg = res.available
            ? trLock('生物辨識驗證未通過，請改用 6 位密碼', 'Biometric check failed. Use your 6-digit PIN.')
            : trLock('此裝置／瀏覽器未支援生物辨識，請輸入 6 位密碼', 'Biometrics unavailable on this device. Enter PIN.');
          renderInner();
        }
      });
      return;
    }
    if (target.closest('[data-forgot-open]')) {
      showForgotConfirm = true;
      renderInner();
      return;
    }
    if (target.closest('[data-forgot-cancel]')) {
      showForgotConfirm = false;
      renderInner();
      return;
    }
    if (target.closest('[data-forgot-confirm]') && onForgotReset) {
      stopTimer();
      window.removeEventListener('keydown', keyListener);
      overlay.remove();
      restoreBackground();
      void onForgotReset();
    }
  });

  const keyListener = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      const focusables = Array.from(
        overlay.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null);
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !overlay.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !overlay.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      } else {
        e.preventDefault();
      }
      return;
    }
    if (showForgotConfirm || getRemainingSec() > 0) return;
    if (/^\d$/.test(e.key)) void handleDigit(e.key);
    else if (e.key === 'Backspace') void handleDigit('⌫');
    else if (e.key === 'Escape') void handleDigit('C');
  };
  window.addEventListener('keydown', keyListener);

  if (getRemainingSec() > 0) startCooldownTicker();
  renderInner();
  document.body.appendChild(overlay);
  overlay.querySelector<HTMLElement>('.lock-card')?.focus({ preventScroll: true });
  return overlay;
}
