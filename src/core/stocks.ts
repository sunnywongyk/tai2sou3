import type { BrokerProfile, Holding } from '../types/ledger.ts';
import { financeMoney, getCurrencyRate } from './money.ts';

export const DEFAULT_BROKERS: BrokerProfile[] = [
  {
    id: 'futu',
    name: '富途牛牛 Futu',
    platformFee: 15,
    minComm: 3,
    commRate: 0.0003,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
    usFeeProfile: {
      configured: true,
      commissionRate: 0,
      perShareFee: 0.0049,
      minCommission: 0.99,
      maxPctOfNotional: 0.005,
      platformFee: 1.0,
      secFeePer1000: 0.0278,
      tafPerShare: 0.000166,
      regulatoryFeePerOrder: 0,
    },
  },
  {
    id: 'ibkr',
    name: '盈透證券 IBKR',
    platformFee: 0,
    minComm: 18,
    commRate: 0.0008,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
    usFeeProfile: {
      configured: true,
      commissionRate: 0,
      perShareFee: 0.0035,
      minCommission: 0.35,
      maxPctOfNotional: 0.01,
      platformFee: 0,
      secFeePer1000: 0.0278,
      tafPerShare: 0.000166,
      regulatoryFeePerOrder: 0,
    },
  },
  {
    id: 'hsbc',
    name: '滙豐投資 HSBC',
    platformFee: 0,
    minComm: 100,
    commRate: 0.0025,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
  },
  {
    id: 'sofi',
    name: 'SoFi HK',
    platformFee: 0,
    minComm: 0,
    commRate: 0,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
    usFeeProfile: {
      configured: true,
      commissionRate: 0,
      perShareFee: 0,
      minCommission: 0,
      maxPctOfNotional: 0,
      platformFee: 0,
      secFeePer1000: 0.0278,
      tafPerShare: 0.000166,
      regulatoryFeePerOrder: 0,
    },
  },
  {
    id: 'chief',
    name: '致富證券 Chief',
    platformFee: 0,
    minComm: 38,
    commRate: 0.000675,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
  },
  {
    id: 'longbridge',
    name: '長橋證券 Longbridge',
    platformFee: 15,
    minComm: 0,
    commRate: 0,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
    usFeeProfile: {
      configured: true,
      commissionRate: 0,
      perShareFee: 0.005,
      minCommission: 0.99,
      maxPctOfNotional: 0.01,
      platformFee: 0,
      secFeePer1000: 0.0278,
      tafPerShare: 0.000166,
      regulatoryFeePerOrder: 0,
    },
  },
  {
    id: 'tiger',
    name: '老虎證券 Tiger Brokers',
    platformFee: 15,
    minComm: 0,
    commRate: 0,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
    usFeeProfile: {
      configured: true,
      commissionRate: 0,
      perShareFee: 0.0049,
      minCommission: 0.99,
      maxPctOfNotional: 0.005,
      platformFee: 1.0,
      secFeePer1000: 0.0278,
      tafPerShare: 0.000166,
      regulatoryFeePerOrder: 0,
    },
  },
  {
    id: 'webull',
    name: '微牛證券 Webull',
    platformFee: 15,
    minComm: 0,
    commRate: 0,
    stampRate: 0.001,
    levyRate: 0.000105,
    isDefault: true,
    usFeeProfile: {
      configured: true,
      commissionRate: 0,
      perShareFee: 0.005,
      minCommission: 0.99,
      maxPctOfNotional: 0.01,
      platformFee: 0,
      secFeePer1000: 0.0278,
      tafPerShare: 0.000166,
      regulatoryFeePerOrder: 0,
    },
  },
];

export const HK_STAMP_EXEMPT_ETF_CODES = new Set([
  '2800.HK', '2822.HK', '2823.HK', '2828.HK', '2833.HK', '2840.HK',
  '3010.HK', '3032.HK', '3033.HK', '3067.HK', '3081.HK', '3110.HK',
  '3115.HK', '3188.HK', '3416.HK', '3419.HK', '9067.HK', '9801.HK',
]);

export const HK_REIT_CODES = new Set([
  '0823.HK', '0405.HK', '0435.HK', '0625.HK', '0778.HK', '0808.HK', '1275.HK', '2778.HK',
]);

export interface TickerInfo {
  market: string;
  currency: string;
  label: string;
}

const SUFFIX_MAP: Record<string, [string, string, string]> = {
  '.T': ['JP', 'JPY', '日本股票'],
  '.TO': ['CA', 'CAD', '加拿大股票'],
  '.V': ['CA', 'CAD', '加拿大股票'],
  '.L': ['UK', 'GBP', '英國股票'],
  '.SW': ['CH', 'CHF', '瑞士股票'],
  '.S': ['CH', 'CHF', '瑞士股票'],
  '.DE': ['DE', 'EUR', '德國股票'],
  '.F': ['DE', 'EUR', '歐洲股票'],
  '.PA': ['FR', 'EUR', '法國股票'],
  '.AS': ['NL', 'EUR', '荷蘭股票'],
  '.MI': ['IT', 'EUR', '意大利股票'],
  '.MC': ['ES', 'EUR', '西班牙股票'],
  '.BR': ['BE', 'EUR', '比利時股票'],
  '.VI': ['AT', 'EUR', '奧地利股票'],
  '.HE': ['FI', 'EUR', '芬蘭股票'],
  '.LS': ['PT', 'EUR', '葡萄牙股票'],
  '.IR': ['IE', 'EUR', '愛爾蘭股票'],
  '.TW': ['TW', 'TWD', '台灣股票'],
  '.TWO': ['TW', 'TWD', '台灣股票'],
  '.KS': ['KR', 'KRW', '韓國股票'],
  '.KQ': ['KR', 'KRW', '韓國股票'],
  '.AX': ['AU', 'AUD', '澳洲股票'],
  '.NZ': ['NZ', 'NZD', '紐西蘭股票'],
  '.SS': ['CN', 'CNY', '中國股票'],
  '.SZ': ['CN', 'CNY', '中國股票'],
  '.SI': ['SG', 'SGD', '新加坡股票'],
  '.KL': ['MY', 'MYR', '馬來西亞股票'],
  '.BK': ['TH', 'THB', '泰國股票'],
  '.NS': ['IN', 'INR', '印度股票'],
  '.BO': ['IN', 'INR', '印度股票'],
  '.JO': ['ZA', 'ZAR', '南非股票'],
  '.MX': ['MX', 'MXN', '墨西哥股票'],
};

export function normalizeTicker(rawInput: string): string {
  const raw = String(rawInput || '').trim().toUpperCase();
  if (/^\d{1,5}$/.test(raw)) return `${raw.slice(-4).padStart(4, '0')}.HK`;
  if (raw.endsWith('.HK')) {
    const code = raw.slice(0, -3);
    if (/^\d{1,5}$/.test(code)) return `${code.slice(-4).padStart(4, '0')}.HK`;
  }
  return raw;
}

export function getTickerInfo(ticker: string): TickerInfo {
  const raw = normalizeTicker(ticker);
  if (raw.endsWith('.HK') || /^\d{1,5}$/.test(raw)) {
    return { market: 'HK', currency: 'HKD', label: '港股' };
  }
  for (const [suffix, info] of Object.entries(SUFFIX_MAP)) {
    if (raw.endsWith(suffix)) {
      return { market: info[0], currency: info[1], label: info[2] };
    }
  }
  return { market: 'US', currency: 'USD', label: '美股' };
}

export function isHKStampExemptETF(ticker: string, name = ''): boolean {
  const norm = normalizeTicker(ticker);
  if (!norm.endsWith('.HK')) return false;
  if (HK_REIT_CODES.has(norm)) return false;
  if (HK_STAMP_EXEMPT_ETF_CODES.has(norm)) return true;
  const upperName = String(name || '').toUpperCase();
  if (upperName.includes('REIT') || upperName.includes('房託') || upperName.includes('房地產')) return false;
  return upperName.includes('ETF') || upperName.includes('盈富') || upperName.includes('恒生科技');
}

export interface BrokerFeeQuote {
  total: number;
  market: string;
  estimated: boolean;
  stampExempt: boolean;
  breakdown: Record<string, number>;
}

export function getBrokerFeeQuote(
  brokers: BrokerProfile[],
  brokerId: string,
  gross: number,
  market = 'HK',
  shares = 0,
  action: 'buy' | 'sell' = 'buy',
  opts: { stampExempt?: boolean } = {}
): BrokerFeeQuote {
  const list = brokers.length > 0 ? brokers : DEFAULT_BROKERS;
  const b = list.find((x) => x.id === brokerId) || list[0];
  const notional = Math.max(0, Number(gross || 0));

  if (market !== 'HK') {
    const configured = market === 'US' ? b.usFeeProfile || {} : b.marketFeeProfiles?.[market] || {};
    const isConfigured = configured.configured === true;
    const commissionRate = Math.max(0, Number(configured.commissionRate ?? b.commRate ?? 0));
    const minCommission = Math.max(0, Number(configured.minCommission ?? b.minComm ?? 0));
    const perShareFee = Math.max(0, Number(configured.perShareFee ?? 0));
    const maxPctOfNotional = Math.max(0, Number(configured.maxPctOfNotional ?? 0));
    const platformFee = Math.max(0, Number(configured.platformFee ?? 0));
    const secFeePer1000 = Math.max(0, Number(configured.secFeePer1000 ?? 0));
    const tafPerShare = Math.max(0, Number(configured.tafPerShare ?? 0));
    const regulatoryFeePerOrder = Math.max(0, Number(configured.regulatoryFeePerOrder ?? 0));
    const shareCount = Math.max(0, Number(shares || 0));

    let rawComm =
      commissionRate > 0 || perShareFee > 0
        ? Math.max(notional * commissionRate, shareCount * perShareFee)
        : 0;
    if (maxPctOfNotional > 0 && notional > 0) {
      rawComm = Math.min(rawComm, notional * maxPctOfNotional);
    }
    const commission =
      (commissionRate > 0 || minCommission > 0 || perShareFee > 0) && notional > 0
        ? Math.max(minCommission, rawComm)
        : 0;
    const secFee = market === 'US' && action === 'sell' ? (notional / 1000) * secFeePer1000 : 0;
    const tafFee = market === 'US' && action === 'sell' ? shareCount * tafPerShare : 0;
    const regulatoryFee = market === 'US' && action === 'sell' ? regulatoryFeePerOrder : 0;
    const total = financeMoney(commission + platformFee + secFee + tafFee + regulatoryFee);
    return {
      total,
      market,
      estimated: !isConfigured,
      stampExempt: false,
      breakdown: {
        commission: financeMoney(commission),
        platformFee: financeMoney(platformFee),
        secFee: financeMoney(secFee),
        tafFee: financeMoney(tafFee),
        regulatoryFee: financeMoney(regulatoryFee),
      },
    };
  }

  const stampExempt = !!opts.stampExempt;
  const stampDuty = !stampExempt && b.stampRate > 0 ? Math.ceil(Number((notional * b.stampRate).toFixed(6))) : 0;
  const levy = notional * b.levyRate;
  const commission = notional > 0 ? Math.max(b.minComm, notional * b.commRate) : 0;
  const platformFee = notional > 0 ? b.platformFee : 0;
  return {
    total: financeMoney(stampDuty + levy + commission + platformFee),
    market: 'HK',
    estimated: false,
    stampExempt,
    breakdown: {
      stampDuty: financeMoney(stampDuty),
      levy: financeMoney(levy),
      commission: financeMoney(commission),
      platformFee: financeMoney(platformFee),
    },
  };
}

export interface HoldingValuation {
  marketValueHKD: number;
  costBasisHKD: number;
  unitCostOrig: number;
  totalPnLHKD: number;
  pricePnLHKD: number;
  fxPnLHKD: number;
  pnlPct: number;
  valuationMissing: boolean;
}

/**
 * Decompose unrealized stock P&L into Price P&L (at historical cost FX) and FX P&L (currency movement on market value).
 * Supports both accounting weighted average ('average') and diluted breakeven ('diluted') cost basis methods.
 * Identity: pricePnLHKD + fxPnLHKD === totalPnLHKD (within 1 cent rounding).
 */
export function evaluateHoldingPnL(
  h: Holding,
  fxRates: Record<string, number>,
  manualOverrides?: Record<string, number>,
  costMethod: 'average' | 'diluted' = 'average'
): HoldingValuation {
  const ccy = String(h.currency || getTickerInfo(h.ticker).currency || 'HKD').toUpperCase();
  const currentFx = getCurrencyRate(ccy, fxRates, manualOverrides);
  const shares = Number(h.shares || 0);
  const currentPrice = Number(h.currentPrice || 0);
  const weightedCost = Number(h.weightedAvgCost ?? h.avgCost ?? 0);
  const accountingCostHKD = h.costBasisHKD != null && Number.isFinite(h.costBasisHKD) ? h.costBasisHKD : null;

  if (!(currentFx > 0) || accountingCostHKD == null || h.legacyCostNeedsReview) {
    return {
      marketValueHKD: 0,
      costBasisHKD: 0,
      unitCostOrig: weightedCost,
      totalPnLHKD: 0,
      pricePnLHKD: 0,
      fxPnLHKD: 0,
      pnlPct: 0,
      valuationMissing: true,
    };
  }

  const marketValueOrig = shares * currentPrice;
  const accountingCostOrig = shares * weightedCost;
  const costFx =
    h.costBasisFxRate > 0 ? h.costBasisFxRate : accountingCostOrig > 0 ? accountingCostHKD / accountingCostOrig : currentFx;

  const useDiluted = costMethod === 'diluted';
  const costBasisOrig = useDiluted ? Number(h.dilutedCostBasisOrig ?? accountingCostOrig) : accountingCostOrig;
  const costBasisHKD = useDiluted
    ? h.dilutedCostBasisHKD != null && Number.isFinite(h.dilutedCostBasisHKD)
      ? h.dilutedCostBasisHKD
      : financeMoney(costBasisOrig * costFx)
    : accountingCostHKD;
  const unitCostOrig = useDiluted
    ? Number((h.dilutedBreakevenPrice ?? (shares > 0 ? costBasisOrig / shares : 0)).toFixed(6))
    : weightedCost;

  const marketValueHKD = financeMoney(marketValueOrig * currentFx);
  const totalPnLHKD = financeMoney(marketValueHKD - costBasisHKD);

  // Price P&L measured at historical cost FX; FX P&L is exact remainder so they always reconcile cleanly
  const pricePnLHKD = financeMoney((marketValueOrig - costBasisOrig) * costFx);
  const fxPnLHKD = ccy === 'HKD' ? 0 : financeMoney(totalPnLHKD - pricePnLHKD);
  const pnlPct =
    costBasisHKD > 0
      ? Number(((totalPnLHKD / costBasisHKD) * 100).toFixed(2))
      : accountingCostHKD > 0
      ? Number(((totalPnLHKD / accountingCostHKD) * 100).toFixed(2))
      : 0;

  return {
    marketValueHKD,
    costBasisHKD,
    unitCostOrig,
    totalPnLHKD,
    pricePnLHKD: ccy === 'HKD' ? totalPnLHKD : pricePnLHKD,
    fxPnLHKD,
    pnlPct,
    valuationMissing: false,
  };
}

export interface MergedHolding extends Holding {
  _accIds: string[];
  _lotCount: number;
}

export function mergeHoldingsByTicker(holdings: Holding[]): MergedHolding[] {
  const byTicker = new Map<string, MergedHolding>();
  for (const h of holdings) {
    const existing = byTicker.get(h.ticker);
    if (!existing) {
      byTicker.set(h.ticker, {
        ...h,
        _accIds: h.accountId ? [h.accountId] : [],
        _lotCount: 1,
      });
    } else {
      const s1 = Number(existing.shares || 0);
      const s2 = Number(h.shares || 0);
      const tot = s1 + s2;
      const w1 = Number(existing.weightedAvgCost ?? existing.avgCost ?? 0);
      const w2 = Number(h.weightedAvgCost ?? h.avgCost ?? 0);
      const d1HKD = existing.dilutedCostBasisHKD ?? existing.costBasisHKD;
      const d2HKD = h.dilutedCostBasisHKD ?? h.costBasisHKD;
      existing.shares = Number(tot.toFixed(6));
      existing.weightedAvgCost = tot > 0 ? Number(((s1 * w1 + s2 * w2) / tot).toFixed(6)) : 0;
      existing.avgCost = existing.weightedAvgCost;
      existing.costBasisHKD =
        existing.costBasisHKD != null && h.costBasisHKD != null
          ? financeMoney(existing.costBasisHKD + h.costBasisHKD)
          : null;
      existing.costBasisFxRate =
        existing.costBasisHKD != null && tot * existing.weightedAvgCost > 0
          ? Number((existing.costBasisHKD / (tot * existing.weightedAvgCost)).toFixed(6))
          : existing.costBasisFxRate;
      const d1 = Number(existing.dilutedCostBasisOrig ?? s1 * w1);
      const d2 = Number(h.dilutedCostBasisOrig ?? s2 * w2);
      existing.dilutedCostBasisOrig = Number((d1 + d2).toFixed(6));
      existing.dilutedBreakevenPrice = tot > 0 ? Number((existing.dilutedCostBasisOrig / tot).toFixed(6)) : 0;
      if (d1HKD != null && d2HKD != null) {
        existing.dilutedCostBasisHKD = financeMoney(d1HKD + d2HKD);
      } else {
        existing.dilutedCostBasisHKD = null;
      }
      existing.dividendTotalHKD = financeMoney((existing.dividendTotalHKD || 0) + (h.dividendTotalHKD || 0));
      existing.legacyCostNeedsReview = !!(existing.legacyCostNeedsReview || h.legacyCostNeedsReview);
      if (h.accountId && !existing._accIds.includes(h.accountId)) existing._accIds.push(h.accountId);
      existing._lotCount += 1;
    }
  }
  return [...byTicker.values()];
}

export const BUILTIN_STOCK_DICT: Record<string, string> = {
  // HK Blue Chips, REITs & High-Dividend ETFs
  '0001.HK': '長和',
  '0002.HK': '中電控股',
  '0003.HK': '香港中華煤氣',
  '0005.HK': '滙豐控股',
  '0006.HK': '電能實業',
  '0011.HK': '恒生銀行',
  '0012.HK': '恒基地產',
  '0016.HK': '新鴻基地產',
  '0017.HK': '新世界發展',
  '0019.HK': '太古股份公司A',
  '0027.HK': '銀河娛樂',
  '0066.HK': '港鐵公司',
  '0101.HK': '恒隆地產',
  '0175.HK': '吉利汽車',
  '0267.HK': '中信股份',
  '0288.HK': '萬洲國際',
  '0291.HK': '華潤啤酒',
  '0386.HK': '中國石油化工股份',
  '0388.HK': '香港交易所',
  '0669.HK': '創科實業',
  '0688.HK': '中國海外發展',
  '0700.HK': '騰訊控股',
  '0762.HK': '中國聯通',
  '0823.HK': '領展房產基金',
  '0857.HK': '中國石油股份',
  '0883.HK': '中國海洋石油',
  '0939.HK': '建設銀行',
  '0941.HK': '中國移動',
  '0968.HK': '信義光能',
  '0981.HK': '中芯國際',
  '0992.HK': '聯想集團',
  '1038.HK': '長江基建集團',
  '1088.HK': '中國神華',
  '1109.HK': '華潤置地',
  '1113.HK': '長實集團',
  '1211.HK': '比亞迪股份',
  '1299.HK': '友邦保險',
  '1398.HK': '工商銀行',
  '1810.HK': '小米集團-W',
  '1928.HK': '金沙中國有限公司',
  '1997.HK': '九龍倉置業',
  '2015.HK': '理想汽車-W',
  '2020.HK': '安踏體育',
  '2269.HK': '藥明生物',
  '2313.HK': '申洲國際',
  '2318.HK': '中國平安',
  '2331.HK': '李寧',
  '2382.HK': '舜宇光學科技',
  '2388.HK': '中銀香港',
  '2628.HK': '中國人壽',
  '2800.HK': '盈富基金',
  '2822.HK': '南方A50 ETF',
  '2823.HK': '安碩A50 ETF',
  '2828.HK': '恒生中國企業 ETF',
  '2840.HK': 'SPDR 金 ETF',
  '3032.HK': '恒生科技 ETF',
  '3033.HK': '南方恒生科技 ETF',
  '3067.HK': '安碩恒生科技 ETF',
  '3081.HK': '價值黃金 ETF',
  '3110.HK': 'GX 恒生高股息率 ETF',
  '3115.HK': '安碩恒生指數 ETF',
  '3188.HK': '華夏滬深三百 ETF',
  '3328.HK': '交通銀行',
  '3416.HK': 'A GX 國指備兌 ETF',
  '3419.HK': 'A GX 恒指備兌 ETF',
  '3690.HK': '美團-W',
  '3968.HK': '招商銀行',
  '3988.HK': '中國銀行',
  '6823.HK': '香港電訊-SS',
  '9618.HK': '京東集團-SW',
  '9633.HK': '農夫山泉',
  '9868.HK': '小鵬汽車-W',
  '9888.HK': '百度集團-SW',
  '9961.HK': '攜程集團-S',
  '9988.HK': '阿里巴巴-W',
  '9999.HK': '網易-S',
  // US Mega-Cap & Popular ETFs
  AAPL: 'Apple 蘋果',
  MSFT: 'Microsoft 微軟',
  NVDA: 'NVIDIA 英偉達',
  GOOGL: 'Alphabet (Google)',
  GOOG: 'Alphabet (Google)',
  AMZN: 'Amazon 亞馬遜',
  META: 'Meta Platforms',
  TSLA: 'Tesla 特斯拉',
  AMD: 'AMD 超微半導體',
  AVGO: 'Broadcom 博通',
  INTC: 'Intel 英特爾',
  NFLX: 'Netflix',
  PLTR: 'Palantir',
  COST: 'Costco 好市多',
  WMT: 'Walmart 沃爾瑪',
  DIS: 'Disney 迪士尼',
  KO: 'Coca-Cola 可口可樂',
  PEP: 'PepsiCo 百事',
  MCD: "McDonald's 麥當勞",
  SBUX: 'Starbucks 星巴克',
  NKE: 'Nike',
  JNJ: 'Johnson & Johnson',
  UNH: 'UnitedHealth',
  LLY: 'Eli Lilly 禮來',
  TSM: '台積電 ADR',
  ASML: 'ASML ADR',
  BRK: 'Berkshire Hathaway',
  'BRK.B': 'Berkshire Hathaway B',
  JPM: 'JPMorgan Chase',
  BAC: 'Bank of America',
  V: 'Visa',
  MA: 'Mastercard',
  VOO: 'Vanguard S&P 500 ETF',
  SPY: 'SPDR S&P 500 ETF',
  IVV: 'iShares Core S&P 500 ETF',
  QQQ: 'Invesco QQQ (Nasdaq 100)',
  QQQM: 'Invesco Nasdaq 100 ETF',
  VTI: 'Vanguard Total US Stock',
  VT: 'Vanguard Total World Stock',
  VXUS: 'Vanguard Total Intl Stock',
  SCHD: 'Schwab US Dividend ETF',
  JEPI: 'JPMorgan Equity Premium Income',
  JEPQ: 'JPMorgan Nasdaq Equity Premium',
  TLT: 'iShares 20+ Year Treasury',
  SGOV: 'iShares 0-3M Treasury ETF',
  GLD: 'SPDR Gold Shares',
  IBIT: 'iShares Bitcoin Trust',
  VWRA: 'Vanguard FTSE All-World',
  'VWRA.L': 'Vanguard FTSE All-World (LSE)',
  // EU / UK / JP Staples
  'NESN.SW': 'Nestlé 雀巢',
  'ASML.AS': 'ASML 艾司摩爾',
  'MC.PA': 'LVMH',
  'AZN.L': 'AstraZeneca',
  '7203.T': 'Toyota 豐田汽車',
  '9984.T': 'SoftBank 軟銀',
};

export function lookupStockName(
  state: { holdings?: Array<{ ticker: string; name?: string }>; customStockNames?: Record<string, string> },
  rawTicker: string
): string | null {
  const norm = normalizeTicker(rawTicker);
  if (!norm) return null;
  if (state.customStockNames?.[norm]) return state.customStockNames[norm];
  const fromHoldings = (state.holdings || []).find(
    (h) => normalizeTicker(h.ticker) === norm && h.name && h.name.toUpperCase() !== norm
  );
  if (fromHoldings?.name) return fromHoldings.name;
  if (BUILTIN_STOCK_DICT[norm]) return BUILTIN_STOCK_DICT[norm];
  return null;
}

export function rememberStockName(
  state: { customStockNames?: Record<string, string> },
  rawTicker: string,
  name: string
): void {
  const norm = normalizeTicker(rawTicker);
  const cleanName = String(name || '').trim();
  if (!norm || !cleanName || cleanName.toUpperCase() === norm) return;
  if (!state.customStockNames) state.customStockNames = {};
  state.customStockNames[norm] = cleanName;
}
