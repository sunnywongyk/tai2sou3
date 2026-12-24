import type { LedgerState } from '../types/ledger.ts';
import { decryptVaultPayload, encryptVaultPayload, sha256Hex, type EncryptedVaultEnvelope } from './crypto.ts';
import { hydrateAndMigrateState, rebuildFinanceState } from './ledger.ts';

export interface CloudVaultExportResult {
  filename: string;
  envelope: EncryptedVaultEnvelope;
  jsonString: string;
}

export interface VaultImportPreview {
  isEncrypted: boolean;
  exportedAt: string;
  appVersion: string;
  accountCount: number;
  cardCount: number;
  txCount: number;
  holdingCount: number;
  isOlderThanLocal: boolean;
  state: LedgerState;
}

/**
 * Create an E2E AES-GCM-256 encrypted vault file (.t2s.enc) designed to live directly in the user's
 * iCloud Drive, Google Drive, or local encrypted folder — zero backend servers, zero data leakage.
 */
export async function buildEncryptedCloudVault(
  state: LedgerState,
  passphrase: string
): Promise<CloudVaultExportResult> {
  const payloadObj = {
    schemaVersion: state.schemaVersion,
    appVersion: state.appVersion,
    exportedAt: new Date().toISOString(),
    state,
  };
  const plainJson = JSON.stringify(payloadObj);
  const envelope = await encryptVaultPayload(plainJson, passphrase);
  const dateTag = new Date().toISOString().slice(0, 10);
  return {
    filename: `tai2sou3_vault_${dateTag}.t2s.enc`,
    envelope,
    jsonString: JSON.stringify(envelope, null, 2),
  };
}

/**
 * Parse either an E2E encrypted `.t2s.enc` vault OR a plaintext v3/v4 JSON backup,
 * running full migration and conflict-timestamp inspection before committing.
 */
export async function inspectAndImportVault(
  rawFileText: string,
  passphrase: string | null,
  currentState: LedgerState
): Promise<VaultImportPreview> {
  let parsedOuter: unknown;
  try {
    parsedOuter = JSON.parse(rawFileText);
  } catch {
    throw new Error('備份檔案不是有效的 JSON 或加密 Vault 格式');
  }

  const obj = parsedOuter as Record<string, unknown>;
  let plainJson = rawFileText;
  let isEncrypted = false;
  let exportedAt = String(obj?.exportedAt || '');

  if (obj?.format === 'tai2sou3-e2e-vault-v1') {
    isEncrypted = true;
    if (!passphrase) throw new Error('NEEDS_PASSPHRASE');
    plainJson = await decryptVaultPayload(obj as unknown as EncryptedVaultEnvelope, passphrase);
    const inner = JSON.parse(plainJson) as Record<string, unknown>;
    exportedAt = String(inner?.exportedAt || obj.createdAt || '');
  }

  const innerParsed = JSON.parse(plainJson) as Record<string, unknown>;
  const migrated = hydrateAndMigrateState(plainJson);
  rebuildFinanceState(migrated);

  const localLastSync = currentState.cloudSync?.lastSyncAt || currentState.lastBackupAt || '';
  const isOlderThanLocal = Boolean(localLastSync && exportedAt && exportedAt < localLastSync);

  return {
    isEncrypted,
    exportedAt: exportedAt || new Date().toISOString(),
    appVersion: String(innerParsed?.appVersion || migrated.appVersion),
    accountCount: migrated.accounts.length,
    cardCount: migrated.creditCards.length,
    txCount: migrated.transactions.length,
    holdingCount: migrated.holdings.length,
    isOlderThanLocal,
    state: migrated,
  };
}

export async function computeStateFingerprint(state: LedgerState): Promise<string> {
  const core = JSON.stringify({
    a: state.accounts.length,
    c: state.creditCards.length,
    t: state.transactions.length,
    h: state.holdings.length,
    seq: state.financeEngine.nextSeq,
  });
  return (await sha256Hex(core)).slice(0, 16);
}
