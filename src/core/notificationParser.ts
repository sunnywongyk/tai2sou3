import type { LedgerState } from '../types/ledger.ts';
import { financeMoney } from './money.ts';

export interface ParsedPaymentNotification {
  rawText: string;
  amount: number;
  currency: string;
  txType: 'expense' | 'income';
  merchant: string;
  sourceApp: string;
  last4?: string;
  matchedCardId?: string;
  matchedAccountId?: string;
  matchedSourceLabel?: string;
  suggestedCategory: string;
  confidence: 'high' | 'medium' | 'low';
}

const CURRENCY_PATTERNS: Array<{ code: string; regex: RegExp }> = [
  { code: 'HKD', regex: /(?:HKD|HK\$|港幣|港元)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'USD', regex: /(?:USD|US\$|美元|美金)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'JPY', regex: /(?:JPY|JP¥|日圓|日元)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'CNY', regex: /(?:CNY|RMB|CN¥|人民幣)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'GBP', regex: /(?:GBP|£|英鎊)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'EUR', regex: /(?:EUR|€|歐元|歐羅)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'TWD', regex: /(?:TWD|NT\$|台幣|新台幣)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'AUD', regex: /(?:AUD|A\$|澳元)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'SGD', regex: /(?:SGD|S\$|坡幣|新加坡元)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'CAD', regex: /(?:CAD|C\$|加元)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'CHF', regex: /(?:CHF|瑞郎)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'KRW', regex: /(?:KRW|₩|韓圜|韓元)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'THB', regex: /(?:THB|฿|泰銖)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
  { code: 'MYR', regex: /(?:MYR|RM|馬幣)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i },
];

const CNY_YEN_CONTEXT_REGEX =
  /微信|wechat|支付寶|alipay(?!hk)|人民幣|rmb|cny|內地|深圳|廣州|上海|北京|珠海|美團|大眾點評|滴滴|淘寶|京東|拼多多|山姆|盒馬/i;

const SUFFIX_CURRENCY_REGEX =
  /([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(HKD|USD|JPY|CNY|RMB|GBP|EUR|TWD|AUD|SGD|CAD|CHF|KRW|THB|MYR|港幣|港元|美元|日圓|日元|人民幣|英鎊|歐元)/i;

const UNIT_TO_CODE: Record<string, string> = {
  hkd: 'HKD',
  港幣: 'HKD',
  港元: 'HKD',
  usd: 'USD',
  美元: 'USD',
  jpy: 'JPY',
  日圓: 'JPY',
  日元: 'JPY',
  cny: 'CNY',
  rmb: 'CNY',
  人民幣: 'CNY',
  gbp: 'GBP',
  英鎊: 'GBP',
  eur: 'EUR',
  歐元: 'EUR',
  twd: 'TWD',
  aud: 'AUD',
  sgd: 'SGD',
  cad: 'CAD',
  chf: 'CHF',
  krw: 'KRW',
  thb: 'THB',
  myr: 'MYR',
};

const ZH_INCOME_KEYWORDS = ['收到', '已收', '存入', '轉入', '入帳', '入賬', '退款', '退回'];
const EN_INCOME_REGEX = /\b(?:received|paid you|sent you|credited|refund|refunded)\b/i;
const EXPENSE_OVERRIDE_REGEX = /(?:自動增值|增值成功|top[\s-]?up|已支付|已付款|已簽帳|已簽賬|已扣除|扣款|消費)/i;

const SOURCE_APP_HINTS: Array<{ app: string; keywords: string[]; targetType: 'wallet' | 'card' | 'any' }> = [
  { app: '八達通', keywords: ['八達通', 'octopus'], targetType: 'wallet' },
  { app: 'PayMe', keywords: ['payme'], targetType: 'wallet' },
  { app: 'AlipayHK', keywords: ['alipayhk', 'alipay', '支付寶'], targetType: 'wallet' },
  { app: 'WeChat Pay HK', keywords: ['wechat pay', 'wechat', '微信支付'], targetType: 'wallet' },
  { app: 'HSBC HK', keywords: ['hsbc', '滙豐', '匯豐'], targetType: 'any' },
  { app: '恒生銀行', keywords: ['hang seng', '恒生', '恆生'], targetType: 'any' },
  { app: '中銀香港', keywords: ['bochk', '中銀', '中國銀行'], targetType: 'any' },
  { app: '渣打銀行', keywords: ['standard chartered', '渣打'], targetType: 'any' },
  { app: 'DBS 星展', keywords: ['dbs', '星展'], targetType: 'any' },
  { app: 'Citibank', keywords: ['citibank', 'citi', '花旗'], targetType: 'any' },
  { app: 'Mox Bank', keywords: ['mox'], targetType: 'any' },
  { app: 'ZA Bank', keywords: ['za bank', '眾安'], targetType: 'any' },
  { app: '東亞銀行', keywords: ['bea', '東亞'], targetType: 'any' },
  { app: '安信', keywords: ['primecredit', 'earnmore', '安信'], targetType: 'card' },
];

const HK_CATEGORY_KEYWORDS: Array<{ category: string; keywords: string[] }> = [
  {
    category: '飲食',
    keywords: [
      'starbucks',
      'pacific coffee',
      'mcdonald',
      '麥當勞',
      '大家樂',
      '大快活',
      '美心',
      '譚仔',
      'kfc',
      'pizza hut',
      '壽司',
      'sushi',
      'sushiro',
      '壽司郎',
      'coffee',
      'cafe',
      '咖啡',
      '茶餐廳',
      '冰室',
      'foodpanda',
      'deliveroo',
      'keeta',
      '餐廳',
      'bakery',
      '麵包',
      '東海堂',
      '聖安娜',
      '吉野家',
      '薩莉亞',
      'saizeriya',
      'five guys',
      'shake shack',
    ],
  },
  {
    category: '交通',
    keywords: [
      'mtr',
      '港鐵',
      'kmb',
      '九巴',
      'citybus',
      '城巴',
      'uber',
      'taxi',
      '的士',
      '隧道',
      '泊車',
      'parking',
      '停車場',
      'shell',
      'esso',
      'caltex',
      '油站',
      '渡輪',
      'ferry',
      'tram',
      '電車',
    ],
  },
  {
    category: '日常',
    keywords: [
      'parknshop',
      '百佳',
      'wellcome',
      '惠康',
      'market place',
      '7-eleven',
      '7-11',
      'circle k',
      'ok便利店',
      'mannings',
      '萬寧',
      'watsons',
      '屈臣氏',
      'donki',
      'don quijote',
      'aeon',
      '759',
      'ikea',
      '宜家',
      '日本城',
      '超市',
      'supermarket',
      'muji',
      '無印',
    ],
  },
  {
    category: '網購',
    keywords: ['hktvmall', 'amazon', 'taobao', '淘寶', 'jd.com', '京東', 'zalora', 'apple.com', 'app store', 'shopify'],
  },
  {
    category: '服飾',
    keywords: ['uniqlo', 'zara', 'h&m', 'gu ', 'nike', 'adidas', 'decathlon', 'sogo', '崇光'],
  },
  {
    category: '娛樂',
    keywords: ['netflix', 'spotify', 'youtube', 'disney+', 'cinema', '戲院', 'mcl', 'broadway', '百老匯', 'steam', 'playstation', 'nintendo'],
  },
];

function extractAmountAndCurrency(text: string): { amount: number; currency: string } {
  for (const { code, regex } of CURRENCY_PATTERNS) {
    const m = text.match(regex);
    if (m?.[1]) {
      const val = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0) return { amount: financeMoney(val), currency: code };
    }
  }

  // Context-aware bare ¥ disambiguation: Mainland/WeChat/Alipay -> CNY, otherwise JPY
  const bareYenMatch = text.match(/[¥￥]\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
  if (bareYenMatch?.[1]) {
    const val = Number(bareYenMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) {
      const yenCode = CNY_YEN_CONTEXT_REGEX.test(text) ? 'CNY' : 'JPY';
      return { amount: financeMoney(val), currency: yenCode };
    }
  }

  const suffixMatch = text.match(SUFFIX_CURRENCY_REGEX);
  if (suffixMatch?.[1] && suffixMatch?.[2]) {
    const val = Number(suffixMatch[1].replace(/,/g, ''));
    const code = UNIT_TO_CODE[suffixMatch[2].toLowerCase()] || 'HKD';
    if (Number.isFinite(val) && val > 0) return { amount: financeMoney(val), currency: code };
  }

  // Fallback bare $ amount (e.g., "$48.00" or "$ 120")
  const dollarMatch = text.match(/\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
  if (dollarMatch?.[1]) {
    const val = Number(dollarMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) return { amount: financeMoney(val), currency: 'HKD' };
  }

  return { amount: 0, currency: 'HKD' };
}

function extractLast4(text: string): string | undefined {
  const patterns = [
    /(?:尾號|尾數|卡尾|ending(?:\s+in)?|••••|\*{4})\s*[:：#]?\s*(\d{4})\b/i,
    /\((\d{4})\)/,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

function cleanMerchantSegment(seg: string): string {
  return seg
    .replace(/^(?:給|予|向|於|在|at|to|from)\s*/i, '')
    .replace(/\s*(?:簽帳|簽賬|消費|付款|支付|扣除|扣款|交易|刷卡|completed|approved|authorised|authorized).*$/i, '')
    .replace(/(?:HKD|HK\$|USD|US\$|JPY|CNY|RMB|GBP|EUR|\$)\s*[0-9,]+(?:\.[0-9]{1,2})?/gi, '')
    .replace(/[。.!！,，;；]+$/g, '')
    .trim();
}

function extractMerchant(text: string, sourceApp: string): string {
  const normalized = text.replace(/\r?\n/g, ' · ').replace(/\s+/g, ' ').trim();

  // Pattern 1: Chinese "於/在/給/予/向 <MERCHANT> 消費/簽帳/付款" or ending at currency/punctuation
  const zhPreVerb = normalized.match(/(?:於|在|向)\s*([^\s·\-—–。，,]{1,40}(?:\s+[^\s·\-—–。，,]{1,25})?)\s*(?:簽帳|簽賬|消費|付款|支付|交易)/);
  if (zhPreVerb?.[1]) {
    const cleaned = cleanMerchantSegment(zhPreVerb[1]);
    if (cleaned.length >= 2) return cleaned;
  }

  const zhPayTo = normalized.match(/(?:給|予|來自)\s*([^·\-—–。，,]{2,40}?)(?:\s*(?:的|付款|支付|HKD|HK\$|USD|JPY|\$|$))/i);
  if (zhPayTo?.[1]) {
    const cleaned = cleanMerchantSegment(zhPayTo[1]);
    if (cleaned.length >= 2) return cleaned;
  }

  // Pattern 2: English "at <MERCHANT>" or "to <MERCHANT>"
  const enMatch = normalized.match(/\b(?:at|to)\s+([A-Za-z0-9\u4e00-\u9fff'&.\- ]{2,42}?)(?:\s*(?:on\b|with\b|using\b|for\b|via\b|·|—|-|\(|HKD|HK\$|USD|JPY|\$|$))/i);
  if (enMatch?.[1]) {
    const cleaned = cleanMerchantSegment(enMatch[1]);
    if (cleaned.length >= 2 && !/^(card|account|your|ending)$/i.test(cleaned)) return cleaned;
  }

  // Pattern 3: Separator segment (e.g. "八達通已扣除 HK$24.50 · 港鐵 MTR" or "已透過八達通支付 $32.50 - 大家樂")
  const parts = normalized.split(/\s*[·•|—–\-]\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const candidate = cleanMerchantSegment(parts[i]);
      if (
        candidate.length >= 2 &&
        candidate.toLowerCase() !== sourceApp.toLowerCase() &&
        !/^(?:八達通|octopus|payme|alipayhk|銀包|wallet|hsbc hk|bochk)$/i.test(candidate)
      ) {
        return candidate;
      }
    }
  }

  return sourceApp ? `${sourceApp} 消費` : '通知自動記帳';
}

function detectSourceApp(rawText: string, appHint?: string): string {
  const combined = `${appHint || ''} ${rawText}`.toLowerCase();
  for (const item of SOURCE_APP_HINTS) {
    if (item.keywords.some((kw) => combined.includes(kw))) {
      return item.app;
    }
  }
  if (combined.includes('銀包') || combined.includes('wallet')) return 'Apple Wallet';
  return String(appHint || '').trim() || '';
}

function matchAccountOrCard(
  state: LedgerState,
  rawText: string,
  sourceApp: string,
  last4?: string,
  cardHint?: string,
  fallbackSourceRef?: string
): { cardId?: string; accountId?: string; label?: string } {
  const combined = `${cardHint || ''} ${sourceApp} ${rawText}`.toLowerCase();

  // 1. Exact last-4 match on credit cards
  if (last4) {
    const exactCard = state.creditCards.find((c) => String(c.last4 || '').trim() === last4);
    if (exactCard) return { cardId: exactCard.id, label: `${exactCard.name} (•••• ${exactCard.last4})` };
  }

  // 2. Specific cardHint or card name match
  if (cardHint) {
    const q = cardHint.trim().toLowerCase();
    const byCardHint = state.creditCards.find(
      (c) => c.name.toLowerCase().includes(q) || c.bank.toLowerCase().includes(q)
    );
    if (byCardHint) return { cardId: byCardHint.id, label: byCardHint.name };
  }

  // 3. Wallet match (Octopus / PayMe / AlipayHK / WeChat Pay)
  const walletKeywords: Array<{ keys: string[]; accMatch: string[] }> = [
    { keys: ['八達通', 'octopus'], accMatch: ['八達通', 'octopus'] },
    { keys: ['payme'], accMatch: ['payme'] },
    { keys: ['alipay', '支付寶'], accMatch: ['alipay', '支付寶'] },
    { keys: ['wechat', '微信'], accMatch: ['wechat', '微信'] },
  ];
  for (const wk of walletKeywords) {
    if (wk.keys.some((k) => combined.includes(k))) {
      const acc = state.accounts.find(
        (a) => a.type !== 'loan' && wk.accMatch.some((m) => a.name.toLowerCase().includes(m))
      );
      if (acc) return { accountId: acc.id, label: acc.name };
    }
  }

  // 4. Credit card name or bank keyword match
  for (const card of state.creditCards) {
    const cardNameLow = card.name.toLowerCase();
    if (cardNameLow.length >= 3 && combined.includes(cardNameLow)) {
      return { cardId: card.id, label: card.name };
    }
  }
  const appInfo = SOURCE_APP_HINTS.find((h) => h.app === sourceApp);
  if (appInfo) {
    const cardByBank = state.creditCards.find((c) =>
      appInfo.keywords.some((kw) => c.bank.toLowerCase().includes(kw) || c.name.toLowerCase().includes(kw))
    );
    if (cardByBank) return { cardId: cardByBank.id, label: cardByBank.name };

    const accByBank = state.accounts.find(
      (a) =>
        a.type !== 'loan' &&
        a.type !== 'mpf' &&
        appInfo.keywords.some((kw) => a.name.toLowerCase().includes(kw))
    );
    if (accByBank) return { accountId: accByBank.id, label: accByBank.name };
  }

  // 5. Explicit fallback sourceRef from Shortcut URL (e.g. "card:xxx" or "acc:yyy")
  if (fallbackSourceRef) {
    if (fallbackSourceRef.startsWith('card:')) {
      const c = state.creditCards.find((x) => x.id === fallbackSourceRef.slice(5));
      if (c) return { cardId: c.id, label: c.name };
    } else if (fallbackSourceRef.startsWith('acc:')) {
      const a = state.accounts.find((x) => x.id === fallbackSourceRef.slice(4));
      if (a) return { accountId: a.id, label: a.name };
    }
  }

  return {};
}

function suggestCategory(state: LedgerState, merchant: string, txType: 'expense' | 'income'): string {
  const cats =
    txType === 'income'
      ? Object.keys(state.customIncomeCategories || {})
      : Object.keys(state.customCategories || {});
  const fallback = cats[0] || (txType === 'income' ? '其他收入' : '飲食');
  const merchLow = merchant.trim().toLowerCase();
  if (!merchLow) return fallback;

  // 1. Learn from user's own recent transaction history first
  for (const tx of state.transactions) {
    if (tx.type !== txType) continue;
    const txMerch = String(tx.merchant || tx.title || '').trim().toLowerCase();
    if (!txMerch) continue;
    if (txMerch === merchLow || (merchLow.length >= 3 && (txMerch.includes(merchLow) || merchLow.includes(txMerch)))) {
      const mainCat = String(tx.category || '').split('·')[0].trim();
      if (mainCat && cats.includes(mainCat)) return mainCat;
    }
  }

  // 2. Built-in HK merchant keywords
  if (txType === 'expense') {
    for (const group of HK_CATEGORY_KEYWORDS) {
      if (group.keywords.some((kw) => merchLow.includes(kw))) {
        if (cats.includes(group.category)) return group.category;
      }
    }
  }

  return fallback;
}

export function parsePaymentNotificationText(
  rawText: string,
  state: LedgerState,
  opts: { appHint?: string; cardHint?: string; fallbackSourceRef?: string } = {}
): ParsedPaymentNotification {
  const cleanRaw = String(rawText || '').trim();
  const { amount, currency } = extractAmountAndCurrency(cleanRaw);
  const lowRaw = cleanRaw.toLowerCase();
  const isExpenseOverride = EXPENSE_OVERRIDE_REGEX.test(cleanRaw);
  const isIncome =
    !isExpenseOverride &&
    (ZH_INCOME_KEYWORDS.some((kw) => lowRaw.includes(kw)) || EN_INCOME_REGEX.test(cleanRaw));
  const txType: 'expense' | 'income' = isIncome ? 'income' : 'expense';
  const sourceApp = detectSourceApp(cleanRaw, opts.appHint);
  const last4 = extractLast4(cleanRaw);
  const merchant = extractMerchant(cleanRaw, sourceApp);
  const matched = matchAccountOrCard(state, cleanRaw, sourceApp, last4, opts.cardHint, opts.fallbackSourceRef);
  const suggestedCategory = suggestCategory(state, merchant, txType);

  const confidence: 'high' | 'medium' | 'low' =
    amount > 0 && (matched.cardId || matched.accountId) && merchant !== '通知自動記帳'
      ? 'high'
      : amount > 0
      ? 'medium'
      : 'low';

  return {
    rawText: cleanRaw,
    amount,
    currency,
    txType,
    merchant,
    sourceApp,
    last4,
    matchedCardId: matched.cardId,
    matchedAccountId: matched.accountId,
    matchedSourceLabel: matched.label,
    suggestedCategory,
    confidence,
  };
}
