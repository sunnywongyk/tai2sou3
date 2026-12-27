import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  commitTransaction,
  createEmptyState,
  pruneExpiredDeletedTransactions,
  rebuildFinanceState,
  registerBaseAccount,
  renameMainCategory,
  settleMaturedDeposit,
  softDeleteTransaction,
} from '../src/core/ledger.ts';
import { buildEncryptedCloudVault, inspectAndImportVault, mergeVaultStates } from '../src/core/cloudSync.ts';
import { LedgerStorage } from '../src/core/storage.ts';
import { lookupStockName, rememberStockName } from '../src/core/stocks.ts';
import { localizeTextForEnglish, tr } from '../src/core/i18n.ts';
import { filterDashboardTransactions } from '../src/ui/views/dashboardView.ts';
import { buildHongKongDemoState } from '../src/core/demo.ts';

describe('Pack A: Vault Attachments, Trash Pruning, Stock Dict, Category Rename & Deposit Settlement', () => {
  it('bundles and restores IndexedDB WebP receipt attachments inside AES-GCM encrypted .t2s.enc Vault', async () => {
    const storage = new LedgerStorage();
    await storage.clearAllLocalData();
    const state = createEmptyState();
    const acc = { id: 'a1', name: 'HSBC', type: 'bank' as const, balance: 10000, currency: 'HKD', icon: 'bank' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    const fakeWebp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    await storage.saveAttachment('rcpt_vault_1', fakeWebp);
    commitTransaction(state, {
      id: 'tx_r1',
      date: '2026-08-10',
      type: 'expense',
      title: '電子產品保養單',
      category: '購物',
      amountHKD: 1200,
      accountRef: 'acc:a1',
      accountName: 'HSBC',
      receiptAttachmentId: 'rcpt_vault_1',
      note: '三年原廠保養',
    });

    const exportedMap = await storage.exportAllAttachments();
    expect(Object.keys(exportedMap)).toContain('rcpt_vault_1');

    const vault = await buildEncryptedCloudVault(state, 'StrongPass123!', exportedMap);
    await storage.clearAllLocalData();
    expect(await storage.loadAttachment('rcpt_vault_1')).toBeNull();

    const preview = await inspectAndImportVault(vault.jsonString, 'StrongPass123!', createEmptyState());
    expect(preview.isEncrypted).toBe(true);
    expect(preview.attachmentCount).toBe(1);
    expect(preview.attachments['rcpt_vault_1']).toBe(fakeWebp);

    const restoredCount = await storage.importAttachments(preview.attachments, true);
    expect(restoredCount).toBe(1);
    expect(await storage.loadAttachment('rcpt_vault_1')).toBe(fakeWebp);
    storage.closeChannel();
  });

  it('prunes recycle bin transactions older than 30 days while keeping recent deletes & tombstones', () => {
    const state = createEmptyState();
    const acc = { id: 'a1', name: 'Bank', type: 'bank' as const, balance: 5000, currency: 'HKD', icon: 'bank' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    commitTransaction(state, {
      id: 'tx_old_del',
      date: '2026-06-01',
      type: 'expense',
      title: 'Old Deleted',
      category: '飲食',
      amountHKD: 50,
      accountRef: 'acc:a1',
      accountName: 'Bank',
    });
    commitTransaction(state, {
      id: 'tx_recent_del',
      date: '2026-08-01',
      type: 'expense',
      title: 'Recent Deleted',
      category: '飲食',
      amountHKD: 80,
      accountRef: 'acc:a1',
      accountName: 'Bank',
    });
    softDeleteTransaction(state, 'tx_old_del');
    softDeleteTransaction(state, 'tx_recent_del');

    const nowMs = Date.UTC(2026, 7, 20); // 2026-08-20
    const oldItem = state.deletedTransactions.find((d) => d.id === 'tx_old_del')!;
    const recentItem = state.deletedTransactions.find((d) => d.id === 'tx_recent_del')!;
    oldItem.deletedAt = new Date(nowMs - 45 * 86_400_000).toISOString();
    recentItem.deletedAt = new Date(nowMs - 5 * 86_400_000).toISOString();

    const pruned = pruneExpiredDeletedTransactions(state, 30, nowMs);
    expect(pruned).toBe(1);
    expect(state.deletedTransactions.map((d) => d.id)).toEqual(['tx_recent_del']);
    expect(state.tombstoneTxIds?.['tx_old_del']).toBeDefined();
  });

  it('auto-identifies built-in HK/US/EU stock tickers and remembers user custom stock names', () => {
    const state = createEmptyState();
    expect(lookupStockName(state, '700')).toBe('騰訊控股');
    expect(lookupStockName(state, '2800.HK')).toBe('盈富基金');
    expect(lookupStockName(state, 'nvda')).toBe('NVIDIA 英偉達');
    expect(lookupStockName(state, 'NESN.SW')).toBe('Nestlé 雀巢');

    rememberStockName(state, '0700.HK', '企鵝騰訊');
    expect(lookupStockName(state, '700')).toBe('企鵝騰訊');
  });

  it('renames main categories across budgets, transactions, and split items cleanly', () => {
    const state = createEmptyState();
    const acc = { id: 'a1', name: 'Bank', type: 'bank' as const, balance: 10000, currency: 'HKD', icon: 'bank' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);
    state.budgets.categories['飲食'] = 4000;
    commitTransaction(state, {
      id: 'tx_c1',
      date: '2026-08-10',
      type: 'expense',
      title: 'Lunch',
      category: '飲食',
      amountHKD: 120,
      accountRef: 'acc:a1',
      accountName: 'Bank',
      splits: [
        { category: '飲食', amountHKD: 80 },
        { category: '交通', amountHKD: 40 },
      ],
    });

    const res = renameMainCategory(state, 'expense', '飲食', '餐飲美食');
    expect(res.ok).toBe(true);
    expect(res.updatedTxCount).toBe(1);
    expect(state.customCategories['餐飲美食']).toBeDefined();
    expect(state.customCategories['飲食']).toBeUndefined();
    expect(state.budgets.categories['餐飲美食']).toBe(4000);
    expect(state.transactions[0].category).toBe('餐飲美食');
    expect(state.transactions[0].splits?.[0].category).toBe('餐飲美食');
  });

  it('settles a matured Fixed Deposit by moving principal and recording interest income back to bank', () => {
    const state = createEmptyState();
    const bank = { id: 'a_bank', name: 'HSBC', type: 'bank' as const, balance: 10000, currency: 'HKD', icon: 'bank' };
    const dep = {
      id: 'a_dep',
      name: 'ZA 3個月定期',
      type: 'deposit' as const,
      balance: 100000,
      currency: 'HKD',
      icon: 'deposit',
      interestRateApr: 4.0,
      maturityDate: '2026-08-15',
    };
    state.accounts.push(bank, dep);
    registerBaseAccount(state, bank);
    registerBaseAccount(state, dep);

    const res = settleMaturedDeposit(state, {
      depositAccountId: 'a_dep',
      destinationAccountId: 'a_bank',
      interestOrig: 1000,
      dateISO: '2026-08-15',
    });
    expect(res.ok).toBe(true);
    expect(dep.balance).toBe(0);
    expect(dep.maturityDate).toBe('');
    expect(bank.balance).toBe(111000); // 10,000 + 100,000 principal + 1,000 interest
  });
});

describe('Pack B & C: Smart Filters, English Localization, Demo State & 600-Tx Checkpoint Equivalence', () => {
  it('filters pending claims, receipt attachments, and large expenses accurately', () => {
    const demo = buildHongKongDemoState();
    expect(demo.accounts.some((a) => a.type === 'deposit')).toBe(true);
    expect(demo.accounts.some((a) => a.type === 'mpf')).toBe(true);
    expect(demo.transactions.some((t) => Array.isArray(t.splits) && t.splits.length >= 2)).toBe(true);

    const claims = filterDashboardTransactions(demo, '', false, '', 'pendingClaims');
    expect(claims.length).toBeGreaterThanOrEqual(1);
    expect(claims.every((t) => (t.reimbursable && !t.reimbursed) || (Number(t.splitPeerShareHKD || 0) > 0 && !t.splitSettled))).toBe(true);

    const large = filterDashboardTransactions(demo, '', false, '', 'large500');
    expect(large.every((t) => t.type === 'expense' && t.amountHKD >= 500)).toBe(true);

    expect(tr('en', '總覽', 'Home')).toBe('Home');
    expect(localizeTextForEnglish('快速記帳')).toBe('Quick Record');
    expect(localizeTextForEnglish('拆單多分類')).toBe('Split Categories');
  });

  it('merges customStockNames and accountGroups across two devices', () => {
    const devA = createEmptyState();
    devA.customStockNames = { '0700.HK': '騰訊' };
    const devB = createEmptyState();
    devB.customStockNames = { NVDA: '輝達' };
    devB.accountGroups.push({ id: 'grp_offshore', name: '離岸戶口' });

    const { merged } = mergeVaultStates(devA, devB);
    expect(merged.customStockNames?.['0700.HK']).toBe('騰訊');
    expect(merged.customStockNames?.['NVDA']).toBe('輝達');
    expect(merged.accountGroups.some((g) => g.id === 'grp_offshore')).toBe(true);
  });

  it('matches full replay with monthly incremental checkpoints across 600 transactions in 24 months', () => {
    const state = createEmptyState();
    const acc = { id: 'a_perf', name: 'Main Bank', type: 'bank' as const, balance: 500000, currency: 'HKD', icon: 'bank' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    for (let m = 0; m < 24; m++) {
      const yr = 2025 + Math.floor(m / 12);
      const mo = String((m % 12) + 1).padStart(2, '0');
      for (let d = 1; d <= 25; d++) {
        commitTransaction(state, {
          id: `tx_p_${m}_${d}`,
          date: `${yr}-${mo}-${String(d).padStart(2, '0')}`,
          type: 'expense',
          title: `Daily #${m}-${d}`,
          category: '飲食',
          amountHKD: 50,
          accountRef: 'acc:a_perf',
          accountName: 'Main Bank',
        });
      }
    }

    expect(state.transactions.length).toBe(600);
    expect(state.financeEngine.checkpoints.length).toBeGreaterThanOrEqual(20);
    const balWithCheckpoints = acc.balance;
    expect(balWithCheckpoints).toBe(500000 - 600 * 50);

    // Clear checkpoints and do full replay from base — must match to the cent!
    state.financeEngine.checkpoints = [];
    rebuildFinanceState(state);
    expect(acc.balance).toBe(balWithCheckpoints);
  });
});
