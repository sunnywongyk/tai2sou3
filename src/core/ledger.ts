import type {
  Account,
  CreditCard,
  FinanceBaseSnapshot,
  Holding,
  LedgerState,
  MonthlyCheckpoint,
  Transaction,
} from '../types/ledger.ts';
import {
  DEFAULT_FX_RATES,
  createUniqueId,
  deepClone,
  financeMoney,
  formatCrossFxQuote,
  getCurrencyRate,
  getLocalDateStr,
  safeDateISO,
} from './money.ts';
import { DEFAULT_BROKERS, evaluateHoldingPnL, getTickerInfo, normalizeTicker } from './stocks.ts';
import { computeCardRebate } from './cards.ts';
import { APP_VERSION } from './version.ts';

const LEGACY_V57_EXPENSE_CATEGORIES: Record<string, string[]> = {
  飲食: ['早餐', '午餐', '晚餐', '咖啡茶飲', '外賣', '買餸'],
  交通: ['港鐵', '巴士小巴', '的士/Uber', '泊車隧道'],
  日常: ['超市', '日用品', '個人護理', '家居'],
  服飾: ['衫褲鞋襪', '飾物', '網購'],
  居住: ['租金', '管理費', '水電煤', '寬頻電話'],
  娛樂: ['電影', '旅遊', '遊戲訂閱', '運動'],
  醫療: ['診金', '藥房', '保險'],
  教育: ['書籍', '課程'],
  利息手續費: ['貸款利息', '銀行手續費', '外幣手續費'],
  其他: ['雜項', '禮物利是'],
};

export const DEFAULT_EXPENSE_CATEGORIES: Record<string, string[]> = {
  飲食: ['早餐', '午餐', '下午茶', '晚餐', '宵夜', '咖啡茶飲', '外賣', '零食', '買餸'],
  交通: ['港鐵', '巴士／小巴', '的士/Uber', '燃油', '泊車隧道'],
  日常: ['超市', '日用品', '個人護理', '家居雜貨'],
  服飾: ['衣服', '鞋襪', '袋', '配飾', '網購'],
  家居: ['租金', '樓宇按揭', '差餉及地租', '管理費', '水費', '電費', '煤氣費', '家居保險', '固網電話費', '寬頻上網費'],
  訂閱: ['流動數據', '收費電視', '串流影音', '雲端／軟件'],
  娛樂: ['旅行', '電影', '遊戲', '演唱會及表演', '運動健身'],
  醫療: ['西醫', '中醫', '牙科', '身體檢查', '藥物', '保健品', '醫療保險'],
  教育: ['書籍', '課程'],
  增值電子錢包: ['八達通', 'PayMe', 'AlipayHK', 'WeChat Pay HK'],
  利息手續費: ['貸款利息', '銀行手續費', '外幣手續費'],
  其他: ['雜項', '禮物利是'],
};

const LEGACY_V57_INCOME_CATEGORIES: Record<string, string[]> = {
  薪金: ['月薪', '花紅', '雙糧', '津貼'],
  投資: ['股息', '定期利息', '賣股獲利'],
  退款: ['網購退款', '信用卡退款', '報銷收回'],
  兼職: ['自由業', '二手出售'],
  其他: ['利是', '雜項收入'],
};

const LEGACY_V57_INCOME_WITH_WALLET_SUBS: Record<string, string[]> = {
  薪金: ['月薪', '花紅', '雙糧', '津貼'],
  投資: ['股息', '定期利息', '賣股獲利'],
  退款: ['網購退款', '信用卡退款', '報銷收回'],
  兼職: ['自由業', '二手出售'],
  增值電子錢包: ['八達通', 'PayMe', 'AlipayHK', 'WeChat Pay HK'],
  其他: ['利是', '雜項收入'],
};

export const DEFAULT_INCOME_CATEGORIES: Record<string, string[]> = {
  薪金: ['月薪', '花紅', '雙糧', '津貼'],
  投資: ['股息', '定期利息', '賣股獲利'],
  退款: ['網購退款', '信用卡退款', '報銷收回'],
  兼職: ['自由業', '二手出售'],
  增值電子錢包: [],
  其他: ['利是', '雜項收入'],
};

export const DEFAULT_ACCOUNT_GROUPS = [
  { id: 'grp_bank', name: '銀行戶口', desc: '儲蓄、支票及定期存款', isSystem: true },
  { id: 'grp_wallet', name: '電子錢包及現金', desc: '八達通、PayMe、AlipayHK 及現金', isSystem: true },
  { id: 'grp_broker', name: '證券投資戶口', desc: '富途、IBKR、SoFi 等券商戶口', isSystem: true },
  { id: 'grp_loan', name: '貸款與負債', desc: '按揭、私人貸款及學貸', isSystem: true },
];

export const DEFAULT_FEATURE_TOGGLES: NonNullable<LedgerState['featureToggles']> = {
  tags: true,
  notes: true,
  stocks: true,
  subscription: true,
  budget: true,
  calendarHoliday: true,
  cardAdvisor: true,
  safeToSpend: true,
  calendarView: true,
  applePayShortcut: true,
  mpfAndDeposit: true,
  splitCategory: true,
  recurringBurnRate: true,
  pdfReport: true,
  syncReminder: true,
  receiptPhotos: true,
  webAuthnUnlock: true,
  liveStockQuotes: true,
};

export type FeaturePresetId = 'lite' | 'standard' | 'full';

export const FEATURE_TOGGLE_PRESETS: Record<FeaturePresetId, NonNullable<LedgerState['featureToggles']>> = {
  // 精簡記帳模式：照顧只需要輕鬆記帳的新手／試用用戶，隱藏股票、MPF、多分類拆帳、PDF、收據等進階功能
  lite: {
    tags: false,
    notes: true,
    stocks: false,
    subscription: false,
    budget: true,
    calendarHoliday: false,
    cardAdvisor: false,
    safeToSpend: true,
    calendarView: true,
    applePayShortcut: false,
    mpfAndDeposit: false,
    splitCategory: false,
    recurringBurnRate: false,
    pdfReport: false,
    syncReminder: false,
    receiptPhotos: false,
    webAuthnUnlock: false,
    liveStockQuotes: false,
  },
  // 標準理財模式：日常記帳＋預算＋揀卡軍師＋月曆＋定期交易＋標籤
  standard: {
    tags: true,
    notes: true,
    stocks: false,
    subscription: true,
    budget: true,
    calendarHoliday: true,
    cardAdvisor: true,
    safeToSpend: true,
    calendarView: true,
    applePayShortcut: true,
    mpfAndDeposit: true,
    splitCategory: false,
    recurringBurnRate: true,
    pdfReport: false,
    syncReminder: true,
    receiptPhotos: false,
    webAuthnUnlock: true,
    liveStockQuotes: true,
  },
  // 全功能專業模式：開啟全部 18 個模組
  full: { ...DEFAULT_FEATURE_TOGGLES },
};

export function applyFeatureTogglePreset(state: LedgerState, preset: FeaturePresetId): void {
  state.featureToggles = { ...FEATURE_TOGGLE_PRESETS[preset] };
  if (!state.featureToggles.stocks && state.txTypeFilter === 'stock') state.txTypeFilter = 'all';
  if (!state.featureToggles.subscription && state.txTypeFilter === 'subscription') state.txTypeFilter = 'all';
}

export function createEmptyState(): LedgerState {
  const nowIso = new Date().toISOString();
  return {
    schemaVersion: 6,
    appVersion: APP_VERSION,
    activeTab: 'dashboard',
    assetsSubTab: 'accounts',
    analyticsSubTab: 'budget',
    summaryPeriod: 'month',
    stockViewMode: 'merged',
    hideBalance: false,
    onboardingCompleted: false,
    accounts: [],
    accountGroups: deepClone(DEFAULT_ACCOUNT_GROUPS),
    creditCards: [],
    installmentPlans: [],
    holdings: [],
    transactions: [],
    deletedTransactions: [],
    recurringTransactions: [],
    quickTemplates: [],
    brokers: deepClone(DEFAULT_BROKERS),
    brokersVersion: '2026-12-27',
    budgets: {
      monthlyTotal: 0,
      categories: {},
      rolloverCategories: {},
      sinkingFunds: [],
    },
    tags: ['日常', '工作', '旅行', '報銷'],
    txTagFilter: '',
    txAccountFilter: '',
    txTypeFilter: 'all',
    txReconcileFilter: 'all',
    customCategories: deepClone(DEFAULT_EXPENSE_CATEGORIES),
    customIncomeCategories: deepClone(DEFAULT_INCOME_CATEGORIES),
    enabledCurrencies: { HKD: true },
    featureToggles: { ...DEFAULT_FEATURE_TOGGLES },
    fxRates: { ...DEFAULT_FX_RATES },
    fxManualOverrides: {},
    realizedStockPnL: 0,
    totalDividendHKD: 0,
    netWorthHistory: [],
    generalSettings: {
      theme: 'system',
      dateFormat: 'YYYY-MM-DD',
      monthStartDay: 1,
      showTxTime: false,
      includeInvestInExpense: false,
      includeCsvInSummary: true,
      showHkHolidays: true,
      stockCostMethod: 'diluted',
      hideReimbursableFromBudget: true,
    },
    security: {
      pinEnabled: false,
      biometricEnabled: false,
      blurOnBackground: true,
      autoLockMinutes: 5,
    },
    cloudSync: {
      provider: 'none',
      autoRemindDays: 14,
      unsyncedChangesCount: 0,
    },
    financeEngine: {
      version: 1,
      nextSeq: 1,
      initializedAt: nowIso,
      base: { accounts: [], creditCards: [], holdings: [], realizedStockPnL: 0 },
      checkpoints: [],
    },
  };
}

export function accountCurrency(acc: Partial<Account> | undefined): string {
  return String(acc?.currency || 'HKD').trim().toUpperCase() || 'HKD';
}

/**
 * Returns a normalized map of all cash currency pockets for an account.
 * Always keeps primary currency aligned with `acc.balance` for 100% single-currency compatibility.
 */
export function getAccountCurrencyBalances(acc: Pick<Account, 'currency' | 'balance' | 'currencyBalances' | 'type'>): Record<string, number> {
  const primary = accountCurrency(acc);
  const primaryBal = acc.type === 'loan' ? Math.abs(financeMoney(acc.balance)) : financeMoney(acc.balance);
  const out: Record<string, number> = { [primary]: primaryBal };
  if (acc.currencyBalances && typeof acc.currencyBalances === 'object') {
    for (const [rawCode, rawAmt] of Object.entries(acc.currencyBalances)) {
      const code = String(rawCode || '').trim().toUpperCase();
      if (!code || code === primary) continue;
      out[code] = financeMoney(rawAmt);
    }
  }
  return out;
}

export function getAccountCurrencies(acc: Pick<Account, 'currency' | 'balance' | 'currencyBalances' | 'type'>): string[] {
  return Object.keys(getAccountCurrencyBalances(acc));
}

export function isMultiCurrencyAccount(acc: Pick<Account, 'currency' | 'currencyBalances'>): boolean {
  const primary = accountCurrency(acc);
  if (!acc.currencyBalances) return false;
  return Object.keys(acc.currencyBalances).some((k) => String(k || '').trim().toUpperCase() !== primary);
}

export function adjustAccountCurrencyBalance(
  acc: Account,
  targetCurrency: string,
  delta: number,
  clampNonNegative = false
): void {
  const primary = accountCurrency(acc);
  const ccy = String(targetCurrency || primary).trim().toUpperCase() || primary;
  const applyDelta = (cur: number) => {
    const next = financeMoney(cur + delta);
    return clampNonNegative ? Math.max(0, next) : next;
  };
  if (ccy === primary) {
    acc.balance = applyDelta(acc.balance);
    if (acc.currencyBalances) {
      acc.currencyBalances[primary] = acc.balance;
    }
    return;
  }
  const map = getAccountCurrencyBalances(acc);
  map[ccy] = applyDelta(map[ccy] ?? 0);
  acc.currencyBalances = map;
}

export function computeAccountTotalHKD(
  acc: Pick<Account, 'currency' | 'balance' | 'currencyBalances' | 'type'>,
  fxRates: Record<string, number>,
  fxManualOverrides?: Record<string, number>
): number {
  const map = getAccountCurrencyBalances(acc);
  let total = 0;
  for (const [ccy, amt] of Object.entries(map)) {
    const fx = getCurrencyRate(ccy, fxRates, fxManualOverrides) || 0;
    total += financeMoney(amt * fx);
  }
  return acc.type === 'loan' ? Math.abs(financeMoney(total)) : financeMoney(total);
}

export function getAccountOpeningBalances(state: LedgerState, accountId: string): Record<string, number> {
  ensureFinanceEngine(state);
  const acc = state.accounts.find((a) => a.id === accountId);
  const baseRec = state.financeEngine.base.accounts.find((b) => b.id === accountId);
  if (!acc) return {};
  const primary = accountCurrency(acc);
  const out: Record<string, number> = {
    [primary]: financeMoney(baseRec ? baseRec.balance : acc.balance),
  };
  if (baseRec?.currencyBalances) {
    for (const [k, v] of Object.entries(baseRec.currencyBalances)) {
      const c = String(k || '').trim().toUpperCase();
      if (c && c !== primary) out[c] = financeMoney(v);
    }
  }
  // Also include any currency pockets currently on `acc` (defaulting opening to 0 if created via later FX transfer)
  if (acc.currencyBalances) {
    for (const k of Object.keys(acc.currencyBalances)) {
      const c = String(k || '').trim().toUpperCase();
      if (c && !(c in out)) out[c] = 0;
    }
  }
  return out;
}

/**
 * Updates an account's opening cash balance(s) (primary + optional multi-currency pockets)
 * in `financeEngine.base.accounts` and atomically replays all transactions cleanly.
 */
export function updateAccountOpeningBalances(
  state: LedgerState,
  accountId: string,
  openingBalances: Record<string, number>
): { ok: boolean; error?: string } {
  ensureFinanceEngine(state);
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return { ok: false, error: '找不到指定的戶口' };

  const primary = accountCurrency(acc);
  const cleaned: Record<string, number> = {};
  for (const [rawCode, rawVal] of Object.entries(openingBalances || {})) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) continue;
    const val = financeMoney(rawVal);
    if (!Number.isFinite(val)) continue;
    cleaned[code] = acc.type === 'loan' ? Math.abs(val) : val;
  }
  if (!(primary in cleaned)) {
    cleaned[primary] = acc.type === 'loan' ? Math.abs(financeMoney(acc.balance)) : financeMoney(acc.balance);
  }

  const backup = deepClone(state);
  const hasMulti = Object.keys(cleaned).length > 1;
  let baseRec = state.financeEngine.base.accounts.find((b) => b.id === accountId);
  if (!baseRec) {
    baseRec = { id: accountId, balance: cleaned[primary], currency: primary };
    state.financeEngine.base.accounts.push(baseRec);
  }
  baseRec.balance = cleaned[primary];
  if (hasMulti) {
    baseRec.currencyBalances = { ...cleaned };
  } else {
    delete baseRec.currencyBalances;
  }

  acc.updatedAt = new Date().toISOString();
  state.financeEngine.checkpoints = [];
  const res = rebuildFinanceState(state);
  if (!res.ok) {
    Object.assign(state, backup);
    return res;
  }
  state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
  state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + 1;
  return { ok: true };
}

function serializeAccountBaseSnap(a: Account): FinanceBaseSnapshot['accounts'][number] {
  const primary = accountCurrency(a);
  const bal = a.type === 'loan' ? Math.abs(financeMoney(a.balance)) : financeMoney(a.balance);
  const multi = isMultiCurrencyAccount(a) ? getAccountCurrencyBalances(a) : undefined;
  return {
    id: a.id,
    balance: bal,
    currency: primary,
    ...(multi ? { currencyBalances: multi } : {}),
  };
}

export function findHoldingSlot(holdings: Holding[], ticker: string, accountId = ''): Holding | undefined {
  const norm = normalizeTicker(ticker);
  const acc = String(accountId || '');
  return holdings.find((h) => normalizeTicker(h.ticker) === norm && String(h.accountId || '') === acc);
}

export function snapshotFinanceBase(state: LedgerState): FinanceBaseSnapshot {
  return {
    accounts: state.accounts.map(serializeAccountBaseSnap),
    creditCards: state.creditCards.map((c) => ({
      id: c.id,
      billedAmount: financeMoney(c.billedAmount),
      unbilledAmount: financeMoney(c.unbilledAmount),
      prepaidBalance: financeMoney(c.prepaidBalance),
      rebateBalance: financeMoney(c.rebateBalance),
      milesBalance: financeMoney(c.milesBalance),
    })),
    holdings: deepClone(state.holdings),
    realizedStockPnL: financeMoney(state.realizedStockPnL),
  };
}

export function registerBaseAccount(state: LedgerState, acc: Account): void {
  ensureFinanceEngine(state);
  if (!state.financeEngine.base.accounts.some((x) => x.id === acc.id)) {
    state.financeEngine.base.accounts.push(serializeAccountBaseSnap(acc));
  }
  state.financeEngine.checkpoints = [];
}

export function registerBaseCard(state: LedgerState, card: CreditCard): void {
  ensureFinanceEngine(state);
  if (!state.financeEngine.base.creditCards.some((x) => x.id === card.id)) {
    state.financeEngine.base.creditCards.push({
      id: card.id,
      billedAmount: financeMoney(card.billedAmount),
      unbilledAmount: financeMoney(card.unbilledAmount),
      prepaidBalance: financeMoney(card.prepaidBalance),
      rebateBalance: financeMoney(card.rebateBalance),
      milesBalance: financeMoney(card.milesBalance),
    });
  }
  state.financeEngine.checkpoints = [];
}

export function registerBaseHolding(state: LedgerState, holding: Holding): void {
  ensureFinanceEngine(state);
  if (!findHoldingSlot(state.financeEngine.base.holdings, holding.ticker, holding.accountId)) {
    state.financeEngine.base.holdings.push(deepClone(holding));
  }
  state.financeEngine.checkpoints = [];
}

export function ensureFinanceEngine(state: LedgerState): void {
  state.accounts = Array.isArray(state.accounts) ? state.accounts : [];
  state.creditCards = Array.isArray(state.creditCards) ? state.creditCards : [];
  state.holdings = Array.isArray(state.holdings) ? state.holdings : [];
  state.transactions = Array.isArray(state.transactions) ? state.transactions : [];
  state.deletedTransactions = Array.isArray(state.deletedTransactions) ? state.deletedTransactions : [];
  state.installmentPlans = Array.isArray(state.installmentPlans) ? state.installmentPlans : [];
  state.quickTemplates = Array.isArray(state.quickTemplates) ? state.quickTemplates : [];
  state.netWorthHistory = Array.isArray(state.netWorthHistory) ? state.netWorthHistory : [];

  // Migrate legacy credit card negative unbilled & legacy miles baseRate (1 / baseRate)
  for (const c of state.creditCards) {
    c.billedAmount = financeMoney(c.billedAmount);
    c.unbilledAmount = financeMoney(c.unbilledAmount);
    c.prepaidBalance = financeMoney(c.prepaidBalance);
    c.rebateBalance = financeMoney(c.rebateBalance);
    c.milesBalance = financeMoney(c.milesBalance);
    if (c.unbilledAmount < 0) {
      c.prepaidBalance = financeMoney(c.prepaidBalance + Math.abs(c.unbilledAmount));
      c.unbilledAmount = 0;
    }
    if (c.rewardUnit === '飛行里數' && !(Number(c.hkdPerMile) > 0)) {
      const legacyBase = Number(c.baseRate || 0);
      if (legacyBase > 0) {
        c.hkdPerMile = Number((1 / legacyBase).toFixed(4));
        c._migratedLegacyMilesRate = true;
      } else {
        c.hkdPerMile = 5;
      }
    }
    if (!Array.isArray(c.rules)) c.rules = [];
  }

  for (const h of state.holdings) {
    h.ticker = normalizeTicker(h.ticker);
    const info = getTickerInfo(h.ticker);
    h.currency = String(h.currency || info.currency || 'HKD').toUpperCase();
    h.accountId = String(h.accountId || '');
    if (h.weightedAvgCost == null) h.weightedAvgCost = Number(h.avgCost || 0);
    if (h.avgCost == null) h.avgCost = h.weightedAvgCost;
    if (h.costBasisHKD == null && h.currency === 'HKD') {
      h.costBasisHKD = financeMoney(h.shares * h.weightedAvgCost);
      h.costBasisFxRate = 1;
    }
  }

  if (!state.financeEngine || state.financeEngine.version !== 1 || !state.financeEngine.base) {
    state.financeEngine = {
      version: 1,
      nextSeq: 1,
      initializedAt: new Date().toISOString(),
      base: snapshotFinanceBase(state),
      checkpoints: [],
    };
  } else {
    state.financeEngine.nextSeq = Math.max(1, Number(state.financeEngine.nextSeq || 1));
    if (!Array.isArray(state.financeEngine.checkpoints)) state.financeEngine.checkpoints = [];
    for (const a of state.accounts) {
      if (!state.financeEngine.base.accounts.some((x) => x.id === a.id)) {
        state.financeEngine.base.accounts.push(serializeAccountBaseSnap(a));
      }
    }
    for (const c of state.creditCards) {
      if (!state.financeEngine.base.creditCards.some((x) => x.id === c.id)) {
        state.financeEngine.base.creditCards.push({
          id: c.id,
          billedAmount: financeMoney(c.billedAmount),
          unbilledAmount: financeMoney(c.unbilledAmount),
          prepaidBalance: financeMoney(c.prepaidBalance),
          rebateBalance: financeMoney(c.rebateBalance),
          milesBalance: financeMoney(c.milesBalance),
        });
      }
    }
  }
}

/**
 * Hydrate raw JSON from v3.0 RC2/RC3 or v4.0 into a clean v6 LedgerState.
 */
export function hydrateAndMigrateState(rawJson: string): LedgerState {
  const parsed = JSON.parse(rawJson);
  const base = createEmptyState();
  const payload = parsed?.state && typeof parsed.state === 'object' ? parsed.state : parsed;

  const merged: LedgerState = {
    ...base,
    ...payload,
    schemaVersion: 6,
    appVersion: APP_VERSION,
    activeTab: ['dashboard', 'analytics', 'assets', 'settings'].includes(payload?.activeTab)
      ? payload.activeTab
      : 'dashboard',
    txTypeFilter: ['all', 'expense', 'subscription', 'cashout', 'stock'].includes(payload?.txTypeFilter)
      ? payload.txTypeFilter
      : 'all',
    generalSettings: { ...base.generalSettings, ...(payload?.generalSettings || {}) },
    featureToggles: { ...DEFAULT_FEATURE_TOGGLES, ...(payload?.featureToggles || {}) },
    enabledCurrencies: { HKD: true, ...(payload?.enabledCurrencies || {}) },
    security: { ...base.security, ...(payload?.security || {}) },
    cloudSync: { ...base.cloudSync, ...(payload?.cloudSync || {}) },
    budgets: {
      monthlyTotal: Number(payload?.budgets?.monthlyTotal || 0),
      categories: { ...(payload?.budgets?.categories || {}) },
      rolloverCategories: { ...(payload?.budgets?.rolloverCategories || {}) },
      sinkingFunds: Array.isArray(payload?.budgets?.sinkingFunds) ? payload.budgets.sinkingFunds : [],
      ...(payload?.budgets?.updatedAt ? { updatedAt: String(payload.budgets.updatedAt) } : {}),
    },
    fxRates: { ...DEFAULT_FX_RATES, ...(payload?.fxRates || {}) },
    fxManualOverrides: { ...(payload?.fxManualOverrides || {}) },
  };

  if (!Array.isArray(merged.accountGroups) || merged.accountGroups.length === 0) {
    merged.accountGroups = deepClone(DEFAULT_ACCOUNT_GROUPS);
  }
  if (!Array.isArray(merged.brokers) || merged.brokers.length === 0) {
    merged.brokers = deepClone(DEFAULT_BROKERS);
  } else {
    const existingBrokerIds = new Set(merged.brokers.map((b) => b.id));
    for (const defBroker of DEFAULT_BROKERS) {
      if (!existingBrokerIds.has(defBroker.id)) {
        merged.brokers.push(deepClone(defBroker));
      }
    }
  }
  if (!merged.customCategories || !Object.keys(merged.customCategories).length) {
    merged.customCategories = deepClone(DEFAULT_EXPENSE_CATEGORIES);
  } else if (isCategoryMapEqual(merged.customCategories, LEGACY_V57_EXPENSE_CATEGORIES)) {
    merged.customCategories = deepClone(DEFAULT_EXPENSE_CATEGORIES);
  }
  if (!merged.customIncomeCategories || !Object.keys(merged.customIncomeCategories).length) {
    merged.customIncomeCategories = deepClone(DEFAULT_INCOME_CATEGORIES);
  } else if (
    isCategoryMapEqual(merged.customIncomeCategories, LEGACY_V57_INCOME_CATEGORIES) ||
    isCategoryMapEqual(merged.customIncomeCategories, LEGACY_V57_INCOME_WITH_WALLET_SUBS)
  ) {
    merged.customIncomeCategories = deepClone(DEFAULT_INCOME_CATEGORIES);
  }

  // Mark onboarding complete if user already has accounts, cards, or transactions
  if (merged.accounts.length > 0 || merged.creditCards.length > 0 || merged.transactions.length > 0) {
    merged.onboardingCompleted = true;
  }

  const hadEngine = !!(payload?.financeEngine && payload.financeEngine.version === 1 && payload.financeEngine.base);
  if (!hadEngine && !merged.migrationInfo && merged.transactions.length > 0) {
    merged.migrationInfo = {
      status: 'legacy-baseline-created',
      source: 'v3-import',
      sourceVersion: String(parsed?.appVersion || payload?.appVersion || 'v3.0'),
      migratedAt: new Date().toISOString(),
      preservedLegacyTransactions: merged.transactions.length,
    };
  }

  ensureFinanceEngine(merged);
  return merged;
}

function unitsInCurrencyFromHKD(
  state: LedgerState,
  amountHKD: number,
  targetCurrency: string,
  explicitUnits?: number | null,
  lockedAccountFxRate?: number | null
): number {
  if (explicitUnits != null && Number.isFinite(Number(explicitUnits)) && Number(explicitUnits) >= 0) {
    return financeMoney(explicitUnits);
  }
  const ccy = String(targetCurrency || 'HKD').trim().toUpperCase() || 'HKD';
  if (ccy === 'HKD') return financeMoney(amountHKD);
  if (lockedAccountFxRate != null && Number.isFinite(Number(lockedAccountFxRate)) && Number(lockedAccountFxRate) > 0) {
    return financeMoney(amountHKD / Number(lockedAccountFxRate));
  }
  const fx = getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides);
  if (!(fx > 0)) throw new Error(`缺少戶口貨幣 ${ccy} 的有效匯率`);
  return financeMoney(amountHKD / fx);
}

export function resolveAccountTargetCurrency(
  acc: Account,
  explicitCcy?: string | null,
  preferredCcy?: string | null
): string {
  const primary = accountCurrency(acc);
  const exp = String(explicitCcy || '').trim().toUpperCase();
  if (exp) return exp;
  const pref = String(preferredCcy || '').trim().toUpperCase();
  if (pref && acc.currencyBalances && pref in acc.currencyBalances) {
    return pref;
  }
  return primary;
}

function applyFinanceEvent(state: LedgerState, tx: Transaction, replayedMonthTxs?: Transaction[]): void {
  const amount = financeMoney(tx.amountHKD);
  const findAcc = (id?: string | null) => state.accounts.find((a) => a.id === id);
  const findCard = (id?: string | null) => state.creditCards.find((c) => c.id === id);
  const accIdFromRef = (ref?: string) => (String(ref || '').startsWith('acc:') ? String(ref).slice(4) : '');

  if (tx.type === 'expense' || tx.type === 'income') {
    if (!Number.isFinite(amount) || amount < 0) {
      tx._financeError = '交易金額必須為零或正數';
      return;
    }
    if (tx.rebateOffsetCardId && Number(tx.rebateOffset || 0) > 0) {
      const offsetCard = findCard(tx.rebateOffsetCardId);
      const offset = financeMoney(tx.rebateOffset);
      if (!offsetCard || offsetCard.rebateBalance + 0.005 < offset) {
        tx._financeError = '回贈抵銷額超過當時可用回贈，請檢查交易次序';
        return;
      }
      offsetCard.rebateBalance = Math.max(0, financeMoney(offsetCard.rebateBalance - offset));
    }

    if (String(tx.accountRef || '').startsWith('card:')) {
      const c = findCard(String(tx.accountRef).slice(5));
      if (!c) {
        tx._financeError = '信用卡交易所選卡片不存在';
        return;
      }
      if (tx.type === 'expense') {
        const prepaidUsed = Math.min(Math.max(0, c.prepaidBalance), amount);
        c.prepaidBalance = financeMoney(c.prepaidBalance - prepaidUsed);
        c.unbilledAmount = financeMoney(c.unbilledAmount + amount - prepaidUsed);
        if (tx.excludeFromStats) {
          tx.rebateEarned = 0;
          tx.rebateRuleId = null;
          tx.rebateRuleName = undefined;
          tx.isPromo = false;
        } else {
          if (replayedMonthTxs && (c.rules || []).some((r) => Number(r.monthlyCap || 0) > 0)) {
            const rw = computeCardRebate(
              c,
              amount,
              tx.category,
              tx.merchant || tx.title,
              tx.date,
              replayedMonthTxs,
              tx.id,
              tx.fxFeeHKD || 0
            );
            tx.rebateEarned = rw.rebate;
            tx.rebateUnit = rw.unit;
            tx.rebateRuleId = rw.ruleId;
            tx.rebateRuleName = rw.ruleName;
            tx.isPromo = rw.isPromo;
          }
          const reward = Math.max(0, Number(tx.rebateEarned || 0));
          if ((tx.rebateUnit || c.rewardUnit) === '飛行里數') {
            c.milesBalance = financeMoney(c.milesBalance + reward);
          } else {
            c.rebateBalance = financeMoney(c.rebateBalance + reward);
          }
        }
        tx.prepaidUsed = financeMoney(prepaidUsed);
      } else {
        // Card income = refund
        let remaining = amount;
        const unbilledReduced = Math.min(remaining, Math.max(0, c.unbilledAmount));
        c.unbilledAmount = financeMoney(c.unbilledAmount - unbilledReduced);
        remaining = financeMoney(remaining - unbilledReduced);
        const billedReduced = Math.min(remaining, Math.max(0, c.billedAmount));
        c.billedAmount = financeMoney(c.billedAmount - billedReduced);
        remaining = financeMoney(remaining - billedReduced);
        c.prepaidBalance = financeMoney(c.prepaidBalance + remaining);
        tx.refundBreakdown = { unbilledReduced, billedReduced, prepaidAdded: remaining };

        if (tx.refundOfTxId) {
          const orig = state.transactions.find((x) => x.id === tx.refundOfTxId);
          if (orig && orig.type === 'expense' && orig.accountRef === `card:${c.id}`) {
            const ratio = Math.min(1, amount / Math.max(0.01, Number(orig.amountHKD || 0)));
            const reversal = financeMoney(Number(orig.rebateEarned || 0) * ratio);
            if ((orig.rebateUnit || c.rewardUnit) === '飛行里數') {
              c.milesBalance = Math.max(0, financeMoney(c.milesBalance - reversal));
            } else {
              c.rebateBalance = Math.max(0, financeMoney(c.rebateBalance - reversal));
            }
            tx.rewardReversal = reversal;
          }
        }
      }
    } else if (!tx.accountRef || tx.accountRef === 'none') {
      tx.accountRef = 'none';
      tx.isCard = false;
      if (!tx.accountName) tx.accountName = '純記帳';
      tx.accountAmount = null;
      tx.accountCurrency = undefined;
    } else {
      const a = findAcc(accIdFromRef(tx.accountRef));
      if (!a) {
        tx._financeError = '交易所選戶口不存在';
        return;
      }
      if (a.type === 'loan') {
        const isLoanCalibration = Boolean(tx.excludeFromStats && String(tx.id || '').startsWith('txcal'));
        if (!isLoanCalibration) {
          tx._financeError = '貸款戶口不能作為一般收支付款來源，請使用轉帳還款';
          return;
        }
        const loanCcy = accountCurrency(a);
        let units: number;
        try {
          units = unitsInCurrencyFromHKD(state, amount, loanCcy, tx.accountAmount, tx.accountFxRate);
        } catch (err) {
          tx._financeError = (err as Error).message;
          return;
        }
        tx.accountCurrency = loanCcy;
        tx.accountFxRate = tx.accountFxRate || getCurrencyRate(loanCcy, state.fxRates, state.fxManualOverrides);
        tx.accountAmount = units;
        // For loan calibration: expense increases loan debt, income reduces loan debt
        adjustAccountCurrencyBalance(a, loanCcy, tx.type === 'expense' ? units : -units, true);
        return;
      }
      const txOrigCcy = String(tx.originalCurrency || 'HKD').trim().toUpperCase();
      const targetCcy = resolveAccountTargetCurrency(a, tx.accountCurrency, txOrigCcy);
      const sameCcyUnits =
        tx.accountAmount == null && txOrigCcy === targetCcy && Number(tx.originalAmount || 0) > 0 && !(Number(tx.rebateOffset || 0) > 0)
          ? financeMoney(tx.originalAmount)
          : tx.accountAmount;
      let units: number;
      try {
        units = unitsInCurrencyFromHKD(state, amount, targetCcy, sameCcyUnits, tx.accountFxRate);
      } catch (err) {
        tx._financeError = (err as Error).message;
        return;
      }
      tx.accountCurrency = targetCcy;
      tx.accountFxRate = tx.accountFxRate || getCurrencyRate(targetCcy, state.fxRates, state.fxManualOverrides);
      tx.accountAmount = units;
      adjustAccountCurrencyBalance(a, targetCcy, tx.type === 'expense' ? -units : units);
    }
  } else if (tx.type === 'transfer') {
    const from = findAcc(tx.fromAccountId || accIdFromRef(tx.accountRef));
    const to = findAcc(tx.toAccountId);
    if (!Number.isFinite(amount) || amount <= 0 || !from || !to) {
      tx._financeError = '轉帳金額或轉出／轉入戶口無效';
      return;
    }
    const fromCcy = resolveAccountTargetCurrency(from, tx.fromCurrency, null);
    const toCcy = resolveAccountTargetCurrency(to, tx.toCurrency, from.id === to.id ? null : fromCcy);
    if (from.id === to.id && fromCcy === toCcy) {
      tx._financeError = '同戶口轉帳必須選擇不同幣種（戶口內換匯）';
      return;
    }
    let fromUnits: number;
    let toUnits: number;
    try {
      fromUnits = unitsInCurrencyFromHKD(state, amount, fromCcy, tx.fromAmount);
      toUnits = unitsInCurrencyFromHKD(state, amount, toCcy, tx.toAmount);
    } catch (err) {
      tx._financeError = (err as Error).message;
      return;
    }
    tx.fromAmount = fromUnits;
    tx.toAmount = toUnits;
    tx.fromCurrency = fromCcy;
    tx.toCurrency = toCcy;

    if (from.type === 'loan' && to.type !== 'loan') {
      // Loan drawdown into bank/wallet: loan debt increases, destination cash increases
      adjustAccountCurrencyBalance(from, fromCcy, fromUnits);
      adjustAccountCurrencyBalance(to, toCcy, toUnits);
    } else if (to.type === 'loan') {
      // Loan repayment (from bank/wallet OR refinancing from another loan) with optional Principal / Interest split
      const interestHKD = Math.max(0, financeMoney(tx.loanInterestHKD || 0));
      const principalHKD =
        tx.loanPrincipalHKD != null ? financeMoney(tx.loanPrincipalHKD) : financeMoney(amount - interestHKD);
      if (principalHKD < 0 || Math.abs(financeMoney(principalHKD + interestHKD) - amount) > 0.02) {
        tx._financeError = '貸款本金與利息總和必須等於還款總額';
        return;
      }
      const lockedLoanFx = toUnits > 0 ? amount / toUnits : tx.accountFxRate;
      const principalLoanUnits = unitsInCurrencyFromHKD(state, principalHKD, toCcy, null, lockedLoanFx);
      const toLoanPocketBal = getAccountCurrencyBalances(to)[toCcy] ?? to.balance;
      if (principalLoanUnits > toLoanPocketBal + 0.005) {
        tx._financeError = '償還本金不可超過貸款結欠';
        return;
      }
      if (from.type === 'loan') {
        // Refinancing / balance transfer: new loan debt INCREASES, old loan debt DECREASES
        adjustAccountCurrencyBalance(from, fromCcy, fromUnits);
      } else {
        adjustAccountCurrencyBalance(from, fromCcy, -fromUnits);
      }
      adjustAccountCurrencyBalance(to, toCcy, -principalLoanUnits, true);
      tx.loanPrincipalHKD = principalHKD;
      tx.loanInterestHKD = interestHKD;
    } else {
      adjustAccountCurrencyBalance(from, fromCcy, -fromUnits);
      adjustAccountCurrencyBalance(to, toCcy, toUnits);
    }
  } else if (tx.type === 'repay') {
    const from = findAcc(tx.fromAccountId || accIdFromRef(tx.accountRef));
    const c = findCard(tx.cardId);
    if (!Number.isFinite(amount) || amount <= 0 || !from || from.type === 'loan' || !c) {
      tx._financeError = '還款金額、扣款戶口或信用卡無效';
      return;
    }
    const fromCcy = resolveAccountTargetCurrency(from, tx.fromCurrency || tx.accountCurrency, 'HKD');
    let fromUnits: number;
    try {
      fromUnits = unitsInCurrencyFromHKD(state, amount, fromCcy, tx.fromAmount, tx.accountFxRate);
    } catch (err) {
      tx._financeError = (err as Error).message;
      return;
    }
    tx.fromAmount = fromUnits;
    tx.fromCurrency = fromCcy;
    adjustAccountCurrencyBalance(from, fromCcy, -fromUnits);

    let remaining = amount;
    const billedPaid = Math.min(remaining, Math.max(0, c.billedAmount));
    c.billedAmount = financeMoney(c.billedAmount - billedPaid);
    remaining = financeMoney(remaining - billedPaid);
    const unbilledPaid = Math.min(remaining, Math.max(0, c.unbilledAmount));
    c.unbilledAmount = financeMoney(c.unbilledAmount - unbilledPaid);
    remaining = financeMoney(remaining - unbilledPaid);
    c.prepaidBalance = financeMoney(c.prepaidBalance + remaining);
    tx.paymentBreakdown = { billedPaid, unbilledPaid, prepaidAdded: remaining };
  } else if (tx.type === 'cashout') {
    const c = findCard(tx.cardId || (String(tx.accountRef || '').startsWith('card:') ? String(tx.accountRef).slice(5) : ''));
    const destination = findAcc(tx.destinationAccountId || tx.bankId || tx.walletId);
    const netCash = financeMoney(tx.netCashAmt ?? amount);
    const fee = financeMoney(tx.feeHKD ?? amount - netCash);
    if (!c || !destination || destination.type === 'loan' || amount <= 0 || netCash <= 0 || netCash > amount + 0.005) {
      tx._financeError = '套現金額、手續費、信用卡或入帳戶口無效';
      return;
    }
    const prepaidUsed = Math.min(Math.max(0, c.prepaidBalance), amount);
    c.prepaidBalance = financeMoney(c.prepaidBalance - prepaidUsed);
    c.unbilledAmount = financeMoney(c.unbilledAmount + amount - prepaidUsed);
    tx.prepaidUsed = financeMoney(prepaidUsed);
    const destCcy = resolveAccountTargetCurrency(destination, tx.accountCurrency, 'HKD');
    let destUnits: number;
    try {
      destUnits = unitsInCurrencyFromHKD(state, netCash, destCcy, tx.destinationAmount, tx.accountFxRate);
    } catch (err) {
      tx._financeError = (err as Error).message;
      return;
    }
    adjustAccountCurrencyBalance(destination, destCcy, destUnits);
    tx.destinationAmount = destUnits;
    tx.accountCurrency = destCcy;
    tx.feeHKD = fee;
    tx.netCashAmt = netCash;
  } else if (tx.type === 'stock') {
    const ticker = normalizeTicker(tx.ticker || '');
    const info = getTickerInfo(ticker);
    const ccy = String(tx.originalCurrency || info.currency || 'HKD').toUpperCase();
    const fx = Number(tx.txFxRate || getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides) || 0);
    const shares = Number(tx.shares || 0);
    const price = Number(tx.price || 0);
    const feeOrig = Math.max(0, Number(tx.feeOrig || 0));
    const accId = String(tx.accountId || accIdFromRef(tx.accountRef) || '');
    const a = accId ? findAcc(accId) : undefined;
    if (!ticker || !(shares > 0) || !(price > 0) || !(fx > 0)) {
      tx._financeError = '股票代號、股數、價格或匯率無效';
      return;
    }
    const grossOrig = shares * price;
    const action = tx.stockAction === 'sell' ? 'sell' : 'buy';
    let h = findHoldingSlot(state.holdings, ticker, accId);

    if (action === 'buy') {
      const totalOrig = grossOrig + feeOrig;
      const totalHKD = financeMoney(totalOrig * fx);
      tx.amountHKD = totalHKD;
      tx.grossAmountHKD = totalHKD;
      tx.originalAmount = financeMoney(totalOrig);
      if (a) {
        const targetCcy = resolveAccountTargetCurrency(a, tx.accountCurrency, ccy);
        const explicitCashUnits = targetCcy === ccy ? financeMoney(totalOrig) : tx.accountAmount;
        let cashUnits: number;
        try {
          cashUnits = unitsInCurrencyFromHKD(state, totalHKD, targetCcy, explicitCashUnits, tx.accountFxRate);
        } catch (err) {
          tx._financeError = (err as Error).message;
          return;
        }
        tx.accountCurrency = targetCcy;
        tx.accountFxRate = tx.accountFxRate || (targetCcy === ccy ? fx : getCurrencyRate(targetCcy, state.fxRates, state.fxManualOverrides));
        tx.accountAmount = cashUnits;
        adjustAccountCurrencyBalance(a, targetCcy, -cashUnits);
      }
      if (!h) {
        h = {
          ticker,
          name: tx.stockName || ticker,
          shares: Number(shares.toFixed(6)),
          avgCost: Number((totalOrig / shares).toFixed(6)),
          weightedAvgCost: Number((totalOrig / shares).toFixed(6)),
          dilutedCostBasisOrig: Number(totalOrig.toFixed(6)),
          dilutedBreakevenPrice: Number((totalOrig / shares).toFixed(6)),
          currentPrice: price,
          currency: ccy,
          accountId: accId,
          costBasisHKD: totalHKD,
          dilutedCostBasisHKD: totalHKD,
          costBasisFxRate: fx,
          costBasisSource: 'trade_history',
          dividendTotalHKD: 0,
          legacyCostNeedsReview: false,
        };
        state.holdings.push(h);
      } else {
        const oldShares = h.shares;
        const oldAvg = h.weightedAvgCost ?? h.avgCost;
        const oldCostOrig = oldShares * oldAvg;
        const oldCostHKD = h.costBasisHKD != null ? h.costBasisHKD : financeMoney(oldCostOrig * (h.costBasisFxRate || fx));
        const newShares = oldShares + shares;
        const newCostOrig = oldCostOrig + totalOrig;
        const newCostHKD = financeMoney(oldCostHKD + totalHKD);
        h.shares = Number(newShares.toFixed(6));
        h.weightedAvgCost = Number((newCostOrig / newShares).toFixed(6));
        h.avgCost = h.weightedAvgCost;
        h.costBasisHKD = newCostHKD;
        h.costBasisFxRate = newCostOrig > 0 ? Number((newCostHKD / newCostOrig).toFixed(6)) : fx;
        const oldDiluted = Number(h.dilutedCostBasisOrig ?? oldCostOrig);
        const oldDilutedHKD = h.dilutedCostBasisHKD != null ? h.dilutedCostBasisHKD : oldCostHKD;
        h.dilutedCostBasisOrig = Number((oldDiluted + totalOrig).toFixed(6));
        h.dilutedCostBasisHKD = financeMoney(oldDilutedHKD + totalHKD);
        h.dilutedBreakevenPrice = Number((h.dilutedCostBasisOrig / newShares).toFixed(6));
        h.currentPrice = price;
        if (tx.stockName) h.name = tx.stockName;
      }
    } else {
      if (!h || h.shares + 1e-6 < shares) {
        tx._financeError = `賣出股數超過「${ticker}」於此證券戶口之現有持倉`;
        return;
      }
      const netProceedsOrig = grossOrig - feeOrig;
      const netProceedsHKD = financeMoney(netProceedsOrig * fx);
      tx.amountHKD = financeMoney(Math.max(0, netProceedsHKD));
      tx.grossAmountHKD = financeMoney(grossOrig * fx);
      tx.originalAmount = financeMoney(Math.max(0, netProceedsOrig));
      if (a) {
        const targetCcy = resolveAccountTargetCurrency(a, tx.accountCurrency, ccy);
        const absProceedsOrig = financeMoney(Math.abs(netProceedsOrig));
        const absProceedsHKD = financeMoney(Math.abs(netProceedsHKD));
        const explicitCashUnits = targetCcy === ccy ? absProceedsOrig : tx.accountAmount;
        let cashUnits: number;
        try {
          cashUnits = unitsInCurrencyFromHKD(state, absProceedsHKD, targetCcy, explicitCashUnits, tx.accountFxRate);
        } catch (err) {
          tx._financeError = (err as Error).message;
          return;
        }
        tx.accountCurrency = targetCcy;
        tx.accountFxRate = tx.accountFxRate || (targetCcy === ccy ? fx : getCurrencyRate(targetCcy, state.fxRates, state.fxManualOverrides));
        tx.accountAmount = cashUnits;
        adjustAccountCurrencyBalance(a, targetCcy, netProceedsOrig >= 0 ? cashUnits : -cashUnits);
      }
      const sellFraction = Math.min(1, shares / h.shares);
      const curAvg = h.weightedAvgCost ?? h.avgCost;
      const soldCostOrig = shares * curAvg;
      const oldCostHKD = h.costBasisHKD != null ? h.costBasisHKD : financeMoney(h.shares * curAvg * (h.costBasisFxRate || fx));
      const soldCostHKD = financeMoney(oldCostHKD * sellFraction);
      const costFx = h.costBasisFxRate > 0 ? h.costBasisFxRate : soldCostOrig > 0 ? soldCostHKD / soldCostOrig : fx;

      const realizedTotal = financeMoney(netProceedsHKD - soldCostHKD);
      const realizedPrice = financeMoney((netProceedsOrig - soldCostOrig) * costFx);
      const realizedFx = ccy === 'HKD' ? 0 : financeMoney(realizedTotal - realizedPrice);
      tx.realizedPnLHKD = realizedTotal;
      tx.realizedPricePnLHKD = ccy === 'HKD' ? realizedTotal : realizedPrice;
      tx.realizedFxPnLHKD = realizedFx;
      state.realizedStockPnL = financeMoney(state.realizedStockPnL + realizedTotal);

      const remShares = Number((h.shares - shares).toFixed(6));
      if (remShares <= 1e-6) {
        state.holdings = state.holdings.filter((x) => x !== h);
      } else {
        const oldDiluted = Number(h.dilutedCostBasisOrig ?? h.shares * curAvg);
        const oldDilutedHKD = h.dilutedCostBasisHKD != null ? h.dilutedCostBasisHKD : oldCostHKD;
        h.shares = remShares;
        h.costBasisHKD = financeMoney(oldCostHKD - soldCostHKD);
        h.dilutedCostBasisOrig = Number((oldDiluted - netProceedsOrig).toFixed(6));
        h.dilutedCostBasisHKD = financeMoney(oldDilutedHKD - netProceedsHKD);
        h.dilutedBreakevenPrice = Number((h.dilutedCostBasisOrig / remShares).toFixed(6));
        h.currentPrice = price;
      }
    }
  } else if (tx.type === 'stock_dividend') {
    const ticker = normalizeTicker(tx.ticker || '');
    const info = getTickerInfo(ticker);
    const ccy = String(tx.originalCurrency || info.currency || 'HKD').toUpperCase();
    const fx = Number(tx.txFxRate || getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides) || 0);
    const netOrig = Math.max(0, Number(tx.originalAmount ?? 0) - Number(tx.taxOrig ?? 0));
    const netHKD = tx.amountHKD > 0 ? financeMoney(tx.amountHKD) : financeMoney(netOrig * fx);
    if (!(netHKD > 0) || !(fx > 0)) {
      tx._financeError = '股息淨額或匯率無效';
      return;
    }
    tx.amountHKD = netHKD;
    state.totalDividendHKD = financeMoney(state.totalDividendHKD + netHKD);
    const accId = String(tx.accountId || accIdFromRef(tx.accountRef) || '');
    const a = accId ? findAcc(accId) : undefined;
    const netDivOrig = netOrig > 0 ? netOrig : netHKD / fx;
    if (a) {
      const targetCcy = resolveAccountTargetCurrency(a, tx.accountCurrency, ccy);
      const explicitCashUnits = targetCcy === ccy ? financeMoney(netDivOrig) : tx.accountAmount;
      let cashUnits: number;
      try {
        cashUnits = unitsInCurrencyFromHKD(state, netHKD, targetCcy, explicitCashUnits, tx.accountFxRate);
      } catch (err) {
        tx._financeError = (err as Error).message;
        return;
      }
      tx.accountCurrency = targetCcy;
      tx.accountFxRate = tx.accountFxRate || (targetCcy === ccy ? fx : getCurrencyRate(targetCcy, state.fxRates, state.fxManualOverrides));
      tx.accountAmount = cashUnits;
      adjustAccountCurrencyBalance(a, targetCcy, cashUnits);
    }
    const h = findHoldingSlot(state.holdings, ticker, accId);
    if (h && h.shares > 0) {
      const oldDiluted = Number(h.dilutedCostBasisOrig ?? h.shares * (h.weightedAvgCost ?? h.avgCost));
      const oldDilutedHKD =
        h.dilutedCostBasisHKD != null
          ? h.dilutedCostBasisHKD
          : h.costBasisHKD != null
          ? h.costBasisHKD
          : financeMoney(oldDiluted * (h.costBasisFxRate || fx));
      h.dilutedCostBasisOrig = Number((oldDiluted - netDivOrig).toFixed(6));
      h.dilutedCostBasisHKD = financeMoney(oldDilutedHKD - netHKD);
      h.dilutedBreakevenPrice = Number((h.dilutedCostBasisOrig / h.shares).toFixed(6));
      h.dividendTotalHKD = financeMoney((h.dividendTotalHKD || 0) + netHKD);
    }
  } else if (tx.type === 'stock_split') {
    const ticker = normalizeTicker(tx.ticker || '');
    const ratio = Number(tx.splitRatio || 0);
    const accId = String(tx.accountId || '');
    if (!ticker || !(ratio > 0)) {
      tx._financeError = '拆股／合股比例必須大於零';
      return;
    }
    const targets = accId
      ? state.holdings.filter((h) => h.ticker === ticker && h.accountId === accId)
      : state.holdings.filter((h) => h.ticker === ticker);
    if (!targets.length) {
      tx._financeError = `找不到「${ticker}」持倉以執行拆股／合股`;
      return;
    }
    for (const h of targets) {
      h.shares = Number((h.shares * ratio).toFixed(6));
      h.weightedAvgCost = Number(((h.weightedAvgCost ?? h.avgCost) / ratio).toFixed(6));
      h.avgCost = h.weightedAvgCost;
      h.currentPrice = Number((h.currentPrice / ratio).toFixed(6));
      if (h.dilutedCostBasisOrig != null && h.shares > 0) {
        h.dilutedBreakevenPrice = Number((h.dilutedCostBasisOrig / h.shares).toFixed(6));
      }
    }
  } else if (tx.type === 'holding_adjustment') {
    const ticker = normalizeTicker(tx.ticker || '');
    const accId = String(tx.accountId || '');
    const targetShares = Math.max(0, Number(tx.targetShares || 0));
    const existing = findHoldingSlot(state.holdings, ticker, accId);
    if (targetShares <= 1e-6) {
      state.holdings = state.holdings.filter((x) => x !== existing);
    } else {
      const ccy = String(tx.currency || getTickerInfo(ticker).currency || 'HKD').toUpperCase();
      const targetAvgCost = Math.max(0, Number(tx.targetAvgCost || 0));
      const targetPrice = Math.max(0, Number(tx.targetCurrentPrice || targetAvgCost));
      const targetFx = Number(tx.targetFxRate || getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides) || 1);
      const costHKD =
        tx.targetCostBasisHKD != null ? financeMoney(tx.targetCostBasisHKD) : financeMoney(targetShares * targetAvgCost * targetFx);
      const updated: Holding = {
        ticker,
        name: tx.stockName || existing?.name || ticker,
        shares: targetShares,
        avgCost: targetAvgCost,
        weightedAvgCost: targetAvgCost,
        dilutedCostBasisOrig: Number((targetShares * targetAvgCost).toFixed(6)),
        dilutedBreakevenPrice: targetAvgCost,
        currentPrice: targetPrice,
        currency: ccy,
        accountId: accId,
        costBasisHKD: costHKD,
        dilutedCostBasisHKD: costHKD,
        costBasisFxRate: targetFx,
        costBasisSource: tx.costBasisSource || 'user_adjusted',
        dividendTotalHKD: existing?.dividendTotalHKD || 0,
        legacyCostNeedsReview: false,
      };
      if (existing) Object.assign(existing, updated);
      else state.holdings.push(updated);
    }
  } else if (tx.type === 'rebate_redeem') {
    const c = findCard(tx.cardId);
    if (!c || !(amount > 0) || c.rebateBalance + 0.005 < amount || c.billedAmount + c.unbilledAmount + 0.005 < amount) {
      tx._financeError = '回贈兌換超過可用回贈或信用卡未償還結欠';
      return;
    }
    let remaining = amount;
    const billedOffset = Math.min(remaining, Math.max(0, c.billedAmount));
    c.billedAmount = financeMoney(c.billedAmount - billedOffset);
    remaining = financeMoney(remaining - billedOffset);
    const unbilledOffset = Math.min(remaining, Math.max(0, c.unbilledAmount));
    c.unbilledAmount = financeMoney(c.unbilledAmount - unbilledOffset);
    c.rebateBalance = financeMoney(c.rebateBalance - amount);
    tx.redeemedAmount = amount;
    tx.redeemBreakdown = { billedOffset, unbilledOffset };
  } else if (tx.type === 'statement_close') {
    const c = findCard(tx.cardId);
    if (!c) {
      tx._financeError = '月結單結轉所選信用卡不存在';
      return;
    }
    const toRoll = Math.max(0, financeMoney(c.unbilledAmount));
    c.billedAmount = financeMoney(c.billedAmount + toRoll);
    c.unbilledAmount = 0;
    tx.amountHKD = toRoll;
    c.lastStatementDate = tx.date;
    if (tx.locked) c.lockedStatementDate = tx.date;
  }

  delete tx._financeError;
}

function captureSnapshot(state: LedgerState, monthKey: string, upToDate: string, upToSeq: number): MonthlyCheckpoint {
  return {
    monthKey,
    upToDate,
    upToSeq,
    accounts: state.accounts.map(serializeAccountBaseSnap),
    creditCards: state.creditCards.map((c) => ({
      id: c.id,
      billedAmount: c.billedAmount,
      unbilledAmount: c.unbilledAmount,
      prepaidBalance: c.prepaidBalance,
      rebateBalance: c.rebateBalance,
      milesBalance: c.milesBalance,
    })),
    holdings: deepClone(state.holdings),
    realizedStockPnL: state.realizedStockPnL,
    totalDividendHKD: state.totalDividendHKD,
  };
}

function restoreFromBaseOrCheckpoint(
  state: LedgerState,
  snap: FinanceBaseSnapshot | MonthlyCheckpoint
): void {
  for (const b of snap.accounts) {
    const acc = state.accounts.find((a) => a.id === b.id);
    if (acc) {
      acc.balance = financeMoney(b.balance);
      if (b.currencyBalances && Object.keys(b.currencyBalances).length > 1) {
        const primary = accountCurrency(acc);
        const restored: Record<string, number> = { [primary]: acc.balance };
        for (const [k, v] of Object.entries(b.currencyBalances)) {
          const c = String(k || '').trim().toUpperCase();
          if (c && c !== primary) restored[c] = financeMoney(v);
        }
        acc.currencyBalances = restored;
      } else {
        delete acc.currencyBalances;
      }
    }
  }
  for (const b of snap.creditCards) {
    const c = state.creditCards.find((x) => x.id === b.id);
    if (c) {
      c.billedAmount = financeMoney(b.billedAmount);
      c.unbilledAmount = financeMoney(b.unbilledAmount);
      c.prepaidBalance = financeMoney(b.prepaidBalance);
      c.rebateBalance = financeMoney(b.rebateBalance);
      c.milesBalance = financeMoney(b.milesBalance);
    }
  }
  state.holdings = deepClone(snap.holdings || []);
  state.realizedStockPnL = financeMoney(snap.realizedStockPnL);
  const baseHoldingsDivHKD = financeMoney(
    (snap.holdings || []).reduce((sum, h) => sum + Number(h.dividendTotalHKD || 0), 0)
  );
  state.totalDividendHKD =
    'totalDividendHKD' in snap ? financeMoney(snap.totalDividendHKD) : baseHoldingsDivHKD;
}

/**
 * Rebuild financial state using Monthly Checkpoints when mutating recent transactions (O(current month) instead of O(all history)).
 */
export function rebuildFinanceState(state: LedgerState, dirtyFromDate?: string): { ok: boolean; error?: string } {
  ensureFinanceEngine(state);

  // Preserve latest live / manually updated stock market prices so full reloads or backdated edits
  // never overwrite currentPrice / prevClose / quoteUpdatedAt back to historical trade prices.
  const preservedQuotes = new Map<
    string,
    { currentPrice: number; prevClose?: number; quoteUpdatedAt?: string; updatedAt?: string }
  >();
  for (const h of state.holdings || []) {
    const quoteTs = h.quoteUpdatedAt || h.updatedAt || '';
    if (quoteTs && Number(h.currentPrice) > 0) {
      const slotKey = `${normalizeTicker(h.ticker)}|${String(h.accountId || '')}`;
      preservedQuotes.set(slotKey, {
        currentPrice: h.currentPrice,
        prevClose: h.prevClose,
        quoteUpdatedAt: h.quoteUpdatedAt,
        updatedAt: h.updatedAt,
      });
    }
  }

  const events = state.transactions
    .filter((tx) => tx._financeEngineVersion === 1)
    .sort((a, b) => {
      const cmp = String(a.date || '').localeCompare(String(b.date || ''));
      return cmp || Number(a._financeSeq || 0) - Number(b._financeSeq || 0);
    });

  // Track latest stock-price-setting event timestamp per holding slot
  const latestStockEventTs = new Map<string, string>();
  for (const ev of events) {
    if (ev.type === 'stock' || ev.type === 'holding_adjustment') {
      const slotKey = `${normalizeTicker(ev.ticker || '')}|${String(ev.accountId || (String(ev.accountRef || '').startsWith('acc:') ? String(ev.accountRef).slice(4) : '') || '')}`;
      const ts = ev.updatedAt || ev.createdAt || '';
      const prev = latestStockEventTs.get(slotKey) || '';
      if (ts > prev) latestStockEventTs.set(slotKey, ts);
    }
  }

  // Always start replay at or before the 1st of dirtyFromDate's month so same-month monthlyCap rewards stay exact
  const dirtyMonthStart = dirtyFromDate ? `${dirtyFromDate.slice(0, 7)}-01` : undefined;
  const cps = state.financeEngine.checkpoints || [];
  let startCheckpoint: MonthlyCheckpoint | null = null;
  if (dirtyMonthStart && cps.length > 0) {
    for (let i = cps.length - 1; i >= 0; i--) {
      if (cps[i].upToDate < dirtyMonthStart) {
        startCheckpoint = cps[i];
        break;
      }
    }
  }

  let startIndex = 0;
  let newCheckpoints: MonthlyCheckpoint[] = [];
  if (startCheckpoint) {
    restoreFromBaseOrCheckpoint(state, startCheckpoint);
    newCheckpoints = cps.filter((cp) => cp.upToDate <= startCheckpoint!.upToDate);
    startIndex = events.findIndex((tx) => {
      const cmp = String(tx.date || '').localeCompare(startCheckpoint!.upToDate);
      return cmp > 0 || (cmp === 0 && Number(tx._financeSeq || 0) > startCheckpoint!.upToSeq);
    });
    if (startIndex === -1) startIndex = events.length;
  } else {
    restoreFromBaseOrCheckpoint(state, state.financeEngine.base);
  }

  let currentMonthKey = startCheckpoint?.monthKey || '';
  let currentMonthEvents: Transaction[] = [];
  for (let i = startIndex; i < events.length; i++) {
    const tx = events[i];
    const txMonth = String(tx.date || '').slice(0, 7);
    if (currentMonthKey && txMonth > currentMonthKey && i > 0) {
      const prev = events[i - 1];
      newCheckpoints.push(captureSnapshot(state, currentMonthKey, prev.date, Number(prev._financeSeq || 0)));
      currentMonthEvents = [];
    }
    currentMonthKey = txMonth;
    applyFinanceEvent(state, tx, currentMonthEvents);
    if (tx._financeError) {
      return { ok: false, error: tx._financeError };
    }
    currentMonthEvents.push(tx);
  }

  // Re-apply preserved live/manual quotes if they are newer than the latest trade/adjustment on that slot
  for (const h of state.holdings || []) {
    const slotKey = `${normalizeTicker(h.ticker)}|${String(h.accountId || '')}`;
    const saved = preservedQuotes.get(slotKey);
    if (!saved) continue;
    const savedTs = saved.quoteUpdatedAt || saved.updatedAt || '';
    const evTs = latestStockEventTs.get(slotKey) || '';
    if (savedTs && (!evTs || savedTs >= evTs)) {
      h.currentPrice = saved.currentPrice;
      if (saved.prevClose != null) h.prevClose = saved.prevClose;
      if (saved.quoteUpdatedAt) h.quoteUpdatedAt = saved.quoteUpdatedAt;
      if (saved.updatedAt) h.updatedAt = saved.updatedAt;
    }
  }

  // Keep last 24 monthly checkpoints to bound storage overhead
  state.financeEngine.checkpoints = newCheckpoints.slice(-24);
  recordDailyNetWorthPoint(state);
  return { ok: true };
}

export function checkPeriodLockViolation(
  state: LedgerState,
  tx: Pick<Transaction, 'date' | 'type'> & Partial<Pick<Transaction, 'accountRef' | 'cardId' | 'rebateOffsetCardId'>>
): string | null {
  const cardAffectingTypes = new Set<Transaction['type']>(['expense', 'income', 'repay', 'cashout', 'rebate_redeem']);
  if (!cardAffectingTypes.has(tx.type)) return null;
  const candidateCardIds = new Set<string>();
  const ref = String(tx.accountRef || '');
  if (ref.startsWith('card:')) candidateCardIds.add(ref.slice(5));
  if (tx.cardId) candidateCardIds.add(String(tx.cardId));
  if (tx.rebateOffsetCardId) candidateCardIds.add(String(tx.rebateOffsetCardId));
  if (candidateCardIds.size === 0) return null;
  const txDate = safeDateISO(tx.date);
  for (const cid of candidateCardIds) {
    const card = state.creditCards.find((c) => c.id === cid);
    if (card?.lockedStatementDate && txDate <= card.lockedStatementDate) {
      return `信用卡「${card.name}」於 ${card.lockedStatementDate} 或以前的月結單已鎖定對帳；請改用新日期或先解鎖該期月結單。`;
    }
  }
  return null;
}

export function commitTransaction(state: LedgerState, draft: Transaction): { ok: boolean; error?: string } {
  ensureFinanceEngine(state);
  const lockErr = checkPeriodLockViolation(state, draft);
  if (lockErr) return { ok: false, error: lockErr };

  // Validate linked refund cap at creation
  if (draft.type === 'income' && draft.refundOfTxId) {
    const orig = state.transactions.find((x) => x.id === draft.refundOfTxId && x.type === 'expense');
    if (orig) {
      const already = state.transactions
        .filter((x) => x.type === 'income' && x.refundOfTxId === draft.refundOfTxId)
        .reduce((s, x) => s + Number(x.amountHKD || 0), 0);
      const maxAllowed = financeMoney(Math.max(0, orig.amountHKD - already));
      if (draft.amountHKD > maxAllowed + 0.005) {
        return { ok: false, error: `退款不可超過原消費尚可退回上限（$${maxAllowed.toFixed(2)}）` };
      }
    }
  }

  const backup = deepClone(state);
  draft.id = draft.id || createUniqueId('tx');
  draft.date = safeDateISO(draft.date);
  draft._financeEngineVersion = 1;
  draft._financeSeq = state.financeEngine.nextSeq;
  draft.createdAt = draft.createdAt || new Date().toISOString();
  state.financeEngine.nextSeq += 1;
  state.transactions.unshift(draft);

  const res = rebuildFinanceState(state, draft.date);
  if (!res.ok) {
    Object.assign(state, backup);
    return res;
  }
  state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
  state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + 1;
  return { ok: true };
}

export interface EditTransactionPatch {
  title?: string;
  date?: string;
  category?: string;
  subcategory?: string;
  amountHKD?: number;
  originalAmount?: number;
  txFxRate?: number;
  rebateOffset?: number;
  accountRef?: string;
  tags?: string[];
  note?: string;
  splits?: Transaction['splits'];
  receiptAttachmentId?: string | null;
  reconciled?: boolean;
  reimbursable?: boolean;
  reimbursed?: boolean;
  // Transfer / Repay / Cashout / Stock / Loan editable fields
  fromAccountId?: string;
  toAccountId?: string;
  fromCurrency?: string;
  toCurrency?: string;
  fromAmount?: number;
  toAmount?: number;
  loanInterestHKD?: number;
  cardId?: string;
  destinationAccountId?: string;
  feeHKD?: number;
  stockAccountId?: string;
  accountCurrency?: string;
  shares?: number;
  price?: number;
  feeOrig?: number;
}

export function editTransaction(
  state: LedgerState,
  txId: string,
  patch: EditTransactionPatch
): { ok: boolean; error?: string; isLegacy?: boolean } {
  const tx = state.transactions.find((x) => x.id === txId);
  if (!tx) return { ok: false, error: '找不到此交易紀錄' };
  if (tx.type === 'holding_adjustment') {
    return { ok: false, error: '持倉調整紀錄不可直接修改，請重新編輯持倉' };
  }

  const backup = deepClone(state);
  const oldDate = tx.date;
  const origAccountRef = tx.accountRef;
  const newDate = patch.date ? safeDateISO(patch.date, '') : tx.date;
  if (!newDate) return { ok: false, error: '交易日期無效' };

  const origLockErr = checkPeriodLockViolation(state, {
    date: oldDate,
    accountRef: origAccountRef,
    type: tx.type,
    cardId: tx.cardId,
    rebateOffsetCardId: tx.rebateOffsetCardId,
  });
  if (origLockErr) return { ok: false, error: origLockErr };

  const newLockErr = checkPeriodLockViolation(state, {
    date: newDate,
    accountRef: patch.accountRef ?? tx.accountRef,
    type: tx.type,
    cardId: patch.cardId ?? tx.cardId,
    rebateOffsetCardId: tx.rebateOffsetCardId,
  });
  if (newLockErr) return { ok: false, error: newLockErr };

  if (patch.title != null) {
    const trimmedTitle = patch.title.trim();
    tx.title = trimmedTitle;
    if (tx.type === 'expense' || tx.type === 'income') {
      tx.merchant = trimmedTitle;
    }
  }
  tx.date = newDate;
  if (patch.category != null) tx.category = patch.category.trim();
  if (patch.subcategory != null) tx.subcategory = patch.subcategory.trim();
  if (patch.note != null) tx.note = patch.note.trim();
  if (patch.splits !== undefined) {
    tx.splits = Array.isArray(patch.splits) && patch.splits.length > 0 ? patch.splits : undefined;
  }
  if (patch.receiptAttachmentId !== undefined) {
    tx.receiptAttachmentId = patch.receiptAttachmentId || undefined;
  }
  if (patch.tags != null) {
    tx.tags = [...new Set(patch.tags.map((s) => s.trim()).filter(Boolean))];
    for (const tg of tx.tags) if (!state.tags.includes(tg)) state.tags.push(tg);
  }
  if (patch.reconciled != null) tx.reconciled = patch.reconciled;
  if (patch.reimbursable != null) tx.reimbursable = patch.reimbursable;
  if (patch.reimbursed != null) tx.reimbursed = patch.reimbursed;
  tx.updatedAt = new Date().toISOString();
  state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
  state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + 1;

  // Legacy record: update history only
  if (tx._financeEngineVersion !== 1) {
    if (patch.amountHKD != null && patch.amountHKD > 0) tx.amountHKD = financeMoney(patch.amountHKD);
    return { ok: true, isLegacy: true };
  }

  let newAmt = patch.amountHKD != null ? financeMoney(patch.amountHKD) : tx.amountHKD;
  if (tx.type === 'expense' || tx.type === 'income') {
    const isOffsetExp = tx.type === 'expense' && !!tx.rebateOffsetCardId;
    if (isOffsetExp) {
      const nextOffset = patch.rebateOffset != null ? financeMoney(patch.rebateOffset) : financeMoney(tx.rebateOffset || 0);
      if (nextOffset < 0) {
        Object.assign(state, backup);
        return { ok: false, error: '回贈抵銷金額不可為負數' };
      }
      tx.rebateOffset = nextOffset;
    }

    const isForeign = Boolean(tx.originalCurrency && tx.originalCurrency !== 'HKD');
    if (isForeign && (patch.originalAmount != null || patch.txFxRate != null)) {
      const nextOrig = patch.originalAmount != null ? financeMoney(patch.originalAmount) : Number(tx.originalAmount || 0);
      const nextRate = patch.txFxRate != null ? Number(patch.txFxRate) : Number(tx.txFxRate || 0);
      if (!(nextOrig > 0) || !(nextRate > 0)) {
        Object.assign(state, backup);
        return { ok: false, error: '外幣原幣金額與匯率必須大於零' };
      }
      tx.originalAmount = nextOrig;
      tx.txFxRate = Number(nextRate.toFixed(6));
      if (patch.amountHKD == null) {
        newAmt = Math.max(0, financeMoney(nextOrig * nextRate - Number(tx.rebateOffset || 0)));
      }
    }

    if (!isOffsetExp && !(newAmt > 0)) {
      Object.assign(state, backup);
      return { ok: false, error: '交易金額必須大於零' };
    }
    if (isOffsetExp && (newAmt < 0 || financeMoney(newAmt + Number(tx.rebateOffset || 0)) <= 0)) {
      Object.assign(state, backup);
      return { ok: false, error: '實付金額與回贈抵銷金額不可同時為零或負數' };
    }

    // Linked refund cap validation
    if (tx.type === 'income' && tx.refundOfTxId) {
      const origExp = state.transactions.find((x) => x.id === tx.refundOfTxId && x.type === 'expense');
      if (origExp) {
        const otherRefunded = state.transactions
          .filter((x) => x.id !== tx.id && x.type === 'income' && x.refundOfTxId === tx.refundOfTxId)
          .reduce((s, x) => s + Number(x.amountHKD || 0), 0);
        const maxAllowed = financeMoney(Math.max(0, origExp.amountHKD - otherRefunded));
        if (newAmt > maxAllowed + 0.005) {
          Object.assign(state, backup);
          return { ok: false, error: `退款不可超過原消費尚可退回上限（$${maxAllowed.toFixed(2)}）` };
        }
      }
    }
    if (tx.type === 'expense') {
      const linkedRefundTotal = financeMoney(
        state.transactions
          .filter((x) => x.type === 'income' && x.refundOfTxId === tx.id)
          .reduce((s, x) => s + Number(x.amountHKD || 0), 0)
      );
      if (linkedRefundTotal > 0 && newAmt + 0.005 < linkedRefundTotal) {
        Object.assign(state, backup);
        return { ok: false, error: `此消費已連結 $${linkedRefundTotal.toFixed(2)} 退款，金額不可低於已退款總額` };
      }
    }

    tx.amountHKD = newAmt;
    tx.grossAmountHKD = financeMoney(newAmt + Number(tx.rebateOffset || 0));
    if (isForeign) {
      if (patch.originalAmount == null && patch.txFxRate == null && Number(tx.originalAmount || 0) > 0) {
        tx.txFxRate = Number((tx.grossAmountHKD / Number(tx.originalAmount)).toFixed(6));
      }
    } else {
      tx.originalAmount = tx.grossAmountHKD;
      tx.txFxRate = 1;
    }

    if (patch.accountRef && patch.accountRef !== tx.accountRef && !tx.rebateOffsetCardId && !tx.refundOfTxId) {
      if (patch.accountRef.startsWith('acc:')) {
        const acc = state.accounts.find((a) => a.id === patch.accountRef!.slice(4));
        if (!acc || acc.type === 'loan') {
          Object.assign(state, backup);
          return { ok: false, error: '請選擇有效的非貸款戶口' };
        }
        tx.accountRef = patch.accountRef;
        tx.isCard = false;
        tx.accountName = acc.name;
        tx.accountAmount = null;
        tx.accountFxRate = undefined;
        tx.rebateEarned = 0;
        tx.rebateUnit = undefined;
        tx.rebateRuleId = null;
        tx.rebateRuleName = undefined;
        tx.isPromo = false;
      } else if (patch.accountRef.startsWith('card:') && tx.type === 'expense') {
        const card = state.creditCards.find((c) => c.id === patch.accountRef!.slice(5));
        if (!card) {
          Object.assign(state, backup);
          return { ok: false, error: '所選信用卡不存在' };
        }
        tx.accountRef = patch.accountRef;
        tx.isCard = true;
        tx.accountName = card.name;
        tx.accountAmount = null;
      } else if (patch.accountRef === 'none') {
        tx.accountRef = 'none';
        tx.isCard = false;
        tx.accountName = '純記帳';
        tx.accountAmount = null;
        tx.accountCurrency = undefined;
        tx.accountFxRate = undefined;
        tx.rebateEarned = 0;
        tx.rebateUnit = undefined;
        tx.rebateRuleId = null;
        tx.rebateRuleName = undefined;
        tx.isPromo = false;
      }
    }

    const financialMutated =
      patch.amountHKD != null ||
      patch.originalAmount != null ||
      patch.txFxRate != null ||
      patch.rebateOffset != null ||
      tx.accountRef !== origAccountRef;
    if (String(tx.accountRef || '').startsWith('acc:')) {
      if (financialMutated) tx.accountAmount = null; // Recompute only when amount/FX/source actually changed
    } else if (String(tx.accountRef || '').startsWith('card:') && tx.type === 'expense') {
      const card = state.creditCards.find((c) => c.id === String(tx.accountRef).slice(5));
      if (card) {
        const rw = computeCardRebate(
          card,
          tx.amountHKD,
          tx.category,
          tx.merchant || tx.title,
          tx.date,
          state.transactions,
          tx.id,
          tx.fxFeeHKD || 0
        );
        tx.rebateEarned = rw.rebate;
        tx.rebateUnit = rw.unit;
        tx.rebateRuleId = rw.ruleId;
        tx.rebateRuleName = rw.ruleName;
        tx.isPromo = rw.isPromo;
      }
    }
  } else if (tx.type === 'rebate_redeem') {
    if (!(newAmt > 0)) {
      Object.assign(state, backup);
      return { ok: false, error: '回贈兌換金額必須大於零' };
    }
    tx.amountHKD = newAmt;
  } else if (tx.type === 'cashout') {
    const nextCardId = (
      patch.cardId ??
      tx.cardId ??
      (String(tx.accountRef || '').startsWith('card:') ? String(tx.accountRef).slice(5) : '')
    ).trim();
    const nextDestId = (patch.destinationAccountId ?? tx.destinationAccountId ?? tx.bankId ?? tx.walletId ?? '').trim();
    const card = state.creditCards.find((c) => c.id === nextCardId);
    const dest = state.accounts.find((a) => a.id === nextDestId);
    if (!card || !dest || dest.type === 'loan') {
      Object.assign(state, backup);
      return { ok: false, error: '套現金額、信用卡或入帳戶口無效' };
    }
    const fee = patch.feeHKD != null ? financeMoney(patch.feeHKD) : financeMoney(tx.feeHKD || 0);
    if (fee < 0) {
      Object.assign(state, backup);
      return { ok: false, error: '套現手續費不可為負數' };
    }
    if (!(newAmt > fee + 0.005)) {
      Object.assign(state, backup);
      return { ok: false, error: `套現金額必須大於手續費（$${fee.toFixed(2)}）` };
    }
    const destChanged = nextDestId !== (tx.destinationAccountId || tx.bankId || tx.walletId || '');
    tx.cardId = card.id;
    tx.accountRef = `card:${card.id}`;
    tx.accountName = card.name;
    tx.destinationAccountId = dest.id;
    tx.feeHKD = fee;
    if (patch.amountHKD != null || patch.feeHKD != null || destChanged) {
      tx.destinationAmount = null;
      if (destChanged) tx.accountCurrency = undefined;
    }
    tx.amountHKD = newAmt;
    tx.netCashAmt = financeMoney(newAmt - fee);
  } else if (tx.type === 'transfer') {
    const prevFromId = tx.fromAccountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '');
    const prevToId = tx.toAccountId || '';
    const nextFromId = (patch.fromAccountId ?? prevFromId).trim();
    const nextToId = (patch.toAccountId ?? prevToId).trim();
    const fromAcc = state.accounts.find((a) => a.id === nextFromId);
    const toAcc = state.accounts.find((a) => a.id === nextToId);
    if (!fromAcc || !toAcc) {
      Object.assign(state, backup);
      return { ok: false, error: '轉出或轉入戶口無效' };
    }
    const prevFromCcy = String(tx.fromCurrency || fromAcc.currency || 'HKD').toUpperCase();
    const prevToCcy = String(tx.toCurrency || toAcc.currency || 'HKD').toUpperCase();
    const nextFromCcy = resolveAccountTargetCurrency(
      fromAcc,
      patch.fromCurrency ?? (nextFromId === prevFromId ? tx.fromCurrency : fromAcc.currency),
      null
    );
    const nextToCcy = resolveAccountTargetCurrency(
      toAcc,
      patch.toCurrency ?? (nextToId === prevToId ? tx.toCurrency : toAcc.currency),
      nextFromId === nextToId ? null : nextFromCcy
    );
    if (fromAcc.id === toAcc.id && nextFromCcy === nextToCcy) {
      Object.assign(state, backup);
      return { ok: false, error: '同戶口轉帳必須選擇不同幣種（戶口內換匯）' };
    }
    const transferLockErr =
      checkPeriodLockViolation(state, { date: newDate, accountRef: `acc:${fromAcc.id}`, type: 'transfer' }) ||
      checkPeriodLockViolation(state, { date: newDate, accountRef: `acc:${toAcc.id}`, type: 'transfer' });
    if (transferLockErr) {
      Object.assign(state, backup);
      return { ok: false, error: transferLockErr };
    }

    const accountsOrCcyChanged =
      nextFromId !== prevFromId || nextToId !== prevToId || nextFromCcy !== prevFromCcy || nextToCcy !== prevToCcy;

    tx.fromAccountId = fromAcc.id;
    tx.toAccountId = toAcc.id;
    tx.accountRef = `acc:${fromAcc.id}`;
    tx.accountName = fromAcc.name;
    tx.fromCurrency = nextFromCcy;
    tx.toCurrency = nextToCcy;

    if (patch.fromAmount != null && patch.fromAmount > 0) {
      tx.fromAmount = financeMoney(patch.fromAmount);
      if (patch.amountHKD == null || nextFromCcy !== 'HKD') {
        const fromFx = getCurrencyRate(nextFromCcy, state.fxRates, state.fxManualOverrides) || 1;
        newAmt = financeMoney(tx.fromAmount * fromFx);
      }
    } else if (patch.amountHKD != null || accountsOrCcyChanged) {
      tx.fromAmount = null;
    }

    if (!(newAmt > 0)) {
      Object.assign(state, backup);
      return { ok: false, error: '轉帳金額必須大於零' };
    }
    tx.amountHKD = newAmt;

    const isAutoFxNote = /^(實際匯率：|Actual FX: )/.test(String(tx.note || '').trim());
    if (nextFromCcy === nextToCcy) {
      tx.toAmount = null;
      tx.impliedFxRate = null;
      if (isAutoFxNote) tx.note = '';
    } else if (patch.toAmount != null && patch.toAmount > 0) {
      tx.toAmount = financeMoney(patch.toAmount);
      const effFromAmt =
        tx.fromAmount && tx.fromAmount > 0
          ? tx.fromAmount
          : financeMoney(newAmt / (getCurrencyRate(nextFromCcy, state.fxRates, state.fxManualOverrides) || 1));
      if (effFromAmt > 0) {
        const quote = formatCrossFxQuote(nextFromCcy, effFromAmt, nextToCcy, tx.toAmount);
        tx.impliedFxRate = quote.rate;
        if ((!tx.note || isAutoFxNote) && quote.text) {
          tx.note = state.generalSettings.language === 'en' ? `Actual FX: ${quote.text}` : `實際匯率：${quote.text}`;
        }
      }
    } else if (patch.amountHKD != null || patch.fromAmount != null || accountsOrCcyChanged) {
      tx.toAmount = null;
      tx.impliedFxRate = null;
      if (isAutoFxNote) tx.note = '';
    }

    if (toAcc.type === 'loan') {
      const nextInt =
        patch.loanInterestHKD != null ? Math.max(0, financeMoney(patch.loanInterestHKD)) : Math.max(0, financeMoney(tx.loanInterestHKD || 0));
      if (nextInt > newAmt + 0.005) {
        Object.assign(state, backup);
        return { ok: false, error: '貸款利息不可大於還款總額' };
      }
      tx.loanInterestHKD = nextInt;
      tx.loanPrincipalHKD = Math.max(0, financeMoney(newAmt - nextInt));
    } else {
      tx.loanInterestHKD = 0;
      tx.loanPrincipalHKD = undefined;
    }
  } else if (tx.type === 'repay') {
    const prevFromId = tx.fromAccountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '');
    const nextFromId = (patch.fromAccountId ?? prevFromId).trim();
    const nextCardId = (patch.cardId ?? tx.cardId ?? '').trim();
    const fromAcc = state.accounts.find((a) => a.id === nextFromId);
    const card = state.creditCards.find((c) => c.id === nextCardId);
    if (!fromAcc || fromAcc.type === 'loan' || !card) {
      Object.assign(state, backup);
      return { ok: false, error: '還款金額、扣款戶口或信用卡無效' };
    }
    if (!(newAmt > 0)) {
      Object.assign(state, backup);
      return { ok: false, error: '還款金額必須大於零' };
    }
    const fromChanged = nextFromId !== prevFromId;
    tx.fromAccountId = fromAcc.id;
    tx.accountRef = `acc:${fromAcc.id}`;
    tx.accountName = fromAcc.name;
    tx.cardId = card.id;
    if (patch.amountHKD != null || fromChanged) {
      tx.fromAmount = null;
      if (fromChanged) {
        tx.fromCurrency = undefined;
        tx.accountCurrency = undefined;
        tx.accountFxRate = undefined;
      }
    }
    tx.amountHKD = newAmt;
  } else if (tx.type === 'stock') {
    const prevAccId = String(tx.accountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '')).trim();
    const nextAccId = patch.stockAccountId !== undefined ? patch.stockAccountId.trim() : prevAccId;
    const accChanged = nextAccId !== prevAccId;
    if (accChanged) {
      const nextAcc = state.accounts.find((a) => a.id === nextAccId);
      if (!nextAcc || nextAcc.type === 'loan') {
        Object.assign(state, backup);
        return { ok: false, error: '請選擇有效的非貸款戶口' };
      }
      tx.accountId = nextAcc.id;
      tx.accountRef = `acc:${nextAcc.id}`;
      tx.accountName = nextAcc.name;
      tx.accountCurrency = patch.accountCurrency ? patch.accountCurrency.trim().toUpperCase() : undefined;
      tx.accountAmount = null;
      tx.accountFxRate = undefined;
    } else if (patch.accountCurrency !== undefined) {
      const cleanCcy = patch.accountCurrency.trim().toUpperCase() || undefined;
      if (cleanCcy !== tx.accountCurrency) {
        tx.accountCurrency = cleanCcy;
        tx.accountAmount = null;
        tx.accountFxRate = undefined;
      }
    }
    const stockChanged = patch.shares != null || patch.price != null || patch.feeOrig != null;
    if (patch.shares != null && patch.shares > 0) tx.shares = Number(patch.shares);
    if (patch.price != null && patch.price > 0) tx.price = Number(patch.price);
    if (patch.feeOrig != null && patch.feeOrig >= 0) tx.feeOrig = Number(patch.feeOrig);
    if (stockChanged) tx.accountAmount = null;
  }

  const dirtyDate = oldDate < newDate ? oldDate : newDate;
  const res = rebuildFinanceState(state, dirtyDate);
  if (!res.ok) {
    Object.assign(state, backup);
    return res;
  }
  return { ok: true, isLegacy: false };
}

/**
 * Soft-delete a transaction into the 30-day Recycle Bin so users can Undo or Restore anytime.
 */
export function softDeleteTransaction(
  state: LedgerState,
  txId: string
): { ok: boolean; error?: string; deleted?: Transaction; isLegacy?: boolean } {
  const idx = state.transactions.findIndex((x) => x.id === txId);
  if (idx < 0) return { ok: false, error: '找不到此交易紀錄' };
  const tx = state.transactions[idx];
  const lockErr = checkPeriodLockViolation(state, tx);
  if (lockErr) return { ok: false, error: lockErr };
  const backup = deepClone(state);
  const removed = { ...deepClone(tx), deletedAt: new Date().toISOString() };
  state.transactions.splice(idx, 1);

  if (tx._financeEngineVersion === 1) {
    const res = rebuildFinanceState(state, tx.date);
    if (!res.ok) {
      Object.assign(state, backup);
      return { ok: false, error: res.error || '後續交易依賴此紀錄，未能刪除' };
    }
  }
  // Keep 30 days / max 100 soft-deleted items + sync tombstone for multi-device merge
  state.tombstoneTxIds = state.tombstoneTxIds || {};
  state.tombstoneTxIds[removed.id] = removed.deletedAt || new Date().toISOString();
  state.deletedTransactions.unshift(removed);
  const cutoffMs = Date.now() - 30 * 86_400_000;
  state.deletedTransactions = state.deletedTransactions
    .filter((d) => !d.deletedAt || new Date(d.deletedAt).getTime() >= cutoffMs)
    .slice(0, 100);
  state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
  state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + 1;
  return { ok: true, deleted: removed, isLegacy: tx._financeEngineVersion !== 1 };
}

export function restoreDeletedTransaction(state: LedgerState, txId: string): { ok: boolean; error?: string } {
  const idx = state.deletedTransactions.findIndex((x) => x.id === txId);
  if (idx < 0) return { ok: false, error: '回收筒中找不到此交易' };
  const candidate = state.deletedTransactions[idx];
  const lockErr = checkPeriodLockViolation(state, candidate);
  if (lockErr) return { ok: false, error: lockErr };
  const backup = deepClone(state);
  const item = deepClone(candidate);
  delete item.deletedAt;
  item.updatedAt = new Date().toISOString();
  if (state.tombstoneTxIds) delete state.tombstoneTxIds[item.id];
  state.deletedTransactions.splice(idx, 1);
  state.transactions.unshift(item);

  if (item._financeEngineVersion === 1) {
    const res = rebuildFinanceState(state, item.date);
    if (!res.ok) {
      Object.assign(state, backup);
      return { ok: false, error: res.error || '無法還原此交易（與後續交易衝突）' };
    }
  }
  state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
  state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + 1;
  return { ok: true };
}

export interface NetWorthSummary {
  liquidHKD: number;
  depositHKD: number;
  mpfHKD: number;
  stockHKD: number;
  stockPricePnLHKD: number;
  stockFxPnLHKD: number;
  cardDebtHKD: number;
  cardPrepaidHKD: number;
  loanDebtHKD: number;
  totalDebtHKD: number;
  netWorthHKD: number;
  totalRebateHKD: number;
  totalMiles: number;
}

export function computeNetWorthSummary(state: LedgerState): NetWorthSummary {
  let liquidHKD = 0;
  let depositHKD = 0;
  let mpfHKD = 0;
  let loanDebtHKD = 0;
  for (const a of state.accounts) {
    const valHKD = computeAccountTotalHKD(a, state.fxRates, state.fxManualOverrides);
    if (a.type === 'loan') loanDebtHKD += Math.abs(valHKD);
    else if (a.type === 'deposit') depositHKD += valHKD;
    else if (a.type === 'mpf') mpfHKD += valHKD;
    else liquidHKD += valHKD;
  }

  let stockHKD = 0;
  let stockPricePnLHKD = 0;
  let stockFxPnLHKD = 0;
  const costMethod = state.generalSettings.stockCostMethod === 'average' ? 'average' : 'diluted';
  for (const h of state.holdings) {
    const ev = evaluateHoldingPnL(h, state.fxRates, state.fxManualOverrides, costMethod);
    if (!ev.valuationMissing) {
      stockHKD += ev.marketValueHKD;
      stockPricePnLHKD += ev.pricePnLHKD;
      stockFxPnLHKD += ev.fxPnLHKD;
    }
  }

  let cardDebtHKD = 0;
  let cardPrepaidHKD = 0;
  let totalRebateHKD = 0;
  let totalMiles = 0;
  for (const c of state.creditCards) {
    cardDebtHKD += Math.max(0, c.billedAmount) + Math.max(0, c.unbilledAmount);
    cardPrepaidHKD += Math.max(0, c.prepaidBalance);
    totalRebateHKD += Math.max(0, c.rebateBalance);
    totalMiles += Math.max(0, c.milesBalance);
  }

  liquidHKD = financeMoney(liquidHKD);
  depositHKD = financeMoney(depositHKD);
  mpfHKD = financeMoney(mpfHKD);
  stockHKD = financeMoney(stockHKD);
  cardDebtHKD = financeMoney(cardDebtHKD);
  cardPrepaidHKD = financeMoney(cardPrepaidHKD);
  loanDebtHKD = financeMoney(loanDebtHKD);
  const totalDebtHKD = financeMoney(cardDebtHKD + loanDebtHKD);
  const netWorthHKD = financeMoney(liquidHKD + depositHKD + mpfHKD + stockHKD + cardPrepaidHKD - totalDebtHKD);

  return {
    liquidHKD,
    depositHKD,
    mpfHKD,
    stockHKD,
    stockPricePnLHKD: financeMoney(stockPricePnLHKD),
    stockFxPnLHKD: financeMoney(stockFxPnLHKD),
    cardDebtHKD,
    cardPrepaidHKD,
    loanDebtHKD,
    totalDebtHKD,
    netWorthHKD,
    totalRebateHKD: financeMoney(totalRebateHKD),
    totalMiles: financeMoney(totalMiles),
  };
}

export function recordDailyNetWorthPoint(state: LedgerState, dateISO = getLocalDateStr()): void {
  const nw = computeNetWorthSummary(state);
  const point = {
    date: dateISO,
    netWorthHKD: nw.netWorthHKD,
    liquidHKD: nw.liquidHKD,
    depositHKD: nw.depositHKD,
    mpfHKD: nw.mpfHKD,
    stockHKD: nw.stockHKD,
    debtHKD: nw.totalDebtHKD,
  };
  const idx = state.netWorthHistory.findIndex((p) => p.date === dateISO);
  if (idx >= 0) state.netWorthHistory[idx] = point;
  else state.netWorthHistory.push(point);
  state.netWorthHistory.sort((a, b) => a.date.localeCompare(b.date));
  if (state.netWorthHistory.length > 365) {
    state.netWorthHistory = state.netWorthHistory.slice(-365);
  }
}

/**
 * Recalibrates historical netWorthHistory points from the event-sourced finance engine in a single O(N) forward pass,
 * preserving exact balances at every historical snapshot date and month-end after backdated edits.
 */
export function recalibrateNetWorthHistory(state: LedgerState, todayISO = getLocalDateStr()): { points: number } {
  ensureFinanceEngine(state);
  const engineTxs = state.transactions
    .filter((tx) => tx._financeEngineVersion === 1 && !tx._nonFinancial)
    .sort((a, b) => {
      const cmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (cmp !== 0) return cmp;
      return Number(a._financeSeq || 0) - Number(b._financeSeq || 0);
    });

  const dateSet = new Set<string>([todayISO]);
  for (const pt of state.netWorthHistory || []) {
    if (pt?.date && pt.date <= todayISO) dateSet.add(pt.date);
  }
  for (const tx of engineTxs) {
    const d = String(tx.date || '').slice(0, 10);
    if (d && d <= todayISO) {
      // Include month-end or tx date for each active month so multi-month curves stay rich
      const [y, m] = d.split('-').map(Number);
      if (y && m) {
        const lastDay = new Date(y, m, 0).getDate();
        const monthEnd = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        dateSet.add(monthEnd <= todayISO ? monthEnd : todayISO);
      }
    }
  }
  const targetDates = Array.from(dateSet).sort((a, b) => a.localeCompare(b)).slice(-365);
  const liveQuotes = new Map<string, { currentPrice: number; prevClose?: number }>();
  for (const h of state.holdings || []) {
    if (Number(h.currentPrice) > 0) {
      const slotKey = `${normalizeTicker(h.ticker)}|${String(h.accountId || '')}`;
      liveQuotes.set(slotKey, { currentPrice: h.currentPrice, prevClose: h.prevClose });
    }
  }
  const sim = deepClone(state);
  restoreFromBaseOrCheckpoint(sim, sim.financeEngine.base);

  const rebuiltPoints: LedgerState['netWorthHistory'] = [];
  let txIdx = 0;
  for (const d of targetDates) {
    while (txIdx < engineTxs.length && String(engineTxs[txIdx].date || '').slice(0, 10) <= d) {
      applyFinanceEvent(sim, deepClone(engineTxs[txIdx]), engineTxs.slice(0, txIdx));
      txIdx++;
    }
    if (d === todayISO && liveQuotes.size > 0) {
      for (const h of sim.holdings || []) {
        const slotKey = `${normalizeTicker(h.ticker)}|${String(h.accountId || '')}`;
        const q = liveQuotes.get(slotKey);
        if (q && q.currentPrice > 0) {
          h.currentPrice = q.currentPrice;
          if (q.prevClose && q.prevClose > 0) h.prevClose = q.prevClose;
        }
      }
    }
    const nw = computeNetWorthSummary(sim);
    rebuiltPoints.push({
      date: d,
      netWorthHKD: nw.netWorthHKD,
      liquidHKD: nw.liquidHKD,
      depositHKD: nw.depositHKD,
      mpfHKD: nw.mpfHKD,
      stockHKD: nw.stockHKD,
      debtHKD: nw.totalDebtHKD,
    });
  }

  state.netWorthHistory = rebuiltPoints;
  return { points: rebuiltPoints.length };
}

export function settleInstallmentPlanEarly(
  state: LedgerState,
  planId: string,
  postLumpSum = true,
  dateISO = getLocalDateStr()
): { ok: boolean; error?: string; settledHKD?: number } {
  const plan = state.installmentPlans.find((p) => p.id === planId);
  if (!plan || !plan.enabled) return { ok: false, error: '找不到進行中的分期計劃' };
  const card = state.creditCards.find((c) => c.id === plan.cardId);
  const remMonths = Math.max(0, plan.totalMonths - plan.postedMonths);
  const postedTotal = financeMoney(plan.monthlyAmountHKD * plan.postedMonths);
  const remHKD = Math.max(0, financeMoney(plan.totalAmountHKD - postedTotal));

  if (postLumpSum && remHKD > 0) {
    if (!card) return { ok: false, error: '分期對應的信用卡不存在' };
    const res = commitTransaction(state, {
      id: createUniqueId('txinstsettle'),
      date: safeDateISO(dateISO),
      type: 'expense',
      title: `${plan.title}（提早清還餘下 ${remMonths} 期）`,
      category: plan.category || '分期',
      amountHKD: remHKD,
      grossAmountHKD: remHKD,
      originalCurrency: 'HKD',
      originalAmount: remHKD,
      txFxRate: 1,
      accountRef: `card:${card.id}`,
      accountName: card.name,
      isCard: true,
      installmentId: plan.id,
      note: '信用卡免息分期提早一次過清還',
    });
    if (!res.ok) return res;
  }

  plan.postedMonths = plan.totalMonths;
  plan.enabled = false;
  plan.nextDate = '';
  plan.updatedAt = new Date().toISOString();
  return { ok: true, settledHKD: postLumpSum ? remHKD : 0 };
}

export function deleteAccountSafely(state: LedgerState, accountId: string): { ok: boolean; error?: string } {
  const hasTx = state.transactions.some(
    (t) =>
      !t._nonFinancial &&
      (t.accountRef === `acc:${accountId}` ||
        t.fromAccountId === accountId ||
        t.toAccountId === accountId ||
        t.destinationAccountId === accountId ||
        t.accountId === accountId)
  );
  if (hasTx) {
    return { ok: false, error: '此戶口仍有財務交易紀錄引用，請先處理相關交易後再刪除。' };
  }
  const hasHoldings = state.holdings.some((h) => h.accountId === accountId && h.shares > 0);
  if (hasHoldings) {
    return { ok: false, error: '此證券戶口仍有未清空持倉，請先清倉或歸零後再刪除。' };
  }
  state.accounts = state.accounts.filter((a) => a.id !== accountId);
  state.financeEngine.base.accounts = state.financeEngine.base.accounts.filter((a) => a.id !== accountId);
  state.financeEngine.checkpoints = [];
  if (!state.entityTombstones) state.entityTombstones = {};
  state.entityTombstones[`acc:${accountId}`] = new Date().toISOString();
  return { ok: true };
}

export function deleteCardSafely(state: LedgerState, cardId: string): { ok: boolean; error?: string } {
  const hasTx = state.transactions.some(
    (t) => !t._nonFinancial && (t.accountRef === `card:${cardId}` || t.cardId === cardId || t.rebateOffsetCardId === cardId)
  );
  if (hasTx) {
    return { ok: false, error: '此信用卡仍有財務交易紀錄引用，請先處理相關交易後再刪除。' };
  }
  const hasPlan = state.installmentPlans.some((p) => p.enabled && p.cardId === cardId);
  if (hasPlan) {
    return { ok: false, error: '此信用卡仍有進行中的免息分期，請先提早清還或取消後再刪除。' };
  }
  state.creditCards = state.creditCards.filter((c) => c.id !== cardId);
  state.financeEngine.base.creditCards = state.financeEngine.base.creditCards.filter((c) => c.id !== cardId);
  state.financeEngine.checkpoints = [];
  if (!state.entityTombstones) state.entityTombstones = {};
  state.entityTombstones[`card:${cardId}`] = new Date().toISOString();
  return { ok: true };
}

export function updateHoldingPrice(
  state: LedgerState,
  ticker: string,
  accountId: string,
  newPrice: number,
  meta?: { prevClose?: number; quoteUpdatedAt?: string }
): { ok: boolean; error?: string } {
  if (!Number.isFinite(newPrice) || newPrice <= 0) {
    return { ok: false, error: '現價必須大於零' };
  }
  const norm = normalizeTicker(ticker);
  const targets = state.holdings.filter((h) => h.ticker === norm && (!accountId || h.accountId === accountId));
  if (!targets.length) return { ok: false, error: '找不到對應持倉' };
  const nowIso = new Date().toISOString();
  const rounded = Number(newPrice.toFixed(6));
  const applyMeta = (item: Holding) => {
    item.currentPrice = rounded;
    item.updatedAt = nowIso;
    if (meta?.prevClose != null && Number.isFinite(meta.prevClose) && meta.prevClose > 0) {
      item.prevClose = Number(meta.prevClose.toFixed(6));
    }
    if (meta?.quoteUpdatedAt) {
      item.quoteUpdatedAt = meta.quoteUpdatedAt;
    }
  };
  for (const h of targets) applyMeta(h);
  for (const bh of state.financeEngine.base.holdings) {
    if (normalizeTicker(bh.ticker) === norm && (!accountId || bh.accountId === accountId)) {
      applyMeta(bh);
    }
  }
  for (const cp of state.financeEngine.checkpoints) {
    for (const ch of cp.holdings) {
      if (normalizeTicker(ch.ticker) === norm && (!accountId || ch.accountId === accountId)) {
        applyMeta(ch);
      }
    }
  }
  recordDailyNetWorthPoint(state);
  return { ok: true };
}

export function manualStatementRollover(
  state: LedgerState,
  cardId: string,
  dateISO = getLocalDateStr()
): { ok: boolean; error?: string; rolledHKD?: number } {
  const c = state.creditCards.find((x) => x.id === cardId);
  if (!c) return { ok: false, error: '找不到所選信用卡' };
  if (c.unbilledAmount <= 0) return { ok: false, error: '目前沒有未出帳金額需要結轉' };
  const rolled = financeMoney(c.unbilledAmount);
  const res = commitTransaction(state, {
    id: createUniqueId('txstmt'),
    date: safeDateISO(dateISO),
    type: 'statement_close',
    title: `${c.name} 手動月結單結轉`,
    category: '月結單結轉',
    amountHKD: rolled,
    cardId: c.id,
    accountName: c.name,
    statementPeriodKey: `${c.id}:${safeDateISO(dateISO)}:manual`,
  });
  return res.ok ? { ok: true, rolledHKD: rolled } : res;
}

export function duplicateTransaction(
  state: LedgerState,
  txId: string,
  todayISO = getLocalDateStr()
): { ok: boolean; error?: string; duplicated?: Transaction } {
  const src = state.transactions.find((x) => x.id === txId);
  if (!src) return { ok: false, error: '找不到要複製的交易紀錄' };
  if (src.type === 'holding_adjustment' || src.type === 'statement_close') {
    return { ok: false, error: '系統結轉或持倉調整紀錄不支援直接複製' };
  }
  const date = safeDateISO(todayISO);
  const rawCopy = deepClone(src);
  const hadOffset = Boolean(rawCopy.rebateOffsetCardId && Number(rawCopy.rebateOffset || 0) > 0);
  const restoredAmt = hadOffset ? financeMoney(Number(rawCopy.grossAmountHKD || rawCopy.amountHKD || 0)) : rawCopy.amountHKD;
  const copy: Transaction = {
    ...rawCopy,
    id: createUniqueId('txdup'),
    date,
    amountHKD: restoredAmt,
    grossAmountHKD: hadOffset ? restoredAmt : rawCopy.grossAmountHKD,
    rebateOffset: 0,
    rebateOffsetCardId: undefined,
    reconciled: false,
    reimbursed: false,
    splitSettled: false,
    refundOfTxId: null,
    installmentId: undefined,
    statementPeriodKey: undefined,
    recurringId: undefined,
    accountAmount: null,
    fromAmount: null,
    toAmount: null,
    destinationAmount: null,
    prepaidUsed: undefined,
    rewardReversal: undefined,
    realizedPnLHKD: undefined,
    realizedPricePnLHKD: undefined,
    realizedFxPnLHKD: undefined,
    paymentBreakdown: undefined,
    refundBreakdown: undefined,
    redeemBreakdown: undefined,
  };
  if (copy.type === 'expense' && String(copy.accountRef || '').startsWith('card:')) {
    const card = state.creditCards.find((c) => c.id === String(copy.accountRef).slice(5));
    if (card) {
      const rw = computeCardRebate(
        card,
        copy.amountHKD,
        copy.category,
        copy.merchant || copy.title,
        date,
        state.transactions,
        undefined,
        copy.fxFeeHKD || 0
      );
      copy.rebateEarned = rw.rebate;
      copy.rebateUnit = rw.unit;
      copy.rebateRuleId = rw.ruleId;
      copy.rebateRuleName = rw.ruleName;
      copy.isPromo = rw.isPromo;
    }
  }
  const res = commitTransaction(state, copy);
  return res.ok ? { ok: true, duplicated: copy } : res;
}

/**
 * Exports a strictly de-identified diagnostic snapshot (ZERO amounts, ZERO merchant/account names, ZERO PII)
 * for safe user troubleshooting and App Store support compliance.
 */
export function buildDeidentifiedDiagnostics(state: LedgerState): Record<string, unknown> {
  const txTypes: Record<string, number> = {};
  for (const t of state.transactions) {
    txTypes[t.type] = (txTypes[t.type] || 0) + 1;
  }
  return {
    generatedAt: new Date().toISOString(),
    appVersion: state.appVersion,
    schemaVersion: state.schemaVersion,
    privacyNotice: '此診斷檔已完全去識別化：不含任何金額、商戶名稱、戶口名稱、備註或個人資料。',
    counts: {
      accounts: state.accounts.length,
      creditCards: state.creditCards.length,
      activeInstallments: state.installmentPlans.filter((p) => p.enabled).length,
      holdings: state.holdings.length,
      transactions: state.transactions.length,
      deletedRecycleBin: state.deletedTransactions.length,
      recurringSchedules: state.recurringTransactions.length,
      quickTemplates: state.quickTemplates.length,
      monthlyCheckpoints: state.financeEngine.checkpoints.length,
      netWorthHistoryPoints: state.netWorthHistory.length,
    },
    transactionTypeBreakdown: txTypes,
    settings: {
      theme: state.generalSettings.theme,
      monthStartDay: state.generalSettings.monthStartDay,
      pinEnabled: state.security.pinEnabled,
      blurOnBackground: state.security.blurOnBackground,
      autoLockMinutes: state.security.autoLockMinutes,
      lockedFxCurrencyCount: Object.keys(state.fxManualOverrides || {}).length,
    },
  };
}

export type FeatureToggleKey = keyof typeof DEFAULT_FEATURE_TOGGLES;

export function isFeatureEnabled(state: LedgerState, key: FeatureToggleKey): boolean {
  return state.featureToggles?.[key] !== false;
}

export interface DuplicateAccountGroup {
  normalizedName: string;
  accounts: Array<{
    account: Account;
    txCount: number;
  }>;
}

/**
 * Finds accounts that appear to be duplicates (matching normalized name ignoring whitespace and case).
 */
export function findDuplicateAccounts(state: LedgerState): DuplicateAccountGroup[] {
  const byKey = new Map<string, Account[]>();
  for (const acc of state.accounts) {
    const key = acc.name.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!key) continue;
    const list = byKey.get(key) || [];
    list.push(acc);
    byKey.set(key, list);
  }
  const result: DuplicateAccountGroup[] = [];
  for (const [normalizedName, list] of byKey.entries()) {
    if (list.length > 1) {
      result.push({
        normalizedName,
        accounts: list.map((account) => {
          const ref = `acc:${account.id}`;
          const txCount = state.transactions.filter(
            (t) =>
              t.accountRef === ref ||
              t.fromAccountId === account.id ||
              t.toAccountId === account.id ||
              t.accountId === account.id ||
              t.destinationAccountId === account.id
          ).length;
          return { account, txCount };
        }),
      });
    }
  }
  return result;
}

/**
 * Removes soft-deleted recycle bin entries older than maxDays (default 30 days)
 * while keeping tombstoneTxIds intact for cross-device merge correctness.
 */
export function pruneExpiredDeletedTransactions(state: LedgerState, maxDays = 30, nowMs = Date.now()): number {
  if (!Array.isArray(state.deletedTransactions) || state.deletedTransactions.length === 0) return 0;
  const cutoffMs = nowMs - Math.max(1, maxDays) * 86_400_000;
  const before = state.deletedTransactions.length;
  state.deletedTransactions = state.deletedTransactions.filter((tx) => {
    if (!tx.deletedAt) return true;
    const t = new Date(tx.deletedAt).getTime();
    return !Number.isFinite(t) || t >= cutoffMs;
  });
  return before - state.deletedTransactions.length;
}

/**
 * Safely renames a main expense or income category across category map, budgets,
 * transactions, split items, recurring schedules, and quick templates.
 */
export function renameMainCategory(
  state: LedgerState,
  flow: 'expense' | 'income',
  oldName: string,
  newName: string
): { ok: boolean; error?: string; updatedTxCount?: number } {
  const from = String(oldName || '').trim();
  const to = String(newName || '').trim();
  if (!from || !to) return { ok: false, error: '分類名稱不可為空' };
  if (from === to) return { ok: true, updatedTxCount: 0 };
  const map = flow === 'income' ? state.customIncomeCategories : state.customCategories;
  if (!(from in map)) return { ok: false, error: '找不到原有分類' };
  if (to in map) return { ok: false, error: `分類「${to}」已存在` };

  const rebuilt: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(map)) {
    rebuilt[k === from ? to : k] = v;
  }
  if (flow === 'income') state.customIncomeCategories = rebuilt;
  else state.customCategories = rebuilt;

  const nowIso = new Date().toISOString();
  if (flow === 'expense') {
    let budgetTouched = false;
    if (state.budgets.categories[from] != null) {
      state.budgets.categories[to] = state.budgets.categories[from];
      delete state.budgets.categories[from];
      budgetTouched = true;
    }
    if (state.budgets.rolloverCategories?.[from]) {
      state.budgets.rolloverCategories[to] = true;
      delete state.budgets.rolloverCategories[from];
      budgetTouched = true;
    }
    if (budgetTouched) state.budgets.updatedAt = nowIso;
  }

  let updatedTxCount = 0;
  for (const tx of state.transactions) {
    const matchesFlow = flow === 'income' ? tx.type === 'income' : tx.type === 'expense';
    if (!matchesFlow) continue;
    let changed = false;
    if (tx.category === from) {
      tx.category = to;
      changed = true;
    }
    if (Array.isArray(tx.splits)) {
      for (const sp of tx.splits) {
        if (sp.category === from) {
          sp.category = to;
          changed = true;
        }
      }
    }
    if (changed) {
      tx.updatedAt = nowIso;
      updatedTxCount++;
    }
  }
  for (const r of state.recurringTransactions) {
    if (r.flowType === flow && r.category === from) {
      r.category = to;
      r.updatedAt = nowIso;
    }
  }
  for (const tpl of state.quickTemplates) {
    if (tpl.flowType === flow && tpl.category === from) {
      tpl.category = to;
      tpl.updatedAt = nowIso;
    }
  }
  if (flow === 'expense') {
    for (const card of state.creditCards || []) {
      let cardChanged = false;
      for (const rule of card.rules || []) {
        if (rule.category === from) {
          rule.category = to;
          cardChanged = true;
        }
      }
      if (cardChanged) card.updatedAt = nowIso;
    }
    for (const plan of state.installmentPlans || []) {
      if (plan.category === from) {
        plan.category = to;
        plan.updatedAt = nowIso;
      }
    }
  }
  state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
  state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + 1;
  return { ok: true, updatedTxCount };
}

/**
 * Settles a matured Fixed Deposit account back into a destination bank account:
 * 1) Atomically transfers the principal from the deposit account to the destination bank account (matching multi-currency pocket if present)
 * 2) Records interest income (if > 0) directly into the destination account (rolling back principal transfer if interest fails)
 * 3) Clears maturityDate when principal reaches 0.
 */
export function settleMaturedDeposit(
  state: LedgerState,
  opts: {
    depositAccountId: string;
    destinationAccountId: string;
    interestOrig: number;
    dateISO?: string;
    principalOrig?: number;
  }
): { ok: boolean; error?: string; principalMovedOrig?: number; interestHKD?: number } {
  const dep = state.accounts.find((a) => a.id === opts.depositAccountId && a.type === 'deposit');
  const dest = state.accounts.find((a) => a.id === opts.destinationAccountId && a.id !== opts.depositAccountId && a.type !== 'loan');
  if (!dep) return { ok: false, error: '找不到指定的定期存款戶口' };
  if (!dest) return { ok: false, error: '請選擇有效的收款銀行／現金戶口' };

  const principalOrig = financeMoney(opts.principalOrig != null ? Math.min(dep.balance, opts.principalOrig) : dep.balance);
  const interestOrig = Math.max(0, financeMoney(Number(opts.interestOrig || 0)));
  if (!(principalOrig > 0) && !(interestOrig > 0)) {
    return { ok: false, error: '定期本金及利息均為零，無需結算' };
  }

  const backup = deepClone(state);
  const date = safeDateISO(opts.dateISO, getLocalDateStr());
  const depCcy = accountCurrency(dep);
  const destCcy = resolveAccountTargetCurrency(dest, undefined, depCcy);
  const depFx = getCurrencyRate(depCcy, state.fxRates, state.fxManualOverrides) || 1;
  const principalHKD = financeMoney(principalOrig * depFx);
  const interestHKD = financeMoney(interestOrig * depFx);

  if (principalOrig > 0) {
    const xferRes = commitTransaction(state, {
      id: createUniqueId('txdep'),
      date,
      type: 'transfer',
      title: `定期到期本金回流：${dep.name} → ${dest.name}`,
      category: '戶口轉帳',
      amountHKD: principalHKD,
      accountRef: `acc:${dep.id}`,
      accountName: dep.name,
      fromAccountId: dep.id,
      toAccountId: dest.id,
      fromCurrency: depCcy,
      toCurrency: destCcy,
      fromAmount: principalOrig,
      toAmount: destCcy === depCcy ? principalOrig : null,
      note: '定期存款到期結算本金',
    });
    if (!xferRes.ok) {
      Object.assign(state, backup);
      return { ok: false, error: xferRes.error || '本金轉回失敗' };
    }
  }

  if (interestOrig > 0) {
    const incRes = commitTransaction(state, {
      id: createUniqueId('txint'),
      date,
      type: 'income',
      title: `定期存款利息：${dep.name}`,
      category: '利息／股息',
      amountHKD: interestHKD,
      grossAmountHKD: interestHKD,
      originalCurrency: depCcy,
      originalAmount: interestOrig,
      txFxRate: depFx,
      accountRef: `acc:${dest.id}`,
      accountName: dest.name,
      accountCurrency: destCcy,
      accountAmount: destCcy === depCcy ? interestOrig : null,
      note: dep.interestRateApr ? `年利率 ${dep.interestRateApr}%` : '定期到期利息',
    });
    if (!incRes.ok) {
      Object.assign(state, backup);
      return { ok: false, error: incRes.error || '利息入帳失敗' };
    }
  }

  const liveDep = state.accounts.find((a) => a.id === opts.depositAccountId);
  if (liveDep && liveDep.balance <= 0.01) {
    liveDep.maturityDate = '';
  }

  return { ok: true, principalMovedOrig: principalOrig, interestHKD };
}

export function ensureCustomCategory(
  state: LedgerState,
  flow: 'expense' | 'income',
  category: string,
  subcategory?: string
): { category: string; subcategory: string; addedCategory: boolean; addedSubcategory: boolean } {
  const cleanCat = String(category || '').trim();
  const cleanSub = String(subcategory || '').trim();
  if (!cleanCat) {
    return { category: '', subcategory: '', addedCategory: false, addedSubcategory: false };
  }
  const map = flow === 'income' ? state.customIncomeCategories : state.customCategories;
  let addedCategory = false;
  let addedSubcategory = false;
  if (!Array.isArray(map[cleanCat])) {
    map[cleanCat] = [];
    addedCategory = true;
  }
  if (cleanSub && !map[cleanCat].includes(cleanSub)) {
    map[cleanCat].push(cleanSub);
    addedSubcategory = true;
  }
  return { category: cleanCat, subcategory: cleanSub, addedCategory, addedSubcategory };
}

function isCategoryMapEqual(a: Record<string, string[]>, b: Record<string, string[]>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Array.isArray(b[k]) || !Array.isArray(a[k])) return false;
    if (a[k].length !== b[k].length) return false;
    for (let i = 0; i < a[k].length; i++) {
      if (a[k][i] !== b[k][i]) return false;
    }
  }
  return true;
}

export function mergeDefaultCategories(state: LedgerState): { addedCategories: number; addedSubcategories: number } {
  let addedCategories = 0;
  let addedSubcategories = 0;
  const mergeInto = (target: Record<string, string[]>, defaults: Record<string, string[]>) => {
    for (const [cat, subs] of Object.entries(defaults)) {
      if (!Array.isArray(target[cat])) {
        target[cat] = [...subs];
        addedCategories += 1;
        addedSubcategories += subs.length;
      } else {
        for (const sub of subs) {
          if (!target[cat].includes(sub)) {
            target[cat].push(sub);
            addedSubcategories += 1;
          }
        }
      }
    }
  };
  mergeInto(state.customCategories, DEFAULT_EXPENSE_CATEGORIES);
  mergeInto(state.customIncomeCategories, DEFAULT_INCOME_CATEGORIES);
  return { addedCategories, addedSubcategories };
}

