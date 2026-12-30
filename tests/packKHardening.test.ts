import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEmptyState, registerBaseAccount, registerBaseCard } from '../src/core/ledger.ts';
import { importStatementCsv, parseStatementCsvRows } from '../src/core/reconcile.ts';
import { parsePaymentNotificationText } from '../src/core/notificationParser.ts';
import { LedgerStorage } from '../src/core/storage.ts';
import { syncPublicCatalogRules } from '../src/core/remoteCatalog.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Pack K1–K7: Runtime Contracts, CSV Multi-Currency, Notification Parser, Storage Quota & A11y', () => {
  it('K1: index.html CSP connect-src whitelists every external API host used by liveQuotes.ts and liveFx.ts', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const cspMatch = html.match(/connect-src\s+([^;"]+)/i);
    expect(cspMatch).toBeTruthy();
    const connectSrc = cspMatch![1];

    const filesToCheck = ['src/core/liveQuotes.ts', 'src/core/liveFx.ts'];
    const origins = new Set<string>();
    for (const rel of filesToCheck) {
      const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const matches = code.matchAll(/https:\/\/([a-z0-9.-]+)/gi);
      for (const m of matches) {
        origins.add(`https://${m[1].toLowerCase()}`);
      }
    }

    expect(origins.has('https://query1.finance.yahoo.com')).toBe(true);
    expect(origins.has('https://qt.gtimg.cn')).toBe(true);
    expect(origins.has('https://open.er-api.com')).toBe(true);
    expect(origins.has('https://cdn.jsdelivr.net')).toBe(true);
    for (const origin of origins) {
      expect(connectSrc.toLowerCase()).toContain(origin);
    }
  });

  it('K2a: CSV parser follows RFC-4180 quoted embedded newlines without splitting records', () => {
    const state = createEmptyState();
    const csv = [
      'Date,Description,Amount',
      '2026-06-01,"Starbucks Coffee\nIFC Mall Central",-58.50',
      '2026-06-02,"MTR ""Octopus"" Topup",-250.00',
    ].join('\n');

    const parsed = parseStatementCsvRows(state, csv, { preset: 'generic' });
    expect(parsed.rows.length).toBe(2);
    expect(parsed.rows[0].title).toContain('Starbucks Coffee');
    expect(parsed.rows[0].title).toContain('IFC Mall Central');
    expect(parsed.rows[0].amountHKD).toBe(58.5);
    expect(parsed.rows[1].title).toContain('"Octopus"');
    expect(parsed.rows[1].amountHKD).toBe(250);
  });

  it('K2b: CSV import detects foreign currency column & currency prefixes and writes multi-currency account pockets', () => {
    const state = createEmptyState();
    state.fxManualOverrides = { USD: 7.8, EUR: 8.5 };
    const acc = {
      id: 'acc_mc',
      name: 'HSBC Multi-Ccy',
      type: '銀行戶口' as const,
      currency: 'HKD',
      balance: 10000,
      currencyBalances: { HKD: 10000, USD: 500 },
    };
    state.accounts.push(acc);
    registerBaseAccount(state, acc);

    const csv = [
      'Date,Description,Currency,Amount',
      '2026-06-05,Apple Store US,USD,-100.00',
      '2026-06-06,Paris Cafe,,€20.00',
    ].join('\n');

    const res = importStatementCsv(state, csv, {
      preset: 'generic',
      accountRef: `acc:${acc.id}`,
      accountName: acc.name,
      adjustBalance: true,
    });

    expect(res.imported).toBe(2);
    const usdTx = state.transactions.find((t) => t.title.includes('Apple Store US'))!;
    expect(usdTx.originalCurrency).toBe('USD');
    expect(usdTx.originalAmount).toBe(100);
    expect(usdTx.amountHKD).toBe(780);
    expect(usdTx.accountCurrency).toBe('USD');
    expect(usdTx.accountAmount).toBe(100);
    // USD pocket deducted by 100 (500 -> 400)
    expect(acc.currencyBalances?.USD).toBe(400);

    const eurTx = state.transactions.find((t) => t.title.includes('Paris Cafe'))!;
    expect(eurTx.originalCurrency).toBe('EUR');
    expect(eurTx.originalAmount).toBe(20);
    expect(eurTx.amountHKD).toBe(170);
  });

  it('K2c: Credit card CSV import with adjustBalance computes rebateEarned and historical import increments unsynced count', () => {
    const state = createEmptyState();
    const card = {
      id: 'card_sc',
      name: 'Simply Cash Visa',
      bank: '渣打銀行',
      limit: 50000,
      billedAmount: 0,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      baseRate: 0.015,
      rewardUnit: '現金回贈' as const,
      statementDay: 15,
      dueDay: 10,
      rules: [],
    };
    state.creditCards.push(card);
    registerBaseCard(state, card);

    const csvCard = [
      'Date,Description,Amount',
      '2026-06-10,McDonalds HK,-200.00',
    ].join('\n');

    const resLive = importStatementCsv(state, csvCard, {
      preset: 'generic',
      accountRef: `card:${card.id}`,
      accountName: card.name,
      adjustBalance: true,
    });
    expect(resLive.imported).toBe(1);
    const tx = state.transactions[0];
    expect(tx.rebateEarned).toBe(3);
    expect(card.rebateBalance).toBe(3);

    const unsyncedBefore = state.cloudSync.unsyncedChangesCount;
    const csvHist = [
      'Date,Description,Amount',
      '2026-05-01,Old Receipt,-80.00',
    ].join('\n');
    const resHist = importStatementCsv(state, csvHist, {
      preset: 'generic',
      adjustBalance: false,
    });
    expect(resHist.imported).toBe(1);
    expect(state.cloudSync.unsyncedChangesCount).toBe(unsyncedBefore + 1);
  });

  it('K3: Notification parser distinguishes Mainland CNY ¥ vs Japan JPY ¥ and avoids AAVS income false positives', () => {
    const state = createEmptyState();

    const cnWeChat = parsePaymentNotificationText('微信支付 ¥58.00 深圳萬象城餐廳', state);
    expect(cnWeChat).toBeTruthy();
    expect(cnWeChat!.currency).toBe('CNY');
    expect(cnWeChat!.amount).toBe(58);
    expect(cnWeChat!.txType).toBe('expense');

    const jpSeven = parsePaymentNotificationText('日本 7-Eleven 東京消費 ¥1,200', state);
    expect(jpSeven).toBeTruthy();
    expect(jpSeven!.currency).toBe('JPY');
    expect(jpSeven!.amount).toBe(1200);
    expect(jpSeven!.txType).toBe('expense');

    const aavs = parsePaymentNotificationText('八達通自動增值 HK$500 成功（信用卡尾號 1234）', state);
    expect(aavs).toBeTruthy();
    expect(aavs!.amount).toBe(500);
    expect(aavs!.txType).toBe('expense');

    const paymeRecv = parsePaymentNotificationText('PayMe 收到陳大文轉數 HK$200', state);
    expect(paymeRecv).toBeTruthy();
    expect(paymeRecv!.amount).toBe(200);
    expect(paymeRecv!.txType).toBe('income');
  });

  it('K4: Lock screen isolates #app with inert/aria-hidden and traps Tab focus inside .lock-card', () => {
    const lockSrc = fs.readFileSync(path.join(ROOT, 'src/ui/lockScreen.ts'), 'utf8');
    expect(lockSrc).toContain('inert');
    expect(lockSrc).toContain("setAttribute('aria-hidden', 'true')");
    expect(lockSrc).toContain("removeAttribute('aria-hidden')");
    expect(lockSrc).toContain("e.key === 'Tab'");
    expect(lockSrc).toContain('tabindex="-1"');
  });

  it('K5: LedgerStorage.pruneSnapshotsForQuota keeps only newest N snapshots and handles IDB versionchange', async () => {
    const storage = new LedgerStorage();
    const state = createEmptyState();

    for (let i = 1; i <= 5; i++) {
      await storage.createRollingSnapshot(state, `Snapshot #${i}`);
      await new Promise((r) => setTimeout(r, 5));
    }

    const before = await storage.listSnapshots();
    expect(before.length).toBeGreaterThanOrEqual(5);

    const removed = await storage.pruneSnapshotsForQuota(1);
    expect(removed).toBeGreaterThanOrEqual(4);

    const after = await storage.listSnapshots();
    expect(after.length).toBe(1);
    expect(after[0].reason).toBe('Snapshot #5');

    const storageSrc = fs.readFileSync(path.join(ROOT, 'src/core/storage.ts'), 'utf8');
    expect(storageSrc).toContain('db.onversionchange');
    expect(storageSrc).toContain('req.onblocked');
  });

  it('K6: PWA manifest uses light splash theme (#f8fafc) and Service Worker returns HTTP 503 Response on offline cache miss', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/manifest.webmanifest'), 'utf8'));
    expect(manifest.background_color.toLowerCase()).toBe('#f8fafc');
    expect(manifest.theme_color.toLowerCase()).toBe('#f8fafc');

    const swSrc = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    expect(swSrc).toContain("new Response('Offline', { status: 503");
  });

  it('K7: syncPublicCatalogRules merges marketFeeProfiles without clobbering custom markets and increments unsyncedChangesCount', async () => {
    const state = createEmptyState();
    const futu = state.brokers.find((b) => b.id === 'futu')!;
    futu.marketFeeProfiles = {
      SG: { commRate: 0.001, minComm: 3, platformFee: 2 },
    };
    const unsyncedBefore = state.cloudSync.unsyncedChangesCount;

    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        schemaVersion: 1,
        version: '2026.12.30',
        brokers: [
          {
            id: 'futu',
            platformFee: 15,
            marketFeeProfiles: {
              JP: { commRate: 0.0008, minComm: 80, platformFee: 100 },
            },
          },
        ],
        cardTemplates: [],
      }),
    })) as unknown as typeof fetch;

    const res = await syncPublicCatalogRules(state, 'https://example.com/catalog.json', mockFetch);
    expect(res.ok).toBe(true);
    expect(res.updatedBrokers).toBe(1);
    expect(futu.marketFeeProfiles?.SG?.minComm).toBe(3);
    expect(futu.marketFeeProfiles?.JP?.platformFee).toBe(100);
    expect(state.cloudSync.unsyncedChangesCount).toBe(unsyncedBefore + 1);
  });
});
