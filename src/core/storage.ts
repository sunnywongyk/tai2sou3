import type { LedgerState } from '../types/ledger.ts';

export const IDB_DB_NAME = 'tai2sou3_v4_primary_db';
export const IDB_DB_VERSION = 3;
export const IDB_STORE_LEDGER = 'ledger';
export const IDB_STORE_SNAPSHOTS = 'snapshots';
export const IDB_STORE_HANDLES = 'handles';
export const IDB_STORE_ATTACHMENTS = 'attachments';
export const IDB_PRIMARY_KEY = 'primary_v4';
export const IDB_VAULT_HANDLE_KEY = 'bound_vault_handle';
export const LEGACY_V3_STORAGE_KEY = 'hk_ledger_v3_state';
export const BROADCAST_CHANNEL_NAME = 'tai2sou3_ledger_sync';
export const MAX_ROLLING_SNAPSHOTS = 7;

export interface LocalSnapshotRecord {
  id: string;
  savedAt: string;
  reason: string;
  txCount: number;
  bytes: number;
  payload: string;
}

export interface StorageHealthReport {
  primaryEngine: 'indexedDB' | 'memory';
  persisted: boolean;
  bytes: number;
  snapshotCount: number;
  daysSinceBackup: number | null;
  backupReminderDue: boolean;
  lastSaveFailed?: boolean;
  writeLocked?: boolean;
}

function openPrimaryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_DB_NAME, IDB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_LEDGER)) {
        db.createObjectStore(IDB_STORE_LEDGER);
      }
      if (!db.objectStoreNames.contains(IDB_STORE_SNAPSHOTS)) {
        db.createObjectStore(IDB_STORE_SNAPSHOTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(IDB_STORE_HANDLES)) {
        db.createObjectStore(IDB_STORE_HANDLES);
      }
      if (!db.objectStoreNames.contains(IDB_STORE_ATTACHMENTS)) {
        db.createObjectStore(IDB_STORE_ATTACHMENTS);
      }
    };
    req.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another open tab'));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // Ignore close errors
        }
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export class LedgerStorage {
  private recoveryCompleted = false;
  private writeLocked = false;
  private lastSaveFailed = false;
  private lastPersistedBytes = 0;
  private writeQueue: Promise<boolean> = Promise.resolve(true);
  private readonly tabId = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  private channel: BroadcastChannel | null = null;
  private listeners = new Set<() => void>();

  constructor() {
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
        this.channel.onmessage = (ev: MessageEvent<{ type?: string; tabId?: string }>) => {
          if (ev.data?.type === 'ledger_saved' && ev.data?.tabId !== this.tabId) {
            for (const cb of this.listeners) cb();
          }
        };
      } catch {
        this.channel = null;
      }
    }
  }

  /**
   * Enter read-only safe-recovery mode (e.g. when stored JSON failed to parse)
   * so no subsequent save can accidentally overwrite corrupted primary data.
   */
  lockWrites(): void {
    this.writeLocked = true;
  }

  unlockWrites(): void {
    this.writeLocked = false;
  }

  isWriteLocked(): boolean {
    return this.writeLocked;
  }

  /**
   * Subscribe to cross-tab ledger saves via BroadcastChannel so multiple open PWA windows stay synchronized.
   */
  onExternalUpdate(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  closeChannel(): void {
    try {
      this.channel?.close();
    } catch {
      // Ignore
    }
    this.channel = null;
    this.listeners.clear();
  }

  async requestPersistentStorage(): Promise<boolean> {
    try {
      if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
        return await navigator.storage.persist();
      }
    } catch {
      // Ignore permission errors in headless/sandbox environments
    }
    return false;
  }

  /**
   * Read primary ledger without EVER writing an empty state before inspection completes.
   * Priority: IndexedDB primary_v4 -> legacy localStorage hk_ledger_v3_state -> null (fresh install).
   */
  async loadRaw(): Promise<{ raw: string | null; source: 'idb' | 'legacy-ls' | 'fresh' }> {
    try {
      const db = await openPrimaryDb();
      const rec = await new Promise<{ payload?: string } | undefined>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_LEDGER, 'readonly');
        const req = tx.objectStore(IDB_STORE_LEDGER).get(IDB_PRIMARY_KEY);
        req.onsuccess = () => resolve(req.result as { payload?: string } | undefined);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (rec?.payload) {
        this.recoveryCompleted = true;
        this.lastPersistedBytes = rec.payload.length;
        return { raw: rec.payload, source: 'idb' };
      }
    } catch {
      // Fall through to legacy localStorage
    }

    try {
      if (typeof localStorage !== 'undefined') {
        const legacy = localStorage.getItem(LEGACY_V3_STORAGE_KEY);
        if (legacy) {
          this.recoveryCompleted = true;
          this.lastPersistedBytes = legacy.length;
          return { raw: legacy, source: 'legacy-ls' };
        }
      }
    } catch {
      // Ignore localStorage access error
    }

    this.recoveryCompleted = true;
    return { raw: null, source: 'fresh' };
  }

  /**
   * Trims oldest rolling snapshots to reclaim IndexedDB quota (keeping newest `keepCount` snapshots).
   */
  async pruneSnapshotsForQuota(keepCount = 1): Promise<number> {
    try {
      const db = await openPrimaryDb();
      const pruned = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_SNAPSHOTS, 'readwrite');
        const store = tx.objectStore(IDB_STORE_SNAPSHOTS);
        const allReq = store.getAll();
        let removed = 0;
        allReq.onsuccess = () => {
          const all = (allReq.result as LocalSnapshotRecord[]).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
          for (const extra of all.slice(Math.max(0, keepCount))) {
            store.delete(extra.id);
            removed++;
          }
        };
        tx.oncomplete = () => resolve(removed);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return pruned;
    } catch {
      return 0;
    }
  }

  async save(state: LedgerState, options: { allowEmptyOverwrite?: boolean; snapshotReason?: string } = {}): Promise<boolean> {
    if (this.writeLocked) {
      return false;
    }
    const isEmpty =
      state.accounts.length === 0 &&
      state.creditCards.length === 0 &&
      state.transactions.length === 0 &&
      state.holdings.length === 0;
    if (!this.recoveryCompleted && isEmpty && !options.allowEmptyOverwrite) {
      return false;
    }

    const serialized = JSON.stringify(state);
    this.lastPersistedBytes = serialized.length;

    const writePrimaryOnce = async (): Promise<void> => {
      const db = await openPrimaryDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE_LEDGER, 'readwrite');
          tx.objectStore(IDB_STORE_LEDGER).put(
            { savedAt: new Date().toISOString(), schemaVersion: state.schemaVersion, payload: serialized },
            IDB_PRIMARY_KEY
          );
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    };

    const runWrite = async (): Promise<boolean> => {
      try {
        try {
          await writePrimaryOnce();
        } catch (primaryErr) {
          // On QuotaExceededError (or low disk), reclaim space by pruning old rolling snapshots and retry once
          const errName = (primaryErr as { name?: string })?.name || '';
          const pruned = await this.pruneSnapshotsForQuota(1);
          if (pruned > 0 || errName === 'QuotaExceededError') {
            await writePrimaryOnce();
          } else {
            throw primaryErr;
          }
        }

        if (options.snapshotReason) {
          await this.createRollingSnapshot(state, options.snapshotReason, serialized);
        }

        // Mirror lightweight theme preference only to localStorage (never full 5MB ledger!)
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('tai2sou3_theme', state.generalSettings.theme || 'system');
          }
        } catch {
          // Ignore
        }

        try {
          this.channel?.postMessage({ type: 'ledger_saved', tabId: this.tabId, savedAt: new Date().toISOString() });
        } catch {
          // Ignore cross-tab channel errors
        }
        this.lastSaveFailed = false;
        return true;
      } catch {
        this.lastSaveFailed = true;
        return false;
      }
    };

    const next = this.writeQueue.then(runWrite, runWrite);
    this.writeQueue = next;
    return next;
  }

  async saveBoundVaultHandle(handle: unknown | null): Promise<boolean> {
    try {
      const db = await openPrimaryDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_HANDLES, 'readwrite');
        const store = tx.objectStore(IDB_STORE_HANDLES);
        if (handle == null) store.delete(IDB_VAULT_HANDLE_KEY);
        else store.put(handle, IDB_VAULT_HANDLE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch {
      return false;
    }
  }

  async loadBoundVaultHandle<T = unknown>(): Promise<T | null> {
    try {
      const db = await openPrimaryDb();
      const handle = await new Promise<T | null>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_HANDLES, 'readonly');
        const req = tx.objectStore(IDB_STORE_HANDLES).get(IDB_VAULT_HANDLE_KEY);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return handle;
    } catch {
      return null;
    }
  }

  async saveAttachment(id: string, dataUrl: string): Promise<boolean> {
    if (!id || !dataUrl) return false;
    try {
      const db = await openPrimaryDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_ATTACHMENTS, 'readwrite');
        tx.objectStore(IDB_STORE_ATTACHMENTS).put({ id, dataUrl, savedAt: new Date().toISOString() }, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch {
      return false;
    }
  }

  async loadAttachment(id: string): Promise<string | null> {
    if (!id) return null;
    try {
      const db = await openPrimaryDb();
      const rec = await new Promise<{ dataUrl?: string } | undefined>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_ATTACHMENTS, 'readonly');
        const req = tx.objectStore(IDB_STORE_ATTACHMENTS).get(id);
        req.onsuccess = () => resolve(req.result as { dataUrl?: string } | undefined);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rec?.dataUrl ?? null;
    } catch {
      return null;
    }
  }

  async deleteAttachment(id: string): Promise<boolean> {
    if (!id) return false;
    try {
      const db = await openPrimaryDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_ATTACHMENTS, 'readwrite');
        tx.objectStore(IDB_STORE_ATTACHMENTS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch {
      return false;
    }
  }

  async exportAllAttachments(): Promise<Record<string, string>> {
    try {
      const db = await openPrimaryDb();
      const rows = await new Promise<Array<{ id?: string; dataUrl?: string }>>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_ATTACHMENTS, 'readonly');
        const req = tx.objectStore(IDB_STORE_ATTACHMENTS).getAll();
        req.onsuccess = () => resolve((req.result as Array<{ id?: string; dataUrl?: string }>) || []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      const map: Record<string, string> = {};
      for (const r of rows) {
        if (r?.id && r?.dataUrl) map[r.id] = r.dataUrl;
      }
      return map;
    } catch {
      return {};
    }
  }

  async importAttachments(map: Record<string, string>, replace = false): Promise<number> {
    const entries = Object.entries(map || {}).filter(([k, v]) => Boolean(k && v));
    if (!replace && entries.length === 0) return 0;
    try {
      const db = await openPrimaryDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_ATTACHMENTS, 'readwrite');
        const store = tx.objectStore(IDB_STORE_ATTACHMENTS);
        if (replace) store.clear();
        const now = new Date().toISOString();
        for (const [id, dataUrl] of entries) {
          store.put({ id, dataUrl, savedAt: now }, id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return entries.length;
    } catch {
      return 0;
    }
  }

  async clearAllLocalData(): Promise<void> {
    try {
      const db = await openPrimaryDb();
      await new Promise<void>((resolve, reject) => {
        const stores = [IDB_STORE_LEDGER, IDB_STORE_SNAPSHOTS, IDB_STORE_HANDLES, IDB_STORE_ATTACHMENTS].filter(
          (name) => db.objectStoreNames.contains(name)
        );
        const tx = db.transaction(stores, 'readwrite');
        for (const name of stores) {
          tx.objectStore(name).clear();
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(LEGACY_V3_STORAGE_KEY);
        localStorage.removeItem('tai2sou3_pin_guard');
      }
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('tai2sou3_pin_guard');
      }
    } catch {
      // Ignore
    }
    this.recoveryCompleted = true;
    this.lastPersistedBytes = 0;
  }

  async createRollingSnapshot(state: LedgerState, reason: string, preSerialized?: string): Promise<void> {
    try {
      const payload = preSerialized || JSON.stringify(state);
      const db = await openPrimaryDb();
      const record: LocalSnapshotRecord = {
        id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        savedAt: new Date().toISOString(),
        reason,
        txCount: state.transactions.length,
        bytes: payload.length,
        payload,
      };
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_SNAPSHOTS, 'readwrite');
        const store = tx.objectStore(IDB_STORE_SNAPSHOTS);
        store.put(record);
        const allReq = store.getAll();
        allReq.onsuccess = () => {
          const all = (allReq.result as LocalSnapshotRecord[]).sort((a, b) =>
            b.savedAt.localeCompare(a.savedAt)
          );
          for (const extra of all.slice(MAX_ROLLING_SNAPSHOTS)) {
            store.delete(extra.id);
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Best-effort rolling snapshot
    }
  }

  async listSnapshots(): Promise<LocalSnapshotRecord[]> {
    try {
      const db = await openPrimaryDb();
      const all = await new Promise<LocalSnapshotRecord[]>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_SNAPSHOTS, 'readonly');
        const req = tx.objectStore(IDB_STORE_SNAPSHOTS).getAll();
        req.onsuccess = () => resolve((req.result as LocalSnapshotRecord[]) || []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return all.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    } catch {
      return [];
    }
  }

  /**
   * Garbage-collect orphaned WebP receipt attachments from IndexedDB that are no longer referenced
   * by any active transaction or 30-day recycle bin transaction.
   */
  async pruneOrphanAttachments(referencedIds: Set<string>): Promise<number> {
    try {
      const db = await openPrimaryDb();
      const removed = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_ATTACHMENTS, 'readwrite');
        const store = tx.objectStore(IDB_STORE_ATTACHMENTS);
        const req = store.openCursor();
        let count = 0;
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const key = String(cursor.key);
          if (!referencedIds.has(key)) {
            cursor.delete();
            count++;
          }
          cursor.continue();
        };
        tx.oncomplete = () => resolve(count);
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return removed;
    } catch {
      return 0;
    }
  }

  async getHealth(state: LedgerState): Promise<StorageHealthReport> {
    const snapshots = await this.listSnapshots();
    const persisted = await this.requestPersistentStorage();
    let daysSinceBackup: number | null = null;
    if (state.lastBackupAt) {
      const diffMs = Date.now() - new Date(state.lastBackupAt).getTime();
      if (Number.isFinite(diffMs) && diffMs >= 0) {
        daysSinceBackup = Math.floor(diffMs / 86_400_000);
      }
    }
    const remindDays = Math.max(1, Number(state.cloudSync?.autoRemindDays || 14));
    const hasMeaningfulData = state.transactions.length >= 3 || state.accounts.length > 0;
    const backupReminderDue = hasMeaningfulData && (daysSinceBackup === null || daysSinceBackup >= remindDays);

    return {
      primaryEngine: typeof indexedDB !== 'undefined' ? 'indexedDB' : 'memory',
      persisted,
      bytes: this.lastPersistedBytes || JSON.stringify(state).length,
      snapshotCount: snapshots.length,
      daysSinceBackup,
      backupReminderDue,
      lastSaveFailed: this.lastSaveFailed,
      writeLocked: this.writeLocked,
    };
  }
}

export function collectReferencedAttachmentIds(state: LedgerState): Set<string> {
  const ids = new Set<string>();
  for (const tx of state.transactions || []) {
    if (tx.receiptAttachmentId) ids.add(tx.receiptAttachmentId);
  }
  for (const tx of state.deletedTransactions || []) {
    if (tx.receiptAttachmentId) ids.add(tx.receiptAttachmentId);
  }
  return ids;
}

/**
 * Compress a user-selected receipt image offline using an offscreen Canvas to WebP (with JPEG fallback),
 * capping the longest edge at 1080px and targeting under ~120KB so IndexedDB stays fast and compact.
 */
export async function compressReceiptImageToWebP(file: File, maxDimension = 1080, targetMaxBytes = 120 * 1024): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('無法讀取圖片檔案'));
    reader.readAsDataURL(file);
  });

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return dataUrl;
  }

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        let w = img.naturalWidth || img.width || 1;
        let h = img.naturalHeight || img.height || 1;
        if (w > maxDimension || h > maxDimension) {
          const scale = maxDimension / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);

        let out = canvas.toDataURL('image/webp', 0.72);
        if (!out.startsWith('data:image/webp')) {
          out = canvas.toDataURL('image/jpeg', 0.72);
        }
        // Step down quality once if still over target size
        if (out.length * 0.75 > targetMaxBytes) {
          const fallback = out.startsWith('data:image/webp')
            ? canvas.toDataURL('image/webp', 0.48)
            : canvas.toDataURL('image/jpeg', 0.48);
          if (fallback.length < out.length) out = fallback;
        }
        resolve(out);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
