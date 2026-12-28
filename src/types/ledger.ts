export type AccountType = 'bank' | 'wallet' | 'broker' | 'cash' | 'loan' | 'deposit' | 'mpf';
export type RewardUnit = '現金回贈' | '飛行里數';
export type ThemeMode = 'system' | 'light' | 'dark';
export type PrimaryTab = 'dashboard' | 'analytics' | 'assets' | 'settings';
export type AssetsSubTab = 'accounts' | 'cards' | 'stocks';
export type AnalyticsSubTab = 'budget' | 'breakdown' | 'trend' | 'tags';
export type SummaryPeriod = 'month' | 'lastMonth' | 'quarter' | 'year' | 'all';
export type RecurringFrequency = '每日' | '每週' | '每月' | '每年';
export type RecurringEndMode = 'indefinite' | 'count' | 'date';

export interface SplitCategoryItem {
  category: string;
  subcategory?: string;
  amountHKD: number;
}

export type TransactionType =
  | 'expense'
  | 'income'
  | 'transfer'
  | 'repay'
  | 'cashout'
  | 'stock'
  | 'stock_dividend'
  | 'stock_split'
  | 'holding_adjustment'
  | 'rebate_redeem'
  | 'statement_close';

export interface Account {
  id: string;
  name: string;
  note?: string;
  type: AccountType;
  balance: number;
  currency: string;
  /** Optional multi-currency cash pockets (e.g. { HKD: 25000, USD: 3200, CNY: 5000 }) for broker & multi-currency bank accounts */
  currencyBalances?: Record<string, number>;
  icon?: string;
  color?: string;
  groupId?: string;
  brokerId?: string;
  interestRateApr?: number;
  maturityDate?: string;
  mpfTrustee?: string;
  createdDate?: string;
  updatedAt?: string;
}

export interface AccountGroup {
  id: string;
  name: string;
  desc?: string;
  isSystem?: boolean;
}

export interface CardRewardRule {
  id: string;
  name: string;
  category?: string;
  merchantKeywords?: string[];
  rate?: number;
  hkdPerMile?: number;
  monthlyCap?: number;
  isPromo?: boolean;
  expiryDate?: string;
}

export interface CardInstallmentPlan {
  id: string;
  cardId: string;
  title: string;
  category: string;
  totalAmountHKD: number;
  totalMonths: number;
  postedMonths: number;
  monthlyAmountHKD: number;
  startDate: string;
  nextDate: string;
  enabled: boolean;
  updatedAt?: string;
}

export interface CreditCard {
  id: string;
  bank: string;
  name: string;
  last4: string;
  limit: number;
  statementDay: number;
  dueDay: number;
  billedAmount: number;
  unbilledAmount: number;
  prepaidBalance: number;
  rebateBalance: number;
  milesBalance: number;
  rewardUnit: RewardUnit;
  baseRate: number;
  hkdPerMile: number;
  fxFeeRate?: number;
  billingCurrency?: string;
  theme?: string;
  createdDate?: string;
  lastStatementDate?: string;
  lockedStatementDate?: string;
  rules: CardRewardRule[];
  updatedAt?: string;
  _migratedLegacyMilesRate?: boolean;
}

export interface BrokerUSFeeProfile {
  configured?: boolean;
  commissionRate?: number;
  perShareFee?: number;
  maxPctOfNotional?: number;
  minCommission?: number;
  platformFee?: number;
  secFeePer1000?: number;
  tafPerShare?: number;
  regulatoryFeePerOrder?: number;
}

export interface BrokerProfile {
  id: string;
  name: string;
  platformFee: number;
  minComm: number;
  commRate: number;
  stampRate: number;
  levyRate: number;
  isDefault?: boolean;
  usFeeProfile?: BrokerUSFeeProfile;
  marketFeeProfiles?: Record<string, BrokerUSFeeProfile>;
}

export interface Holding {
  ticker: string;
  name: string;
  shares: number;
  avgCost: number;
  weightedAvgCost?: number;
  dilutedCostBasisOrig?: number;
  dilutedBreakevenPrice?: number;
  currentPrice: number;
  prevClose?: number;
  quoteUpdatedAt?: string;
  updatedAt?: string;
  currency: string;
  accountId: string;
  costBasisHKD: number | null;
  dilutedCostBasisHKD?: number | null;
  costBasisFxRate: number;
  costBasisSource?: string;
  dividendTotalHKD?: number;
  legacyCostNeedsReview?: boolean;
}

export interface Transaction {
  id: string;
  date: string;
  type: TransactionType;
  title: string;
  category: string;
  subcategory?: string;
  merchant?: string;
  amountHKD: number;
  grossAmountHKD?: number;
  originalCurrency?: string;
  originalAmount?: number;
  txFxRate?: number;
  fxFeeHKD?: number;
  accountRef?: string;
  accountName?: string;
  accountCurrency?: string | null;
  accountFxRate?: number | null;
  accountAmount?: number | null;
  isCard?: boolean;
  rebateEarned?: number;
  rebateUnit?: RewardUnit | null;
  rebateRuleId?: string | null;
  rebateRuleName?: string | null;
  isPromo?: boolean;
  rebateOffset?: number;
  rebateOffsetCardId?: string | null;
  refundOfTxId?: string | null;
  rewardReversal?: number;
  prepaidUsed?: number;
  refundBreakdown?: { unbilledReduced: number; billedReduced: number; prepaidAdded: number };
  // Transfer / Repay / Loan P&I
  fromAccountId?: string;
  toAccountId?: string;
  fromAmount?: number | null;
  toAmount?: number | null;
  fromCurrency?: string;
  toCurrency?: string;
  impliedFxRate?: number | null;
  fxSpreadHKD?: number;
  targetName?: string;
  cardId?: string;
  paymentBreakdown?: { billedPaid: number; unbilledPaid: number; prepaidAdded: number };
  loanPrincipalHKD?: number;
  loanInterestHKD?: number;
  // Cashout
  walletId?: string;
  bankId?: string;
  destinationAccountId?: string;
  netCashAmt?: number;
  feeHKD?: number;
  walletAmount?: number | null;
  destinationAmount?: number | null;
  // Stocks
  stockAction?: 'buy' | 'sell' | 'dividend' | 'split' | 'adjust';
  ticker?: string;
  stockName?: string;
  accountId?: string;
  brokerId?: string;
  shares?: number;
  price?: number;
  feeOrig?: number;
  taxOrig?: number;
  stampExempt?: boolean;
  splitRatio?: number;
  realizedPnLHKD?: number;
  realizedPricePnLHKD?: number;
  realizedFxPnLHKD?: number;
  targetShares?: number;
  targetAvgCost?: number;
  targetCurrentPrice?: number;
  targetCostBasisHKD?: number;
  targetDilutedCostBasisHKD?: number;
  targetFxRate?: number;
  currency?: string;
  costBasisSource?: string;
  // Statement / Rebate redeem
  statementPeriodKey?: string;
  locked?: boolean;
  redeemedAmount?: number;
  redeemBreakdown?: { billedOffset: number; unbilledOffset: number };
  // Metadata, reconciliation, reimbursement, split categories, receipt photo, soft-delete
  tags?: string[];
  note?: string;
  splits?: SplitCategoryItem[];
  receiptAttachmentId?: string;
  recurringId?: string | null;
  installmentId?: string | null;
  reconciled?: boolean;
  reimbursable?: boolean;
  reimbursed?: boolean;
  excludeFromStats?: boolean;
  splitTotalHKD?: number;
  splitPeerShareHKD?: number;
  splitSettled?: boolean;
  _nonFinancial?: boolean;
  importSource?: string;
  importNotice?: string;
  _financeEngineVersion?: number;
  _financeSeq?: number;
  _financeError?: string;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string;
}

export interface RecurringTransaction {
  id: string;
  title: string;
  merchant?: string;
  amount: number;
  amountOriginal: number;
  originalCurrency: string;
  frequency: RecurringFrequency;
  nextDate: string;
  category: string;
  flowType: 'expense' | 'income';
  type: 'expense' | 'income';
  accountRef: string;
  accountName: string;
  endMode: RecurringEndMode;
  indefinite: boolean;
  totalCount: number;
  postedCount: number;
  endDate: string;
  dayOfMonth: number;
  enabled: boolean;
  paused?: boolean;
  startDate?: string;
  note?: string;
  updatedAt?: string;
}

export interface QuickTemplate {
  id: string;
  name: string;
  flowType: 'expense' | 'income';
  title: string;
  category: string;
  subcategory?: string;
  amountOriginal: number;
  originalCurrency: string;
  accountRef: string;
  tags?: string[];
  note?: string;
  updatedAt?: string;
}

export interface BudgetConfig {
  monthlyTotal: number;
  categories: Record<string, number>;
  rolloverCategories: Record<string, boolean>;
  updatedAt?: string;
  sinkingFunds: Array<{
    id: string;
    name: string;
    targetHKD: number;
    savedHKD: number;
    targetDate: string;
    monthlyContributionHKD: number;
    updatedAt?: string;
  }>;
}

export interface FinanceBaseSnapshot {
  accounts: Array<{ id: string; balance: number; currency: string; currencyBalances?: Record<string, number> }>;
  creditCards: Array<{
    id: string;
    billedAmount: number;
    unbilledAmount: number;
    prepaidBalance: number;
    rebateBalance: number;
    milesBalance: number;
  }>;
  holdings: Holding[];
  realizedStockPnL: number;
}

export interface MonthlyCheckpoint {
  monthKey: string; // YYYY-MM
  upToDate: string; // YYYY-MM-DD
  upToSeq: number;
  accounts: Array<{ id: string; balance: number; currency: string; currencyBalances?: Record<string, number> }>;
  creditCards: Array<{
    id: string;
    billedAmount: number;
    unbilledAmount: number;
    prepaidBalance: number;
    rebateBalance: number;
    milesBalance: number;
  }>;
  holdings: Holding[];
  realizedStockPnL: number;
  totalDividendHKD: number;
}

export interface NetWorthPoint {
  date: string; // YYYY-MM-DD
  netWorthHKD: number;
  liquidHKD: number;
  depositHKD?: number;
  mpfHKD?: number;
  stockHKD: number;
  debtHKD: number;
}

export interface SecuritySettings {
  pinEnabled: boolean;
  pinHash?: string;
  pinSalt?: string;
  pinKdf?: 'sha256-v4' | 'pbkdf2-v5';
  biometricEnabled: boolean;
  webAuthnCredentialId?: string;
  blurOnBackground: boolean;
  autoLockMinutes: number;
}

export interface CloudSyncSettings {
  provider: 'none' | 'icloud' | 'gdrive' | 'local-folder';
  lastSyncAt?: string;
  lastVaultHash?: string;
  autoRemindDays: number;
  unsyncedChangesCount?: number;
}

export interface FeatureToggles {
  // Core & v4.6
  tags: boolean;
  notes: boolean;
  stocks: boolean;
  subscription: boolean;
  budget: boolean;
  calendarHoliday: boolean;
  // Wave 1
  cardAdvisor: boolean;
  safeToSpend: boolean;
  calendarView: boolean;
  applePayShortcut: boolean;
  // Wave 2
  mpfAndDeposit: boolean;
  splitCategory: boolean;
  recurringBurnRate: boolean;
  pdfReport: boolean;
  syncReminder: boolean;
  // Wave 3 & v5.5
  receiptPhotos: boolean;
  webAuthnUnlock: boolean;
  liveStockQuotes: boolean;
}

export interface LedgerState {
  schemaVersion: number;
  appVersion: string;
  activeTab: PrimaryTab;
  assetsSubTab: AssetsSubTab;
  analyticsSubTab: AnalyticsSubTab;
  summaryPeriod: SummaryPeriod;
  stockViewMode: 'merged' | 'byAccount';
  hideBalance: boolean;
  onboardingCompleted: boolean;
  accounts: Account[];
  accountGroups: AccountGroup[];
  creditCards: CreditCard[];
  installmentPlans: CardInstallmentPlan[];
  holdings: Holding[];
  transactions: Transaction[];
  deletedTransactions: Transaction[];
  tombstoneTxIds?: Record<string, string>;
  entityTombstones?: Record<string, string>;
  recurringTransactions: RecurringTransaction[];
  quickTemplates: QuickTemplate[];
  brokers: BrokerProfile[];
  brokersVersion: string;
  budgets: BudgetConfig;
  tags: string[];
  txTagFilter: string;
  txAccountFilter: string;
  txTypeFilter?: 'all' | 'expense' | 'subscription' | 'cashout' | 'stock';
  txReconcileFilter: 'all' | 'unreconciled' | 'reconciled';
  customCategories: Record<string, string[]>;
  customIncomeCategories: Record<string, string[]>;
  customStockNames?: Record<string, string>;
  hideZeroHoldings?: boolean;
  enabledCurrencies?: Record<string, boolean>;
  featureToggles?: FeatureToggles;
  fxRates: Record<string, number>;
  fxManualOverrides: Record<string, number>;
  fxUpdatedAt?: string;
  stockQuotesUpdatedAt?: string;
  realizedStockPnL: number;
  totalDividendHKD: number;
  netWorthHistory: NetWorthPoint[];
  lastBackupAt?: string;
  generalSettings: {
    theme: ThemeMode;
    language?: 'zh-HK' | 'en';
    dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY';
    monthStartDay: number;
    showTxTime: boolean;
    includeInvestInExpense: boolean;
    includeCsvInSummary: boolean;
    showHkHolidays?: boolean;
    stockCostMethod: 'diluted' | 'average';
    hideReimbursableFromBudget: boolean;
  };
  security: SecuritySettings;
  cloudSync: CloudSyncSettings;
  financeEngine: {
    version: 1;
    nextSeq: number;
    initializedAt: string;
    base: FinanceBaseSnapshot;
    checkpoints: MonthlyCheckpoint[];
  };
  migrationInfo?: {
    status: string;
    source: string;
    sourceVersion: string;
    migratedAt: string;
    preservedLegacyTransactions: number;
  };
}
