import type { LedgerState } from '../types/ledger.ts';
import { getTickerInfo, lookupStockName, normalizeTicker, rememberStockName } from './stocks.ts';
import { updateHoldingPrice } from './ledger.ts';

export interface LiveStockQuote {
  ticker: string;
  price: number;
  prevClose?: number;
  name?: string;
  currency: string;
  quoteTime?: string;
  source: 'qt.gtimg.cn';
}

export interface LiveStockSyncResult {
  ok: boolean;
  updatedCount: number;
  unchangedCount: number;
  unsupportedTickers: string[];
  failedTickers: string[];
  updatedAt?: string;
  error?: string;
}

const QUOTE_CACHE_TTL_MS = 60_000;
const quoteCache = new Map<string, { quote: LiveStockQuote; expiresAt: number }>();

/**
 * Maps a normalized ticker to Tencent Finance (`qt.gtimg.cn`) symbol format.
 * Supported markets: Hong Kong (.HK), US equities/ETFs, China A-shares (.SS / .SZ).
 * Returns null for unsupported markets (e.g. .SW, .L, .T).
 */
export function toTencentQuoteKey(rawTicker: string): string | null {
  const norm = normalizeTicker(rawTicker);
  if (!norm) return null;

  if (norm.endsWith('.HK')) {
    const digits = norm.slice(0, -3);
    if (/^\d{1,5}$/.test(digits)) {
      return `r_hk${digits.padStart(5, '0')}`;
    }
    return null;
  }

  if (norm.endsWith('.SS')) {
    const digits = norm.slice(0, -3);
    if (/^\d{6}$/.test(digits)) return `sh${digits}`;
    return null;
  }

  if (norm.endsWith('.SZ')) {
    const digits = norm.slice(0, -3);
    if (/^\d{6}$/.test(digits)) return `sz${digits}`;
    return null;
  }

  // Only treat plain US tickers (letters/digits with optional class suffix like BRK.B or BRK-B) as US
  const info = getTickerInfo(norm);
  if (info.market === 'US' && /^[A-Z0-9]+([.-][A-Z0-9]+)?$/.test(norm)) {
    return `us${norm.replace(/-/g, '.')}`;
  }

  return null;
}

function decodeQuoteResponse(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('gbk').decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

export function parseTencentQuotePayload(
  rawText: string,
  keyToTicker: Map<string, string>
): Map<string, LiveStockQuote> {
  const out = new Map<string, LiveStockQuote>();
  const lines = String(rawText || '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const line of lines) {
    const m = line.match(/^v_([^=]+)="([^"]*)"$/);
    if (!m) continue;
    const key = m[1];
    const body = m[2];
    const ticker = keyToTicker.get(key);
    if (!ticker || !body) continue;

    const fields = body.split('~');
    if (fields.length < 5) continue;

    const rawName = String(fields[1] || '').trim();
    const lastPrice = Number(fields[3]);
    const prevClose = Number(fields[4]);
    const price =
      Number.isFinite(lastPrice) && lastPrice > 0
        ? lastPrice
        : Number.isFinite(prevClose) && prevClose > 0
        ? prevClose
        : 0;
    if (!(price > 0)) continue;

    const info = getTickerInfo(ticker);
    const quoteTime = String(fields[30] || '').trim() || undefined;
    out.set(ticker, {
      ticker,
      price: Number(price.toFixed(4)),
      prevClose: Number.isFinite(prevClose) && prevClose > 0 ? Number(prevClose.toFixed(4)) : undefined,
      name: rawName && rawName.toUpperCase() !== ticker ? rawName : undefined,
      currency: info.currency,
      quoteTime,
      source: 'qt.gtimg.cn',
    });
  }

  return out;
}

/**
 * Batch fetches live / latest delayed stock quotes via CORS-enabled Tencent Finance endpoint.
 */
export async function fetchLiveStockQuotes(
  rawTickers: string[],
  fetchImpl: typeof fetch = globalThis.fetch,
  opts?: { bypassCache?: boolean; timeoutMs?: number }
): Promise<{
  quotes: Map<string, LiveStockQuote>;
  unsupported: string[];
  failed: string[];
  networkError?: string;
}> {
  const quotes = new Map<string, LiveStockQuote>();
  const unsupported: string[] = [];
  const failed: string[] = [];
  const now = Date.now();
  const bypassCache = Boolean(opts?.bypassCache);
  const timeoutMs = opts?.timeoutMs ?? 8000;

  const uniqueNorms = [...new Set(rawTickers.map((t) => normalizeTicker(t)).filter(Boolean))];
  const toFetch: Array<{ ticker: string; key: string }> = [];

  for (const ticker of uniqueNorms) {
    if (!bypassCache) {
      const cached = quoteCache.get(ticker);
      if (cached && cached.expiresAt > now) {
        quotes.set(ticker, cached.quote);
        continue;
      }
    }
    const key = toTencentQuoteKey(ticker);
    if (!key) {
      unsupported.push(ticker);
      continue;
    }
    toFetch.push({ ticker, key });
  }

  if (toFetch.length === 0) {
    return { quotes, unsupported, failed };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      quotes,
      unsupported,
      failed: toFetch.map((x) => x.ticker),
      networkError: '目前環境不支援網絡請求',
    };
  }

  const chunkSize = 35;
  let hadNetworkFailure = false;

  for (let i = 0; i < toFetch.length; i += chunkSize) {
    const chunk = toFetch.slice(i, i + chunkSize);
    const keyToTicker = new Map(chunk.map((item) => [item.key, item.ticker]));
    const url = `https://qt.gtimg.cn/q=${chunk.map((item) => encodeURIComponent(item.key)).join(',')}`;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
      if (!res.ok) {
        hadNetworkFailure = true;
        chunk.forEach((item) => failed.push(item.ticker));
        continue;
      }
      const buf = await res.arrayBuffer();
      const text = decodeQuoteResponse(buf);
      const parsed = parseTencentQuotePayload(text, keyToTicker);
      for (const item of chunk) {
        const hit = parsed.get(item.ticker);
        if (hit) {
          quotes.set(item.ticker, hit);
          quoteCache.set(item.ticker, { quote: hit, expiresAt: Date.now() + QUOTE_CACHE_TTL_MS });
        } else {
          failed.push(item.ticker);
        }
      }
    } catch {
      hadNetworkFailure = true;
      chunk.forEach((item) => failed.push(item.ticker));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    quotes,
    unsupported,
    failed,
    networkError: hadNetworkFailure && quotes.size === 0 ? '未能連線取得即時股價，請檢查網絡或稍後再試' : undefined,
  };
}

export async function fetchLiveStockQuote(
  rawTicker: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<LiveStockQuote | null> {
  const norm = normalizeTicker(rawTicker);
  if (!norm) return null;
  const res = await fetchLiveStockQuotes([norm], fetchImpl);
  return res.quotes.get(norm) || null;
}

export function clearStockQuoteCache(): void {
  quoteCache.clear();
}

/**
 * One-click auto-sync for all active stock holdings across all broker accounts.
 * Updates `currentPrice` via `updateHoldingPrice()` and upgrades ticker-only names when available.
 */
export async function syncAllHoldingPrices(
  state: LedgerState,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<LiveStockSyncResult> {
  const activeHoldings = state.holdings.filter((h) => Number(h.shares || 0) > 0);
  if (activeHoldings.length === 0) {
    return {
      ok: false,
      updatedCount: 0,
      unchangedCount: 0,
      unsupportedTickers: [],
      failedTickers: [],
      error: '目前未有持股倉位可更新現價',
    };
  }

  const uniqueTickers = [...new Set(activeHoldings.map((h) => normalizeTicker(h.ticker)))];
  const res = await fetchLiveStockQuotes(uniqueTickers, fetchImpl, { bypassCache: true });

  if (res.networkError && res.quotes.size === 0) {
    return {
      ok: false,
      updatedCount: 0,
      unchangedCount: 0,
      unsupportedTickers: res.unsupported,
      failedTickers: res.failed,
      error: res.networkError,
    };
  }

  let updatedCount = 0;
  let unchangedCount = 0;

  for (const h of activeHoldings) {
    const norm = normalizeTicker(h.ticker);
    const quote = res.quotes.get(norm);
    if (!quote) continue;

    // Prefer our local Traditional Chinese dictionary, else use fetched name if holding only had ticker code
    if (!h.name || h.name.trim().toUpperCase() === norm) {
      const preferredName = lookupStockName(state, norm) || quote.name;
      if (preferredName) {
        h.name = preferredName;
        const baseH = state.financeEngine.base.holdings.find(
          (bh) => normalizeTicker(bh.ticker) === norm && bh.accountId === h.accountId
        );
        if (baseH) baseH.name = preferredName;
        rememberStockName(state, norm, preferredName);
      }
    }

    if (Math.abs(Number(h.currentPrice || 0) - quote.price) >= 0.0001) {
      const upd = updateHoldingPrice(state, h.ticker, h.accountId, quote.price);
      if (upd.ok) updatedCount++;
    } else {
      unchangedCount++;
    }
  }

  const nowIso = new Date().toISOString();
  if (res.quotes.size > 0) {
    state.stockQuotesUpdatedAt = nowIso;
  }

  return {
    ok: res.quotes.size > 0,
    updatedCount,
    unchangedCount,
    unsupportedTickers: res.unsupported,
    failedTickers: res.failed,
    updatedAt: res.quotes.size > 0 ? nowIso : undefined,
    error:
      res.quotes.size === 0
        ? res.unsupported.length > 0
          ? `目前持股市場暫不支援自動報價（${res.unsupported.join('、')}），請手動更新`
          : '未能取得任何有效股價，請檢查股票代號是否正確'
        : undefined,
  };
}
