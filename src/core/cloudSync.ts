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
 * Create an E2E AES-GCM-256 encrypted backup file (.lookupbackup) designed to live directly in the user's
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
    filename: `LookUp_${dateTag}.lookupbackup`,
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
    const SAFE_IMAGE_DATA_URL = /^data:image\/(webp|png|jpe?g|gif);base64,/i;
    for (const [k, v] of Object.entries(rawAtt as Record<string, unknown>)) {
      if (typeof v === 'string' && SAFE_IMAGE_DATA_URL.test(v)) {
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

  // Combine entity tombstones up front so deleted accounts, cards & schedules never resurrect
  const entityTombstones: Record<string, string> = { ...(merged.entityTombstones || {}) };
  for (const [key, ts] of Object.entries(incomingState.entityTombstones || {})) {
    if (!entityTombstones[key] || ts > entityTombstones[key]) {
      entityTombstones[key] = ts;
    }
  }
  merged.entityTombstones = entityTombstones;

  // Prune any locally present account or card tombstoned more recently on incoming device
  merged.accounts = merged.accounts.filter((a) => {
    const tomb = entityTombstones[`acc:${a.id}`];
    return !(tomb && tomb >= (a.updatedAt || ''));
  });
  merged.financeEngine.base.accounts = merged.financeEngine.base.accounts.filter((b) =>
    merged.accounts.some((a) => a.id === b.id)
  );
  merged.creditCards = merged.creditCards.filter((c) => {
    const tomb = entityTombstones[`card:${c.id}`];
    return !(tomb && tomb >= (c.updatedAt || ''));
  });
  merged.financeEngine.base.creditCards = merged.financeEngine.base.creditCards.filter((b) =>
    merged.creditCards.some((c) => c.id === b.id)
  );

  // Merge accounts & base snapshots (add new accounts + LWW metadata sync for existing accounts)
  let addedAccounts = 0;
  const localAccMap = new Map(merged.accounts.map((a) => [a.id, a]));
  const localBaseAccIds = new Set(merged.financeEngine.base.accounts.map((a) => a.id));
  for (const acc of incomingState.accounts) {
    const accTomb = entityTombstones[`acc:${acc.id}`];
    if (accTomb && accTomb >= (acc.updatedAt || '')) continue;
    const existing = localAccMap.get(acc.id);
    if (!existing) {
      const cloned = JSON.parse(JSON.stringify(acc));
      merged.accounts.push(cloned);
      localAccMap.set(acc.id, cloned);
      addedAccounts++;
    } else {
      const incStamp = acc.updatedAt || '';
      const locStamp = existing.updatedAt || '';
      if (incStamp && (!locStamp || incStamp > locStamp)) {
        existing.name = acc.name;
        existing.note = acc.note;
        existing.groupId = acc.groupId;
        existing.brokerId = acc.brokerId;
        existing.interestRateApr = acc.interestRateApr;
        existing.maturityDate = acc.maturityDate;
        existing.mpfTrustee = acc.mpfTrustee;
        existing.updatedAt = acc.updatedAt;
        // Sync updated opening balances / multi-currency pockets via LWW
        const incBase = incomingState.financeEngine.base.accounts.find((b) => b.id === acc.id);
        const locBase = merged.financeEngine.base.accounts.find((b) => b.id === acc.id);
        if (incBase && locBase) {
          locBase.balance = incBase.balance;
          if (incBase.currencyBalances) locBase.currencyBalances = JSON.parse(JSON.stringify(incBase.currencyBalances));
          else delete locBase.currencyBalances;
        }
      } else {
        if (!existing.note && acc.note) existing.note = acc.note;
        if (!existing.groupId && acc.groupId) existing.groupId = acc.groupId;
      }
    }
    if (!localBaseAccIds.has(acc.id)) {
      const incBase = incomingState.financeEngine.base.accounts.find((b) => b.id === acc.id);
      merged.financeEngine.base.accounts.push(
        incBase
          ? JSON.parse(JSON.stringify(incBase))
          : {
              id: acc.id,
              balance: acc.balance,
              currency: acc.currency,
              ...(acc.currencyBalances ? { currencyBalances: JSON.parse(JSON.stringify(acc.currencyBalances)) } : {}),
            }
      );
      localBaseAccIds.add(acc.id);
    }
  }

  // Merge credit cards & base snapshots (add new cards + LWW metadata & rules sync for existing cards)
  let addedCards = 0;
  const localCardMap = new Map(merged.creditCards.map((c) => [c.id, c]));
  const localBaseCardIds = new Set(merged.financeEngine.base.creditCards.map((c) => c.id));
  for (const card of incomingState.creditCards) {
    const cardTomb = entityTombstones[`card:${card.id}`];
    if (cardTomb && cardTomb >= (card.updatedAt || '')) continue;
    const existing = localCardMap.get(card.id);
    if (!existing) {
      const cloned = JSON.parse(JSON.stringify(card));
      merged.creditCards.push(cloned);
      localCardMap.set(card.id, cloned);
      addedCards++;
    } else {
      const incStamp = card.updatedAt || '';
      const locStamp = existing.updatedAt || '';
      if (incStamp && (!locStamp || incStamp > locStamp)) {
        existing.name = card.name;
        existing.last4 = card.last4;
        existing.limit = card.limit;
        existing.statementDay = card.statementDay;
        existing.dueDay = card.dueDay;
        existing.theme = card.theme;
        existing.fxFeeRate = card.fxFeeRate;
        existing.rewardUnit = card.rewardUnit;
        existing.baseRate = card.baseRate;
        existing.hkdPerMile = card.hkdPerMile;
        existing.rules = JSON.parse(JSON.stringify(card.rules || []));
        existing.lockedStatementDate = card.lockedStatementDate;
        existing.updatedAt = card.updatedAt;
      }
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

  // LWW merge by id + tombstone awareness for recurring, installments, quick templates & sinking funds
  const lwwMergeById = <T extends { id: string; updatedAt?: string }>(
    prefix: string,
    localArr: T[],
    incomingArr: T[]
  ): T[] => {
    const map = new Map<string, T>();
    for (const item of localArr || []) {
      const tomb = entityTombstones[`${prefix}:${item.id}`];
      const stamp = item.updatedAt || '';
      if (tomb && tomb >= stamp) continue;
      map.set(item.id, JSON.parse(JSON.stringify(item)));
    }
    for (const inc of incomingArr || []) {
      const tomb = entityTombstones[`${prefix}:${inc.id}`];
      const incStamp = inc.updatedAt || '';
      if (tomb && tomb >= incStamp) continue;
      const existing = map.get(inc.id);
      if (!existing) {
        map.set(inc.id, JSON.parse(JSON.stringify(inc)));
      } else {
        const locStamp = existing.updatedAt || '';
        if (incStamp && (!locStamp || incStamp > locStamp)) {
          map.set(inc.id, JSON.parse(JSON.stringify(inc)));
        }
      }
    }
    return Array.from(map.values());
  };

  // LWW merge for monthly & category budgets
  const incBudgetTs = incomingState.budgets?.updatedAt || '';
  const locBudgetTs = merged.budgets?.updatedAt || '';
  if (incBudgetTs && (!locBudgetTs || incBudgetTs > locBudgetTs)) {
    merged.budgets.monthlyTotal = incomingState.budgets.monthlyTotal;
    merged.budgets.categories = JSON.parse(JSON.stringify(incomingState.budgets.categories || {}));
    merged.budgets.rolloverCategories = JSON.parse(JSON.stringify(incomingState.budgets.rolloverCategories || {}));
    merged.budgets.updatedAt = incBudgetTs;
  }

  merged.recurringTransactions = lwwMergeById('rec', merged.recurringTransactions, incomingState.recurringTransactions);
  merged.installmentPlans = lwwMergeById('inst', merged.installmentPlans, incomingState.installmentPlans);
  merged.quickTemplates = lwwMergeById('tpl', merged.quickTemplates, incomingState.quickTemplates);
  merged.budgets.sinkingFunds = lwwMergeById('sf', merged.budgets.sinkingFunds, incomingState.budgets.sinkingFunds);

  // Union merge accountGroups, tags, categories & stock names
  const unionById = <T extends { id: string }>(a: T[], b: T[]): T[] => {
    const m = new Map(a.map((x) => [x.id, x]));
    for (const item of b) {
      if (!m.has(item.id)) m.set(item.id, JSON.parse(JSON.stringify(item)));
    }
    return Array.from(m.values());
  };
  merged.accountGroups = unionById(merged.accountGroups || [], incomingState.accountGroups || []);
  merged.brokers = unionById(merged.brokers || [], incomingState.brokers || []);
  merged.tags = [...new Set([...(merged.tags || []), ...(incomingState.tags || [])])];
  merged.customStockNames = { ...(incomingState.customStockNames || {}), ...(merged.customStockNames || {}) };
  for (const [cat, subs] of Object.entries(incomingState.customCategories || {})) {
    merged.customCategories[cat] = [...new Set([...(merged.customCategories[cat] || []), ...(subs || [])])];
  }
  for (const [cat, subs] of Object.entries(incomingState.customIncomeCategories || {})) {
    merged.customIncomeCategories[cat] = [...new Set([...(merged.customIncomeCategories[cat] || []), ...(subs || [])])];
  }

  // Merge manual FX overrides (preserve overrides from both devices; prefer incoming when its FX metadata is newer)
  const incFxNewer = Boolean(incomingState.fxUpdatedAt && (!merged.fxUpdatedAt || incomingState.fxUpdatedAt > merged.fxUpdatedAt));
  merged.fxManualOverrides = incFxNewer
    ? { ...(merged.fxManualOverrides || {}), ...(incomingState.fxManualOverrides || {}) }
    : { ...(incomingState.fxManualOverrides || {}), ...(merged.fxManualOverrides || {}) };

  // Merge net worth history snapshots by date so neither device loses historical curve points
  const nwMap = new Map<string, LedgerState['netWorthHistory'][number]>();
  for (const pt of incomingState.netWorthHistory || []) {
    if (pt?.date) nwMap.set(pt.date, JSON.parse(JSON.stringify(pt)));
  }
  for (const pt of merged.netWorthHistory || []) {
    if (pt?.date) nwMap.set(pt.date, JSON.parse(JSON.stringify(pt)));
  }
  merged.netWorthHistory = Array.from(nwMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-365);

  // Merge base holdings from incoming device for broker accounts added on incoming device
  for (const incBh of incomingState.financeEngine.base.holdings || []) {
    const existsBase = merged.financeEngine.base.holdings.some(
      (bh) => bh.ticker === incBh.ticker && bh.accountId === incBh.accountId
    );
    if (!existsBase) {
      merged.financeEngine.base.holdings.push(JSON.parse(JSON.stringify(incBh)));
    }
  }

  merged.financeEngine.nextSeq =
    Math.max(Number(merged.financeEngine.nextSeq || 1), Number(incomingState.financeEngine.nextSeq || 1)) + 1;
  merged.financeEngine.checkpoints = [];
  merged.onboardingCompleted = true;
  rebuildFinanceState(merged);

  // Reconcile latest market prices & prevClose across holdings (LWW by updatedAt / quoteUpdatedAt / stockQuotesUpdatedAt)
  const incQuoteFallback = incomingState.stockQuotesUpdatedAt || '';
  const locQuoteFallback = merged.stockQuotesUpdatedAt || '';
  for (const incH of incomingState.holdings || []) {
    if (!(Number(incH.currentPrice || 0) > 0)) continue;
    const match = merged.holdings.find((h) => h.ticker === incH.ticker && h.accountId === incH.accountId);
    if (!match) continue;
    const incTs = incH.updatedAt || incH.quoteUpdatedAt || incQuoteFallback;
    const locTs = match.updatedAt || match.quoteUpdatedAt || locQuoteFallback;
    if (incTs && (!locTs || incTs > locTs)) {
      match.currentPrice = incH.currentPrice;
      if (incH.prevClose && incH.prevClose > 0) match.prevClose = incH.prevClose;
      if (incH.quoteUpdatedAt) match.quoteUpdatedAt = incH.quoteUpdatedAt;
      match.updatedAt = incTs;
      if (incH.name && incH.name.toUpperCase() !== match.ticker.toUpperCase()) match.name = incH.name;
    }
  }
  if (incQuoteFallback && (!locQuoteFallback || incQuoteFallback > locQuoteFallback)) {
    merged.stockQuotesUpdatedAt = incQuoteFallback;
  }
  if (incFxNewer && incomingState.fxUpdatedAt) {
    merged.fxUpdatedAt = incomingState.fxUpdatedAt;
    merged.fxRates = { ...merged.fxRates, ...incomingState.fxRates };
  }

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
