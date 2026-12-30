export type AppLanguage = 'zh-HK' | 'en';

const DICT: Record<AppLanguage, Record<string, string>> = {
  'zh-HK': {
    brandTitle: 'LookUp$ 睇數',
    brandSub: '記賬．卡數．股票．睇實自己盤數',
    quickAdd: '+ 快速記帳',
    navDashboard: '總覽',
    navAnalytics: '報表',
    navAnalyticsLong: '報表預算',
    navAssets: '資產',
    navAssetsLong: '資產卡股',
    navSettings: '設定',
    navSettingsLong: '設定安全',
    netWorthLabel: '總資產淨值 (HKD)',
    availableRebate: '可用回贈',
    hideAssets: '隱藏資產',
    showAssets: '顯示資產',
    liquidCash: '流動現金',
    stockValue: '港美股市值',
    depositAndMpf: '定期及 MPF',
    cardDebt: '信用卡欠款',
    cardAndLoanDebt: '卡數及貸款',
    periodMonth: '本月',
    periodLastMonth: '上月',
    periodQuarter: '近季',
    periodYear: '本年',
    periodAll: '全部',
    incomeSuffix: '收入',
    expenseSuffix: '支出（已扣卡退款）',
    txListTitle: '交易流水',
    txListMode: '清單',
    txCalendarMode: '月曆',
    noSpendDay: '無消費',
    safeToSpendPrefix: '今日起每日安全可花',
    daysToPayday: '距下月糧期',
    cardAdvisorTitle: '精明揀卡軍師',
    cardAdvisorBtn: '揀卡',
    settingsTitle: '設定、安全與個人雲端同步',
    analyticsTitle: '分析與預算中心',
    assetsTitle: '資產中心',
    assetsTabAccounts: '戶口與儲蓄',
    assetsTabCards: '信用卡與分期',
    assetsTabStocks: '證券持倉',
    analyticsTabBudget: '預算與預測',
    analyticsTabBreakdown: '分類與配置',
    analyticsTabTrend: '收支與淨值',
    analyticsTabTags: '標籤與報銷',
    languageLabel: '介面語言',
    themeLabel: '深淺色主題',
    themeSystem: '跟隨系統',
    themeLight: '淺色',
    themeDark: '深色',
    privacySupportBtn: '私隱承諾與診斷',
    featureTogglesBtn: '功能模組開關',
    applePayBtn: 'Apple Pay 捷徑',
    printPdfBtn: '列印月報 PDF',
    unsyncedChangesBanner: '筆本機變更尚未同步至雲端 Vault',
    syncNowBtn: '立即同步',
    swUpdateTitle: 'LookUp$ 睇數已下載新版本',
    swUpdateDesc: '點擊立即更新套用最新離線快取。',
    swUpdateBtn: '立即更新',
    exportCsvBtn: '匯出 CSV',
    searchPlaceholder: '搜尋商戶、分類、標籤、代號或備註...',
    addAccountBtn: '+ 新增戶口',
    addCardBtn: '+ 新增信用卡',
    addInstallmentBtn: '+ 新增免息分期',
    monthlyBudgetTitle: '本月消費預算',
    quickTemplatesTitle: '常用範本（一鍵記帳）',
    customAddBtn: '自訂記帳',
    syncPeriodAll: '顯示全期',
    filterAll: '全部',
    filterExpense: '收支',
    filterSubscription: '訂閱',
    filterCashout: '流轉',
    filterStock: '股票',
    reconcileAll: '全部狀態',
    reconcilePending: '未對帳',
    reconcileDone: '已核對',
  },
  en: {
    brandTitle: 'LookUp$',
    brandSub: 'Expense · Cards · Stocks · Personal Finance',
    quickAdd: '+ Quick Record',
    navDashboard: 'Home',
    navAnalytics: 'Reports',
    navAnalyticsLong: 'Analytics & Budget',
    navAssets: 'Assets',
    navAssetsLong: 'Assets, Cards & Stocks',
    navSettings: 'Settings',
    navSettingsLong: 'Settings & Security',
    netWorthLabel: 'Total Net Worth (HKD)',
    availableRebate: 'Rebate',
    hideAssets: 'Hide Assets',
    showAssets: 'Show Assets',
    liquidCash: 'Liquid Cash',
    stockValue: 'Equities',
    depositAndMpf: 'Deposits & MPF',
    cardDebt: 'Card Debt',
    cardAndLoanDebt: 'Cards & Loans',
    periodMonth: 'Month',
    periodLastMonth: 'Last Mo',
    periodQuarter: 'Quarter',
    periodYear: 'Year',
    periodAll: 'All',
    incomeSuffix: ' Income',
    expenseSuffix: ' Spend (Net)',
    txListTitle: 'Transactions',
    txListMode: 'List',
    txCalendarMode: 'Calendar',
    noSpendDay: 'No-Spend',
    safeToSpendPrefix: 'Safe to Spend Daily',
    daysToPayday: 'Days left',
    cardAdvisorTitle: 'Smart Card Advisor',
    cardAdvisorBtn: 'Best Card',
    settingsTitle: 'Settings, Security & Cloud Vault',
    analyticsTitle: 'Analytics & Budget Center',
    assetsTitle: 'Assets Center',
    assetsTabAccounts: 'Accounts & Savings',
    assetsTabCards: 'Cards & Plans',
    assetsTabStocks: 'Holdings',
    analyticsTabBudget: 'Budget & Forecast',
    analyticsTabBreakdown: 'Spending & Mix',
    analyticsTabTrend: 'Trend & Net Worth',
    analyticsTabTags: 'Tags & Claims',
    languageLabel: 'Language',
    themeLabel: 'Appearance',
    themeSystem: 'System',
    themeLight: 'Light',
    themeDark: 'Dark',
    privacySupportBtn: 'Privacy & Diagnostics',
    featureTogglesBtn: 'Feature Modules',
    applePayBtn: 'Apple Pay Shortcut',
    printPdfBtn: 'Print PDF Report',
    unsyncedChangesBanner: 'unsynced local changes pending Cloud Vault export',
    syncNowBtn: 'Sync Now',
    swUpdateTitle: 'LookUp$ Update Ready',
    swUpdateDesc: 'Tap to reload with the latest offline cache.',
    swUpdateBtn: 'Update Now',
    exportCsvBtn: 'Export CSV',
    searchPlaceholder: 'Search merchant, category, tag, ticker, or note...',
    addAccountBtn: '+ Add Account',
    addCardBtn: '+ Add Card',
    addInstallmentBtn: '+ Installment',
    monthlyBudgetTitle: 'Monthly Budget',
    quickTemplatesTitle: 'Quick Templates (1-Tap)',
    customAddBtn: 'Custom Entry',
    syncPeriodAll: 'All Time',
    filterAll: 'All',
    filterExpense: 'Cashflow',
    filterSubscription: 'Recurring',
    filterCashout: 'Transfers',
    filterStock: 'Stocks',
    reconcileAll: 'All Status',
    reconcilePending: 'Unreconciled',
    reconcileDone: 'Reconciled',
  },
};

export function resolveLanguage(lang?: string): AppLanguage {
  return lang === 'en' ? 'en' : 'zh-HK';
}

export function t(lang: AppLanguage | undefined, key: string): string {
  const code = resolveLanguage(lang);
  return DICT[code][key] || DICT['zh-HK'][key] || key;
}

/**
 * Inline bilingual helper for concise, zero-boilerplate Traditional Chinese (HK) / English views.
 */
export function tr(lang: AppLanguage | undefined, zhHK: string, en: string): string {
  return resolveLanguage(lang) === 'en' ? en : zhHK;
}

/**
 * Display-only mappings for built-in HK finance terms (never mutates stored ledger data keys).
 */
const CATEGORY_EN_MAP: Record<string, string> = {
  // Expense main categories
  飲食: 'Dining',
  餐飲: 'Dining',
  交通: 'Transport',
  日常: 'Daily',
  日常雜費: 'Daily',
  服飾: 'Shopping',
  購物: 'Shopping',
  網購: 'Online Shopping',
  家居: 'Housing',
  居住: 'Housing',
  居住與水電: 'Housing & Utilities',
  訂閱: 'Subscriptions',
  娛樂: 'Entertainment',
  醫療: 'Healthcare',
  醫療保險: 'Healthcare & Insurance',
  教育: 'Education',
  學習與訂閱: 'Learning & Subscriptions',
  增值電子錢包: 'E-Wallet Top-Up',
  利息手續費: 'Fees & Interest',
  其他: 'Other',
  // Income main categories
  薪金: 'Salary',
  薪酬獎金: 'Salary & Bonus',
  投資: 'Investment',
  股息利息: 'Dividends & Interest',
  退款: 'Refund',
  兼職: 'Side Income',
  // System/generated categories
  未分類: 'Uncategorized',
  分期: 'Installment',
  免息分期: '0% Installment',
  股票股息: 'Stock Dividend',
  股票交易: 'Stock Trade',
  持倉調整: 'Holding Adjustment',
  信用卡還款: 'Card Repayment',
  卡數還款: 'Card Repayment',
  貸款還款: 'Loan Repayment',
  內部轉帳: 'Transfer',
  戶口轉帳: 'Transfer',
  外幣兌換: 'FX Exchange',
  貨幣兌換: 'FX Exchange',
  套現: 'Cashout',
  信用卡套現: 'Card Cashout',
  回贈套現: 'Rebate Cashout',
  回贈抵銷: 'Rebate Redemption',
  月結單結轉: 'Statement Rollover',
  卡數退款: 'Card Refund',
  定期結算: 'Deposit Maturity',
  銀行匯入: 'Bank Import',
  自動記帳: 'Auto Entry',
};

const SUBCATEGORY_EN_MAP: Record<string, string> = {
  早餐: 'Breakfast',
  午餐: 'Lunch',
  下午茶: 'Afternoon Tea',
  晚餐: 'Dinner',
  宵夜: 'Late-Night Supper',
  咖啡茶飲: 'Coffee & Tea',
  外賣: 'Takeaway',
  零食: 'Snacks',
  買餸: 'Groceries',
  港鐵: 'MTR',
  巴士小巴: 'Bus / Minibus',
  '巴士／小巴': 'Bus / Minibus',
  的士: 'Taxi',
  '的士/Uber': 'Taxi / Uber',
  燃油: 'Fuel',
  泊車: 'Parking',
  泊車隧道: 'Parking & Tolls',
  超市: 'Supermarket',
  超市雜貨: 'Supermarket & Groceries',
  日用品: 'Household',
  個人護理: 'Personal Care',
  家居: 'Home',
  家居雜貨: 'Home Goods',
  衣服: 'Clothing',
  鞋襪: 'Shoes & Socks',
  袋: 'Bags',
  配飾: 'Accessories',
  衫褲鞋襪: 'Apparel',
  飾物: 'Accessories',
  網購: 'Online Shopping',
  租金: 'Rent',
  樓宇按揭: 'Mortgage',
  差餉及地租: 'Rates & Gov. Rent',
  管理費: 'Management Fee',
  水費: 'Water',
  電費: 'Electricity',
  煤氣費: 'Gas',
  家居保險: 'Home Insurance',
  固網電話費: 'Landline',
  寬頻上網費: 'Broadband',
  水電煤: 'Utilities',
  寬頻電話: 'Internet & Mobile',
  流動數據: 'Mobile Data',
  收費電視: 'Pay TV',
  串流影音: 'Streaming',
  '雲端／軟件': 'Cloud & Software',
  旅行: 'Travel',
  電影: 'Movies',
  旅遊: 'Travel',
  遊戲: 'Games',
  遊戲訂閱: 'Games & Subs',
  演唱會及表演: 'Concerts & Shows',
  運動: 'Sports & Fitness',
  運動健身: 'Sports & Fitness',
  西醫: 'Western Doctor',
  中醫: 'Chinese Medicine',
  牙科: 'Dental',
  身體檢查: 'Health Checkup',
  藥物: 'Medicine',
  保健品: 'Supplements',
  醫療保險: 'Medical Insurance',
  診金: 'Clinic',
  藥房: 'Pharmacy',
  保險: 'Insurance',
  書籍: 'Books',
  課程: 'Courses',
  八達通: 'Octopus',
  貸款利息: 'Loan Interest',
  銀行手續費: 'Bank Fee',
  外幣手續費: 'FX Fee',
  雜項: 'Misc',
  禮物利是: 'Gifts / Red Packet',
  月薪: 'Monthly Salary',
  花紅: 'Bonus',
  雙糧: '13th-Month Pay',
  津貼: 'Allowance',
  股息: 'Dividends',
  定期利息: 'Deposit Interest',
  賣股獲利: 'Capital Gain',
  網購退款: 'Online Refund',
  信用卡退款: 'Card Refund',
  報銷收回: 'Reimbursement',
  自由業: 'Freelance',
  二手出售: 'Secondhand Sale',
  利是: 'Red Packet',
  雜項收入: 'Misc Income',
};

const CURRENCY_EN_MAP: Record<string, string> = {
  HKD: 'Hong Kong Dollar',
  USD: 'US Dollar',
  CNY: 'Chinese Yuan',
  JPY: 'Japanese Yen',
  EUR: 'Euro',
  GBP: 'British Pound',
  CHF: 'Swiss Franc',
  TWD: 'New Taiwan Dollar',
  KRW: 'South Korean Won',
  AUD: 'Australian Dollar',
  CAD: 'Canadian Dollar',
  SGD: 'Singapore Dollar',
  NZD: 'New Zealand Dollar',
  THB: 'Thai Baht',
  MYR: 'Malaysian Ringgit',
  MOP: 'Macau Pataca',
};

const ACCOUNT_GROUP_EN_MAP: Record<string, string> = {
  銀行戶口: 'Bank Accounts',
  電子錢包及現金: 'E-Wallets & Cash',
  證券投資戶口: 'Brokerage Accounts',
  貸款與負債: 'Loans & Liabilities',
  其他戶口: 'Other Accounts',
  未分組: 'Ungrouped',
};

const ACCOUNT_GROUP_DESC_EN_MAP: Record<string, string> = {
  '儲蓄、支票及定期存款': 'Savings, checking & time deposits',
  '八達通、PayMe、AlipayHK 及現金': 'Octopus, PayMe, AlipayHK & cash',
  '富途、IBKR、SoFi 等券商戶口': 'Futu, IBKR, SoFi & other brokers',
  '按揭、私人貸款及學貸': 'Mortgages, personal & student loans',
};

const HOLIDAY_EN_MAP: Record<string, string> = {
  元旦: "New Year's Day",
  農曆年初一: 'Lunar New Year Day 1',
  農曆年初二: 'Lunar New Year Day 2',
  農曆年初三: 'Lunar New Year Day 3',
  農曆年初四: 'Lunar New Year Day 4',
  清明節: 'Ching Ming Festival',
  清明節翌日: 'Day after Ching Ming',
  耶穌受難節: 'Good Friday',
  耶穌受難節翌日: 'Day after Good Friday',
  復活節星期一: 'Easter Monday',
  復活節星期一翌日: 'Day after Easter Monday',
  勞動節: 'Labour Day',
  佛誕: "Buddha's Birthday",
  佛誕翌日: "Day after Buddha's Birthday",
  端午節: 'Tuen Ng Festival',
  香港特區成立紀念日: 'HKSAR Establishment Day',
  中秋節翌日: 'Day after Mid-Autumn',
  國慶日: 'National Day',
  重陽節: 'Chung Yeung Festival',
  重陽節翌日: 'Day after Chung Yeung',
  聖誕節: 'Christmas Day',
  聖誕節後第一個周日: 'Boxing Day',
};

const ASSET_BUCKET_EN_MAP: Record<string, string> = {
  流動現金: 'Liquid Cash',
  定期存款: 'Time Deposits',
  港美歐股票: 'Equities',
  'MPF 強積金': 'MPF',
};

const FREQUENCY_EN_MAP: Record<string, string> = {
  每日: 'Daily',
  每週: 'Weekly',
  每月: 'Monthly',
  每年: 'Yearly',
  免息分期: '0% Installment',
};

const BANK_EN_MAP: Record<string, string> = {
  '滙豐銀行 HSBC': 'HSBC',
  '恒生銀行 Hang Seng': 'Hang Seng Bank',
  '渣打銀行 Standard Chartered': 'Standard Chartered',
  '中銀香港 BOCHK': 'BOCHK',
  '花旗銀行 Citibank': 'Citibank',
  '信銀國際 CNCBI': 'CNCBI',
  '星展銀行 DBS': 'DBS',
  '安信 PrimeCredit': 'PrimeCredit',
  '東亞銀行 BEA': 'BEA',
  '大新銀行 Dah Sing': 'Dah Sing Bank',
  '美國運通 American Express': 'American Express',
  '建行(亞洲) CCB Asia': 'CCB Asia',
  '富邦銀行 Fubon': 'Fubon Bank',
  '銀聯 UnionPay': 'UnionPay',
  '工銀亞洲 ICBC Asia': 'ICBC Asia',
  '眾安銀行 ZA Bank': 'ZA Bank',
  'Mox Bank': 'Mox Bank',
  'ZA Bank': 'ZA Bank',
  'WeLab Bank': 'WeLab Bank',
  'Livi Bank': 'Livi Bank',
  'AEON 信貸': 'AEON Credit',
};

const CARD_NAME_EN_MAP: Record<string, string> = {
  'Red 信用卡': 'Red Credit Card',
  '國泰 Mastercard': 'Cathay Mastercard',
  'Motion 信用卡': 'Motion Credit Card',
  'EarnMORE 銀聯信用卡': 'EarnMORE UnionPay Card',
  '銀聯雙幣白金卡': 'UnionPay Dual Currency Platinum',
  'WeWa 銀聯卡': 'WeWa UnionPay Card',
  'WAKU 信用卡': 'WAKU Credit Card',
};

export function displayCategory(cat: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en' || !cat) return cat;
  if (cat.includes('·')) {
    return cat
      .split('·')
      .map((part, idx) => {
        const p = part.trim();
        return idx === 0 ? CATEGORY_EN_MAP[p] || SUBCATEGORY_EN_MAP[p] || p : SUBCATEGORY_EN_MAP[p] || CATEGORY_EN_MAP[p] || p;
      })
      .join(' · ');
  }
  return CATEGORY_EN_MAP[cat] || SUBCATEGORY_EN_MAP[cat] || cat;
}

export function displaySubcategory(sub: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en' || !sub) return sub;
  return SUBCATEGORY_EN_MAP[sub] || CATEGORY_EN_MAP[sub] || sub;
}

export function displayCurrencyName(code: string, zhName: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return zhName;
  return CURRENCY_EN_MAP[String(code || '').toUpperCase()] || code;
}

export function displayAccountGroupName(name: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return name;
  return ACCOUNT_GROUP_EN_MAP[name] || name;
}

export function displayAccountGroupDesc(desc: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return desc;
  return ACCOUNT_GROUP_DESC_EN_MAP[desc] || desc;
}

export function displayHolidayName(zhName: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return zhName;
  return HOLIDAY_EN_MAP[zhName] || zhName;
}

export function displayAssetBucket(name: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return name;
  return ASSET_BUCKET_EN_MAP[name] || name;
}

export function displayFrequency(freq: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return freq;
  return FREQUENCY_EN_MAP[freq] || freq;
}

export function displayRewardUnit(unit: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return unit;
  return unit === '飛行里數' ? 'Air Miles' : 'Cash Rebate';
}

export function displayBankName(bank: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en' || !bank) return bank;
  if (BANK_EN_MAP[bank]) return BANK_EN_MAP[bank];
  // Fallback: if bilingual "中文銀行 English Bank", extract the Latin portion cleanly
  const m = bank.match(/[A-Za-z][A-Za-z0-9 &().'-]+$/);
  return m ? m[0].trim() : bank;
}

export function displayCardName(name: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en' || !name) return name;
  if (CARD_NAME_EN_MAP[name]) return CARD_NAME_EN_MAP[name];
  return name.replace(/信用卡/g, 'Credit Card').replace(/銀聯卡/g, 'UnionPay Card');
}

const PRESET_GROUP_EN_MAP: Record<string, string> = {
  '香港傳統及商業銀行（按 HKICL 官方編號排列）': 'Hong Kong Retail & Commercial Banks (HKICL Code)',
  '香港數字／虛擬銀行（按 HKICL 官方編號排列）': 'Hong Kong Digital / Virtual Banks (HKICL Code)',
  '電子錢包（香港常用）': 'E-Wallets (Hong Kong)',
  '常用證券商（自動連動費率）': 'Stock Brokers (Auto Fee Schedule)',
  現金與貸款: 'Cash & Loans',
};

const PRESET_OPTION_EXACT_EN: Record<string, string> = {
  '現金錢包（銀包紙幣）': 'Cash Wallet (Notes & Coins)',
  現金錢包: 'Cash Wallet',
  '私人分期貸款 / 稅貸': 'Personal / Tax Loan',
  私人分期貸款: 'Personal Loan',
  物業按揭貸款: 'Mortgage Loan',
  'Ping An Digital Bank (原 PAObank)': 'Ping An Digital Bank (formerly PAObank)',
  'ELE Bank (原 天星銀行 airstar)': 'ELE Bank (formerly airstar)',
  'AlipayHK 支付寶': 'AlipayHK',
  '支付寶 AlipayHK': 'AlipayHK',
  '八達通 Octopus': 'Octopus',
  '八達通銀包 Octopus Wallet': 'Octopus Wallet',
  '拍住賞 Tap & Go': 'Tap & Go',
  'Tap & Go 拍住賞': 'Tap & Go',
  '微信支付 WeChat Pay HK': 'WeChat Pay HK',
  'WeChat Pay HK 微信支付': 'WeChat Pay HK',
};

export function displayPresetGroupLabel(label: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return label;
  return PRESET_GROUP_EN_MAP[label] || label;
}

export function displayPresetOptionLabel(label: string, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en' || !label) return label;
  if (PRESET_OPTION_EXACT_EN[label]) return PRESET_OPTION_EXACT_EN[label];
  // Format "(004) 香港上海滙豐銀行 HSBC" -> "(004) HSBC"
  const codeMatch = label.match(/^(\(\d{3}\))\s+(.*)$/);
  if (codeMatch) {
    const code = codeMatch[1];
    const rest = codeMatch[2];
    if (PRESET_OPTION_EXACT_EN[rest]) return `${code} ${PRESET_OPTION_EXACT_EN[rest]}`;
    const latin = rest.match(/[A-Za-z][A-Za-z0-9 &().,'/-]*$/);
    if (latin) return `${code} ${latin[0].trim()}`;
  }
  const latin = label.match(/[A-Za-z][A-Za-z0-9 &().,'/-]*$/);
  if (latin) return latin[0].trim();
  return label;
}

export function displayMonthLabel(year: number, monthZero: number, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return `${year} 年 ${monthZero + 1} 月`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[monthZero] || ''} ${year}`;
}

export function displayShortMonth(monthOneBased: number, lang?: AppLanguage): string {
  if (resolveLanguage(lang) !== 'en') return `${monthOneBased}月`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return months[(monthOneBased - 1 + 12) % 12] || `M${monthOneBased}`;
}

const EN_UI_PHRASES: Array<[string, string]> = [
  // Sheet titles & primary actions
  ['快速記帳', 'Quick Record'],
  ['編輯交易', 'Edit Transaction'],
  ['精明揀卡軍師 · 今餐碌邊張卡？', 'Smart Card Advisor · Best Card'],
  ['新增戶口', 'Add Account'],
  ['管理戶口', 'Manage Account'],
  ['新增香港信用卡', 'Add HK Credit Card'],
  ['管理信用卡', 'Manage Credit Card'],
  ['自訂信用卡排列次序', 'Reorder Credit Cards'],
  ['新增信用卡免息分期', 'Add 0% Card Installment'],
  ['管理持倉', 'Manage Holding'],
  ['批次輸入現價', 'Batch Edit Stock Prices'],
  ['定期到期結算', 'Settle Matured Deposit'],
  ['一般與財務偏好', 'General & Finance Preferences'],
  ['功能模組開關（按需要自由簡化）', 'Feature Modules (Customize UI)'],
  ['自訂主分類與子分類管理', 'Categories & Subcategories'],
  ['常用 #標籤管理', 'Favorite #Tags'],
  ['自訂戶口群組管理', 'Custom Account Groups'],
  ['啟用貨幣篩選', 'Enabled Currencies'],
  ['個人雲端端對端加密同步（iCloud / Google Drive）', 'E2E Encrypted Cloud Vault (iCloud / Drive)'],
  ['個人雲端同步與備份', 'Cloud Sync & Encrypted Backups'],
  ['私隱與安全保護', 'Privacy & Security'],
  ['定期交易與訂閱管理', 'Recurring & Subscriptions'],
  ['CSV 匯入與匯出', 'CSV Import & Export'],
  ['30 日交易回收筒', '30-Day Recycle Bin'],
  ['本機歷史快照還原', 'Local Snapshot Restore'],
  ['Apple Pay 及銀行通知自動記帳設定', 'Apple Pay & Bank Alert Auto-Record Setup'],
  ['解密 .lookupbackup 加密備份', 'Decrypt .lookupbackup Backup'],
  ['每月預算、分類結轉與年度儲備基金', 'Monthly Budget, Rollover & Sinking Funds'],
  ['私隱承諾、資料歸屬與診斷支援', 'Privacy Pledge & Diagnostics'],
  ['疑似重複戶口檢查', 'Duplicate Account Check'],
  ['確認銀行 CSV 匯入設定', 'Bank CSV Import Options'],
  ['設定安全密碼鎖與閒置自動上鎖', 'Set PIN Lock & Auto-Lock'],
  ['更改安全密碼鎖與閒置時間', 'Change PIN & Auto-Lock'],
  ['停用 App 安全密碼鎖', 'Disable PIN Lock'],
  ['批量整理已選交易', 'Batch Edit Selected Transactions'],
  ['通知與財務提醒', 'Notifications & Alerts'],
  // Common tabs & form labels
  ['支出', 'Expense'],
  ['收入', 'Income'],
  ['轉帳', 'Transfer'],
  ['還卡數', 'Repay Card'],
  ['套現', 'Cashout'],
  ['股票', 'Stocks'],
  ['交易日期', 'Date'],
  ['金額（點擊彈出計算機）', 'Amount (Tap for Calculator)'],
  ['交易貨幣', 'Currency'],
  ['主分類', 'Category'],
  ['子分類', 'Subcategory'],
  ['付款／入帳來源', 'Account / Card'],
  ['商戶／描述（自動記憶常用分類與卡）', 'Merchant / Title (Auto-memory)'],
  ['標籤（逗號分隔或點選下方膠囊）', 'Tags (comma-separated or tap below)'],
  ['結單實扣港幣（選填，外幣用）', 'Statement HKD Billed (Optional)'],
  ['備註（選填）', 'Note (Optional)'],
  ['備註', 'Note'],
  ['拆單多分類', 'Split Categories'],
  ['AA 夾錢分帳', 'AA Split Bill'],
  ['代墊待報銷', 'Reimbursable'],
  ['設為定期交易', 'Make Recurring'],
  ['存為常用範本', 'Save as Template'],
  ['儲存記帳', 'Save Entry'],
  ['儲存並再記一筆', 'Save & Add Another'],
  ['儲存修改', 'Save Changes'],
  ['儲存變更', 'Save Changes'],
  ['複製為今日新交易', 'Duplicate for Today'],
  ['刪除此交易（移至 30 日回收筒）', 'Delete (Move to 30-Day Trash)'],
  ['拍照／選取收據', 'Photo / Receipt'],
  ['更換收據', 'Replace Receipt'],
  ['附加收據', 'Attach Receipt'],
  ['移除', 'Remove'],
  ['取消', 'Cancel'],
  ['確認刪除', 'Confirm Delete'],
  ['已對帳核對', 'Reconciled'],
  ['待報銷', 'Reimbursable'],
  ['已收回報銷', 'Reimbursed'],
  ['+ 新增戶口', '+ Add Account'],
  ['+ 新增信用卡', '+ Add Card'],
  ['+ 新增分類', '+ Add Split'],
  ['+ 新增', '+ Add'],
  ['精簡記帳（新手試用）', 'Lite Mode (Starter)'],
  ['標準理財', 'Standard Finance'],
  ['全功能專業版', 'Full Pro Mode'],
  ['一鍵本息轉回銀行戶口', 'Transfer Principal & Interest to Bank'],
  ['一鍵加密覆寫同步', 'One-Tap Encrypted Sync'],
  ['加密並儲存 .lookupbackup', 'Encrypt & Save .lookupbackup'],
  ['智慧合併兩機紀錄（保留本機＋併入新交易，推薦）', 'Smart Merge Both Devices (Recommended)'],
  ['完整覆蓋還原（以備份檔完全取代本機）', 'Overwrite Local Data with Backup'],
  ['用此卡記帳', 'Use This Card'],
  ['預計消費金額', 'Estimated Spend'],
  ['簽帳幣種', 'Currency'],
  ['消費分類', 'Category'],
  ['商戶關鍵字（選填）', 'Merchant Keyword (Optional)'],
  ['戶口名稱', 'Account Name'],
  ['戶口自訂群組', 'Custom Account Group'],
  ['定期年利率 APR (%)', 'Fixed Deposit APR (%)'],
  ['到期日', 'Maturity Date'],
  ['幣種', 'Currency'],
  ['刪除', 'Delete'],
  ['重命名', 'Rename'],
  ['確定', 'Done'],
  ['關閉', 'Close'],
  ['完成', 'Done'],
  ['預算與預測', 'Budget & Forecast'],
  ['同步香港卡／券商範本', 'Sync HK Card / Broker Rules'],
];

const EN_TOAST_REPLACEMENTS: Array<[RegExp, string]> = [
  [/^已成功記錄並更新結餘$/, 'Saved and balances updated'],
  [/^已儲存！可繼續記下一筆$/, 'Saved! Ready for the next entry'],
  [/^已更新交易並重算結餘$/, 'Transaction updated and balances recalculated'],
  [/^已撤銷刪除並還原交易$/, 'Undo successful — transaction restored'],
  [/^已從回收筒還原交易並重算結餘$/, 'Restored from Recycle Bin'],
  [/^已隱藏資產金額（交易流水保持顯示）$/, 'Asset balances hidden (ledger visible)'],
  [/^已顯示全部資產金額$/, 'All asset balances visible'],
  [/^已永久清空 30 日交易回收筒.*$/, 'Recycle Bin permanently emptied'],
  [/^已更新每月預算與結轉規則$/, 'Monthly budget & rollover rules updated'],
  [/^已複製為今日新交易$/, 'Duplicated for today'],
  [/^已清空全部資料（可隨時於本機還原點回復）$/, 'All local data cleared (snapshot saved)'],
  [/^未偵測到股價變動$/, 'No price changes detected'],
  [/^已批次更新 (\d+) 筆交易$/, 'Batch updated $1 transactions'],
  [/^已將 (\d+) 筆交易標記為已對帳$/, 'Marked $1 transactions as reconciled'],
  [/^已將 (\d+) 筆交易標記為已報銷$/, 'Marked $1 transactions as reimbursed'],
  [/^本機儲存寫入失敗.*$/, 'Local storage write failed — please export an encrypted Vault backup now!'],
  [/^已匯出 (\d{4}) 年度報稅／報銷清單 CSV.*$/, 'Exported $1 HK Tax & Claims CSV'],
  [/^已更新信用卡排列次序$/, 'Credit card order saved'],
  [/^已更新即時匯率（(\d+) 種貨幣）$/, 'Live FX rates updated ($1 currencies)'],
  [/^未能連線取得即時匯率，已保留現有匯率$/, 'Unable to fetch live FX rates; keeping existing rates'],
  [/^已從回收筒永久刪除該筆交易$/, 'Permanently deleted from Recycle Bin'],
  [/^已套用「(.+)」模組預設$/, 'Applied "$1" module preset'],
  [/^已載入示範帳本，歡迎自由體驗！$/, 'Demo ledger loaded — feel free to explore!'],
  [/^已完成帳本初始化設定！$/, 'Ledger setup complete!'],
  [/^已成功解鎖帳本$/, 'Ledger unlocked'],
  [/^已設定 App 安全密碼鎖$/, 'App PIN lock enabled'],
  [/^已更新 App 安全密碼鎖設定$/, 'App PIN lock settings updated'],
  [/^已停用 App 安全密碼鎖$/, 'App PIN lock disabled'],
  [/^已還原歷史快照$/, 'Snapshot restored'],
  [/^已更新 (\d+) 隻股票即時現價$/, 'Updated live prices for $1 holdings'],
  [/^已匯出加密備份檔 (.+)$/, 'Exported encrypted backup $1'],
  [/^已更新戶口設定與結餘$/, 'Account settings & balances updated'],
  [/^已新增戶口並更新總資產$/, 'Account added and balances updated'],
  [/^已新增信用卡$/, 'Credit card added'],
  [/^已更新信用卡設定$/, 'Credit card updated'],
  [/^已刪除交易並移至 30 日回收筒$/, 'Deleted and moved to 30-day Recycle Bin'],
  [/^已新增免息分期計劃$/, '0% installment plan added'],
  [/^已更新持倉資料$/, 'Holding updated'],
  [/^已複製 (.+)$/, 'Copied $1'],
  [/^已匯出目前篩選流水 CSV（(\d+) 筆）$/, 'Exported filtered CSV ($1 rows)'],
  [/^已同步香港卡／券商規則範本$/, 'Synced HK card & broker templates'],
  [/^已清除全部資料並重設密碼鎖$/, 'Local data cleared & PIN lock reset'],
  [/^已自動同步另一分頁的最新帳本變更$/, 'Synced latest changes from another tab'],
  [/^另一分頁已更新帳本，關閉目前視窗後將自動同步$/, 'Another tab updated your ledger; will sync when this dialog closes'],
  [/^已排程原生通知：(.+) 將於 (.+) 09:00 提醒還款$/, 'Scheduled reminder: $1 due alert on $2 at 09:00'],
  [/^已匯出「(.+)」每月 (\d+) 號還款日曆提醒（\.ics）$/, 'Exported monthly day-$2 payment reminder (.ics) for $1'],
  [/^已發送「(.+)」還款提醒通知$/, 'Sent payment reminder for $1'],
  [/^目前裝置不支援通知或日曆匯出$/, 'Notifications or calendar export not supported on this device'],
  [/^已自動入帳 (\d+) 筆到期定期／分期交易$/, 'Auto-posted $1 due recurring/installment transaction(s)'],
  [/^捷徑連線測試成功！.*$/, 'Shortcut test succeeded! LookUp$ is ready for auto-recording.'],
  [/^已從通知自動記帳：(.+)$/, 'Auto-recorded from notification: $1'],
  [/^已解析通知：(.+)$/, 'Parsed notification: $1'],
  [/^已自動記帳：(.+)$/, 'Auto-recorded: $1'],
  [/^已清除本機帳本，你可重新開帳或匯入個人雲端加密 Vault$/, 'Local ledger cleared — start fresh or import your encrypted Vault'],
  [/^已更新代墊報銷預算設定$/, 'Updated reimbursable expense budget setting'],
  [/^已更新 CSV 紀錄納入收支摘要設定$/, 'Updated CSV summary inclusion setting'],
  [/^已開啟流水帳交易時間顯示$/, 'Transaction timestamps enabled'],
  [/^已關閉流水帳交易時間顯示$/, 'Transaction timestamps hidden'],
  [/^已將股票買入計入現金流支出$/, 'Stock buys included in cashflow spend'],
  [/^已將股票買入從現金流支出排除$/, 'Stock buys excluded from cashflow spend'],
  [/^已開啟香港公眾假期標註$/, 'HK public holiday labels enabled'],
  [/^已隱藏香港公眾假期標註$/, 'HK public holiday labels hidden'],
  [/^已將每月糧期起始日設為每月 (\d+) 號$/, 'Monthly cycle start day set to day $1'],
  [/^日期格式已切換為 (.+)$/, 'Date format set to $1'],
  [/^股票成本計法已更新為移動加權平均$/, 'Stock cost basis set to Weighted Average'],
  [/^股票成本計法已更新為攤薄成本$/, 'Stock cost basis set to Diluted Cost'],
  [/^已更新背景私隱模糊設定$/, 'Background privacy blur setting updated'],
  [/^帳本已準備就緒，歡迎使用 LookUp\$ 睇數.*$/, 'Your ledger is ready — welcome to LookUp$ v5.7!'],
  [/^「(.+)」分佈於多個證券倉，已切換至「按券商分倉」編輯$/, '$1 is held across multiple brokers — switched to By Broker view'],
  [/^已暫停「(.+)」$/, 'Paused "$1"'],
  [/^已恢復「(.+)」$/, 'Resumed "$1"'],
  [/^已刪除定期交易排程$/, 'Recurring schedule deleted'],
  [/^還原失敗$/, 'Restore failed'],
  [/^已為「(.+)」存入本月儲備 \$(.+)$/, 'Topped up "$1" by $$$2'],
  [/^請先點選至少 1 筆交易$/, 'Select at least 1 transaction first'],
  [/^請先選擇新分類或輸入要加上的 #標籤$/, 'Choose a category or enter a #tag to apply'],
  [/^所選交易皆已標記報銷$/, 'All selected transactions are already marked claimed'],
  [/^所選交易皆已對帳$/, 'All selected transactions are already reconciled'],
  [/^目前篩選條件沒有可匯出的交易紀錄$/, 'No matching transactions to export'],
  [/^已匯出 (\d+) 筆篩選流水 CSV.*$/, 'Exported $1 filtered transaction(s) to CSV'],
  [/^目前帳本尚無可匯出的交易紀錄$/, 'No transactions to export yet'],
  [/^已匯出全部 (\d+) 筆流水 CSV.*$/, 'Exported all $1 transaction(s) to CSV'],
  [/^已載入香港全能示範帳本.*$/, 'HK demo ledger loaded!'],
  [/^請先設定 6 位數字密碼鎖，再啟用 Face ID／指紋解鎖$/, 'Set a 6-digit PIN lock first before enabling biometrics'],
  [/^已停用本機 Face ID／指紋解鎖$/, 'Biometric unlock disabled'],
  [/^已成功綁定本機 Face ID／指紋生物辨識解鎖$/, 'Biometric unlock enabled on this device'],
  [/^未能啟用生物辨識解鎖$/, 'Unable to enable biometric unlock'],
  [/^股票即時自動報價已關閉.*$/, 'Live stock quotes are turned off — enable them in Settings → Feature Modules'],
  [/^正在自動抓取全部持股最新現價…$/, 'Fetching live quotes for all holdings…'],
  [/^未能自動取得股票報價.*$/, 'Unable to fetch live quotes — check network or edit manually'],
  [/^已自動更新 (\d+) 隻股票現價並重算浮盈(.*)$/, 'Updated live prices for $1 holding(s)$2'],
  [/^全部 (\d+) 隻股票現價已為最新(.*)$/, 'All $1 holding price(s) are already up to date$2'],
  [/^正在同步香港信用卡／券商公開費率範本…$/, 'Syncing HK card & broker fee templates…'],
  [/^未能連線同步規則範本$/, 'Unable to sync templates — check network'],
  [/^範本同步完成（(.+)）：更新 (\d+) 間券商、(\d+) 張信用卡規則$/, 'Templates synced ($1): updated $2 broker(s) & $3 card(s)'],
  // Core ledger / recurring / merchantMemory / crypto / liveFx error translations
  [/^請輸入有效名稱、正數金額與下次入帳日期$/, 'Please enter a valid title, positive amount, and next due date'],
  [/^請輸入至少 1 次的有效重覆次數$/, 'Please enter a valid repeat count of at least 1'],
  [/^結束日期必須有效且不能早於下次入帳日期$/, 'End date must be valid and not earlier than the next due date'],
  [/^找不到指定的戶口$/, 'Account not found'],
  [/^退款不可超過原消費尚可退回上限（\$(.+)）$/, 'Refund cannot exceed remaining refundable amount ($$$1)'],
  [/^找不到此交易紀錄$/, 'Transaction not found'],
  [/^持倉調整紀錄不可直接修改，請重新編輯持倉$/, 'Holding adjustments cannot be edited directly; edit the holding instead'],
  [/^交易日期無效$/, 'Invalid transaction date'],
  [/^回贈抵銷金額不可為負數$/, 'Rebate offset cannot be negative'],
  [/^外幣原幣金額與匯率必須大於零$/, 'Foreign original amount and FX rate must be greater than zero'],
  [/^交易金額必須大於零$/, 'Transaction amount must be greater than zero'],
  [/^實付金額與回贈抵銷金額不可同時為零或負數$/, 'Net amount and rebate offset cannot both be zero or negative'],
  [/^此消費已連結 \$(.+) 退款，金額不可低於已退款總額$/, 'This spend has $$$1 in linked refunds; amount cannot be lower'],
  [/^請選擇有效的非貸款戶口$/, 'Please select a valid non-loan account'],
  [/^所選信用卡不存在$/, 'Selected credit card does not exist'],
  [/^回贈兌換金額必須大於零$/, 'Rebate redemption amount must be greater than zero'],
  [/^套現金額必須大於手續費（\$(.+)）$/, 'Cashout amount must exceed fee ($$$1)'],
  [/^套現手續費不可為負數$/, 'Cashout fee cannot be negative'],
  [/^轉出或轉入戶口無效$/, 'Invalid source or destination account'],
  [/^同戶口轉帳必須選擇不同幣種（戶口內換匯）$/, 'In-account FX requires different source and target currencies'],
  [/^轉帳金額必須大於零$/, 'Transfer amount must be greater than zero'],
  [/^還款金額必須大於零$/, 'Repayment amount must be greater than zero'],
  [/^還款金額、扣款戶口或信用卡無效$/, 'Invalid repayment amount, payment account, or credit card'],
  [/^套現金額、信用卡或入帳戶口無效$/, 'Invalid cashout amount, credit card, or deposit account'],
  [/^轉帳金額或轉出／轉入戶口無效$/, 'Invalid transfer amount or accounts'],
  [/^貸款本金與利息總和必須等於還款總額$/, 'Loan principal plus interest must equal total repayment'],
  [/^償還本金不可超過貸款結欠$/, 'Principal repayment cannot exceed outstanding loan balance'],
  [/^後續交易依賴此紀錄，未能刪除$/, 'Cannot delete because later transactions depend on this entry'],
  [/^回收筒中找不到此交易$/, 'Transaction not found in Recycle Bin'],
  [/^無法還原此交易（與後續交易衝突）$/, 'Cannot restore transaction due to conflict with later entries'],
  [/^找不到進行中的分期計劃$/, 'Active installment plan not found'],
  [/^分期對應的信用卡不存在$/, 'Credit card for this installment plan does not exist'],
  [/^此戶口仍有財務交易紀錄引用，請先處理相關交易後再刪除。$/, 'This account is referenced by existing transactions. Remove or reassign them first.'],
  [/^此證券戶口仍有未清空持倉，請先清倉或歸零後再刪除。$/, 'This brokerage account still has open holdings. Close them before deleting.'],
  [/^此信用卡仍有財務交易紀錄引用，請先處理相關交易後再刪除。$/, 'This card is referenced by existing transactions. Remove or reassign them first.'],
  [/^此信用卡仍有進行中的免息分期，請先提早清還或取消後再刪除。$/, 'This card has active installment plans. Settle or cancel them before deleting.'],
  [/^現價必須大於零$/, 'Current price must be greater than zero'],
  [/^找不到對應持倉$/, 'Matching holding not found'],
  [/^找不到所選信用卡$/, 'Selected credit card not found'],
  [/^目前沒有未出帳金額需要結轉$/, 'No unbilled balance to roll over'],
  [/^找不到要複製的交易紀錄$/, 'Transaction to duplicate not found'],
  [/^系統結轉或持倉調整紀錄不支援直接複製$/, 'Statement rollovers and holding adjustments cannot be duplicated'],
  [/^分類名稱不可為空$/, 'Category name cannot be empty'],
  [/^找不到原有分類$/, 'Original category not found'],
  [/^分類「(.+)」已存在$/, 'Category "$1" already exists'],
  [/^找不到指定的定期存款戶口$/, 'Fixed deposit account not found'],
  [/^請選擇有效的收款銀行／現金戶口$/, 'Please select a valid receiving bank or cash account'],
  [/^定期本金及利息均為零，無需結算$/, 'Deposit principal and interest are both zero'],
  [/^本金轉回失敗$/, 'Failed to transfer principal back'],
  [/^利息入帳失敗$/, 'Failed to credit interest'],
  [/^找不到該筆分帳交易$/, 'AA split transaction not found'],
  [/^此交易並非 AA 分帳項目$/, 'This transaction is not an AA split item'],
  [/^此筆 AA 夾錢已經標記為收齊$/, 'This AA split has already been settled'],
  [/^請選擇收款銀行或電子錢包（如 PayMe \/ FPS 戶口）$/, 'Please select a receiving bank or e-wallet account'],
  [/^加密密碼至少需要 4 個字元$/, 'Passphrase must be at least 4 characters'],
  [/^無效的睇數加密備份格式$/, 'Invalid LookUp$ encrypted backup format'],
  [/^請輸入解密密碼$/, 'Please enter the decryption passphrase'],
  [/^密碼錯誤或加密檔案已損毀$/, 'Incorrect passphrase or corrupted backup file'],
  [/^備份完整性校驗失敗（SHA-256 不符）$/, 'Backup integrity check failed (SHA-256 mismatch)'],
  [/^主備匯率服務暫時無法連線，已維持現有離線匯率$/, 'Live FX providers unavailable; keeping offline rates'],
  [/^目前環境不支援網絡請求$/, 'Network requests are not supported in this environment'],
  [/^此交易位於已鎖定對帳期間（(.+) 或之前），如需修改請先於設定解除鎖定。$/, 'This entry is within the locked reconciliation period ($1 or earlier). Unlock in Settings first.'],
  [/^信用卡「(.+)」於 (.+) 或以前的月結單已鎖定對帳；請改用新日期或先解鎖該期月結單。$/, 'Statement for card "$1" on or before $2 is locked; choose a newer date or unlock the statement first.'],
  [/^貸款利息不可大於還款總額$/, 'Loan interest cannot exceed total repayment amount'],
  [/^已批次更新 (\d+) 筆交易（略過 (\d+) 筆已鎖定月結單交易）$/, 'Batch updated $1 transaction(s) ($2 locked statement item(s) skipped)'],
  [/^所選交易均位於已鎖定月結單內，未能批次更改分類$/, 'All selected transactions are inside a locked statement and cannot change category'],
  [/^已將 (\d+) 筆交易標記為已報銷（另有 (\d+) 筆 AA 夾錢請點「收齊夾錢」以入帳收款戶口）$/, 'Marked $1 item(s) as claimed ($2 AA split(s) skipped — use "Settle AA" to deposit funds)'],
  [/^AA 夾錢分帳請於單筆交易按「收齊夾錢」，以選擇收款銀行或電子錢包入帳$/, 'For AA split bills, open the transaction and tap "Settle AA" to deposit funds into an account'],
  [/^賣出股數不可超過目前持股量.*$/, 'Sell quantity cannot exceed current shares held'],
  [/^回贈餘額不足.*$/, 'Insufficient reward balance'],
];

export function localizeToastForEnglish(msg: string): string {
  for (const [re, en] of EN_TOAST_REPLACEMENTS) {
    if (re.test(msg)) return msg.replace(re, en);
  }
  return localizeTextForEnglish(msg);
}

export function localizeTextForEnglish(text: string): string {
  if (!text) return text;
  const trimmed = text.trim();
  for (const [zh, en] of EN_UI_PHRASES) {
    if (trimmed === zh) return text.replace(zh, en);
  }
  let out = text;
  for (const [zh, en] of EN_UI_PHRASES) {
    if (zh.length >= 4 && out.includes(zh)) {
      out = out.split(zh).join(en);
    }
  }
  return out;
}

const LOCALIZABLE_ATTRS = ['placeholder', 'title', 'aria-label', 'alt'] as const;

/**
 * Safely translates static UI text nodes and accessibility/input attributes
 * inside mounted modal sheets and primary views when the user selects English.
 * Skips any subtree marked with data-no-i18n="1" (such as the native language selector button).
 */
export function localizeElementTreeForEnglish(root: HTMLElement): void {
  if (typeof document === 'undefined' || typeof NodeFilter === 'undefined') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    const parentTag = parent?.tagName;
    if (
      parentTag !== 'SCRIPT' &&
      parentTag !== 'STYLE' &&
      parentTag !== 'CODE' &&
      !parent?.closest('[data-no-i18n="1"]') &&
      node.nodeValue
    ) {
      const next = localizeTextForEnglish(node.nodeValue);
      if (next !== node.nodeValue) node.nodeValue = next;
    }
    node = walker.nextNode();
  }

  const elements = [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))];
  for (const el of elements) {
    if (el.closest('[data-no-i18n="1"]')) continue;
    for (const attr of LOCALIZABLE_ATTRS) {
      const val = el.getAttribute(attr);
      if (val && /[\u4e00-\u9fff]/.test(val)) {
        const next = localizeTextForEnglish(val);
        if (next !== val) el.setAttribute(attr, next);
      }
    }
  }
}
