import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  decryptVaultPayload,
  encryptVaultPayload,
  hashPin,
  sha256Hex,
  verifyPin,
} from '../src/core/crypto.ts';
import {
  commitTransaction,
  createEmptyState,
  registerBaseAccount,
  registerBaseCard,
} from '../src/core/ledger.ts';
import {
  computeReconcileSummary,
  createCalibrationTransaction,
  importStatementCsv,
} from '../src/core/reconcile.ts';
import { computeBudgetSummary, computePeriodCashflowSummary } from '../src/core/analytics.ts';
import { computeCashflowForecast } from '../src/core/forecast.ts';
import { LedgerStorage, MAX_ROLLING_SNAPSHOTS } from '../src/core/storage.ts';
import { buildEncryptedCloudVault, inspectAndImportVault } from '../src/core/cloudSync.ts';

describe('Phase A — Security, Reconcile, Rollover, Forecast & Storage', () => {
  it('encrypts & decrypts E2E AES-GCM-256 vault and rejects wrong passphrase or tampering', async () => {
    const sample = JSON.stringify({ note: '睇數香港理財測試', amount: 12345.67, list: Array(500).fill('HSBC') });
    const env = await encryptVaultPayload(sample, 'HkPass#2026');
    expect(env.alg).toBe('AES-GCM-256');
    expect(env.kdf).toBe('PBKDF2-SHA256');

    const plain = await decryptVaultPayload(env, 'HkPass#2026');
    expect(plain).toBe(sample);

    await expect(decryptVaultPayload(env, 'WrongPass')).rejects.toThrow(/密碼錯誤/);

    const tampered = { ...env, sha256: '0'.repeat(64) };
    await expect(decryptVaultPayload(tampered, 'HkPass#2026')).rejects.toThrow(/完整性校驗失敗/);
  });

  it('hashes PIN with PBKDF2-SHA256 and maintains backward compatibility with legacy sha256-v4 PINs', async () => {
    const { hash, salt, kdf } = await hashPin('246810');
    expect(kdf).toBe('pbkdf2-v5');
    expect(await verifyPin('246810', hash, salt, kdf)).toBe(true);
    expect(await verifyPin('111111', hash, salt, kdf)).toBe(false);

    // Legacy v4 single-round SHA-256 hash should still verify seamlessly
    const legacySalt = 'abcdef1234567890';
    const legacyHash = await sha256Hex(`tai2sou3:pin:v4:${legacySalt}:135790`);
    expect(await verifyPin('135790', legacyHash, legacySalt, undefined)).toBe(true);
    expect(await verifyPin('000000', legacyHash, legacySalt, undefined)).toBe(false);
  });

  it('calibrates foreign currency (USD) account in native USD without polluting monthly budget/spending stats', () => {
    const state = createEmptyState();
    state.fxRates.USD = 7.82;
    const usdAcc = {
      id: 'acc_futu',
      name: '富途 USD',
      type: 'broker' as const,
      balance: 1000,
      currency: 'USD',
    };
    state.accounts.push(usdAcc);
    registerBaseAccount(state, usdAcc);
    state.budgets.monthlyTotal = 5000;

    // Statement shows $1,100 USD (+100 USD)
    const summaryBefore = computeReconcileSummary(state, 'acc:acc_futu', 1100);
    expect(summaryBefore.currency).toBe('USD');
    expect(summaryBefore.statementDiffHKD).toBe(100);

    const res = createCalibrationTransaction(state, 'acc:acc_futu', 1100, '2026-03-15');
    expect(res.ok).toBe(true);
    expect(res.currency).toBe('USD');
    // Balance must be exactly 1100 USD (NOT 1000 + 100/7.82 = 1012.79!)
    expect(state.accounts[0].balance).toBe(1100);

    // Calibration must NOT pollute income/expense/budget stats
    const period = computePeriodCashflowSummary(state, 'month', new Date(2026, 2, 20));
    expect(period.income).toBe(0);
    expect(period.expense).toBe(0);
    const budget = computeBudgetSummary(state, new Date(2026, 2, 20));
    expect(budget.totalSpent).toBe(0);
  });

  it('uses 1-to-1 CSV deduplication so two legitimate identical same-day coffees are not falsely dropped', () => {
    const state = createEmptyState();
    const acc = { id: 'acc_hkd', name: 'HSBC', type: 'bank' as const, balance: 5000, currency: 'HKD' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    // Pre-existing 1 coffee in ledger
    commitTransaction(state, {
      id: 'tx_c1',
      date: '2026-03-10',
      type: 'expense',
      title: 'Pacific Coffee',
      category: '飲食',
      amountHKD: 38,
      originalCurrency: 'HKD',
      originalAmount: 38,
      txFxRate: 1,
      accountRef: 'acc:acc_hkd',
      accountName: 'HSBC',
    });

    // Bank statement CSV contains BOTH coffees on the same day
    const csv = [
      'Date,Description,Amount',
      '2026-03-10,Pacific Coffee Morning,-38',
      '2026-03-10,Pacific Coffee Afternoon,-38',
    ].join('\n');

    const res = importStatementCsv(state, csv, { accountRef: 'acc:acc_hkd', accountName: 'HSBC', adjustBalance: true });
    expect(res.duplicates).toBe(1);
    expect(res.imported).toBe(1);
    expect(state.accounts[0].balance).toBe(5000 - 38 - 38);
  });

  it('calculates previous-month budget rollover safely on March 31 without JS Date overflow', () => {
    const state = createEmptyState();
    const acc = { id: 'acc_hkd', name: 'HSBC', type: 'bank' as const, balance: 10000, currency: 'HKD' };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    state.budgets.categories = { 飲食: 3000 };
    state.budgets.rolloverCategories = { 飲食: true };

    // Spent $1,000 in February -> $2,000 rollover into March
    commitTransaction(state, {
      id: 'tx_feb',
      date: '2026-02-14',
      type: 'expense',
      title: 'Valentine Dinner',
      category: '飲食',
      amountHKD: 1000,
      accountRef: 'acc:acc_hkd',
    });
    // Spent $500 in March
    commitTransaction(state, {
      id: 'tx_mar',
      date: '2026-03-20',
      type: 'expense',
      title: 'Dim Sum',
      category: '飲食',
      amountHKD: 500,
      accountRef: 'acc:acc_hkd',
    });

    // Evaluate on March 31 (where new Date(2026, 1, 31) would overflow to March 3!)
    const summary = computeBudgetSummary(state, new Date(2026, 2, 31));
    const dining = summary.items.find((i) => i.category === '飲食')!;
    expect(dining.rolloverAdded).toBe(2000);
    expect(dining.effectiveLimit).toBe(5000);
    expect(dining.spent).toBe(500);
    expect(dining.remaining).toBe(4500);
  });

  it('forecasts 30-day cashflow routing billed card debt to due date and detects liquid shortfall', () => {
    const state = createEmptyState();
    const bank = { id: 'acc_b', name: 'HSBC', type: 'bank' as const, balance: 3000, currency: 'HKD' };
    state.accounts.push(bank);
    registerBaseAccount(state, bank);

    const card = {
      id: 'cc_1',
      bank: 'HSBC',
      name: 'HSBC Red',
      last4: '1234',
      limit: 50000,
      statementDay: 18,
      dueDay: 12,
      billedAmount: 4500,
      unbilledAmount: 800,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈' as const,
      baseRate: 0.01,
      hkdPerMile: 5,
      rules: [],
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);

    const fc = computeCashflowForecast(state, 30, '2026-03-01');
    expect(fc.startingLiquidHKD).toBe(3000);
    expect(fc.shortfallEvents.length).toBeGreaterThan(0);
    expect(fc.lowestLiquidHKD).toBeLessThan(0);
  });

  it('persists ledger to IndexedDB, guards against premature empty overwrite, and caps snapshots at 7', async () => {
    const storage = new LedgerStorage();
    await storage.clearAllLocalData();

    const state = createEmptyState();
    state.accounts.push({ id: 'a1', name: 'Bank A', type: 'bank', balance: 9900, currency: 'HKD' });
    expect(await storage.save(state)).toBe(true);

    // Fresh storage instance BEFORE loadRaw() must reject empty overwrite!
    const freshStorage = new LedgerStorage();
    const emptyState = createEmptyState();
    expect(await freshStorage.save(emptyState)).toBe(false);

    // Original data must remain completely intact!
    const loaded = await freshStorage.loadRaw();
    expect(loaded.source).toBe('idb');
    expect(loaded.raw).toContain('Bank A');

    // Rolling snapshots cap at MAX_ROLLING_SNAPSHOTS
    for (let i = 0; i < MAX_ROLLING_SNAPSHOTS + 3; i++) {
      await freshStorage.createRollingSnapshot(state, `snap_${i}`);
    }
    const snaps = await freshStorage.listSnapshots();
    expect(snaps.length).toBe(MAX_ROLLING_SNAPSHOTS);
    storage.closeChannel();
    freshStorage.closeChannel();
  });

  it('exports & inspects encrypted cloud vault round-trip via cloudSync', async () => {
    const state = createEmptyState();
    state.accounts.push({ id: 'a1', name: 'HSBC', type: 'bank', balance: 5000, currency: 'HKD' });
    registerBaseAccount(state, state.accounts[0]);

    const vault = await buildEncryptedCloudVault(state, 'MySecretVault!9');
    await expect(inspectAndImportVault(vault.jsonString, null, state)).rejects.toThrow('NEEDS_PASSPHRASE');

    const preview = await inspectAndImportVault(vault.jsonString, 'MySecretVault!9', createEmptyState());
    expect(preview.isEncrypted).toBe(true);
    expect(preview.accountCount).toBe(1);
    expect(preview.state.accounts[0].balance).toBe(5000);
  });
});
