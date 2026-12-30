import { displayHolidayName } from './i18n.ts';

export const DEFAULT_FX_RATES: Record<string, number> = {
  HKD: 1.0,
  CNY: 1.075,
  USD: 7.785,
  JPY: 0.0512,
  EUR: 8.5475,
  GBP: 10.239,
  TWD: 0.251,
  KRW: 0.0059,
  AUD: 5.12,
  CAD: 5.64,
  SGD: 5.83,
  CHF: 8.85,
  THB: 0.228,
  MYR: 1.76,
  MOP: 0.9709,
  VND: 0.00031,
  IDR: 0.00049,
  INR: 0.092,
  PHP: 0.133,
  NZD: 4.56,
  TRY: 0.223,
  MXN: 0.382,
  AED: 2.119,
  ZAR: 0.425,
};

export const ALL_CURRENCIES: Array<{ code: string; name: string; base?: boolean }> = [
  { code: 'HKD', name: '港幣', base: true },
  { code: 'USD', name: '美元' },
  { code: 'CNY', name: '人民幣' },
  { code: 'JPY', name: '日圓' },
  { code: 'EUR', name: '歐元' },
  { code: 'GBP', name: '英鎊' },
  { code: 'CHF', name: '瑞士法郎' },
  { code: 'TWD', name: '新台幣' },
  { code: 'KRW', name: '韓圓' },
  { code: 'AUD', name: '澳元' },
  { code: 'CAD', name: '加元' },
  { code: 'SGD', name: '新加坡元' },
  { code: 'NZD', name: '紐西蘭元' },
  { code: 'THB', name: '泰銖' },
  { code: 'MYR', name: '馬來西亞令吉' },
  { code: 'MOP', name: '澳門元' },
];

export function financeMoney(value: unknown): number {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + (n >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value == null ? null : value));
}

export function createUniqueId(prefix = 'id'): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    }
  } catch {
    // Fallback below
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getLocalDateStr(date = new Date()): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return getLocalDateStr(new Date());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function safeDateISO(raw: unknown, fallback = getLocalDateStr()): string {
  const s = String(raw || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return fallback;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return fallback;
  return s;
}

export function formatDateDisplay(iso: string, fmt: 'YYYY-MM-DD' | 'DD/MM/YYYY' = 'YYYY-MM-DD'): string {
  const s = safeDateISO(iso, '');
  if (!s) return String(iso || '');
  if (fmt === 'DD/MM/YYYY') {
    const [y, m, d] = s.split('-');
    return `${d}/${m}/${y}`;
  }
  return s;
}

export function formatMoney(
  num: number,
  options: { showSign?: boolean; hideBalance?: boolean; respectPrivacy?: boolean; currency?: string } = {}
): string {
  const { showSign = false, hideBalance = false, respectPrivacy = true, currency = 'HKD' } = options;
  if (respectPrivacy && hideBalance) return '••••••';
  const val = Number(num || 0);
  const formatted = Math.abs(val).toLocaleString('en-HK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sym = currency === 'HKD' ? '$' : `${currency} `;
  if (showSign) return (val >= 0 ? `+${sym}` : `-${sym}`) + formatted;
  return (val < 0 ? `-${sym}` : sym) + formatted;
}

export function getCurrencyRate(
  code: string,
  fxRates: Record<string, number>,
  manualOverrides?: Record<string, number>
): number {
  const c = String(code || 'HKD').trim().toUpperCase();
  if (c === 'HKD') return 1;
  const ov = Number(manualOverrides?.[c] || 0);
  if (ov > 0 && Number.isFinite(ov)) return ov;
  const r = Number(fxRates?.[c] || DEFAULT_FX_RATES[c] || 0);
  return r > 0 && Number.isFinite(r) ? r : 0;
}

export function formatCrossFxQuote(
  fromCur: string,
  fromAmt: number,
  toCur: string,
  toAmt: number
): { rate: number | null; text: string } {
  if (!(fromAmt > 0) || !(toAmt > 0)) return { rate: null, text: '' };
  const fc = fromCur.toUpperCase();
  const tc = toCur.toUpperCase();
  if (fc === 'HKD' && tc !== 'HKD') {
    const rate = Number((fromAmt / toAmt).toFixed(6));
    return { rate, text: `1 ${tc} = ${rate.toFixed(4)} HKD` };
  }
  if (tc === 'HKD' && fc !== 'HKD') {
    const rate = Number((toAmt / fromAmt).toFixed(6));
    return { rate, text: `1 ${fc} = ${rate.toFixed(4)} HKD` };
  }
  const rate = Number((toAmt / fromAmt).toFixed(6));
  return { rate, text: `1 ${fc} = ${rate.toFixed(4)} ${tc}` };
}

export function evalSafeAmountExpression(raw: unknown, precision = 2): number {
  const cleaned = String(raw || '')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/\s+/g, '');
  if (!cleaned) return NaN;
  const roundTo = (v: number) =>
    precision === 2 ? financeMoney(v) : Number(v.toFixed(Math.min(10, Math.max(0, precision))));
  if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(cleaned)) return roundTo(Number(cleaned));
  if (!/^[0-9+\-*/.]+$/.test(cleaned)) return NaN;
  const tokens = cleaned.match(/[0-9]+(?:\.[0-9]+)?|[+\-*/]/g);
  if (!tokens || tokens.join('') !== cleaned) return NaN;

  const vals: number[] = [];
  const ops: string[] = [];
  let expectNum = true;
  let pendingSign = 1;
  for (const tok of tokens) {
    if (expectNum) {
      if (tok === '-' && vals.length === 0 && pendingSign === 1) {
        pendingSign = -1;
        continue;
      }
      if (!/^[0-9]/.test(tok)) return NaN;
      vals.push(pendingSign * Number(tok));
      pendingSign = 1;
      expectNum = false;
    } else {
      if (!/^[+\-*/]$/.test(tok)) return NaN;
      ops.push(tok);
      expectNum = true;
    }
  }
  if (expectNum || vals.length !== ops.length + 1) return NaN;

  const mulVals: number[] = [vals[0]];
  const mulOps: string[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const next = vals[i + 1];
    if (op === '*' || op === '/') {
      const prev = mulVals.pop() ?? 0;
      if (op === '/' && next === 0) return NaN;
      mulVals.push(op === '*' ? prev * next : prev / next);
    } else {
      mulOps.push(op);
      mulVals.push(next);
    }
  }
  let res = mulVals[0];
  for (let i = 0; i < mulOps.length; i++) {
    res = mulOps[i] === '+' ? res + mulVals[i + 1] : res - mulVals[i + 1];
  }
  return Number.isFinite(res) ? roundTo(res) : NaN;
}

/**
 * Parses a numeric or arithmetic form input value safely (prevents NaN when an expression string is submitted).
 */
export function parseFormAmount(raw: unknown, fallback = 0, opts?: { allowNegative?: boolean; precision?: number }): number {
  const str = String(raw ?? '').trim();
  if (!str) return fallback;
  const direct = Number(str);
  const val = Number.isFinite(direct) ? direct : evalSafeAmountExpression(str, opts?.precision ?? 2);
  if (!Number.isFinite(val)) return fallback;
  if (!opts?.allowNegative && val < 0) return fallback;
  if (opts?.precision != null) return Number(val.toFixed(opts.precision));
  return val;
}

export function escapeHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getActiveCurrencies(
  enabledMap?: Record<string, boolean>,
  alwaysIncludeCodes: string[] = []
): Array<{ code: string; name: string; base?: boolean }> {
  const forced = new Set(alwaysIncludeCodes.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean));
  return ALL_CURRENCIES.filter((c) => c.base || forced.has(c.code) || !enabledMap || enabledMap[c.code] !== false);
}

export function formatLocalTimeHHMM(iso?: string): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

const HK_PUBLIC_HOLIDAYS: Record<string, string> = {
  // 2025
  '2025-01-01': '元旦',
  '2025-01-29': '農曆年初一',
  '2025-01-30': '農曆年初二',
  '2025-01-31': '農曆年初三',
  '2025-04-04': '清明節',
  '2025-04-18': '耶穌受難節',
  '2025-04-19': '耶穌受難節翌日',
  '2025-04-21': '復活節星期一',
  '2025-05-01': '勞動節',
  '2025-05-05': '佛誕',
  '2025-05-31': '端午節',
  '2025-07-01': '香港特區成立紀念日',
  '2025-10-01': '國慶日',
  '2025-10-07': '中秋節翌日',
  '2025-10-29': '重陽節',
  '2025-12-25': '聖誕節',
  '2025-12-26': '聖誕節後第一個周日',
  // 2026
  '2026-01-01': '元旦',
  '2026-02-17': '農曆年初一',
  '2026-02-18': '農曆年初二',
  '2026-02-19': '農曆年初三',
  '2026-04-03': '耶穌受難節',
  '2026-04-04': '耶穌受難節翌日',
  '2026-04-06': '清明節翌日',
  '2026-04-07': '復活節星期一翌日',
  '2026-05-01': '勞動節',
  '2026-05-25': '佛誕翌日',
  '2026-06-19': '端午節',
  '2026-07-01': '香港特區成立紀念日',
  '2026-09-26': '中秋節翌日',
  '2026-10-01': '國慶日',
  '2026-10-19': '重陽節翌日',
  '2026-12-25': '聖誕節',
  '2026-12-26': '聖誕節後第一個周日',
  // 2027
  '2027-01-01': '元旦',
  '2027-02-06': '農曆年初一',
  '2027-02-08': '農曆年初三',
  '2027-02-09': '農曆年初四',
  '2027-03-26': '耶穌受難節',
  '2027-03-27': '耶穌受難節翌日',
  '2027-03-29': '復活節星期一',
  '2027-04-05': '清明節',
  '2027-05-01': '勞動節',
  '2027-05-13': '佛誕',
  '2027-06-09': '端午節',
  '2027-07-01': '香港特區成立紀念日',
  '2027-09-16': '中秋節翌日',
  '2027-10-01': '國慶日',
  '2027-10-08': '重陽節',
  '2027-12-25': '聖誕節',
  '2027-12-27': '聖誕節後第一個周日',
};

export function getHkPublicHolidayName(isoDate: string, lang?: 'zh-HK' | 'en'): string | null {
  const zh = HK_PUBLIC_HOLIDAYS[String(isoDate || '').slice(0, 10)] || null;
  if (!zh) return null;
  if (lang === 'en') return displayHolidayName(zh, 'en');
  return zh;
}

