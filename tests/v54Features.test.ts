import { describe, expect, it } from 'vitest';
import { createEmptyState, registerBaseAccount } from '../src/core/ledger.ts';
import { addInitialHoldingsToBrokerAccount, sortAccountsByType } from '../src/core/accountCatalog.ts';
import {
  clearStockQuoteCache,
  fetchLiveStockQuotes,
  parseTencentQuotePayload,
  syncAllHoldingPrices,
  toTencentQuoteKey,
} from '../src/core/liveQuotes.ts';
import { lookupStockName } from '../src/core/stocks.ts';
import { renderAssetsView } from '../src/ui/views/assetsView.ts';

function makeMockFetch(bodyUtf8: string, status = 200): typeof fetch {
  const bytes = new TextEncoder().encode(bodyUtf8);
  return (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    }) as Response) as typeof fetch;
}

describe('v5.4 UX, Account Sorting, Note Display & Live Stock Quotes', () => {
  it('maps HK, US, and China A-share tickers to Tencent quote keys and flags unsupported markets', () => {
    expect(toTencentQuoteKey('5')).toBe('r_hk00005');
    expect(toTencentQuoteKey('0700.HK')).toBe('r_hk00700');
    expect(toTencentQuoteKey('2800')).toBe('r_hk02800');
    expect(toTencentQuoteKey('NVDA')).toBe('usNVDA');
    expect(toTencentQuoteKey('BRK-B')).toBe('usBRK.B');
    expect(toTencentQuoteKey('600519.SS')).toBe('sh600519');
    expect(toTencentQuoteKey('000001.SZ')).toBe('sz000001');
    expect(toTencentQuoteKey('NESN.SW')).toBeNull();
    expect(toTencentQuoteKey('7203.T')).toBeNull();
  });

  it('parses Tencent quote payload with latest price and prevClose fallback', () => {
    const payload = [
      'v_r_hk00700="100~Tencent~00700~359.500~360.000~358.000~1000";',
      'v_usNVDA="200~NVIDIA~NVDA.OQ~0.00~141.83~140.00~5000";',
    ].join('\n');
    const keyMap = new Map([
      ['r_hk00700', '0700.HK'],
      ['usNVDA', 'NVDA'],
    ]);
    const parsed = parseTencentQuotePayload(payload, keyMap);
    expect(parsed.get('0700.HK')?.price).toBe(359.5);
    expect(parsed.get('NVDA')?.price).toBe(141.83);
  });

  it('syncs all active holdings across multiple brokers in one click and reports unsupported markets', async () => {
    clearStockQuoteCache();
    const state = createEmptyState();
    const futu = { id: 'acc_futu', name: '富途證券 Futu', type: 'broker' as const, balance: 10000, currency: 'HKD' };
    const ibkr = { id: 'acc_ibkr', name: '盈透證券 IBKR', type: 'broker' as const, balance: 2000, currency: 'USD' };
    state.accounts.push(futu, ibkr);
    registerBaseAccount(state, futu);
    registerBaseAccount(state, ibkr);

    addInitialHoldingsToBrokerAccount(state, futu.id, [
      { ticker: '0700.HK', shares: 100, avgCost: 300, currentPrice: 300 },
      { ticker: '0019.HK', name: '0019.HK', shares: 500, avgCost: 60, currentPrice: 60 },
    ]);
    addInitialHoldingsToBrokerAccount(state, ibkr.id, [
      { ticker: 'NVDA', shares: 10, avgCost: 100, currentPrice: 100 },
      { ticker: 'NESN.SW', shares: 5, avgCost: 90, currentPrice: 90 },
    ]);

    const mockFetch = makeMockFetch(
      [
        'v_r_hk00700="100~Tencent~00700~388.200~385.000~386.000";',
        'v_r_hk00019="100~Swire A~00019~68.500~68.000~68.100";',
        'v_usNVDA="200~NVIDIA~NVDA.OQ~145.60~142.00~143.00";',
      ].join('\n')
    );

    const res = await syncAllHoldingPrices(state, mockFetch);
    expect(res.ok).toBe(true);
    expect(res.updatedCount).toBe(3);
    expect(res.unsupportedTickers).toEqual(['NESN.SW']);
    expect(state.stockQuotesUpdatedAt).toBeTruthy();

    expect(state.holdings.find((h) => h.ticker === '0700.HK')?.currentPrice).toBe(388.2);
    expect(state.holdings.find((h) => h.ticker === '0019.HK')?.currentPrice).toBe(68.5);
    expect(state.holdings.find((h) => h.ticker === '0019.HK')?.name).toBe('太古股份公司A');
    expect(state.holdings.find((h) => h.ticker === 'NVDA')?.currentPrice).toBe(145.6);
    expect(state.holdings.find((h) => h.ticker === 'NESN.SW')?.currentPrice).toBe(90);
  });

  it('handles offline / HTTP failure gracefully during live stock quote fetch', async () => {
    clearStockQuoteCache();
    const res = await fetchLiveStockQuotes(['0700.HK'], makeMockFetch('', 503), { bypassCache: true });
    expect(res.quotes.size).toBe(0);
    expect(res.failed).toEqual(['0700.HK']);
    expect(res.networkError).toBeTruthy();
  });

  it('sorts accounts strictly by canonical type order and renders Account.note on its own small line without polluting bank name', () => {
    const state = createEmptyState();
    state.accounts.push(
      { id: 'a_loan', name: '私人貸款', type: 'loan', balance: 50000, currency: 'HKD' },
      { id: 'a_brk', name: '富途證券 Futu', note: '美股長線倉', type: 'broker', balance: 20000, currency: 'USD' },
      { id: 'a_bank', name: '香港上海滙豐銀行 HSBC', note: '出糧戶口', type: 'bank', balance: 80000, currency: 'HKD' },
      { id: 'a_wal', name: '八達通 Octopus', type: 'wallet', balance: 350, currency: 'HKD' },
      { id: 'a_dep', name: 'ZA Bank 定期', type: 'deposit', balance: 100000, currency: 'HKD' }
    );

    const sorted = sortAccountsByType(state.accounts);
    expect(sorted.map((a) => a.type)).toEqual(['bank', 'wallet', 'deposit', 'broker', 'loan']);

    state.assetsSubTab = 'accounts';
    const html = renderAssetsView(state);
    // Bank section appears before Wallet, Deposit, Broker, and Loan
    const bankIdx = html.indexOf('香港上海滙豐銀行 HSBC');
    const walletIdx = html.indexOf('八達通 Octopus');
    const depIdx = html.indexOf('ZA Bank 定期');
    const brokerIdx = html.indexOf('富途證券 Futu');
    const loanIdx = html.indexOf('私人貸款');
    expect(bankIdx).toBeGreaterThan(-1);
    expect(bankIdx).toBeLessThan(walletIdx);
    expect(walletIdx).toBeLessThan(depIdx);
    expect(depIdx).toBeLessThan(brokerIdx);
    expect(brokerIdx).toBeLessThan(loanIdx);

    // Note is displayed separately, never concatenated into the bank name
    expect(html).not.toContain('香港上海滙豐銀行 HSBC · 出糧戶口');
    expect(html).toContain('出糧戶口');
    expect(html).toContain('美股長線倉');
  });

  it('resolves expanded HK & US stock names offline via lookupStockName', () => {
    const state = createEmptyState();
    expect(lookupStockName(state, '19')).toBe('太古股份公司A');
    expect(lookupStockName(state, '0669')).toBe('創科實業');
    expect(lookupStockName(state, '3419.HK')).toBe('A GX 恒指備兌 ETF');
    expect(lookupStockName(state, 'PLTR')).toBe('Palantir');
    expect(lookupStockName(state, 'AMD')).toBe('AMD 超微半導體');
  });
});
