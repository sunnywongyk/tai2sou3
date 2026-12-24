import type { LedgerStorage } from '../core/storage.ts';

/**
 * Platform Abstraction Bridge (PWA Web APIs ↔ Capacitor iOS / Android Native Plugins)
 * Keeps all UI & Core logic 100% platform-agnostic so packaging with Capacitor requires zero UI rewrites.
 */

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
 * One-click write to a bound encrypted Vault file (e.g. inside the user's iCloud Drive or Google Drive local folder)
 * using File System Access API when supported (persisting handle in IndexedDB across reloads), falling back to download.
 */
export async function saveVaultToPersonalCloud(
  suggestedFilename: string,
  jsonContent: string,
  rebind = false
): Promise<{ mode: 'fs-access' | 'download'; filename: string }> {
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
              description: '睇數 AES-256 加密個人雲端 Vault',
              accept: { 'application/json': ['.enc', '.t2s.enc', '.json'] },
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

  const blob = new Blob([jsonContent], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { mode: 'download', filename: suggestedFilename };
}

export async function openVaultFromPersonalCloud(): Promise<{ text: string; filename: string } | null> {
  const win = window as WindowWithPlatform;
  if (typeof win.showOpenFilePicker === 'function') {
    const [handle] = await win.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: '睇數備份或加密 Vault',
          accept: { 'application/json': ['.enc', '.json'] },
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
  amountHKD: number
): Promise<'capacitor' | 'web' | 'unavailable'> {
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
  const ok = await requestAndSendLocalReminder(title, body);
  return ok ? 'web' : 'unavailable';
}

export async function requestBiometricUnlock(reason = '解鎖睇數帳本'): Promise<{ available: boolean; verified: boolean }> {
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
  return { available: false, verified: false };
}
