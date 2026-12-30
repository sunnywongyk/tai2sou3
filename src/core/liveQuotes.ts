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
  source: 'qt.gtimg.cn' | 'yahoo-chart-v8';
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

/**
 * Maps a normalized ticker to Yahoo Finance v8 chart symbol format (supports HK, US, CN, EU, UK, JP, SG, AU, CA).
 */
export function toYahooQuoteSymbol(rawTicker: string): string | null {
  const norm = normalizeTicker(rawTicker);
  if (!norm) return null;
  if (norm.endsWith('.HK')) {
    const digits = norm.slice(0, -3).replace(/^0+/, '') || '0';
    if (!/^\d{1,5}$/.test(digits)) return null;
    return `${digits.padStart(4, '0')}.HK`;
  }
  if (/\.(SS|SZ|SW|DE|L|T|SI|AX|TO|PA|AS|MI|MC|KS|TW)$/.test(norm)) {
    return norm;
  }
  if (/^[A-Z0-9]+([.-][A-Z0-9]+)?$/.test(norm)) {
    return norm.replace(/\./g, '-');
  }
  return null;
}

export function parseYahooChartPayload(ticker: string, payload: unknown): LiveStockQuote | null {
  if (!payload || typeof payload !== 'object') return null;
  const chart = (payload as { chart?: { result?: Array<{ meta?: Record<string, unknown> }> } }).chart;
  const meta = chart?.result?.[0]?.meta;
  if (!meta) return null;
  const rawPrice = Number(meta.regularMarketPrice ?? meta.previousClose ?? meta.chartPreviousClose);
  if (!Number.isFinite(rawPrice) || !(rawPrice > 0)) return null;
  const rawPrev = Number(meta.chartPreviousClose ?? meta.previousClose);
  const info = getTickerInfo(ticker);
  const rawName = normalizeStockNameToTraditionalHK(String(meta.shortName || meta.longName || '').trim());
  const rawCcy = String(meta.currency || info.currency || 'USD').toUpperCase();
  const tsNum = Number(meta.regularMarketTime);
  const quoteTime = Number.isFinite(tsNum) && tsNum > 0 ? new Date(tsNum * 1000).toISOString() : undefined;
  return {
    ticker,
    price: Number(rawPrice.toFixed(4)),
    prevClose: Number.isFinite(rawPrev) && rawPrev > 0 ? Number(rawPrev.toFixed(4)) : undefined,
    name: rawName && rawName.toUpperCase() !== ticker ? rawName : undefined,
    currency: rawCcy,
    quoteTime,
    source: 'yahoo-chart-v8',
  };
}

function decodeQuoteResponse(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('gbk').decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

const SIMPLIFIED_TO_HK_TRAD_MAP: Record<string, string> = {
  银: '銀', 集: '集', 团: '團', 控: '控', 汇: '滙', 丰: '豐', 腾: '騰', 讯: '訊',
  国: '國', 华: '華', 业: '業', 产: '產', 发: '發', 实: '實', 网: '網', 云: '雲',
  东: '東', 亚: '亞', 马: '馬', 龙: '龍', 广: '廣', 万: '萬', 达: '達', 联: '聯',
  资: '資', 财: '財', 险: '險', 铁: '鐵', 矿: '礦', 钢: '鋼', 气: '氣', 药: '藥',
  医: '醫', 疗: '療', 机: '機', 软: '軟', 体: '體', 乐: '樂', 视: '視', 频: '頻',
  购: '購', 卖: '賣', 买: '買', 兑: '兌', 红: '紅', 蓝: '藍', 绿: '綠', 黄: '黃',
  长: '長', 兴: '興', 创: '創', 优: '優', 领: '領', 宝: '寶', 贝: '貝', 风: '風',
  飞: '飛', 车: '車', 轮: '輪', 运: '運', 输: '輸', 贸: '貿', 饮: '飲', 饭: '飯',
  装: '裝', 饰: '飾', 设: '設', 备: '備', 环: '環', 洁: '潔', 净: '淨', 阳: '陽',
  电: '電', 务: '務', 筑: '築', 湾: '灣', 岛: '島', 农: '農', 粮: '糧', 贵: '貴',
  宁: '寧', 时: '時', 携: '攜', 鹏: '鵬', 来: '來', 极: '極', 赛: '賽', 问: '問',
  为: '為', 际: '際', 迈: '邁', 爱: '愛', 尔: '爾', 顺: '順', 韵: '韻', 捞: '撈',
  胜: '勝', 润: '潤', 双: '雙', 师: '師', 统: '統', 铺: '鋪', 锂: '鋰', 齐: '齊',
  邮: '郵', 储: '儲', 寿: '壽', 众: '眾', 诚: '誠', 卫: '衛', 莱: '萊', 锋: '鋒',
  硕: '碩', 托: '託', 债: '債', 货: '貨', 权: '權', 证: '證', 数: '數', 价: '價',
  标: '標', 纳: '納', 伟: '偉', 苹: '蘋', 逊: '遜', 导: '導', 麦: '麥', 当: '當',
  劳: '勞', 玛: '瑪', 礼: '禮', 辉: '輝', 强: '強', 积: '積', 诺: '諾', 轩: '軒',
  欧: '歐',
};

/**
 * Converts common Simplified Chinese financial characters from external quote feeds into Hong Kong Traditional Chinese.
 */
export function normalizeStockNameToTraditionalHK(rawName: string): string {
  const input = String(rawName || '').trim();
  if (!input) return '';
  let out = '';
  for (const ch of input) {
    out += SIMPLIFIED_TO_HK_TRAD_MAP[ch] || ch;
  }
  return out;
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

    const rawName = normalizeStockNameToTraditionalHK(String(fields[1] || '').trim());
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
 * Batch fetches live / latest delayed stock quotes via Tencent Finance primary endpoint,
 * with automatic fallback to Yahoo Finance Chart v8 for failed or global (.SW/.DE/.L/.T/.SI) tickers.
 */
export async function fetchLiveStockQuotes(
  rawTickers: string[],
  fetchImpl: typeof fetch = globalThis.fetch,
  opts?: { bypassCache?: boolean; timeoutMs?: number; disableFallback?: boolean }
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
  const tencentUnsupported: string[] = [];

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
      tencentUnsupported.push(ticker);
      continue;
    }
    toFetch.push({ ticker, key });
  }

  if (toFetch.length === 0 && tencentUnsupported.length === 0) {
    return { quotes, unsupported, failed };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      quotes,
      unsupported: tencentUnsupported,
      failed: toFetch.map((x) => x.ticker),
      networkError: '目前環境不支援網絡請求',
    };
  }

  const chunkSize = 35;
  let hadNetworkFailure = false;
  const primaryFailed: string[] = [];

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
        chunk.forEach((item) => primaryFailed.push(item.ticker));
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
          primaryFailed.push(item.ticker);
        }
      }
    } catch {
      hadNetworkFailure = true;
      chunk.forEach((item) => primaryFailed.push(item.ticker));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Secondary fallback via Yahoo Finance Chart v8 for primary failures & global markets (.SW/.DE/.L/.T/.SI)
  const fallbackPool = [
    ...primaryFailed.map((ticker) => ({ ticker, wasUnsupported: false })),
    ...tencentUnsupported.map((ticker) => ({ ticker, wasUnsupported: true })),
  ];

  if (!opts?.disableFallback && fallbackPool.length > 0) {
    const fallbackTimeout = Math.min(timeoutMs, 5000);
    const concurrency = 4;
    for (let i = 0; i < fallbackPool.length; i += concurrency) {
      const batch = fallbackPool.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async ({ ticker, wasUnsupported }) => {
          const ySym = toYahooQuoteSymbol(ticker);
          if (!ySym) {
            if (wasUnsupported) unsupported.push(ticker);
            else failed.push(ticker);
            return;
          }
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?interval=1d&range=2d`;
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = controller ? setTimeout(() => controller.abort(), fallbackTimeout) : null;
          try {
            const res = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
            if (!res.ok) {
              if (wasUnsupported) unsupported.push(ticker);
              else failed.push(ticker);
              return;
            }
            const json = await res.json();
            const hit = parseYahooChartPayload(ticker, json);
            if (hit) {
              quotes.set(ticker, hit);
              quoteCache.set(ticker, { quote: hit, expiresAt: Date.now() + QUOTE_CACHE_TTL_MS });
            } else if (wasUnsupported) {
              unsupported.push(ticker);
            } else {
              failed.push(ticker);
            }
          } catch {
            if (wasUnsupported) unsupported.push(ticker);
            else failed.push(ticker);
          } finally {
            if (timer) clearTimeout(timer);
          }
        })
      );
    }
  } else {
    failed.push(...primaryFailed);
    unsupported.push(...tencentUnsupported);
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

  const nowIso = new Date().toISOString();
  let updatedCount = 0;
  let unchangedCount = 0;

  for (const h of activeHoldings) {
    const norm = normalizeTicker(h.ticker);
    const quote = res.quotes.get(norm);
    if (!quote) continue;

    // Prefer our local Traditional Chinese dictionary, else use normalized fetched name if holding only had ticker code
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
      const upd = updateHoldingPrice(state, h.ticker, h.accountId, quote.price, {
        prevClose: quote.prevClose,
        quoteUpdatedAt: nowIso,
      });
      if (upd.ok) updatedCount++;
    } else {
      if (quote.prevClose && quote.prevClose > 0) h.prevClose = quote.prevClose;
      h.quoteUpdatedAt = nowIso;
      unchangedCount++;
    }
  }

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
