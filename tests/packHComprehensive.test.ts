import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  commitTransaction,
  createEmptyState,
  editTransaction,
  recalibrateNetWorthHistory,
} from '../src/core/ledger.ts';
import { localizeToastForEnglish } from '../src/core/i18n.ts';
import {
  normalizeStockNameToTraditionalHK,
  parseTencentQuotePayload,
  syncAllHoldingPrices,
  toTencentQuoteKey,
} from '../src/core/liveQuotes.ts';
import { parsePaymentNotificationText } from '../src/core/notificationParser.ts';
import { LedgerStorage } from '../src/core/storage.ts';
import { APP_SEMVER, APP_VERSION } from '../src/core/version.ts';

describe('Pack H — Edit Parity, Core Error i18n, Net Worth Recalibration, Quotes & Storage Resilience', () => {
  it('uses unified APP_VERSION across newly created ledgers', () => {
    const state = createEmptyState();
    expect(state.appVersion).toBe(APP_VERSION);
    expect(APP_VERSION).toContain(APP_SEMVER);
  });

  it('translates all core ledger, recurring, crypto, and FX validation errors cleanly into English (0 CJK)', () => {
    const coreErrors = [
      '請輸入有效名稱、正數金額與下次入帳日期',
      '請輸入至少 1 次的有效重覆次數',
      '結束日期必須有效且不能早於下次入帳日期',
      '找不到指定的戶口',
      '退款不可超過原消費尚可退回上限（$120.50）',
      '找不到此交易紀錄',
      '持倉調整紀錄不可直接修改，請重新編輯持倉',
      '交易日期無效',
      '回贈抵銷金額不可為負數',
      '外幣原幣金額與匯率必須大於零',
      '交易金額必須大於零',
      '實付金額與回贈抵銷金額不可同時為零或負數',
      '此消費已連結 $50.00 退款，金額不可低於已退款總額',
      '請選擇有效的非貸款戶口',
      '所選信用卡不存在',
      '回贈兌換金額必須大於零',
      '套現金額必須大於手續費（$35.00）',
      '套現手續費不可為負數',
      '轉出或轉入戶口無效',
      '同戶口轉帳必須選擇不同幣種（戶口內換匯）',
      '轉帳金額必須大於零',
      '還款金額必須大於零',
      '還款金額、扣款戶口或信用卡無效',
      '套現金額、信用卡或入帳戶口無效',
      '貸款本金與利息總和必須等於還款總額',
      '償還本金不可超過貸款結欠',
      '後續交易依賴此紀錄，未能刪除',
      '此戶口仍有財務交易紀錄引用，請先處理相關交易後再刪除。',
      '此證券戶口仍有未清空持倉，請先清倉或歸零後再刪除。',
      '此信用卡仍有財務交易紀錄引用，請先處理相關交易後再刪除。',
      '此信用卡仍有進行中的免息分期，請先提早清還或取消後再刪除。',
      '分類「Travel」已存在',
      '加密密碼至少需要 4 個字元',
      '密碼錯誤或加密檔案已損毀',
      '備份完整性校驗失敗（SHA-256 不符）',
      '主備匯率服務暫時無法連線，已維持現有離線匯率',
      '此交易位於已鎖定對帳期間（2026-03-31 或之前），如需修改請先於設定解除鎖定。',
    ];
    for (const zh of coreErrors) {
      const en = localizeToastForEnglish(zh);
      expect(en, `Untranslated CJK leaked for: ${zh}`).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('supports full edit parity for repay, cashout, stock, and cross-FX transfer notes', () => {
    const state = createEmptyState();
    state.accounts.push(
      { id: 'bank_1', name: 'HSBC', type: 'bank', currency: 'HKD', balance: 20000 },
      { id: 'bank_2', name: 'BOCHK', type: 'bank', currency: 'HKD', balance: 15000 },
      {
        id: 'brk_1',
        name: 'Futu',
        type: 'broker',
        currency: 'HKD',
        balance: 50000,
        currencyBalances: { HKD: 50000, USD: 5000 },
      },
      {
        id: 'brk_2',
        name: 'IBKR',
        type: 'broker',
        currency: 'USD',
        balance: 8000,
        currencyBalances: { USD: 8000, HKD: 10000 },
      }
    );
    state.creditCards.push(
      {
        id: 'card_1',
        name: 'Red Card',
        bank: 'HSBC',
        limit: 50000,
        statementDay: 15,
        dueDay: 5,
        rewardUnit: '獎賞錢',
        fxFeeRate: 0.0195,
        unbilledAmount: 3000,
        billedAmount: 2000,
        prepaidBalance: 0,
        rebateBalance: 0,
        rules: [],
      },
      {
        id: 'card_2',
        name: 'Simply Cash',
        bank: 'SCB',
        limit: 50000,
        statementDay: 20,
        dueDay: 10,
        rewardUnit: '現金回贈',
        fxFeeRate: 0.0195,
        unbilledAmount: 1000,
        billedAmount: 4000,
        prepaidBalance: 0,
        rebateBalance: 0,
        rules: [],
      }
    );

    // 1. Repay edit: switch bank_1 -> bank_2 and card_1 -> card_2
    expect(
      commitTransaction(state, {
        id: 'tx_rep',
        date: '2026-05-01',
        type: 'repay',
        title: '繳付 Red Card 卡數',
        category: '卡數還款',
        amountHKD: 1500,
        accountRef: 'acc:bank_1',
        accountName: 'HSBC',
        fromAccountId: 'bank_1',
        cardId: 'card_1',
      }).ok
    ).toBe(true);
    expect(state.accounts.find((a) => a.id === 'bank_1')?.balance).toBe(18500);
    expect(state.creditCards.find((c) => c.id === 'card_1')?.billedAmount).toBe(500);

    const repEdit = editTransaction(state, 'tx_rep', {
      fromAccountId: 'bank_2',
      cardId: 'card_2',
      amountHKD: 2500,
    });
    expect(repEdit.ok).toBe(true);
    expect(state.accounts.find((a) => a.id === 'bank_1')?.balance).toBe(20000);
    expect(state.accounts.find((a) => a.id === 'bank_2')?.balance).toBe(12500);
    expect(state.creditCards.find((c) => c.id === 'card_1')?.billedAmount).toBe(2000);
    expect(state.creditCards.find((c) => c.id === 'card_2')?.billedAmount).toBe(1500);

    // 2. Cashout edit: switch card_1 -> card_2, destination bank_1 -> bank_2, fee 50 -> 80
    expect(
      commitTransaction(state, {
        id: 'tx_co',
        date: '2026-05-02',
        type: 'cashout',
        title: '信用卡套現',
        category: '套現',
        amountHKD: 2000,
        feeHKD: 50,
        netCashAmt: 1950,
        accountRef: 'card:card_1',
        accountName: 'Red Card',
        cardId: 'card_1',
        destinationAccountId: 'bank_1',
      }).ok
    ).toBe(true);
    const coEdit = editTransaction(state, 'tx_co', {
      cardId: 'card_2',
      destinationAccountId: 'bank_2',
      amountHKD: 3000,
      feeHKD: 80,
    });
    expect(coEdit.ok).toBe(true);
    expect(state.accounts.find((a) => a.id === 'bank_1')?.balance).toBe(20000);
    expect(state.accounts.find((a) => a.id === 'bank_2')?.balance).toBe(12500 + 2920);
    expect(state.creditCards.find((c) => c.id === 'card_1')?.unbilledAmount).toBe(3000);
    expect(state.creditCards.find((c) => c.id === 'card_2')?.unbilledAmount).toBe(4000);

    // 3. Stock edit: switch broker brk_1 -> brk_2 and USD cash pocket
    expect(
      commitTransaction(state, {
        id: 'tx_stk',
        date: '2026-05-03',
        type: 'stock',
        stockAction: 'buy',
        ticker: 'AAPL',
        stockName: 'Apple',
        accountId: 'brk_1',
        accountRef: 'acc:brk_1',
        accountCurrency: 'USD',
        shares: 10,
        price: 200,
        feeOrig: 2,
        originalCurrency: 'USD',
        txFxRate: 7.8,
        amountHKD: 15615.6,
        title: 'Buy AAPL',
        category: '投資',
      }).ok
    ).toBe(true);
    expect(state.accounts.find((a) => a.id === 'brk_1')?.currencyBalances?.USD).toBe(2998);
    const stkEdit = editTransaction(state, 'tx_stk', {
      stockAccountId: 'brk_2',
      accountCurrency: 'USD',
      shares: 5,
      price: 200,
      feeOrig: 1,
    });
    expect(stkEdit.ok).toBe(true);
    expect(state.accounts.find((a) => a.id === 'brk_1')?.currencyBalances?.USD).toBe(5000);
    expect(state.accounts.find((a) => a.id === 'brk_2')?.currencyBalances?.USD).toBe(6999);
    expect(state.holdings.find((h) => h.ticker === 'AAPL' && h.accountId === 'brk_2')?.shares).toBe(5);

    // 4. Cross-FX transfer edit automatically updates implied FX note
    expect(
      commitTransaction(state, {
        id: 'tx_fx',
        date: '2026-05-04',
        type: 'transfer',
        title: '倉內換匯：Futu (HKD → USD)',
        category: '貨幣兌換',
        amountHKD: 7800,
        accountRef: 'acc:brk_1',
        accountName: 'Futu',
        fromAccountId: 'brk_1',
        toAccountId: 'brk_1',
        fromCurrency: 'HKD',
        toCurrency: 'USD',
        fromAmount: 7800,
        toAmount: 1000,
        note: '實際匯率：1 USD = 7.8000 HKD',
      }).ok
    ).toBe(true);
    const fxEdit = editTransaction(state, 'tx_fx', {
      amountHKD: 7850,
      toAmount: 1000,
    });
    expect(fxEdit.ok).toBe(true);
    expect(state.transactions.find((t) => t.id === 'tx_fx')?.note).toContain('7.8500');
  });

  it('recalibrates historical netWorthHistory accurately after backdated transaction edits', () => {
    const state = createEmptyState();
    state.accounts.push({ id: 'bank_main', name: 'HSBC', type: 'bank', currency: 'HKD', balance: 10000 });
    commitTransaction(state, {
      id: 'tx_m1',
      date: '2026-03-10',
      type: 'income',
      title: 'Salary',
      category: '薪金',
      amountHKD: 20000,
      accountRef: 'acc:bank_main',
      accountName: 'HSBC',
    });
    commitTransaction(state, {
      id: 'tx_m2',
      date: '2026-04-15',
      type: 'expense',
      title: 'Rent',
      category: '家居',
      amountHKD: 5000,
      accountRef: 'acc:bank_main',
      accountName: 'HSBC',
    });
    // Simulate stale historical point before a backdated edit
    state.netWorthHistory = [{ date: '2026-03-31', netWorthHKD: 99999, liquidHKD: 99999, stockHKD: 0, debtHKD: 0 }];
    editTransaction(state, 'tx_m1', { amountHKD: 25000 });

    const cal = recalibrateNetWorthHistory(state, '2026-04-30');
    expect(cal.points).toBeGreaterThanOrEqual(2);
    const marPt = state.netWorthHistory.find((p) => p.date === '2026-03-31');
    const aprPt = state.netWorthHistory.find((p) => p.date === '2026-04-30');
    expect(marPt?.netWorthHKD).toBe(35000);
    expect(aprPt?.netWorthHKD).toBe(30000);
  });

  it('parses HK/US/A-share live quotes, converts Simplified Chinese names, and flags unsupported European tickers', async () => {
    expect(toTencentQuoteKey('700.HK')).toBe('r_hk00700');
    expect(toTencentQuoteKey('AAPL')).toBe('usAAPL');
    expect(toTencentQuoteKey('600519.SS')).toBe('sh600519');
    expect(toTencentQuoteKey('NESN.SW')).toBeNull();
    expect(normalizeStockNameToTraditionalHK('腾讯控股')).toBe('騰訊控股');

    const payload =
      'v_r_hk00700="100~腾讯控股~00700~412.60~408.20~410.00";' +
      'v_usAAPL="200~苹果~AAPL.OQ~215.40~212.10~213.00";';
    const keyMap = new Map([
      ['r_hk00700', '0700.HK'],
      ['usAAPL', 'AAPL'],
    ]);
    const parsed = parseTencentQuotePayload(payload, keyMap);
    expect(parsed.get('0700.HK')?.price).toBe(412.6);
    expect(parsed.get('0700.HK')?.name).toBe('騰訊控股');
    expect(parsed.get('AAPL')?.price).toBe(215.4);

    const state = createEmptyState();
    state.holdings.push(
      { ticker: '0700.HK', name: '騰訊', shares: 100, avgCost: 350, currentPrice: 380, currency: 'HKD', accountId: 'brk' },
      { ticker: 'NESN.SW', name: 'Nestle', shares: 10, avgCost: 90, currentPrice: 92, currency: 'CHF', accountId: 'brk' }
    );
    const fakeFetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode(payload).buffer,
    })) as unknown as typeof fetch;

    const syncRes = await syncAllHoldingPrices(state, fakeFetch);
    expect(syncRes.ok).toBe(true);
    expect(syncRes.updatedCount).toBe(1);
    expect(syncRes.unsupportedTickers).toContain('NESN.SW');
    expect(state.holdings.find((h) => h.ticker === '0700.HK')?.currentPrice).toBe(412.6);
  });

  it('parses Hong Kong bank SMS and Apple Pay notifications accurately', () => {
    const state = createEmptyState();
    state.creditCards.push({
      id: 'c_hsbc',
      name: 'HSBC Red Card',
      bank: 'HSBC',
      limit: 50000,
      statementDay: 15,
      dueDay: 5,
      rewardUnit: '獎賞錢',
      fxFeeRate: 0.0195,
      unbilledAmount: 0,
      billedAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      rules: [],
    });
    const parsed1 = parsePaymentNotificationText(
      'HSBC: You spent HKD 128.50 at STARBUCKS CENTRAL with your HSBC Red Card on 2026-05-10.',
      state
    );
    expect(parsed1?.amount).toBe(128.5);
    expect(parsed1?.currency).toBe('HKD');
    expect(parsed1?.matchedCardId).toBe('c_hsbc');

    const parsed2 = parsePaymentNotificationText('已以 Apple Pay 於 大家樂 消費 HK$56.00', state);
    expect(parsed2?.amount).toBe(56);
    expect(parsed2?.currency).toBe('HKD');
  });

  it('falls back cleanly to IndexedDB when localStorage throws QuotaExceededError', async () => {
    const storage = new LedgerStorage();
    const state = createEmptyState();
    state.accounts.push({ id: 'acc_q', name: 'HSBC', type: 'bank', currency: 'HKD', balance: 8888 });

    const g = globalThis as unknown as { localStorage?: Storage };
    const origLs = g.localStorage;
    g.localStorage = {
      length: 0,
      clear: () => undefined,
      key: () => null,
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };
    try {
      const ok = await storage.save(state, { allowEmptyOverwrite: true });
      expect(ok).toBe(true);
      const loaded = await storage.loadRaw();
      expect(loaded.raw).toContain('8888');
    } finally {
      if (origLs) g.localStorage = origLs;
      else delete g.localStorage;
    }
  });
});
