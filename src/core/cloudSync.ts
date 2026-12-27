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
  attachmentCount: number;
  attachments: Record<string, string>;
  isOlderThanLocal: boolean;
  state: LedgerState;
}

/**
 * Create an E2E AES-GCM-256 encrypted vault file (.t2s.enc) designed to live directly in the user's
 * iCloud Drive, Google Drive, or local encrypted folder — zero backend servers, zero data leakage.
 */
export async function buildEncryptedCloudVault(
  state: LedgerState,
  passphrase: string,
  attachments?: Record<string, string>
): Promise<CloudVaultExportResult> {
  const cleanAttachments =
    attachments && Object.keys(attachments).length > 0 ? attachments : undefined;
  const payloadObj = {
    schemaVersion: state.schemaVersion,
    appVersion: state.appVersion,
    exportedAt: new Date().toISOString(),
    state,
    ...(cleanAttachments ? { attachments: cleanAttachments } : {}),
  };
  const plainJson = JSON.stringify(payloadObj);
  const envelope = await encryptVaultPayload(plainJson, passphrase);
  const dateTag = new Date().toISOString().slice(0, 10);
  return {
    filename: `lookup_vault_${dateTag}.t2s.enc`,
    envelope,
    jsonString: JSON.stringify(envelope, null, 2),
  };
}

/**
 * Parse either an E2E encrypted `.t2s.enc` vault OR a plaintext v3/v4/v5 JSON backup,
 * running full migration, attachment extraction, and conflict-timestamp inspection before committing.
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

  const rawAtt = innerParsed?.attachments;
  const attachments: Record<string, string> = {};
  if (rawAtt && typeof rawAtt === 'object' && !Array.isArray(rawAtt)) {
    for (const [k, v] of Object.entries(rawAtt as Record<string, unknown>)) {
      if (typeof v === 'string' && v.startsWith('data:image/')) {
        attachments[k] = v;
      }
    }
  }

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
    attachmentCount: Object.keys(attachments).length,
    attachments,
    isOlderThanLocal,
    state: migrated,
  };
}

export interface VaultMergeResult {
  merged: LedgerState;
  addedTx: number;
  updatedTx: number;
  addedAccounts: number;
  addedCards: number;
}

/**
 * Multi-device smart merge (iPhone PWA <-> Desktop): combines accounts, cards, transactions,
 * recurring rules, templates, categories, tags, stock names, and delete tombstones from both devices,
 * then deterministically rebuilds all balances, rebates, and stock positions via `rebuildFinanceState`.
 */
export function mergeVaultStates(localState: LedgerState, incomingState: LedgerState): VaultMergeResult {
  const merged = JSON.parse(JSON.stringify(localState)) as LedgerState;

  // Combine delete tombstones from both devices (including soft-deleted recycle bin items)
  const tombstones: Record<string, string> = {
    ...(merged.tombstoneTxIds || {}),
    ...(incomingState.tombstoneTxIds || {}),
  };
  for (const d of [...(merged.deletedTransactions || []), ...(incomingState.deletedTransactions || [])]) {
    const ts = d.deletedAt || new Date().toISOString();
    if (!tombstones[d.id] || ts > tombstones[d.id]) {
      tombstones[d.id] = ts;
    }
  }
  merged.tombstoneTxIds = tombstones;

  // Merge accounts & base snapshots
  let addedAccounts = 0;
  const localAccIds = new Set(merged.accounts.map((a) => a.id));
  const localBaseAccIds = new Set(merged.financeEngine.base.accounts.map((a) => a.id));
  for (const acc of incomingState.accounts) {
    if (!localAccIds.has(acc.id)) {
      merged.accounts.push(JSON.parse(JSON.stringify(acc)));
      localAccIds.add(acc.id);
      addedAccounts++;
    }
    if (!localBaseAccIds.has(acc.id)) {
      const incBase = incomingState.financeEngine.base.accounts.find((b) => b.id === acc.id);
      merged.financeEngine.base.accounts.push(
        incBase ? JSON.parse(JSON.stringify(incBase)) : { id: acc.id, balance: acc.balance, currency: acc.currency }
      );
      localBaseAccIds.add(acc.id);
    }
  }

  // Merge credit cards & base snapshots
  let addedCards = 0;
  const localCardIds = new Set(merged.creditCards.map((c) => c.id));
  const localBaseCardIds = new Set(merged.financeEngine.base.creditCards.map((c) => c.id));
  for (const card of incomingState.creditCards) {
    if (!localCardIds.has(card.id)) {
      merged.creditCards.push(JSON.parse(JSON.stringify(card)));
      localCardIds.add(card.id);
      addedCards++;
    }
    if (!localBaseCardIds.has(card.id)) {
      const incBase = incomingState.financeEngine.base.creditCards.find((b) => b.id === card.id);
      merged.financeEngine.base.creditCards.push(
        incBase
          ? JSON.parse(JSON.stringify(incBase))
          : {
              id: card.id,
              billedAmount: card.billedAmount,
              unbilledAmount: card.unbilledAmount,
              prepaidBalance: card.prepaidBalance,
              rebateBalance: card.rebateBalance,
              milesBalance: card.milesBalance,
            }
      );
      localBaseCardIds.add(card.id);
    }
  }

  // Merge transactions by id with latest updatedAt / createdAt wins, honoring tombstones
  let addedTx = 0;
  let updatedTx = 0;
  const txMap = new Map(merged.transactions.map((t) => [t.id, t]));
  for (const incTx of incomingState.transactions) {
    const tombAt = tombstones[incTx.id];
    const incStamp = incTx.updatedAt || incTx.createdAt || incTx.date || '';
    if (tombAt && tombAt >= incStamp) continue;

    const existing = txMap.get(incTx.id);
    if (!existing) {
      txMap.set(incTx.id, JSON.parse(JSON.stringify(incTx)));
      addedTx++;
    } else {
      const localStamp = existing.updatedAt || existing.createdAt || existing.date || '';
      if (incStamp > localStamp) {
        txMap.set(incTx.id, JSON.parse(JSON.stringify(incTx)));
        updatedTx++;
      }
    }
  }
  // Remove any locally active tx that was tombstoned more recently on incoming device
  for (const [id, tx] of txMap.entries()) {
    const tombAt = tombstones[id];
    const stamp = tx.updatedAt || tx.createdAt || tx.date || '';
    if (tombAt && tombAt >= stamp) {
      txMap.delete(id);
    }
  }
  merged.transactions = Array.from(txMap.values()).sort(
    (a, b) => (b.date || '').localeCompare(a.date || '') || Number(b._financeSeq || 0) - Number(a._financeSeq || 0)
  );

  // Union merge recurring, installments, quick templates, accountGroups, sinking funds, tags, categories & stock names
  const unionById = <T extends { id: string }>(a: T[], b: T[]): T[] => {
    const m = new Map(a.map((x) => [x.id, x]));
    for (const item of b) {
      if (!m.has(item.id)) m.set(item.id, JSON.parse(JSON.stringify(item)));
    }
    return Array.from(m.values());
  };
  merged.recurringTransactions = unionById(merged.recurringTransactions, incomingState.recurringTransactions);
  merged.installmentPlans = unionById(merged.installmentPlans, incomingState.installmentPlans);
  merged.quickTemplates = unionById(merged.quickTemplates, incomingState.quickTemplates);
  merged.accountGroups = unionById(merged.accountGroups || [], incomingState.accountGroups || []);
  merged.budgets.sinkingFunds = unionById(merged.budgets.sinkingFunds, incomingState.budgets.sinkingFunds);
  merged.tags = [...new Set([...(merged.tags || []), ...(incomingState.tags || [])])];
  merged.customStockNames = { ...(incomingState.customStockNames || {}), ...(merged.customStockNames || {}) };
  for (const [cat, subs] of Object.entries(incomingState.customCategories || {})) {
    merged.customCategories[cat] = [...new Set([...(merged.customCategories[cat] || []), ...(subs || [])])];
  }
  for (const [cat, subs] of Object.entries(incomingState.customIncomeCategories || {})) {
    merged.customIncomeCategories[cat] = [...new Set([...(merged.customIncomeCategories[cat] || []), ...(subs || [])])];
  }

  merged.financeEngine.nextSeq =
    Math.max(Number(merged.financeEngine.nextSeq || 1), Number(incomingState.financeEngine.nextSeq || 1)) + 1;
  merged.financeEngine.checkpoints = [];
  merged.onboardingCompleted = true;
  rebuildFinanceState(merged);

  return { merged, addedTx, updatedTx, addedAccounts, addedCards };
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
