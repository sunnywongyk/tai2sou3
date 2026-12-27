import type { LedgerState } from '../types/ledger.ts';
import { createUniqueId, getLocalDateStr } from './money.ts';
import {
  commitTransaction,
  createEmptyState,
  registerBaseAccount,
  registerBaseCard,
  registerBaseHolding,
} from './ledger.ts';

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return getLocalDateStr(d);
}

export function buildHongKongDemoState(): LedgerState {
  const state = createEmptyState();
  state.onboardingCompleted = true;

  const hsbcBank = {
    id: 'acc_hsbc_hkd',
    name: 'HSBC 綜合理財戶口',
    type: 'bank' as const,
    balance: 128000,
    currency: 'HKD',
    icon: 'bank',
    groupId: 'grp_bank',
  };
  const octopus = {
    id: 'acc_octopus',
    name: '八達通 Octopus',
    type: 'wallet' as const,
    balance: 680,
    currency: 'HKD',
    icon: 'wallet',
    groupId: 'grp_wallet',
  };
  const futuUsd = {
    id: 'acc_futu_usd',
    name: '富途證券 (USD)',
    type: 'broker' as const,
    balance: 4200,
    currency: 'USD',
    icon: 'broker',
    groupId: 'grp_broker',
    brokerId: 'futu',
  };
  const ibkrUsd = {
    id: 'acc_ibkr_usd',
    name: 'IBKR 盈透 (USD)',
    type: 'broker' as const,
    balance: 2500,
    currency: 'USD',
    icon: 'broker',
    groupId: 'grp_broker',
    brokerId: 'ibkr',
  };
  const mortgage = {
    id: 'acc_loan_demo',
    name: '私人分期貸款',
    type: 'loan' as const,
    balance: 60000,
    currency: 'HKD',
    icon: 'loan',
    groupId: 'grp_loan',
    interestRateApr: 3.2,
  };

  state.accounts.push(hsbcBank, octopus, futuUsd, ibkrUsd, mortgage);

  const redCard = {
    id: 'cc_hsbc_red',
    bank: '滙豐銀行 HSBC',
    name: 'HSBC Red 信用卡',
    last4: '8821',
    limit: 60000,
    statementDay: 18,
    dueDay: 12,
    billedAmount: 2450,
    unbilledAmount: 0,
    prepaidBalance: 0,
    rebateBalance: 185,
    milesBalance: 0,
    rewardUnit: '現金回贈' as const,
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-red',
    rules: [
      { id: 'r_red_online', name: '網上簽帳 4%', category: '服飾', merchantKeywords: ['hktvmall', 'amazon', 'apple'], rate: 0.04, monthlyCap: 10000 },
    ],
  };
  const everyMile = {
    id: 'cc_everymile',
    bank: '滙豐銀行 HSBC',
    name: 'HSBC EveryMile',
    last4: '5310',
    limit: 80000,
    statementDay: 22,
    dueDay: 15,
    billedAmount: 0,
    unbilledAmount: 0,
    prepaidBalance: 0,
    rebateBalance: 0,
    milesBalance: 4200,
    rewardUnit: '飛行里數' as const,
    baseRate: 0,
    hkdPerMile: 5,
    fxFeeRate: 0.0195,
    theme: 'card-midnight',
    rules: [
      { id: 'r_em_coffee', name: '指定交通／咖啡 $2/里', category: '飲食', merchantKeywords: ['starbucks', 'pacific', 'uber'], hkdPerMile: 2 },
    ],
  };
  state.creditCards.push(redCard, everyMile);

  // Holdings across HK ETF, US Stock (multi-broker!), and Swiss European Stock
  const h2800 = {
    ticker: '2800.HK',
    name: '盈富基金',
    shares: 2500,
    avgCost: 20.5,
    weightedAvgCost: 20.5,
    dilutedCostBasisOrig: 51250,
    dilutedBreakevenPrice: 20.5,
    currentPrice: 22.8,
    currency: 'HKD',
    accountId: 'acc_futu_usd',
    costBasisHKD: 51250,
    costBasisFxRate: 1,
    dividendTotalHKD: 1200,
  };
  const hNvda1 = {
    ticker: 'NVDA',
    name: 'NVIDIA',
    shares: 40,
    avgCost: 112.5,
    weightedAvgCost: 112.5,
    dilutedCostBasisOrig: 4500,
    dilutedBreakevenPrice: 112.5,
    currentPrice: 138.0,
    currency: 'USD',
    accountId: 'acc_futu_usd',
    costBasisHKD: 35100,
    costBasisFxRate: 7.8,
  };
  const hNvda2 = {
    ticker: 'NVDA',
    name: 'NVIDIA',
    shares: 20,
    avgCost: 120.0,
    weightedAvgCost: 120.0,
    dilutedCostBasisOrig: 2400,
    dilutedBreakevenPrice: 120.0,
    currentPrice: 138.0,
    currency: 'USD',
    accountId: 'acc_ibkr_usd',
    costBasisHKD: 18672,
    costBasisFxRate: 7.78,
  };
  const hNesn = {
    ticker: 'NESN.SW',
    name: '雀巢 Nestlé',
    shares: 10,
    avgCost: 82.0,
    weightedAvgCost: 82.0,
    dilutedCostBasisOrig: 820,
    dilutedBreakevenPrice: 82.0,
    currentPrice: 86.5,
    currency: 'CHF',
    accountId: 'acc_ibkr_usd',
    costBasisHKD: 7134,
    costBasisFxRate: 8.7,
  };
  state.holdings.push(h2800, hNvda1, hNvda2, hNesn);

  state.accounts.forEach((a) => registerBaseAccount(state, a));
  state.creditCards.forEach((c) => registerBaseCard(state, c));
  state.holdings.forEach((h) => registerBaseHolding(state, h));

  state.budgets = {
    monthlyTotal: 15000,
    categories: { 飲食: 4200, 交通: 1500, 服飾: 2500, 日常: 2000 },
    rolloverCategories: { 服飾: true },
    sinkingFunds: [
      { id: 'sf_tax', name: '2027 交稅儲備', targetHKD: 24000, savedHKD: 10000, targetDate: '2027-01-31', monthlyContributionHKD: 2000 },
    ],
  };

  state.quickTemplates = [
    { id: 'tpl_mtr', name: '港鐵返工', flowType: 'expense', title: '港鐵車費', category: '交通', subcategory: '港鐵', amountOriginal: 14.6, originalCurrency: 'HKD', accountRef: 'acc:acc_octopus', tags: ['工作'] },
    { id: 'tpl_coffee', name: '早餐咖啡', flowType: 'expense', title: 'Starbucks 咖啡', category: '飲食', subcategory: '咖啡茶飲', amountOriginal: 46, originalCurrency: 'HKD', accountRef: 'card:cc_everymile', tags: ['日常'] },
    { id: 'tpl_lunch', name: '工作日午餐', flowType: 'expense', title: '茶餐廳午餐', category: '飲食', subcategory: '午餐', amountOriginal: 68, originalCurrency: 'HKD', accountRef: 'acc:acc_octopus', tags: ['工作'] },
  ];

  state.installmentPlans.push({
    id: 'inst_mac',
    cardId: 'cc_hsbc_red',
    title: 'Apple MacBook Air M4 12期免息',
    category: '服飾',
    totalAmountHKD: 9600,
    totalMonths: 12,
    postedMonths: 3,
    monthlyAmountHKD: 800,
    startDate: daysAgo(90),
    nextDate: daysAgo(-10),
    enabled: true,
  });

  state.recurringTransactions.push({
    id: 'rec_rent',
    title: '屋租管理費',
    amount: 12800,
    amountOriginal: 12800,
    originalCurrency: 'HKD',
    frequency: '每月',
    nextDate: daysAgo(-5),
    category: '居住',
    flowType: 'expense',
    type: 'expense',
    accountRef: 'acc:acc_hsbc_hkd',
    accountName: hsbcBank.name,
    endMode: 'indefinite',
    indefinite: true,
    totalCount: 0,
    postedCount: 6,
    endDate: '',
    dayOfMonth: 1,
    enabled: true,
  });

  // Seed historical net worth curve for immediate visual chart richness
  state.netWorthHistory = [
    { date: daysAgo(21), netWorthHKD: 198400, liquidHKD: 145000, stockHKD: 112000, debtHKD: 58600 },
    { date: daysAgo(14), netWorthHKD: 204900, liquidHKD: 151000, stockHKD: 114500, debtHKD: 60600 },
    { date: daysAgo(7), netWorthHKD: 211300, liquidHKD: 154500, stockHKD: 118000, debtHKD: 61200 },
  ];

  // Commit demo transactions
  commitTransaction(state, {
    id: createUniqueId('tx'),
    date: daysAgo(4),
    type: 'income',
    title: '12 月薪金',
    category: '薪金',
    subcategory: '月薪',
    amountHKD: 42000,
    grossAmountHKD: 42000,
    originalCurrency: 'HKD',
    originalAmount: 42000,
    txFxRate: 1,
    accountRef: 'acc:acc_hsbc_hkd',
    accountName: hsbcBank.name,
    tags: ['工作'],
    reconciled: true,
  });
  commitTransaction(state, {
    id: createUniqueId('tx'),
    date: daysAgo(2),
    type: 'expense',
    title: 'HKTVmall 網購補貨（已拆單）',
    merchant: 'HKTVmall',
    category: '飲食',
    subcategory: '超市雜貨',
    amountHKD: 680,
    grossAmountHKD: 680,
    originalCurrency: 'HKD',
    originalAmount: 680,
    txFxRate: 1,
    accountRef: 'card:cc_hsbc_red',
    accountName: redCard.name,
    isCard: true,
    rebateEarned: 27.2,
    rebateUnit: '現金回贈',
    rebateRuleId: 'r_red_online',
    rebateRuleName: '網上簽帳 4%',
    isPromo: true,
    splits: [
      { category: '飲食', amountHKD: 420 },
      { category: '居家', amountHKD: 260 },
    ],
    tags: ['日常'],
    note: '食材 $420 + 紙巾清潔用品 $260',
    reconciled: false,
  });
  commitTransaction(state, {
    id: createUniqueId('tx'),
    date: daysAgo(1),
    type: 'expense',
    title: 'Starbucks 早餐咖啡',
    merchant: 'Starbucks',
    category: '飲食',
    subcategory: '咖啡茶飲',
    amountHKD: 46,
    grossAmountHKD: 46,
    originalCurrency: 'HKD',
    originalAmount: 46,
    txFxRate: 1,
    accountRef: 'card:cc_everymile',
    accountName: everyMile.name,
    isCard: true,
    rebateEarned: 23,
    rebateUnit: '飛行里數',
    rebateRuleId: 'r_em_coffee',
    rebateRuleName: '指定交通／咖啡 $2/里',
    isPromo: true,
    tags: ['日常'],
  });
  commitTransaction(state, {
    id: createUniqueId('tx'),
    date: daysAgo(0),
    type: 'expense',
    title: '幫同事代付團隊午餐（待報銷）',
    category: '飲食',
    subcategory: '午餐',
    amountHKD: 540,
    grossAmountHKD: 540,
    originalCurrency: 'HKD',
    originalAmount: 540,
    txFxRate: 1,
    accountRef: 'card:cc_hsbc_red',
    accountName: redCard.name,
    isCard: true,
    rebateEarned: 2.16,
    rebateUnit: '現金回贈',
    tags: ['報銷', '工作'],
    reimbursable: true,
    reimbursed: false,
  });
  commitTransaction(state, {
    id: createUniqueId('tx'),
    date: daysAgo(0),
    type: 'expense',
    title: '港鐵上班車費',
    category: '交通',
    subcategory: '港鐵',
    amountHKD: 14.6,
    grossAmountHKD: 14.6,
    originalCurrency: 'HKD',
    originalAmount: 14.6,
    txFxRate: 1,
    accountRef: 'acc:acc_octopus',
    accountName: octopus.name,
    tags: ['工作'],
    reconciled: true,
  });

  // Wave 2 demo accounts: Fixed Deposit (maturing in 14 days) + MPF
  const futureDate = (daysAhead: number) => {
    const dt = new Date();
    dt.setDate(dt.getDate() + daysAhead);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };
  const depositAcc = {
    id: 'acc_za_deposit',
    name: 'ZA Bank 3個月定期',
    type: 'deposit' as const,
    balance: 100000,
    currency: 'HKD',
    icon: 'deposit',
    groupId: 'grp_bank',
    interestRateApr: 4.1,
    maturityDate: futureDate(14),
    createdDate: daysAgo(76),
  };
  const mpfAcc = {
    id: 'acc_manulife_mpf',
    name: '宏利環球精選強積金',
    type: 'mpf' as const,
    balance: 268000,
    currency: 'HKD',
    icon: 'mpf',
    groupId: 'grp_invest',
    mpfTrustee: '宏利 Manulife',
  };
  state.accounts.push(depositAcc, mpfAcc);
  registerBaseAccount(state, depositAcc);
  registerBaseAccount(state, mpfAcc);
  state.cloudSync.unsyncedChangesCount = 0;

  return state;
}
