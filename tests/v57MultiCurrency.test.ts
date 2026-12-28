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
import { renderAssetsView } from '../src/ui/views/assetsView.ts';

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
    const html = renderAssetsView(s, { privacy: false });
    expect(html).toContain('多幣種');
    expect(html).toContain('HKD');
    expect(html).toContain('USD');
    expect(html).toContain('CNY');
    expect(html).toContain('20,000');
    expect(html).toContain('3,000');
    expect(html).toContain('5,000');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('undefined');
  });
});
