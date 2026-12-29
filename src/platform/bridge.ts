import type { LedgerState } from '../types/ledger.ts';
import type { LedgerStorage } from '../core/storage.ts';
import { computeNetWorthSummary } from '../core/ledger.ts';
import { computePeriodCashflowSummary, computeSafeToSpend } from '../core/analytics.ts';
import { computeNextDueDateISO } from '../core/cards.ts';
import { financeMoney, getLocalDateStr } from '../core/money.ts';

/**
 * Platform Abstraction Bridge (PWA Web APIs ↔ Capacitor iOS / Android Native Plugins)
 * Keeps all UI & Core logic 100% platform-agnostic so packaging with Capacitor requires zero UI rewrites.
 */

export interface NativeWidgetSnapshot {
  netWorthHKD: number;
  safeToSpendTodayHKD: number;
  monthExpenseHKD: number;
  nextCardDueLabel: string;
  hideBalance: boolean;
  updatedAt: string;
}

export interface PlatformCapabilities {
  isCapacitorNative: boolean;
  isIOS: boolean;
  isStandalonePwa: boolean;
  supportsFileSystemAccess: boolean;
  supportsWebShare: boolean;
  supportsWebAuthn: boolean;
  supportsNotifications: boolean;
}

interface FileSystemWritableFileStreamLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemFileHandleLike {
  name: string;
  createWritable(): Promise<FileSystemWritableFileStreamLike>;
  getFile(): Promise<File>;
  queryPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<string>;
  requestPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<string>;
}

interface CapacitorPluginsLike {
  LocalNotifications?: {
    requestPermissions?: () => Promise<{ display?: string }>;
    schedule?: (opts: {
      notifications: Array<{ id: number; title: string; body: string; schedule?: { at: Date } }>;
    }) => Promise<unknown>;
  };
  BiometricAuth?: {
    checkBiometry?: () => Promise<{ isAvailable?: boolean }>;
    authenticate?: (opts?: { reason?: string }) => Promise<void>;
  };
  Haptics?: {
    impact?: (opts?: { style?: string }) => Promise<void>;
  };
  Filesystem?: {
    writeFile?: (opts: { path: string; data: string; directory?: string; encoding?: string }) => Promise<{ uri?: string }>;
  };
  Share?: {
    share?: (opts: { title?: string; text?: string; url?: string; files?: string[] }) => Promise<unknown>;
  };
  Preferences?: {
    set?: (opts: { key: string; value: string }) => Promise<void>;
    configure?: (opts: { group?: string }) => Promise<void>;
  };
  App?: {
    addListener?: (
      eventName: string,
      cb: (event: { url?: string; canGoBack?: boolean }) => void
    ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
    exitApp?: () => Promise<void>;
  };
  StatusBar?: {
    setStyle?: (opts: { style: 'DARK' | 'LIGHT' | 'DEFAULT' }) => Promise<void>;
    setBackgroundColor?: (opts: { color: string }) => Promise<void>;
  };
}

interface WindowWithPlatform extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: CapacitorPluginsLike;
  };
  showSaveFilePicker?: (opts?: Record<string, unknown>) => Promise<FileSystemFileHandleLike>;
  showOpenFilePicker?: (opts?: Record<string, unknown>) => Promise<FileSystemFileHandleLike[]>;
}

let cachedVaultHandle: FileSystemFileHandleLike | null = null;
let boundStorage: LedgerStorage | null = null;

export function getPlatformCapabilities(): PlatformCapabilities {
  if (typeof window === 'undefined') {
    return {
      isCapacitorNative: false,
      isIOS: false,
      isStandalonePwa: false,
      supportsFileSystemAccess: false,
      supportsWebShare: false,
      supportsWebAuthn: false,
      supportsNotifications: false,
    };
  }
  const win = window as WindowWithPlatform;
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalonePwa =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

  return {
    isCapacitorNative: Boolean(win.Capacitor?.isNativePlatform?.()),
    isIOS,
    isStandalonePwa,
    supportsFileSystemAccess: typeof win.showSaveFilePicker === 'function',
    supportsWebShare: typeof navigator.share === 'function',
    supportsWebAuthn: typeof window.PublicKeyCredential !== 'undefined',
    supportsNotifications: typeof Notification !== 'undefined',
  };
}

export function triggerHapticLight(): void {
  try {
    const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
    if (win?.Capacitor?.Plugins?.Haptics?.impact) {
      void win.Capacitor.Plugins.Haptics.impact({ style: 'LIGHT' });
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(10);
    }
  } catch {
    // Ignore unsupported devices
  }
}

export async function initBoundVaultHandle(storage: LedgerStorage): Promise<string | null> {
  boundStorage = storage;
  try {
    const saved = await storage.loadBoundVaultHandle<FileSystemFileHandleLike>();
    if (saved && typeof saved.createWritable === 'function') {
      cachedVaultHandle = saved;
      return saved.name || null;
    }
  } catch {
    // Ignore unsupported structured clone or closed DB
  }
  return null;
}

export function hasBoundVaultHandle(): boolean {
  return cachedVaultHandle !== null;
}

export function getBoundVaultFilename(): string | null {
  return cachedVaultHandle?.name || null;
}

async function ensureWritePermission(handle: FileSystemFileHandleLike): Promise<boolean> {
  try {
    if (typeof handle.queryPermission === 'function') {
      const state = await handle.queryPermission({ mode: 'readwrite' });
      if (state === 'granted') return true;
      if (typeof handle.requestPermission === 'function') {
        return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Cross-platform file export supporting:
 * 1) Capacitor Native (Filesystem CACHE + Native Share Sheet — avoids WKWebView <a download> failure)
 * 2) iOS/Mobile Web Share Sheet (`navigator.canShare({ files })` -> Save directly to iCloud Drive / Files / AirDrop)
 * 3) Universal browser Blob download fallback
 */
export async function exportFileCrossPlatform(
  filename: string,
  content: string,
  mime = 'application/json'
): Promise<'capacitor-share' | 'web-share' | 'download'> {
  const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
  if (
    win?.Capacitor?.isNativePlatform?.() &&
    win.Capacitor.Plugins?.Filesystem?.writeFile &&
    win.Capacitor.Plugins?.Share?.share
  ) {
    try {
      const writeRes = await win.Capacitor.Plugins.Filesystem.writeFile({
        path: filename,
        data: content,
        directory: 'CACHE',
        encoding: 'utf8',
      });
      if (writeRes?.uri) {
        await win.Capacitor.Plugins.Share.share({
          title: filename,
          url: writeRes.uri,
          files: [writeRes.uri],
        });
        return 'capacitor-share';
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
  }

  // Prefer native iOS/Mobile Share Sheet when sharing files is supported
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File !== 'undefined') {
      const shareFile = new File([content], filename, { type: mime });
      const navWithCanShare = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
      if (typeof navWithCanShare.canShare === 'function' && navWithCanShare.canShare({ files: [shareFile] })) {
        await navigator.share({ files: [shareFile], title: filename });
        return 'web-share';
      }
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'download';
}

/**
 * One-click write to a bound encrypted Vault file (e.g. inside the user's iCloud Drive or Google Drive local folder)
 * using File System Access API when supported (persisting handle in IndexedDB across reloads),
 * falling back to Capacitor Share / iOS Web Share Sheet / download.
 */
export async function saveVaultToPersonalCloud(
  suggestedFilename: string,
  jsonContent: string,
  rebind = false
): Promise<{ mode: 'fs-access' | 'capacitor-share' | 'web-share' | 'download'; filename: string }> {
  const win = window as WindowWithPlatform;
  if (typeof win.showSaveFilePicker === 'function') {
    try {
      if (cachedVaultHandle && !rebind) {
        const permitted = await ensureWritePermission(cachedVaultHandle);
        if (!permitted) cachedVaultHandle = null;
      }
      if (!cachedVaultHandle || rebind) {
        cachedVaultHandle = await win.showSaveFilePicker({
          suggestedName: suggestedFilename,
          types: [
            {
              description: 'LookUp$ 睇數加密備份 (.lookupbackup)',
              accept: { 'application/json': ['.lookupbackup', '.enc', '.json'] },
            },
          ],
        });
        await boundStorage?.saveBoundVaultHandle(cachedVaultHandle);
      }
      const writable = await cachedVaultHandle.createWritable();
      await writable.write(jsonContent);
      await writable.close();
      return { mode: 'fs-access', filename: cachedVaultHandle.name };
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
    }
  }

  const mode = await exportFileCrossPlatform(suggestedFilename, jsonContent, 'application/json');
  return { mode, filename: suggestedFilename };
}

export async function openVaultFromPersonalCloud(): Promise<{ text: string; filename: string } | null> {
  const win = window as WindowWithPlatform;
  if (typeof win.showOpenFilePicker === 'function') {
    const [handle] = await win.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: 'LookUp$ 睇數加密備份或舊版備份',
          accept: { 'application/json': ['.lookupbackup', '.enc', '.json'] },
        },
      ],
    });
    if (!handle) return null;
    cachedVaultHandle = handle;
    await boundStorage?.saveBoundVaultHandle(handle);
    const file = await handle.getFile();
    return { text: await file.text(), filename: file.name };
  }
  return null;
}

/**
 * Generates an RFC-5545 `.ics` calendar reminder file for credit card payment due dates
 * (works 100% offline on iOS Calendar, macOS Calendar, and Google Calendar with 1-day advance alarm).
 */
export function buildCardDueIcsContent(
  cardName: string,
  dueDateISO: string,
  amountHKD: number,
  dueDay?: number
): string {
  const cleanDate = dueDateISO.replace(/-/g, '');
  const uid = `tai2sou3-due-${cleanDate}-${Math.random().toString(36).slice(2, 8)}@tai2sou3.hk`;
  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const rrule = dueDay && dueDay >= 1 && dueDay <= 28 ? `\r\nRRULE:FREQ=MONTHLY;BYMONTHDAY=${dueDay}` : '';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tai2Sou3//HK Personal Finance PWA//ZH',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${nowStamp}`,
    `DTSTART:${cleanDate}T090000`,
    `DTEND:${cleanDate}T093000${rrule}`,
    `SUMMARY:${esc(`睇數還款提醒：${cardName}`)}`,
    `DESCRIPTION:${esc(`預計結欠 $${amountHKD.toFixed(2)} HKD，請於截止日前繳清卡數避免利息。`)}`,
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(`明日為 ${cardName} 還款到期日`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export async function requestAndSendLocalReminder(title: string, body: string): Promise<boolean> {
  const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
  if (win?.Capacitor?.isNativePlatform?.() && win.Capacitor.Plugins?.LocalNotifications?.schedule) {
    try {
      await win.Capacitor.Plugins.LocalNotifications.requestPermissions?.();
      await win.Capacitor.Plugins.LocalNotifications.schedule({
        notifications: [{ id: Math.floor(Date.now() % 1_000_000), title, body }],
      });
      return true;
    } catch {
      return false;
    }
  }
  if (typeof Notification === 'undefined') return false;
  try {
    let perm = Notification.permission;
    if (perm === 'default') perm = await Notification.requestPermission();
    if (perm !== 'granted') return false;
    new Notification(title, { body, icon: './icons/icon-192.png' });
    return true;
  } catch {
    return false;
  }
}

export async function scheduleCardDueReminder(
  cardName: string,
  dueDateISO: string,
  amountHKD: number,
  dueDay?: number
): Promise<'capacitor' | 'ics' | 'web' | 'unavailable'> {
  const title = `睇數還款提醒：${cardName}`;
  const body = `${dueDateISO} 到期還款 $${amountHKD.toFixed(2)} HKD，請記得於截止日前繳清。`;
  const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
  if (win?.Capacitor?.isNativePlatform?.() && win.Capacitor.Plugins?.LocalNotifications?.schedule) {
    try {
      await win.Capacitor.Plugins.LocalNotifications.requestPermissions?.();
      const targetAt = new Date(`${dueDateISO}T09:00:00`);
      const at = targetAt.getTime() > Date.now() ? targetAt : new Date(Date.now() + 5000);
      await win.Capacitor.Plugins.LocalNotifications.schedule({
        notifications: [{ id: Math.floor(Date.now() % 1_000_000), title, body, schedule: { at } }],
      });
      return 'capacitor';
    } catch {
      return 'unavailable';
    }
  }
  // On Web/PWA, export an offline RFC-5545 .ics calendar event so iOS/macOS/Android Calendar alerts on the exact due date
  try {
    const ics = buildCardDueIcsContent(cardName, dueDateISO, amountHKD, dueDay);
    const safeName = cardName.replace(/[^\w\u4e00-\u9fff-]+/g, '_');
    await exportFileCrossPlatform(`tai2sou3_due_${safeName}_${dueDateISO}.ics`, ics, 'text/calendar;charset=utf-8');
    return 'ics';
  } catch {
    const ok = await requestAndSendLocalReminder(title, body);
    return ok ? 'web' : 'unavailable';
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Registers a local platform authenticator (Face ID / Touch ID / Windows Hello) via WebAuthn
 * for fast local-only PWA unlock without any backend server.
 */
export async function registerWebAuthnBiometric(): Promise<{ ok: boolean; credentialId?: string; error?: string }> {
  if (typeof window === 'undefined' || !('PublicKeyCredential' in window) || !navigator.credentials?.create) {
    return { ok: false, error: '此裝置或瀏覽器未支援 WebAuthn 生物辨識' };
  }
  try {
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);
    const userId = new Uint8Array(16);
    crypto.getRandomValues(userId);
    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { name: 'LookUp$ 睇數' },
        user: { id: userId, name: 'local-owner', displayName: 'LookUp$ 睇數本機用戶' },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
        },
        timeout: 45_000,
        attestation: 'none',
      },
    })) as PublicKeyCredential | null;
    if (!cred?.rawId) return { ok: false, error: '已取消生物辨識登記' };
    return { ok: true, credentialId: bytesToBase64Url(new Uint8Array(cred.rawId)) };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || '未能完成 Face ID／指紋登記' };
  }
}

export async function requestBiometricUnlock(
  reason = '解鎖 LookUp$ 睇數帳本',
  webAuthnCredentialId?: string
): Promise<{ available: boolean; verified: boolean }> {
  const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
  const bio = win?.Capacitor?.Plugins?.BiometricAuth;
  if (win?.Capacitor?.isNativePlatform?.() && bio?.checkBiometry && bio?.authenticate) {
    try {
      const check = await bio.checkBiometry();
      if (!check.isAvailable) return { available: false, verified: false };
      await bio.authenticate({ reason });
      return { available: true, verified: true };
    } catch {
      return { available: true, verified: false };
    }
  }
  if (
    webAuthnCredentialId &&
    typeof window !== 'undefined' &&
    'PublicKeyCredential' in window &&
    navigator.credentials?.get
  ) {
    try {
      const challenge = new Uint8Array(32);
      crypto.getRandomValues(challenge);
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          allowCredentials: [
            {
              type: 'public-key',
              id: base64UrlToBytes(webAuthnCredentialId) as BufferSource,
            },
          ],
          userVerification: 'required',
          timeout: 45_000,
        },
      });
      return { available: true, verified: Boolean(assertion) };
    } catch {
      return { available: true, verified: false };
    }
  }
  return { available: false, verified: false };
}

export const WIDGET_SNAPSHOT_KEY = 'lookup_widget_snapshot_v1';
export const IOS_APP_GROUP_SUITE = 'group.hk.tai2sou3.app';

/**
 * Builds a compact, privacy-respecting JSON summary for iOS WidgetKit / Android Home Widgets.
 */
export function buildNativeWidgetSnapshot(state: LedgerState, refDate = new Date()): NativeWidgetSnapshot {
  const nw = computeNetWorthSummary(state);
  const safe = computeSafeToSpend(state, refDate);
  const monthCf = computePeriodCashflowSummary(state, 'month', refDate);
  const todayISO = getLocalDateStr(refDate);

  let nextCardDueLabel = '';
  const upcomingCards = state.creditCards
    .map((c) => {
      const debt = Math.max(0, financeMoney(c.billedAmount + c.unbilledAmount - c.prepaidBalance));
      return { name: c.name, debt, dueISO: computeNextDueDateISO(c, todayISO) };
    })
    .filter((x) => x.debt > 0)
    .sort((a, b) => a.dueISO.localeCompare(b.dueISO));

  if (upcomingCards.length > 0) {
    const first = upcomingCards[0];
    nextCardDueLabel = `${first.name} · ${first.dueISO.slice(5)} ($${first.debt.toFixed(0)})`;
  }

  return {
    netWorthHKD: financeMoney(nw.netWorthHKD),
    safeToSpendTodayHKD: financeMoney(safe.dailySafeHKD),
    monthExpenseHKD: financeMoney(monthCf.expense),
    nextCardDueLabel,
    hideBalance: Boolean(state.hideBalance),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Pushes the latest Widget snapshot to Capacitor Preferences (shared App Group on iOS)
 * so native home-screen widgets refresh automatically after every save. Safe no-op on Web.
 */
export async function syncNativeWidgetSnapshot(state: LedgerState): Promise<boolean> {
  const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
  const prefs = win?.Capacitor?.Plugins?.Preferences;
  if (!win?.Capacitor?.isNativePlatform?.() || !prefs?.set) return false;
  try {
    if (typeof prefs.configure === 'function') {
      await prefs.configure({ group: IOS_APP_GROUP_SUITE });
    }
    const snapshot = buildNativeWidgetSnapshot(state);
    await prefs.set({ key: WIDGET_SNAPSHOT_KEY, value: JSON.stringify(snapshot) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Syncs native iOS/Android StatusBar foreground icon style and background color with resolved theme.
 */
export async function syncNativeStatusBar(resolvedTheme: 'light' | 'dark'): Promise<void> {
  const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
  const sb = win?.Capacitor?.Plugins?.StatusBar;
  if (!win?.Capacitor?.isNativePlatform?.() || !sb) return;
  try {
    await sb.setStyle?.({ style: resolvedTheme === 'dark' ? 'DARK' : 'LIGHT' });
    await sb.setBackgroundColor?.({ color: resolvedTheme === 'dark' ? '#0f172a' : '#f8fafc' });
  } catch {
    // Ignore unsupported platform status bar calls
  }
}

/**
 * Registers Capacitor native App lifecycle listeners:
 * 1) `appUrlOpen`: handles iOS WidgetKit (`lookup://?action=add`) and Siri AppIntents deep links when waking from background
 * 2) `backButton`: handles Android hardware/gesture back button in layers (calculator -> sheet -> dashboard -> exit)
 */
export function registerCapacitorLifecycleHandlers(handlers: {
  onDeepLinkUrl: (url: string) => void;
  onBackButton: () => boolean;
}): () => void {
  const win = typeof window !== 'undefined' ? (window as WindowWithPlatform) : null;
  const capApp = win?.Capacitor?.Plugins?.App;
  if (!win?.Capacitor?.isNativePlatform?.() || !capApp?.addListener) {
    return () => {};
  }

  const removers: Array<() => void> = [];
  try {
    const urlSub = capApp.addListener('appUrlOpen', (ev) => {
      if (ev?.url) handlers.onDeepLinkUrl(ev.url);
    });
    if (urlSub && typeof (urlSub as Promise<{ remove: () => Promise<void> }>).then === 'function') {
      void (urlSub as Promise<{ remove: () => Promise<void> }>).then((h) => removers.push(() => void h.remove()));
    } else if (urlSub && 'remove' in urlSub) {
      removers.push(() => urlSub.remove());
    }

    const backSub = capApp.addListener('backButton', () => {
      const handled = handlers.onBackButton();
      if (!handled) {
        void capApp.exitApp?.();
      }
    });
    if (backSub && typeof (backSub as Promise<{ remove: () => Promise<void> }>).then === 'function') {
      void (backSub as Promise<{ remove: () => Promise<void> }>).then((h) => removers.push(() => void h.remove()));
    } else if (backSub && 'remove' in backSub) {
      removers.push(() => backSub.remove());
    }
  } catch {
    // Ignore native plugin listener errors on non-native environments
  }

  return () => {
    for (const r of removers) r();
  };
}


