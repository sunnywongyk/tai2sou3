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
    languageLabel: '介面語言 / Language',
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
    brandTitle: 'LookUp$ 睇數',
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
    languageLabel: 'Language / 介面語言',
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
    swUpdateTitle: 'Update Ready',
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

const EN_UI_PHRASES: Array<[string, string]> = [
  // Sheet titles & primary actions
  ['快速記帳', 'Quick Record'],
  ['編輯交易', 'Edit Transaction'],
  ['精明揀卡軍師 · 今餐碌邊張卡？', 'Smart Card Advisor · Best Card'],
  ['新增戶口', 'Add Account'],
  ['管理戶口', 'Manage Account'],
  ['新增香港信用卡', 'Add HK Credit Card'],
  ['新增信用卡免息分期', 'Add 0% Card Installment'],
  ['定期到期結算', 'Settle Matured Deposit'],
  ['功能模組開關（按需要自由簡化）', 'Feature Modules (Customize UI)'],
  ['自訂主分類與子分類管理', 'Categories & Subcategories'],
  ['常用 #標籤管理', 'Favorite #Tags'],
  ['自訂戶口群組管理', 'Custom Account Groups'],
  ['啟用貨幣篩選', 'Enabled Currencies'],
  ['個人雲端端對端加密同步（iCloud / Google Drive）', 'E2E Encrypted Cloud Vault (iCloud / Drive)'],
  ['解密 .t2s.enc 加密 Vault', 'Decrypt .t2s.enc Vault'],
  ['每月預算、分類結轉與年度儲備基金', 'Monthly Budget, Rollover & Sinking Funds'],
  ['私隱承諾、資料歸屬與診斷支援', 'Privacy Pledge & Diagnostics'],
  ['疑似重複戶口檢查', 'Duplicate Account Check'],
  ['確認銀行 CSV 匯入設定', 'Bank CSV Import Options'],
  ['設定安全密碼鎖與閒置自動上鎖', 'Set PIN Lock & Auto-Lock'],
  ['更改安全密碼鎖與閒置時間', 'Change PIN & Auto-Lock'],
  ['停用 App 安全密碼鎖', 'Disable PIN Lock'],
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
  ['選擇位置並加密儲存 .t2s.enc', 'Choose Location & Save .t2s.enc'],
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
];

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

/**
 * Safely translates static UI text nodes (never touching input values or custom data attributes)
 * inside mounted modal sheets when the user selects English.
 */
export function localizeElementTreeForEnglish(root: HTMLElement): void {
  if (typeof document === 'undefined' || typeof NodeFilter === 'undefined') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    const parentTag = node.parentElement?.tagName;
    if (parentTag !== 'SCRIPT' && parentTag !== 'STYLE' && parentTag !== 'CODE' && node.nodeValue) {
      const next = localizeTextForEnglish(node.nodeValue);
      if (next !== node.nodeValue) node.nodeValue = next;
    }
    node = walker.nextNode();
  }
}
