import { describe, expect, it } from 'vitest';
import {
  commitTransaction,
  computeAccountTotalHKD,
  computeNetWorthSummary,
  createEmptyState,
  getAccountCurrencies,
  getAccountCurrencyBalances,
  getAccountOpeningBalances,
  hydrateAndMigrateState,
  isMultiCurrencyAccount,
  rebuildFinanceState,
  registerBaseAccount,
  updateAccountOpeningBalances,
} from '../src/core/ledger.ts';
import { computeCashflowForecast } from '../src/core/forecast.ts';
import { mergeVaultStates } from '../src/core/cloudSync.ts';
import { createCalibrationTransaction } from '../src/core/reconcile.ts';
import { buildAppNotifications } from '../src/core/notifications.ts';
import { parsePaymentNotificationText } from '../src/core/notificationParser.ts';
import { reorderCreditCards } from '../src/core/cards.ts';
import { renderAssetsView } from '../src/ui/views/assetsView.ts';
import { renderDashboardView } from '../src/ui/views/dashboardView.ts';

function createFutuMultiCurrencyState() {
  const s = createEmptyState();
  s.fxRates = { ...s.fxRates, HKD: 1, USD: 7.8, CNY: 1.08 };
  const futu = {
    id: 'acc_futu',
    name: '富途牛牛',
    type: 'broker' as const,
    groupId: 'grp_invest',
    currency: 'HKD',
    balance: 20000,
    currencyBalances: { HKD: 20000, USD: 3000, CNY: 5000 },
    brokerId: 'futu',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  s.accounts.push(futu);
  registerBaseAccount(s, futu);
  return s;
}

describe('v5.7.0 Editable Opening Cash & Multi-Currency Cash Pockets', () => {
  it('allows editing opening cash on a broker account with existing stock trades without corrupting history', () => {
    const s = createFutuMultiCurrencyState();

    // Buy 100 shares of 0700.HK at HKD 350 with HKD 15 fee -> total HKD 35,015? Use smaller trade: 10 shares @ 350 + 15 = 3515
    const buyRes = commitTransaction(s, {
      id: 'tx_buy_hk',
      date: '2026-12-05',
      type: 'stock',
      stockAction: 'buy',
      ticker: '0700.HK',
      stockName: '騰訊控股',
      accountId: 'acc_futu',
      brokerId: 'futu',
      shares: 10,
      price: 350,
      feeOrig: 15,
      originalCurrency: 'HKD',
      txFxRate: 1,
      amountHKD: 3515,
      title: '買入 騰訊控股 (10股)',
      category: '投資',
    });
    expect(buyRes.ok).toBe(true);

    const futuBefore = s.accounts.find((a) => a.id === 'acc_futu')!;
    expect(futuBefore.balance).toBeCloseTo(16485, 2);
    expect(futuBefore.currencyBalances?.USD).toBe(3000);

    // User realizes opening HKD cash was actually 50,000 and USD was 4,500
    const editRes = updateAccountOpeningBalances(s, 'acc_futu', {
      HKD: 50000,
      USD: 4500,
      CNY: 5000,
    });
    expect(editRes.ok).toBe(true);

    const futuAfter = s.accounts.find((a) => a.id === 'acc_futu')!;
    expect(futuAfter.balance).toBeCloseTo(46485, 2); // 50,000 - 3,515
    expect(futuAfter.currencyBalances?.HKD).toBeCloseTo(46485, 2);
    expect(futuAfter.currencyBalances?.USD).toBeCloseTo(4500, 2);
    expect(futuAfter.currencyBalances?.CNY).toBeCloseTo(5000, 2);

    const opening = getAccountOpeningBalances(s, 'acc_futu');
    expect(opening.HKD).toBe(50000);
    expect(opening.USD).toBe(4500);
    expect(opening.CNY).toBe(5000);
  });

  it('auto-routes HKD stock trades to HKD pocket and USD stock trades/dividends to USD pocket inside one broker account', () => {
    const s = createFutuMultiCurrencyState();

    // 1. Buy 0700.HK (HKD)
    const hkBuy = commitTransaction(s, {
      id: 'tx_hk',
      date: '2026-12-06',
      type: 'stock',
      stockAction: 'buy',
      ticker: '0700.HK',
      stockName: '騰訊控股',
      accountId: 'acc_futu',
      shares: 10,
      price: 400,
      feeOrig: 20,
      originalCurrency: 'HKD',
      txFxRate: 1,
      amountHKD: 4020,
      title: '買入 騰訊控股',
      category: '投資',
    });
    expect(hkBuy.ok).toBe(true);

    // 2. Buy NVDA (USD): 10 shares @ 120 + 2 USD fee = 1202 USD
    const usBuy = commitTransaction(s, {
      id: 'tx_us',
      date: '2026-12-07',
      type: 'stock',
      stockAction: 'buy',
      ticker: 'NVDA',
      stockName: 'NVIDIA',
      accountId: 'acc_futu',
      shares: 10,
      price: 120,
      feeOrig: 2,
      originalCurrency: 'USD',
      txFxRate: 7.8,
      amountHKD: 9375.6,
      title: '買入 NVIDIA',
      category: '投資',
    });
    expect(usBuy.ok).toBe(true);

    // 3. Receive AAPL dividend (USD): gross 50 - tax 15 = 35 USD net
    const usDiv = commitTransaction(s, {
      id: 'tx_div',
      date: '2026-12-08',
      type: 'stock_dividend',
      stockAction: 'dividend',
      ticker: 'AAPL',
      stockName: 'Apple',
      accountId: 'acc_futu',
      originalCurrency: 'USD',
      originalAmount: 50,
      taxOrig: 15,
      txFxRate: 7.8,
      amountHKD: 273,
      title: '股息入帳：Apple',
      category: '投資',
    });
    expect(usDiv.ok).toBe(true);

    const futu = s.accounts.find((a) => a.id === 'acc_futu')!;
    const pockets = getAccountCurrencyBalances(futu);
    expect(pockets.HKD).toBeCloseTo(20000 - 4020, 2); // 15980
    expect(pockets.USD).toBeCloseTo(3000 - 1202 + 35, 2); // 1833
    expect(pockets.CNY).toBeCloseTo(5000, 2); // untouched

    // Verify Net Worth and Cashflow Forecast include all 3 currency pockets
    const expectedCashHKD = 15980 + 1833 * 7.8 + 5000 * 1.08; // 15980 + 14297.4 + 5400 = 35677.4
    expect(computeAccountTotalHKD(futu, s.fxRates, s.fxManualOverrides)).toBeCloseTo(expectedCashHKD, 2);

    const nw = computeNetWorthSummary(s);
    expect(nw.liquidHKD).toBeCloseTo(expectedCashHKD, 2);

    const forecast = computeCashflowForecast(s, 30, '2026-12-10');
    expect(forecast.startingLiquidHKD).toBeCloseTo(expectedCashHKD, 2);
  });

  it('supports In-Account FX Conversion (same account, different currencies) and cross-account multi-currency transfers', () => {
    const s = createFutuMultiCurrencyState();
    const hsbcUsd = {
      id: 'acc_hsbc_usd',
      name: '滙豐美元戶口',
      type: 'bank' as const,
      groupId: 'grp_daily',
      currency: 'USD',
      balance: 2000,
    };
    s.accounts.push(hsbcUsd);
    registerBaseAccount(s, hsbcUsd);

    // 1. In-Account FX Conversion inside Futu: HKD 7,800 -> USD 1,000
    const fxRes = commitTransaction(s, {
      id: 'tx_in_acc_fx',
      date: '2026-12-10',
      type: 'transfer',
      title: '倉內換匯：富途牛牛 (HKD → USD)',
      category: '貨幣兌換',
      amountHKD: 7800,
      accountRef: 'acc:acc_futu',
      accountName: '富途牛牛',
      fromAccountId: 'acc_futu',
      toAccountId: 'acc_futu',
      fromCurrency: 'HKD',
      toCurrency: 'USD',
      fromAmount: 7800,
      toAmount: 1000,
    });
    expect(fxRes.ok).toBe(true);

    // 2. Reject same-account transfer with same currency
    const invalidRes = commitTransaction(s, {
      id: 'tx_invalid_same',
      date: '2026-12-10',
      type: 'transfer',
      title: '無效同幣轉帳',
      category: '戶口轉帳',
      amountHKD: 100,
      accountRef: 'acc:acc_futu',
      fromAccountId: 'acc_futu',
      toAccountId: 'acc_futu',
      fromCurrency: 'HKD',
      toCurrency: 'HKD',
      fromAmount: 100,
    });
    expect(invalidRes.ok).toBe(false);

    // 3. Cross-account USD transfer: HSBC USD -> Futu USD pocket (500 USD)
    const crossRes = commitTransaction(s, {
      id: 'tx_cross_usd',
      date: '2026-12-11',
      type: 'transfer',
      title: '戶口轉帳：滙豐美元戶口 → 富途牛牛',
      category: '戶口轉帳',
      amountHKD: 3900,
      accountRef: 'acc:acc_hsbc_usd',
      fromAccountId: 'acc_hsbc_usd',
      toAccountId: 'acc_futu',
      fromCurrency: 'USD',
      toCurrency: 'USD',
      fromAmount: 500,
      toAmount: 500,
    });
    expect(crossRes.ok).toBe(true);

    // 4. In-Account FX into a brand-new JPY pocket (auto-creates JPY pocket!)
    const newPocketFx = commitTransaction(s, {
      id: 'tx_open_jpy',
      date: '2026-12-12',
      type: 'transfer',
      title: '倉內換匯：富途牛牛 (HKD → JPY)',
      category: '貨幣兌換',
      amountHKD: 500,
      accountRef: 'acc:acc_futu',
      fromAccountId: 'acc_futu',
      toAccountId: 'acc_futu',
      fromCurrency: 'HKD',
      toCurrency: 'JPY',
      fromAmount: 500,
      toAmount: 10000,
    });
    expect(newPocketFx.ok).toBe(true);

    const futu = s.accounts.find((a) => a.id === 'acc_futu')!;
    const hsbc = s.accounts.find((a) => a.id === 'acc_hsbc_usd')!;
    expect(futu.balance).toBeCloseTo(20000 - 7800 - 500, 2); // 11700 HKD
    expect(futu.currencyBalances?.USD).toBeCloseTo(3000 + 1000 + 500, 2); // 4500 USD
    expect(futu.currencyBalances?.JPY).toBeCloseTo(10000, 2);
    expect(hsbc.balance).toBeCloseTo(1500, 2);
  });

  it('preserves multi-currency pockets across JSON hydration, full rebuild, reconciliation, and LWW cloud sync', () => {
    const s = createFutuMultiCurrencyState();
    commitTransaction(s, {
      id: 'tx_fx_1',
      date: '2026-11-20',
      type: 'transfer',
      title: '倉內換匯',
      category: '貨幣兌換',
      amountHKD: 7800,
      fromAccountId: 'acc_futu',
      toAccountId: 'acc_futu',
      fromCurrency: 'HKD',
      toCurrency: 'USD',
      fromAmount: 7800,
      toAmount: 1000,
    });

    // Calibrate USD pocket specifically
    const calRes = createCalibrationTransaction(s, 'acc:acc_futu', 4050, '2026-12-01', 'USD');
    expect(calRes.ok).toBe(true);
    expect(calRes.diff).toBeCloseTo(50, 2);

    // Persist -> Hydrate -> Full Rebuild
    const hydrated = hydrateAndMigrateState(JSON.stringify(s));
    const rebuildRes = rebuildFinanceState(hydrated);
    expect(rebuildRes.ok).toBe(true);

    const futu = hydrated.accounts.find((a) => a.id === 'acc_futu')!;
    expect(isMultiCurrencyAccount(futu)).toBe(true);
    expect(getAccountCurrencies(futu)).toEqual(['HKD', 'USD', 'CNY']);
    expect(futu.balance).toBeCloseTo(12200, 2);
    expect(futu.currencyBalances?.USD).toBeCloseTo(4050, 2);
    expect(futu.currencyBalances?.CNY).toBeCloseTo(5000, 2);

    // Cloud Sync LWW: remote device updates opening USD cash to 6,000 with newer updatedAt
    const remote = hydrateAndMigrateState(JSON.stringify(hydrated));
    updateAccountOpeningBalances(remote, 'acc_futu', {
      HKD: 20000,
      USD: 6000,
      CNY: 5000,
    });
    const remoteAcc = remote.accounts.find((a) => a.id === 'acc_futu')!;
    remoteAcc.updatedAt = '2026-12-28T12:00:00.000Z';

    const syncRes = mergeVaultStates(hydrated, remote);
    const mergedFutu = syncRes.merged.accounts.find((a) => a.id === 'acc_futu')!;
    const mergedOpening = getAccountOpeningBalances(syncRes.merged, 'acc_futu');
    expect(mergedOpening.USD).toBe(6000);
    // 6000 opening + 1000 FX + 50 calibration = 7050
    expect(mergedFutu.currencyBalances?.USD).toBeCloseTo(7050, 2);
  });

  it('renders multi-currency cash pocket badges and total HKD equivalent cleanly in Assets View', () => {
    const s = createFutuMultiCurrencyState();
    const html = renderAssetsView(s);
    expect(html).toContain('多幣種');
    expect(html).toContain('HKD');
    expect(html).toContain('USD');
    expect(html).toContain('CNY');
    expect(html).toContain('20,000');
    expect(html).toContain('3,000');
    expect(html).toContain('5,000');
    expect(html).toContain('data-edit-account="acc_futu"');
    expect(html).not.toContain('data-open-account-fx="acc_futu"');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('undefined');
  });

  it('supports full multi-currency bank accounts (HKD/USD/JPY/GBP) with foreign expense auto-routing, manual pocket override, in-bank FX & JPY calibration', () => {
    const s = createEmptyState();
    s.fxRates = { ...s.fxRates, HKD: 1, USD: 7.8, JPY: 0.05, GBP: 10.0, EUR: 8.5 };
    const hsbc = {
      id: 'acc_hsbc_multi',
      name: '滙豐銀行',
      note: '綜合多幣種戶口',
      type: 'bank' as const,
      currency: 'HKD',
      balance: 50000,
      currencyBalances: { HKD: 50000, USD: 2000, JPY: 150000, GBP: 1000 },
    };
    s.accounts.push(hsbc);
    registerBaseAccount(s, hsbc);

    // 1. Spend JPY 12,000 in Tokyo -> auto-deducts from JPY pocket only
    const jpExp = commitTransaction(s, {
      id: 'tx_jp_dinner',
      date: '2026-12-10',
      type: 'expense',
      title: '東京壽司',
      category: '餐飲',
      amountHKD: 600,
      grossAmountHKD: 600,
      originalCurrency: 'JPY',
      originalAmount: 12000,
      txFxRate: 0.05,
      accountRef: 'acc:acc_hsbc_multi',
      accountName: '滙豐銀行',
    });
    expect(jpExp.ok).toBe(true);

    // 2. Receive GBP 500 income -> auto-credits GBP pocket only
    const ukInc = commitTransaction(s, {
      id: 'tx_uk_inc',
      date: '2026-12-11',
      type: 'income',
      title: '英國租金收入',
      category: '其他',
      amountHKD: 5000,
      grossAmountHKD: 5000,
      originalCurrency: 'GBP',
      originalAmount: 500,
      txFxRate: 10.0,
      accountRef: 'acc:acc_hsbc_multi',
      accountName: '滙豐銀行',
    });
    expect(ukInc.ok).toBe(true);

    // 3. Spend EUR 100 (= HKD 850) but explicitly debit USD pocket (~108.97 USD)
    const eurOverride = commitTransaction(s, {
      id: 'tx_eur_usd',
      date: '2026-12-12',
      type: 'expense',
      title: '巴黎酒店',
      category: '旅行',
      amountHKD: 850,
      grossAmountHKD: 850,
      originalCurrency: 'EUR',
      originalAmount: 100,
      txFxRate: 8.5,
      accountRef: 'acc:acc_hsbc_multi',
      accountName: '滙豐銀行',
      accountCurrency: 'USD',
    });
    expect(eurOverride.ok).toBe(true);

    // 4. In-bank FX conversion: HKD 5,000 -> JPY 100,000
    const bankFx = commitTransaction(s, {
      id: 'tx_bank_fx',
      date: '2026-12-13',
      type: 'transfer',
      title: '倉內換匯：滙豐銀行 (HKD → JPY)',
      category: '貨幣兌換',
      amountHKD: 5000,
      fromAccountId: 'acc_hsbc_multi',
      toAccountId: 'acc_hsbc_multi',
      fromCurrency: 'HKD',
      toCurrency: 'JPY',
      fromAmount: 5000,
      toAmount: 100000,
    });
    expect(bankFx.ok).toBe(true);

    // 5. Reconcile & calibrate JPY pocket specifically to 240,000 (book is 150,000 - 12,000 + 100,000 = 238,000)
    const calJp = createCalibrationTransaction(s, 'acc:acc_hsbc_multi', 240000, '2026-12-14', 'JPY');
    expect(calJp.ok).toBe(true);
    expect(calJp.diff).toBeCloseTo(2000, 2);

    const accAfter = s.accounts.find((a) => a.id === 'acc_hsbc_multi')!;
    const pockets = getAccountCurrencyBalances(accAfter);
    expect(pockets.HKD).toBeCloseTo(45000, 2); // 50,000 - 5,000 FX
    expect(pockets.JPY).toBeCloseTo(240000, 2); // 150,000 - 12,000 + 100,000 + 2,000 cal
    expect(pockets.GBP).toBeCloseTo(1500, 2); // 1,000 + 500
    expect(pockets.USD).toBeCloseTo(2000 - 850 / 7.8, 2); // ~1891.03

    // Verify Assets View renders HSBC bank card cleanly as clickable Master-Detail card with multi-currency pockets
    const html = renderAssetsView(s);
    expect(html).toContain('滙豐銀行');
    expect(html).toContain('多幣種 (HKD / USD / JPY / GBP)');
    expect(html).toContain('data-edit-account="acc_hsbc_multi"');
    expect(html).not.toContain('data-open-account-fx="acc_hsbc_multi"');
  });

  it('moves routine cashflow & backup reminders into Notification Center and keeps Dashboard clean without duplicate hide button or unbudgeted no-spend strip', () => {
    const s = createEmptyState();
    const bank = {
      id: 'acc_cash',
      name: '滙豐銀行',
      type: 'bank' as const,
      currency: 'HKD',
      balance: 200000,
    };
    s.accounts.push(bank);
    registerBaseAccount(s, bank);
    s.creditCards.push({
      id: 'card_sc',
      bank: '渣打銀行',
      name: '渣打 Simply Cash',
      last4: '1234',
      limit: 100000,
      statementDay: 15,
      dueDay: 3,
      billedAmount: 10000,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈',
      baseRate: 0.015,
      hkdPerMile: 0,
      rules: [],
    });

    const health = {
      backend: 'indexeddb' as const,
      lastSavedAt: new Date().toISOString(),
      lastBackupAt: null,
      daysSinceBackup: null,
      backupReminderDue: true,
      lastSaveFailed: false,
      snapshotCount: 1,
    };

    const notif = buildAppNotifications(s, health);
    expect(notif.items.some((i) => i.id === 'cashflow-calm')).toBe(true);
    expect(notif.items.some((i) => i.id === 'backup-reminder')).toBe(true);
    expect(notif.urgentCount).toBe(1);
    expect(notif.hasDanger).toBe(false);

    const dashHtml = renderDashboardView(s, {
      searchQuery: '',
      pageSize: 30,
      periodSync: false,
      health,
    });
    expect(dashHtml).not.toContain('未來 30 日現金流平穩');
    expect(dashHtml).not.toContain('資料備份提醒');
    expect(dashHtml).not.toContain('隱藏資產');
    expect(dashHtml).not.toContain('設定月度預算');
    expect(dashHtml).toContain('-$10,000.00');
    // 2-row collapsed ledger toolbar: magnifier button present, search input & reconcile filter tabs collapsed by default
    expect(dashHtml).toContain('data-action="toggle-tx-search"');
    expect(dashHtml).not.toContain('id="dash-search"');
    expect(dashHtml).not.toContain('data-reconcile-filter="unreconciled"');

    // Expanding search reveals #dash-search input cleanly
    const dashSearchOpenHtml = renderDashboardView(s, {
      searchQuery: '',
      pageSize: 30,
      periodSync: false,
      health,
      showSearchBar: true,
    });
    expect(dashSearchOpenHtml).toContain('id="dash-search"');
  });

  it('renders pure Master-Detail clickable cards across Accounts, Credit Cards, and Stocks sub-tabs without inline button docks', () => {
    const s = createFutuMultiCurrencyState();
    s.creditCards.push({
      id: 'card_vs',
      bank: '滙豐銀行 HSBC',
      name: 'HSBC Visa Signature',
      last4: '2196',
      limit: 88000,
      statementDay: 21,
      dueDay: 15,
      billedAmount: 194,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈',
      baseRate: 0.016,
      hkdPerMile: 0,
      rules: [],
    });
    s.holdings.push({
      ticker: '0288.HK',
      name: '萬洲國際',
      shares: 500,
      avgCost: 8.11,
      weightedAvgCost: 8.11,
      dilutedBreakevenPrice: 8.11,
      currentPrice: 6.92,
      currency: 'HKD',
      accountId: 'acc_futu',
      costBasisHKD: 4055,
      costBasisFxRate: 1,
    });

    // Accounts tab: whole card clickable, zero inline footer action buttons
    s.assetsSubTab = 'accounts';
    const accHtml = renderAssetsView(s);
    expect(accHtml).toContain('asset-card-clickable');
    expect(accHtml).toContain('data-edit-account="acc_futu"');
    expect(accHtml).not.toContain('data-filter-account="acc:acc_futu"');
    expect(accHtml).not.toContain('data-open-reconcile="acc:acc_futu"');

    // Cards tab: pure Apple Wallet card tile with full-width title row, utilization bar, total debt & Sort button
    s.creditCards.push({
      id: 'card_mmpower',
      bank: '恒生銀行 Hang Seng',
      name: 'MMPOWER World Mastercard',
      last4: '7176',
      limit: 110000,
      statementDay: 18,
      dueDay: 13,
      billedAmount: 100000,
      unbilledAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 0,
      rewardUnit: '現金回贈',
      baseRate: 0.004,
      hkdPerMile: 0,
      rules: [],
    });
    s.assetsSubTab = 'cards';
    const cardsHtml = renderAssetsView(s);
    expect(cardsHtml).toContain('credit-card-tile card-clickable');
    expect(cardsHtml).toContain('data-edit-card="card_vs"');
    expect(cardsHtml).toContain('cc-title-row');
    expect(cardsHtml).toContain('>Visa Signature</span>');
    expect(cardsHtml).toContain('•••• 2196');
    expect(cardsHtml).toContain('現時結欠');
    expect(cardsHtml).toContain('結單應繳結欠');
    expect(cardsHtml).toContain('cc-util-row');
    expect(cardsHtml).toContain('cc-util-fill warn');
    expect(cardsHtml).toContain('可用信用額');
    expect(cardsHtml).toContain('截數日 18 號 · 還款日 13 號');
    expect(cardsHtml).toContain('cc-footer-row');
    expect(cardsHtml).toContain('總結欠');
    expect(cardsHtml).toContain('data-action="open-sort-cards"');
    expect(cardsHtml).not.toContain('cc-dock');
    expect(cardsHtml).not.toContain('data-quick-card-tx=');
    expect(cardsHtml).not.toContain('data-lock-statement=');

    // Custom credit card reordering preserves all cards safely
    const reordered = reorderCreditCards(s.creditCards, ['card_mmpower', 'nonexistent', 'card_vs']);
    expect(reordered.map((c) => c.id)).toEqual(['card_mmpower', 'card_vs']);
    const partial = reorderCreditCards(s.creditCards, ['card_mmpower']);
    expect(partial.map((c) => c.id)).toEqual(['card_mmpower', 'card_vs']);

    // Stocks tab: 2-column portfolio-hero & pure clickable holding cards without inline action buttons
    s.assetsSubTab = 'stocks';
    const stocksHtml = renderAssetsView(s);
    expect(stocksHtml).toContain('portfolio-hero');
    expect(stocksHtml).toContain('portfolio-sub-grid');
    expect(stocksHtml).toContain('data-edit-holding="0288.HK|acc_futu"');
    expect(stocksHtml).not.toContain('data-zero-holding=');
    expect(stocksHtml).not.toContain('data-open-split=');
  });

  it('parses Hong Kong bank, Octopus (Wallet), PayMe, AlipayHK & overseas JPY notifications accurately', () => {
    const s = createEmptyState();
    s.accounts.push(
      { id: 'acc_oct', name: '八達通 Octopus', type: 'wallet', currency: 'HKD', balance: 500 },
      { id: 'acc_payme', name: 'PayMe', type: 'wallet', currency: 'HKD', balance: 800 },
      { id: 'acc_alipay', name: 'AlipayHK', type: 'wallet', currency: 'HKD', balance: 300 }
    );
    s.creditCards.push(
      {
        id: 'card_red',
        bank: '滙豐銀行 HSBC',
        name: 'Red 信用卡',
        last4: '3941',
        limit: 65000,
        statementDay: 19,
        dueDay: 14,
        billedAmount: 0,
        unbilledAmount: 0,
        prepaidBalance: 0,
        rebateBalance: 0,
        milesBalance: 0,
        rewardUnit: '現金回贈',
        baseRate: 0.004,
        hkdPerMile: 0,
        rules: [],
      },
      {
        id: 'card_vs',
        bank: '滙豐銀行 HSBC',
        name: 'Visa Signature',
        last4: '2196',
        limit: 88000,
        statementDay: 21,
        dueDay: 15,
        billedAmount: 0,
        unbilledAmount: 0,
        prepaidBalance: 0,
        rebateBalance: 0,
        milesBalance: 0,
        rewardUnit: '現金回贈',
        baseRate: 0.004,
        hkdPerMile: 0,
        rules: [],
      }
    );

    const hsbc = parsePaymentNotificationText('HSBC HK: 你的尾號 3941 信用卡於 STARBUCKS COFFEE 簽帳 HKD 48.00', s);
    expect(hsbc.amount).toBe(48);
    expect(hsbc.currency).toBe('HKD');
    expect(hsbc.txType).toBe('expense');
    expect(hsbc.matchedCardId).toBe('card_red');
    expect(hsbc.merchant.toUpperCase()).toContain('STARBUCKS');
    expect(hsbc.suggestedCategory).toBe('飲食');

    const jpy = parsePaymentNotificationText('HSBC HK: Card ending 2196 spent JPY 3,200 at DON QUIJOTE', s);
    expect(jpy.amount).toBe(3200);
    expect(jpy.currency).toBe('JPY');
    expect(jpy.matchedCardId).toBe('card_vs');
    expect(jpy.merchant.toUpperCase()).toContain('DON QUIJOTE');
    expect(jpy.suggestedCategory).toBe('日常');

    const oct = parsePaymentNotificationText('銀包 · 八達通已扣除 HK$24.50 · 港鐵 MTR', s);
    expect(oct.amount).toBe(24.5);
    expect(oct.currency).toBe('HKD');
    expect(oct.matchedAccountId).toBe('acc_oct');
    expect(oct.suggestedCategory).toBe('交通');

    const paymeOut = parsePaymentNotificationText('PayMe: 你已支付 HK$68.00 給 譚仔三哥', s);
    expect(paymeOut.amount).toBe(68);
    expect(paymeOut.txType).toBe('expense');
    expect(paymeOut.matchedAccountId).toBe('acc_payme');
    expect(paymeOut.merchant).toContain('譚仔');
    expect(paymeOut.suggestedCategory).toBe('飲食');

    const paymeIn = parsePaymentNotificationText('PayMe: 你收到來自 Chan Tai Man 的 HK$200.00', s);
    expect(paymeIn.amount).toBe(200);
    expect(paymeIn.txType).toBe('income');
    expect(paymeIn.matchedAccountId).toBe('acc_payme');

    const alipay = parsePaymentNotificationText('AlipayHK：你已成功付款 HK$132.80 予 百佳超級市場', s);
    expect(alipay.amount).toBe(132.8);
    expect(alipay.matchedAccountId).toBe('acc_alipay');
    expect(alipay.merchant).toContain('百佳');
    expect(alipay.suggestedCategory).toBe('日常');
  });
});
