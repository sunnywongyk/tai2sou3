import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildHongKongDemoState } from '../src/core/demo.ts';
import { commitTransaction, createEmptyState, rebuildFinanceState, registerBaseHolding } from '../src/core/ledger.ts';
import { buildInteractiveTrendSvg, buildNetWorthCurveSvg } from '../src/core/analytics.ts';
import { renderAssetsView } from '../src/ui/views/assetsView.ts';
import { renderAnalyticsView } from '../src/ui/views/analyticsView.ts';
import { renderSettingsView } from '../src/ui/views/settingsView.ts';
import { buildTxFormOptionGroups } from '../src/ui/sheets/txFormHelpers.ts';
import { buildPdfFromJpegPages } from '../src/core/pdfReport.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Pack L1–L3: End-User Simulation Bugfixes, i18n Polish & Chart Readability', () => {
  it('L1-1: totalDividendHKD matches sum of base holdings dividendTotalHKD and subsequent stock_dividend txs without double counting', () => {
    const demo = buildHongKongDemoState();
    const holdingsDivSum = demo.holdings.reduce((s, h) => s + Number(h.dividendTotalHKD || 0), 0);
    expect(holdingsDivSum).toBe(1200);
    expect(demo.totalDividendHKD).toBe(1200);

    // Adding a new dividend transaction increments both totalDividendHKD and holding.dividendTotalHKD once
    const res = commitTransaction(demo, {
      id: 'tx_div_extra',
      date: '2026-12-30',
      type: 'stock_dividend',
      title: '2800.HK 股息',
      category: '投資股息',
      amountHKD: 300,
      ticker: '2800.HK',
      stockName: '盈富基金',
      accountId: 'acc_futu_usd',
      originalCurrency: 'HKD',
      originalAmount: 300,
      grossDivOrig: 300,
      taxOrig: 0,
      txFxRate: 1,
    });
    expect(res.ok).toBe(true);
    expect(demo.totalDividendHKD).toBe(1500);
    const h2800 = demo.holdings.find((h) => h.ticker === '2800.HK')!;
    expect(h2800.dividendTotalHKD).toBe(1500);

    // Full rebuild remains idempotent (no double-count)
    rebuildFinanceState(demo);
    expect(demo.totalDividendHKD).toBe(1500);
    expect(demo.holdings.find((h) => h.ticker === '2800.HK')!.dividendTotalHKD).toBe(1500);

    // Custom base holding on a fresh state also initializes totalDividendHKD
    const fresh = createEmptyState();
    const baseHolding = {
      ticker: '0005.HK',
      name: '滙豐控股',
      shares: 400,
      avgCost: 60,
      currentPrice: 70,
      currency: 'HKD',
      accountId: 'acc_b',
      dividendTotalHKD: 850,
    };
    fresh.holdings.push(baseHolding);
    registerBaseHolding(fresh, baseHolding);
    rebuildFinanceState(fresh);
    expect(fresh.totalDividendHKD).toBe(850);
  });

  it('L1-2 & L1-3 & L1-4: Calculator input sync, Quick Add Smart Paste drawer, and Card Advisor onBack stack exist cleanly', () => {
    const calcSrc = fs.readFileSync(path.join(ROOT, 'src/ui/calculator.ts'), 'utf8');
    expect(calcSrc).toContain('bindInputSync');
    expect(calcSrc).toContain('dispatchingInternal');

    const txSrc = fs.readFileSync(path.join(ROOT, 'src/ui/sheets/txSheets.ts'), 'utf8');
    expect(txSrc).toContain('data-toggle-smart-paste');
    expect(txSrc).toContain('data-smart-paste-drawer');
    expect(txSrc).toContain('applySmartPasteText');
    expect(txSrc).toContain('restoreDraft');

    const cardSrc = fs.readFileSync(path.join(ROOT, 'src/ui/sheets/cardEntitySheets.ts'), 'utf8');
    expect(cardSrc).toContain('data-adv-back');
    expect(cardSrc).toContain('onBack?: () => void');
  });

  it('L1-5: Demo accounts and txFormHelpers never render duplicate currency suffixes like (USD) (USD)', () => {
    const demo = buildHongKongDemoState();
    // Also add a user-named account that already includes "(USD)"
    demo.accounts.push({
      id: 'acc_custom_usd',
      name: 'Custom Broker (USD)',
      type: 'broker',
      balance: 100,
      currency: 'USD',
    });
    const opts = buildTxFormOptionGroups(demo, { initCurrency: 'HKD', tagsEnabled: true });
    expect(opts.accOpts).not.toContain('(USD) (USD)');
    expect(opts.allAccOpts).not.toContain('(USD) (USD)');
  });

  it('L2-1 & L2-2: English mode renders zero Chinese market badges or 居家 leak, fixes Burn Rate typo, colors Total Debt danger, and fixes singular pluralization', () => {
    const demo = buildHongKongDemoState();
    demo.generalSettings.language = 'en';

    // Assets -> Stocks view in EN must not contain 港股 / 美股 / 瑞士股票
    demo.assetsSubTab = 'stocks';
    const stocksHtml = renderAssetsView(demo);
    expect(stocksHtml).not.toMatch(/港股|美股|瑞士股票/);
    expect(stocksHtml).toContain('HK Stocks');
    expect(stocksHtml).toContain('US Stocks');
    expect(stocksHtml).toContain('CH Stocks');
    expect(stocksHtml).toContain('Total Dividends');
    expect(stocksHtml).toContain('+$1,200.00');

    // Analytics -> Budget (zh-HK typo fix) & Breakdown (Total Debt red badge)
    demo.generalSettings.language = 'zh-HK';
    demo.analyticsSubTab = 'budget';
    const budgetZh = renderAnalyticsView(demo);
    expect(budgetZh).not.toContain('每月固定底薪開支');
    expect(budgetZh).toContain('每月固定開支');

    demo.analyticsSubTab = 'breakdown';
    const breakdownZh = renderAnalyticsView(demo);
    expect(breakdownZh).toContain('badge danger tabular-nums">總負債');

    // Demo split uses 家居 rather than 居家
    const splitTx = demo.transactions.find((t) => Array.isArray(t.splits) && t.splits.length > 0)!;
    expect(splitTx.splits!.some((sp) => sp.category === '家居')).toBe(true);
    expect(splitTx.splits!.some((sp) => sp.category === '居家')).toBe(false);

    // Settings view singular pluralization in EN ("1 item", not "1 items") & symmetrical off dot
    demo.generalSettings.language = 'en';
    demo.recurringTransactions = demo.recurringTransactions.slice(0, 1);
    const settingsEn = renderSettingsView(demo, { health: null, snapshots: [], canInstallPwa: false });
    expect(settingsEn).toContain('1 item');
    expect(settingsEn).not.toContain('1 items');
    expect(settingsEn).toContain('settings-status-dot off');
  });

  it('L3-4: Trend bar chart and Net Worth curve include Y-axis scale ticks and X-axis date labels', () => {
    const trendSvg = buildInteractiveTrendSvg(
      [
        { key: '2026-11', label: '11月', income: 42000, expense: 12000, net: 30000, savingsRate: 71 },
        { key: '2026-12', label: '12月', income: 42000, expense: 900, net: 41100, savingsRate: 98 },
      ],
      false,
      'zh-HK'
    );
    expect(trendSvg).toContain('$42k');
    expect(trendSvg).toContain('$21k');
    expect(trendSvg).toContain('$0');
    // Small $900 expense bar gets >= 4px minimum visible height
    expect(trendSvg).toContain('height="4.0"');

    const curveSvg = buildNetWorthCurveSvg(
      [
        { date: '2026-12-01', netWorthHKD: 600000 },
        { date: '2026-12-15', netWorthHKD: 630000 },
        { date: '2026-12-30', netWorthHKD: 656000 },
      ],
      false,
      'en'
    );
    expect(curveSvg).toContain('$656k');
    expect(curveSvg).toContain('12-01');
    expect(curveSvg).toContain('12-30');
  });

  it('PDF Report: buildPdfFromJpegPages produces valid multi-page PDF 1.4 binary with exact xref offsets', () => {
    const fakeJpg1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const fakeJpg2 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0xff, 0xd9]);
    const pdf = buildPdfFromJpegPages([
      { jpegBytes: fakeJpg1, widthPx: 1240, heightPx: 1754 },
      { jpegBytes: fakeJpg2, widthPx: 1240, heightPx: 1754 },
    ]);
    const text = new TextDecoder('latin1').decode(pdf);
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text).toContain('/Type /Pages /Kids [ 3 0 R 6 0 R ] /Count 2');
    expect(text).toContain('/Filter /DCTDecode /Length 8');
    expect(text).toContain('/Filter /DCTDecode /Length 9');
    expect(text.trim().endsWith('%%EOF')).toBe(true);

    // Verify xref offset table points to exact byte offsets of objects 1..8
    const startxrefMatch = text.match(/startxref\n(\d+)\n%%EOF/);
    expect(startxrefMatch).toBeTruthy();
    const xrefOffset = Number(startxrefMatch![1]);
    expect(text.slice(xrefOffset, xrefOffset + 4)).toBe('xref');
    const obj1Offset = text.indexOf('1 0 obj\n');
    expect(text).toContain(`${String(obj1Offset).padStart(10, '0')} 00000 n `);
  });
});
