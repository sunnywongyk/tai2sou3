import type { LedgerState, Transaction } from '../types/ledger.ts';
import { createUniqueId, financeMoney, getLocalDateStr } from './money.ts';
import { commitTransaction } from './ledger.ts';

export interface MerchantMemoryEntry {
  key: string;
  title: string;
  flowType: 'expense' | 'income';
  category: string;
  subcategory: string;
  accountRef: string;
  lastAmount: number;
  count: number;
  lastDate: string;
}

function normalizeMerchantKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Builds a fast in-memory lookup of frequently used merchants -> last-used category, subcategory & payment source.
 */
export function buildMerchantMemory(
  state: LedgerState,
  flowType?: 'expense' | 'income'
): MerchantMemoryEntry[] {
  const map = new Map<string, MerchantMemoryEntry>();
  for (const tx of state.transactions) {
    if (tx.type !== 'expense' && tx.type !== 'income') continue;
    if (tx.excludeFromStats || tx._nonFinancial) continue;
    if (flowType && tx.type !== flowType) continue;
    const rawTitle = String(tx.merchant || tx.title || '').trim();
    if (!rawTitle || rawTitle.length < 2) continue;
    const key = normalizeMerchantKey(rawTitle);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        title: rawTitle,
        flowType: tx.type,
        category: tx.category || '其他',
        subcategory: tx.subcategory || '',
        accountRef: tx.accountRef || '',
        lastAmount: Number(tx.originalAmount ?? tx.amountHKD ?? 0),
        count: 1,
        lastDate: tx.date || '',
      });
    } else {
      existing.count += 1;
      if ((tx.date || '') > existing.lastDate) {
        existing.lastDate = tx.date || '';
        existing.category = tx.category || existing.category;
        existing.subcategory = tx.subcategory || '';
        if (tx.accountRef) existing.accountRef = tx.accountRef;
        existing.lastAmount = Number(tx.originalAmount ?? tx.amountHKD ?? existing.lastAmount);
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate));
}

export function findMerchantMemory(
  entries: MerchantMemoryEntry[],
  query: string
): MerchantMemoryEntry | undefined {
  const k = normalizeMerchantKey(query);
  if (!k) return undefined;
  return entries.find((e) => e.key === k);
}

export function suggestMerchants(
  entries: MerchantMemoryEntry[],
  query: string,
  limit = 5
): MerchantMemoryEntry[] {
  const k = normalizeMerchantKey(query);
  if (!k) return entries.slice(0, limit);
  return entries
    .filter((e) => e.key.includes(k))
    .slice(0, limit);
}

/**
 * Returns the personal spending portion of an expense transaction (deducting friends' AA split share).
 */
export function getPersonalExpenseHKD(tx: Transaction): number {
  const amt = Math.max(0, Number(tx.amountHKD || 0));
  const peer = Math.max(0, Number(tx.splitPeerShareHKD || 0));
  if (peer > 0 && tx.type === 'expense') {
    return Math.max(0, financeMoney(amt - peer));
  }
  return financeMoney(amt);
}

/**
 * Settles an AA split-bill peer share by recording a PayMe/FPS repayment into the selected bank/wallet
 * with `excludeFromStats: true` (so personal income stats aren't artificially inflated).
 */
export function settleSplitBillPeerShare(
  state: LedgerState,
  txId: string,
  destAccountId: string,
  dateISO = getLocalDateStr()
): { ok: boolean; error?: string; settledAmountHKD?: number } {
  const tx = state.transactions.find((t) => t.id === txId);
  if (!tx) return { ok: false, error: '找不到該筆分帳交易' };
  const peerShare = financeMoney(Number(tx.splitPeerShareHKD || 0));
  if (!(peerShare > 0)) return { ok: false, error: '此交易並非 AA 分帳項目' };
  if (tx.splitSettled) return { ok: false, error: '此筆 AA 夾錢已經標記為收齊' };

  const destAcc = state.accounts.find((a) => a.id === destAccountId && a.type !== 'loan');
  if (!destAcc) return { ok: false, error: '請選擇收款銀行或電子錢包（如 PayMe / FPS 戶口）' };

  const repayTx: Transaction = {
    id: createUniqueId('txaa'),
    date: dateISO,
    type: 'income',
    title: `AA 收款（PayMe/FPS）：${tx.title}`,
    category: '其他',
    amountHKD: peerShare,
    grossAmountHKD: peerShare,
    originalCurrency: 'HKD',
    originalAmount: peerShare,
    txFxRate: 1,
    accountRef: `acc:${destAcc.id}`,
    accountName: destAcc.name,
    isCard: false,
    excludeFromStats: true,
    tags: ['AA分帳'],
    note: `對應 AA 分帳原消費：${tx.title}（總額 $${tx.amountHKD.toFixed(2)}，已核銷朋友份額）`,
  };
  const res = commitTransaction(state, repayTx);
  if (!res.ok) return res;

  tx.splitSettled = true;
  tx.reimbursed = true;
  tx.updatedAt = new Date().toISOString();
  return { ok: true, settledAmountHKD: peerShare };
}
