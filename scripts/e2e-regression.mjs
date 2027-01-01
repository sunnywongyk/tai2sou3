import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Chrome/Chromium executable not found. Set CHROME_PATH. Tried: ${candidates.join(', ')}`);
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
      const fullPath = path.resolve(distDir, rel);
      if (!fullPath.startsWith(distDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`E2E assertion failed: ${msg}`);
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert(
    metrics.scrollWidth <= metrics.innerWidth + 2,
    `${label}: horizontal overflow detected (scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth})`
  );
}

async function run() {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html missing — run `npm run build` first.');
  }
  const executablePath = findChromeExecutable();
  const { server, url } = await startStaticServer();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const errors = [];
  try {
    // ── 1. Mobile iPhone 390x844 Full Flow ──
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await mobileCtx.newPage();
    page.on('pageerror', (err) => errors.push(`[mobile pageerror] ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`[mobile console.error] ${msg.text()}`);
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    // Onboarding lazy view loads cleanly with HK preset bank dropdown and Pure Mode option
    await page.waitForSelector('#onboarding-form select[name="bankPreset"]', { timeout: 10000 });
    await page.selectOption('#onboarding-form select[name="bankPreset"]', 'vbank_387');
    await page.waitForTimeout(150);
    const chosenBankName = await page.inputValue('#onboarding-form input[name="bankName"]');
    assert(chosenBankName.includes('ZA Bank'), `Expected preset bank name to auto-fill ZA Bank, got: ${chosenBankName}`);
    await assertNoHorizontalOverflow(page, 'Mobile Onboarding');

    // Test Pure Expense Tracker (0 bank accounts) onboarding -> record expense directly
    const pureCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const purePage = await pureCtx.newPage();
    purePage.on('pageerror', (err) => errors.push(`[pure pageerror] ${err.message}`));
    purePage.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`[pure console.error] ${msg.text()}`);
    });
    await purePage.goto(url, { waitUntil: 'networkidle' });
    await purePage.waitForSelector('#onboarding-form input[name="featurePreset"][value="pure"]', { timeout: 10000 });
    await purePage.check('#onboarding-form input[name="featurePreset"][value="pure"]');
    await purePage.waitForTimeout(150);
    const accountsHidden = await purePage.evaluate(() =>
      document.querySelector('[data-onb-accounts-section]')?.classList.contains('hidden')
    );
    assert(accountsHidden, 'Accounts & Cards onboarding section should be hidden in Pure Mode');
    await purePage.click('#onboarding-form button[type="submit"]');
    await purePage.waitForSelector('.bottom-nav [data-action="open-add-tx"]', { timeout: 10000 });
    await purePage.click('.bottom-nav [data-action="open-add-tx"]');
    await purePage.waitForSelector('.sheet-panel input[name="amount"]', { timeout: 5000 });
    await purePage.click('.sheet-panel input[name="amount"]');
    await purePage.waitForSelector('.calc-backdrop', { timeout: 5000 });
    for (const k of ['4', '5', 'OK']) {
      await purePage.click(`.calc-backdrop [data-calc-key="${k}"]`);
    }
    await purePage.waitForSelector('.calc-backdrop', { state: 'detached', timeout: 5000 });
    await purePage.fill('.sheet-panel input[name="title"]', 'Pure Mode Coffee');
    await purePage.click('.sheet-panel button[type="submit"]');
    await purePage.waitForTimeout(300);
    const pureDashText = await purePage.textContent('main');
    assert(pureDashText && pureDashText.includes('Pure Mode Coffee'), 'Pure Mode expense must save & display with 0 bank accounts');
    await pureCtx.close();

    // Load HK Demo Ledger
    await page.click('[data-action="load-demo"]');
    await page.waitForSelector('.bottom-nav [data-action="open-add-tx"]', { timeout: 10000 });
    await page.waitForTimeout(300);
    await assertNoHorizontalOverflow(page, 'Mobile Dashboard');

    // Open Quick Record Bottom Sheet & check zero horizontal scroll inside sheet
    await page.click('.bottom-nav [data-action="open-add-tx"]');
    await page.waitForSelector('.sheet-panel', { timeout: 10000 });
    await page.waitForTimeout(200);
    const sheetOverflow = await page.evaluate(() => {
      const panel = document.querySelector('.sheet-panel');
      if (!panel) return { sw: 0, cw: 0 };
      return { sw: panel.scrollWidth, cw: panel.clientWidth };
    });
    assert(
      sheetOverflow.sw <= sheetOverflow.cw + 2,
      `Mobile Quick Record sheet overflow: scrollWidth=${sheetOverflow.sw} > clientWidth=${sheetOverflow.cw}`
    );

    // Fill amount via PopupCalculator (tests rapid-tap calculator dialog end-to-end)
    await page.click('.sheet-panel input[name="amount"]');
    await page.waitForSelector('.calc-backdrop', { timeout: 5000 });
    for (const k of ['8', '8', '.', '5', 'OK']) {
      await page.click(`.calc-backdrop [data-calc-key="${k}"]`);
    }
    await page.waitForSelector('.calc-backdrop', { state: 'detached', timeout: 5000 });
    await page.fill('.sheet-panel input[name="title"]', 'E2E Test Lunch');
    await page.click('.sheet-panel button[type="submit"]');
    await page.waitForTimeout(350);
    const dashText = await page.textContent('main');
    assert(dashText && dashText.includes('E2E Test Lunch'), 'Newly recorded expense must appear on Dashboard');

    // Assets tab + re-tap sub-tab cycling (accounts -> cards -> stocks)
    await page.click('.bottom-nav [data-goto-tab="assets"]');
    await page.waitForSelector('[data-assets-tab="accounts"].active', { timeout: 10000 });
    await assertNoHorizontalOverflow(page, 'Mobile Assets Accounts');

    await page.waitForTimeout(420); // past 350ms re-tap cooldown
    await page.click('.bottom-nav [data-goto-tab="assets"]');
    await page.waitForSelector('[data-assets-tab="cards"].active', { timeout: 5000 });
    await assertNoHorizontalOverflow(page, 'Mobile Assets Cards');

    await page.waitForTimeout(420);
    await page.click('.bottom-nav [data-goto-tab="assets"]');
    await page.waitForSelector('[data-assets-tab="stocks"].active', { timeout: 5000 });
    await assertNoHorizontalOverflow(page, 'Mobile Assets Stocks');

    // Analytics tab + re-tap cycling (budget -> breakdown)
    await page.click('.bottom-nav [data-goto-tab="analytics"]');
    await page.waitForSelector('[data-analytics-tab="budget"].active', { timeout: 10000 });
    await assertNoHorizontalOverflow(page, 'Mobile Analytics Budget');

    await page.waitForTimeout(420);
    await page.click('.bottom-nav [data-goto-tab="analytics"]');
    await page.waitForSelector('[data-analytics-tab="breakdown"].active', { timeout: 5000 });
    await assertNoHorizontalOverflow(page, 'Mobile Analytics Breakdown');

    // Settings tab + switch to English mode via real UI button
    await page.click('.bottom-nav [data-goto-tab="settings"]');
    await page.waitForSelector('[data-set-lang="en"]', { timeout: 10000 });
    await assertNoHorizontalOverflow(page, 'Mobile Settings');

    await page.click('[data-set-lang="en"]');
    await page.waitForTimeout(300);
    const navEnText = await page.textContent('.bottom-nav');
    assert(
      navEnText && /Overview|Dashboard|Assets|Settings/i.test(navEnText),
      `English nav labels expected, got: ${navEnText}`
    );
    await assertNoHorizontalOverflow(page, 'Mobile English Mode');
    await mobileCtx.close();

    // ── 2. Desktop 1280x800 Responsive Layout Check ──
    const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const dPage = await desktopCtx.newPage();
    dPage.on('pageerror', (err) => errors.push(`[desktop pageerror] ${err.message}`));
    dPage.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`[desktop console.error] ${msg.text()}`);
    });

    await dPage.goto(url, { waitUntil: 'networkidle' });
    await dPage.waitForSelector('[data-action="load-demo"]', { timeout: 10000 });
    await dPage.click('[data-action="load-demo"]');
    await dPage.waitForSelector('.desktop-sidebar', { timeout: 10000 });
    const sidebarVisible = await dPage.isVisible('.desktop-sidebar');
    assert(sidebarVisible, 'Desktop sidebar should be visible at 1280x800');
    await assertNoHorizontalOverflow(dPage, 'Desktop Dashboard');

    await dPage.click('.desktop-sidebar [data-goto-tab="analytics"]');
    await dPage.waitForSelector('[data-analytics-tab="breakdown"]', { timeout: 10000 });
    await assertNoHorizontalOverflow(dPage, 'Desktop Analytics');

    // Verify Monthly PDF Report Preview Sheet & actual offline PDF file download
    await dPage.click('[data-action="print-pdf-report"]');
    await dPage.waitForSelector('[data-pdf-generate]', { timeout: 5000 });
    const [pdfDownload] = await Promise.all([
      dPage.waitForEvent('download', { timeout: 10000 }),
      dPage.click('[data-pdf-generate]'),
    ]);
    assert(pdfDownload.suggestedFilename().endsWith('.pdf'), `Expected .pdf filename, got: ${pdfDownload.suggestedFilename()}`);
    const pdfPath = await pdfDownload.path();
    assert(pdfPath, 'Downloaded PDF path should exist');
    const pdfHead = fs.readFileSync(pdfPath).subarray(0, 8).toString('ascii');
    assert(pdfHead.startsWith('%PDF-1.4'), `Expected %PDF-1.4 header, got: ${pdfHead}`);
    await dPage.click('[data-sheet-close]');
    await dPage.waitForSelector('.sheet-panel', { state: 'detached', timeout: 5000 });

    await dPage.click('.desktop-sidebar [data-goto-tab="assets"]');
    await dPage.waitForSelector('[data-assets-tab="accounts"]', { timeout: 10000 });
    await assertNoHorizontalOverflow(dPage, 'Desktop Assets');
    await desktopCtx.close();

    assert(errors.length === 0, `Browser errors encountered:\n${errors.join('\n')}`);
    console.log('✅ Playwright E2E regression passed (Mobile 390x844 + Desktop 1280x800, 0 console/page errors, 0 overflow)');
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ E2E failed:', err);
  process.exit(1);
});
