import { describe, expect, it } from 'vitest';
import { createEmptyState, rebuildFinanceState } from '../src/core/ledger.ts';
import { renderDashboardView } from '../src/ui/views/dashboardView.ts';
import { renderAnalyticsView } from '../src/ui/views/analyticsView.ts';
import { renderAssetsView } from '../src/ui/views/assetsView.ts';
import { renderSettingsView } from '../src/ui/views/settingsView.ts';
import { renderOnboardingView } from '../src/ui/onboarding.ts';
import { buildAppNotifications } from '../src/core/notifications.ts';
import { computeCashflowForecast } from '../src/core/forecast.ts';
import { buildTxFormOptionGroups } from '../src/ui/sheets/txFormHelpers.ts';
import { openAddTxSheet, openEditTxSheet } from '../src/ui/sheets/txSheets.ts';
import {
  openAddAccountSheet,
  openAddCardSheet,
  openAddInstallmentSheet,
  openBatchHoldingPricesSheet,
  openCardAdvisorSheet,
  openCardRulesSheet,
  openEarlySettleInstallmentSheet,
  openEditAccountSheet,
  openEditCardSheet,
  openEditHoldingSheet,
  openNotificationsSheet,
  openReconcileSheet,
  openRedeemRebateSheet,
  openSettleDepositSheet,
  openSortCardsSheet,
  openStockSplitSheet,
  openUpdateHoldingPriceSheet,
} from '../src/ui/sheets/entitySheets.ts';
import {
  openAccountGroupsSheet,
  openApplePayShortcutSheet,
  openBrokersFeeSheet,
  openBudgetAndSinkingSheet,
  openCategoriesManagerSheet,
  openCloudBackupHubSheet,
  openCsvToolsSheet,
  openCurrenciesSheet,
  openDisablePinSheet,
  openDuplicateAccountsSheet,
  openExportEncryptedVaultSheet,
  openFeatureTogglesSheet,
  openFinancePrefsSheet,
  openFxSheet,
  openPinSetupSheet,
  openPrivacyAndLegalSheet,
  openRecurringListSheet,
  openRecurringSheet,
  openRecycleBinSheet,
  openSecurityHubSheet,
  openSnapshotsSheet,
  openTagsManagerSheet,
  openTemplatesManagerSheet,
} from '../src/ui/sheets/settingsSheets.ts';
import type { AppContext } from '../src/ui/sheets/sheetManager.ts';
import type { LedgerState } from '../src/types/ledger.ts';

const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * Extracts user-visible text plus placeholder/title/aria-label/alt attributes from HTML,
 * intentionally ignoring data-no-i18n="1" elements (e.g. the "繁體中文" native endonym button)
 * and <option value="..."> stored key attributes.
 */
function findVisibleCjkLeaks(html: string): string[] {
  // Remove elements explicitly marked data-no-i18n="1"
  let cleaned = html.replace(/<([a-z0-9]+)[^>]*\bdata-no-i18n="1"[^>]*>[\s\S]*?<\/\1>/gi, '');

  const leaks: string[] = [];

  // Check visible attributes (placeholder, title, aria-label, alt)
  const attrRe = /\b(?:placeholder|title|aria-label|alt)="([^"]*)"/gi;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(cleaned)) !== null) {
    if (CJK_RE.test(m[1])) {
      leaks.push(`[attr] ${m[1]}`);
    }
  }

  // Strip tags and inspect text content
  const textOnly = cleaned
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '\n');

  for (const rawLine of textOnly.split('\n')) {
    const line = rawLine.trim();
    if (line && CJK_RE.test(line)) {
      leaks.push(line);
    }
  }
  return leaks;
}

function makeEnglishRichState(): LedgerState {
  const s = createEmptyState();
  s.generalSettings.language = 'en';
  s.onboardingCompleted = true;

  s.accounts = [
    {
      id: 'acc_bank1',
      name: 'HSBC Everyday',
      type: 'bank',
      balance: 85000,
      currency: 'HKD',
      currencyBalances: { HKD: 85000, USD: 1200 },
      icon: 'bank',
      groupId: 'grp_bank',
      note: 'Main payroll',
      updatedAt: '2026-12-28T00:00:00Z',
    },
    {
      id: 'acc_dep1',
      name: 'Mox Time Deposit',
      type: 'deposit',
      balance: 50000,
      currency: 'HKD',
      icon: 'deposit',
      groupId: 'grp_bank',
      interestRateApr: 3.8,
      maturityDate: '2026-12-28',
      createdDate: '2026-09-28',
      updatedAt: '2026-12-28T00:00:00Z',
    },
    {
      id: 'acc_brk1',
      name: 'Interactive Brokers',
      type: 'broker',
      balance: 12000,
      currency: 'USD',
      currencyBalances: { USD: 12000, HKD: 15000 },
      icon: 'broker',
      brokerId: 'ibkr',
      groupId: 'grp_broker',
      updatedAt: '2026-12-28T00:00:00Z',
    },
    {
      id: 'acc_mpf1',
      name: 'HSBC MPF',
      type: 'mpf',
      balance: 120000,
      currency: 'HKD',
      icon: 'mpf',
      mpfTrustee: 'HSBC',
      groupId: 'grp_bank',
      updatedAt: '2026-12-28T00:00:00Z',
    },
  ];
  s.baseAccounts = s.accounts.map((a) => ({ ...a }));

  s.creditCards = [
    {
      id: 'cc_1',
      bank: '滙豐銀行 HSBC',
      name: 'Red 信用卡',
      last4: '4321',
      limit: 60000,
      statementDay: 18,
      dueDay: 12,
      billedAmount: 3200,
      unbilledAmount: 1450,
      prepaidBalance: 0,
      rebateBalance: 120,
      milesBalance: 0,
      rewardUnit: '現金回贈',
      baseRate: 0.01,
      hkdPerMile: 5,
      fxFeeRate: 0.0195,
      theme: 'card-rose',
      rules: [{ id: 'r1', name: 'Online 4%', category: '網購', rate: 0.04, monthlyCap: 10000 }],
      updatedAt: '2026-12-28T00:00:00Z',
    },
    {
      id: 'cc_2',
      bank: '恒生銀行 Hang Seng',
      name: 'MMPOWER World Mastercard',
      last4: '7176',
      limit: 50000,
      statementDay: 15,
      dueDay: 10,
      billedAmount: 0,
      unbilledAmount: 500,
      prepaidBalance: 0,
      rebateBalance: 0,
      milesBalance: 2400,
      rewardUnit: '飛行里數',
      baseRate: 0.004,
      hkdPerMile: 5,
      fxFeeRate: 0.0195,
      theme: 'card-indigo',
      rules: [],
      updatedAt: '2026-12-28T00:00:00Z',
    },
  ];
  s.baseCards = s.creditCards.map((c) => ({ ...c }));

  s.holdings = [
    {
      ticker: '0700.HK',
      accountId: 'acc_brk1',
      name: 'Tencent',
      shares: 100,
      avgCost: 380,
      currentPrice: 420,
      currency: 'HKD',
      costBasisHKD: 38000,
      costBasisFxRate: 1,
      dividendTotalHKD: 340,
      dayChangePct: 1.45,
      updatedAt: '2026-12-28T00:00:00Z',
    },
  ];
  s.baseHoldings = s.holdings.map((h) => ({ ...h }));

  s.installmentPlans = [
    {
      id: 'inst_1',
      cardId: 'cc_1',
      title: 'MacBook Pro',
      totalAmountHKD: 12000,
      totalMonths: 12,
      postedMonths: 3,
      monthlyAmountHKD: 1000,
      startDate: '2026-09-01',
      nextDate: '2027-01-01',
      category: '服飾',
      enabled: true,
    },
  ];

  s.recurringTransactions = [
    {
      id: 'rec_1',
      title: 'Netflix',
      flowType: 'expense',
      amount: 93,
      amountOriginal: 93,
      originalCurrency: 'HKD',
      category: '娛樂',
      subcategory: '遊戲訂閱',
      accountRef: 'card:cc_1',
      frequency: '每月',
      dayOfMonth: 15,
      startDate: '2026-01-15',
      nextDate: '2027-01-15',
      endMode: 'never',
      totalCount: 0,
      postedCount: 11,
      enabled: true,
      paused: false,
    },
  ];

  s.transactions = [
    {
      id: 'tx_1',
      date: '2026-12-25',
      type: 'expense',
      title: 'Starbucks Coffee',
      category: '飲食',
      subcategory: '咖啡茶飲',
      amountHKD: 48,
      originalCurrency: 'HKD',
      originalAmount: 48,
      accountRef: 'card:cc_1',
      accountName: 'Red 信用卡',
      isCard: true,
      cardId: 'cc_1',
      rebateEarned: 0.48,
      rebateUnit: '現金回贈',
      reimbursable: true,
      reimbursed: false,
      reconciled: true,
      tags: ['work'],
      createdAt: '2026-12-25T09:15:00Z',
    },
    {
      id: 'tx_2',
      date: '2026-12-20',
      type: 'income',
      title: 'Monthly Payroll',
      category: '薪金',
      subcategory: '月薪',
      amountHKD: 40000,
      originalCurrency: 'HKD',
      originalAmount: 40000,
      accountRef: 'acc:acc_bank1',
      accountName: 'HSBC Everyday',
      reconciled: true,
      tags: ['salary'],
      createdAt: '2026-12-20T09:00:00Z',
    },
  ];

  s.deletedTransactions = [
    {
      id: 'tx_del_1',
      date: '2026-12-10',
      type: 'expense',
      title: 'Deleted Lunch',
      category: '飲食',
      amountHKD: 65,
      accountRef: 'acc:acc_bank1',
      deletedAt: '2026-12-26T00:00:00Z',
    },
  ];

  s.quickTemplates = [
    {
      id: 'tpl_1',
      name: 'Coffee',
      title: 'Starbucks',
      flowType: 'expense',
      amountOriginal: 45,
      currency: 'HKD',
      category: '飲食',
      subcategory: '咖啡茶飲',
      accountRef: 'card:cc_1',
    },
  ];

  s.tags = ['work', 'travel'];
  s.budgets.monthlyTotal = 15000;
  s.budgets.categories = { 飲食: 4000, 交通: 1500 };
  s.budgets.rolloverCategories = { 飲食: true };
  s.budgets.sinkingFunds = [
    { id: 'sf_1', name: 'Japan Trip', targetHKD: 20000, savedHKD: 8000, targetDate: '2027-06-01', monthlyContributionHKD: 2000 },
  ];
  s.netWorthHistory = [
    { date: '2026-12-01', netWorthHKD: 300000, liquidHKD: 90000, stockHKD: 40000, debtHKD: 4000 },
    { date: '2026-12-28', netWorthHKD: 315000, liquidHKD: 95000, stockHKD: 42000, debtHKD: 4650 },
  ];

  rebuildFinanceState(s);
  return s;
}

describe('English UI Zero-Chinese-Leak Audit', () => {
  it('renders all primary views, subtabs, onboarding, notifications, forecast, and tx form options with 0 CJK characters in English mode', () => {
    const state = makeEnglishRichState();
    const health = {
      storageEngine: 'IndexedDB' as const,
      persisted: true,
      quotaMB: 512,
      usedMB: 2.1,
      bytes: 12400,
      snapshotCount: 2,
      daysSinceBackup: 9,
      backupReminderDue: true,
      lastSaveFailed: true,
      writeLocked: false,
    };

    const surfaces: Array<[string, string]> = [
      ['Onboarding', renderOnboardingView(state)],
      [
        'Dashboard (List + Filters + Batch)',
        renderDashboardView(state, {
          searchQuery: '',
          pageSize: 60,
          periodSync: true,
          health,
          txViewMode: 'list',
          smartFilter: 'all',
          showAdvFilters: true,
          showSearchBar: true,
          showTxTools: true,
          batchMode: true,
          selectedTxIds: new Set(['tx_1']),
        }),
      ],
      [
        'Dashboard (Calendar)',
        renderDashboardView(state, {
          searchQuery: '',
          pageSize: 60,
          periodSync: false,
          health,
          txViewMode: 'calendar',
          calYear: 2026,
          calMonthZero: 11,
          selectedDateISO: '2026-12-25',
        }),
      ],
      [
        'Settings',
        renderSettingsView(state, {
          health,
          snapshots: [
            {
              id: 'snap_1',
              savedAt: '2026-12-28T01:00:00Z',
              reason: 'Auto snapshot',
              txCount: 2,
              payload: state,
            },
          ],
          canInstallPwa: true,
        }),
      ],
    ];

    for (const sub of ['budget', 'breakdown', 'trend', 'tags'] as const) {
      state.analyticsSubTab = sub;
      surfaces.push([`Analytics (${sub})`, renderAnalyticsView(state, 30, 2026, 'hk_tax')]);
    }
    for (const sub of ['accounts', 'cards', 'stocks'] as const) {
      state.assetsSubTab = sub;
      surfaces.push([`Assets (${sub})`, renderAssetsView(state)]);
    }

    const opts = buildTxFormOptionGroups(state, { initCurrency: 'HKD', tagsEnabled: true });
    surfaces.push([
      'TxFormOptionGroups',
      `${opts.accOpts}${opts.cardOpts}${opts.allAccOpts}${opts.rebateOffsetOpts}${opts.curOpts}${opts.presetTagChipsHtml}`,
    ]);

    const notif = buildAppNotifications(state, health);
    surfaces.push(['Notifications', JSON.stringify(notif.items)]);

    const forecast = computeCashflowForecast(state, 90, '2026-12-28');
    surfaces.push(['CashflowForecast', JSON.stringify(forecast.events)]);

    const failures: string[] = [];
    for (const [name, html] of surfaces) {
      const leaks = findVisibleCjkLeaks(html);
      if (leaks.length > 0) {
        failures.push(`${name}:\n  - ${leaks.slice(0, 10).join('\n  - ')}`);
      }
    }
    expect(failures, failures.join('\n\n')).toEqual([]);
  });

  it('opens every modal sheet across txSheets, entitySheets, and settingsSheets with 0 CJK characters in English mode', () => {
    const state = makeEnglishRichState();
    const captured: Array<{ name: string; title: string; html: string }> = [];

    const makeCtx = (sheetLabel: string): AppContext => ({
      getState: () => state,
      setState: () => {},
      persist: async () => {},
      render: () => {},
      showToast: () => {},
      openSheet: (title, bodyHtml, _onMount, headerActionsHtml) => {
        captured.push({ name: sheetLabel, title, html: `${title}\n${headerActionsHtml || ''}\n${bodyHtml}` });
      },
      closeSheet: () => {},
      openConfirmSheet: (o) => {
        captured.push({ name: `${sheetLabel} (confirm)`, title: o.title, html: `${o.title}\n${o.message}\n${o.confirmLabel}` });
      },
      calc: {} as never,
      storage: {
        listSnapshots: async () => [],
        getAttachmentDataUrl: async () => null,
      } as never,
      applyTheme: () => {},
      downloadTextFile: () => {},
      navigateToAccountLedger: () => {},
      openQuickTx: () => {},
      triggerCardReminder: async () => {},
    });

    // Transaction sheets
    openAddTxSheet(makeCtx('openAddTxSheet'));
    openEditTxSheet(makeCtx('openEditTxSheet'), 'tx_1');

    // Entity sheets
    openAddAccountSheet(makeCtx('openAddAccountSheet'));
    openEditAccountSheet(makeCtx('openEditAccountSheet'), 'acc_bank1');
    openSettleDepositSheet(makeCtx('openSettleDepositSheet'), 'acc_dep1');
    openAddCardSheet(makeCtx('openAddCardSheet'));
    openEditCardSheet(makeCtx('openEditCardSheet'), 'cc_1');
    openCardRulesSheet(makeCtx('openCardRulesSheet'), 'cc_1');
    openRedeemRebateSheet(makeCtx('openRedeemRebateSheet'), 'cc_1');
    openSortCardsSheet(makeCtx('openSortCardsSheet'));
    openCardAdvisorSheet(makeCtx('openCardAdvisorSheet'));
    openAddInstallmentSheet(makeCtx('openAddInstallmentSheet'));
    openEarlySettleInstallmentSheet(makeCtx('openEarlySettleInstallmentSheet'), 'inst_1');
    openEditHoldingSheet(makeCtx('openEditHoldingSheet'), '0700.HK', 'acc_brk1');
    openUpdateHoldingPriceSheet(makeCtx('openUpdateHoldingPriceSheet'), '0700.HK', 'acc_brk1');
    openStockSplitSheet(makeCtx('openStockSplitSheet'), '0700.HK', 'acc_brk1');
    openBatchHoldingPricesSheet(makeCtx('openBatchHoldingPricesSheet'));
    openReconcileSheet(makeCtx('openReconcileSheet'), 'acc:acc_bank1');
    openNotificationsSheet(makeCtx('openNotificationsSheet'), null, {
      onGotoTab: () => {},
      onExportVault: () => {},
    });

    // Settings sheets
    openBudgetAndSinkingSheet(makeCtx('openBudgetAndSinkingSheet'));
    openRecurringSheet(makeCtx('openRecurringSheet'), state.recurringTransactions[0]);
    openRecurringListSheet(makeCtx('openRecurringListSheet'));
    openCategoriesManagerSheet(makeCtx('openCategoriesManagerSheet'));
    openTemplatesManagerSheet(makeCtx('openTemplatesManagerSheet'));
    openBrokersFeeSheet(makeCtx('openBrokersFeeSheet'));
    openFxSheet(makeCtx('openFxSheet'));
    openCurrenciesSheet(makeCtx('openCurrenciesSheet'));
    openTagsManagerSheet(makeCtx('openTagsManagerSheet'));
    openAccountGroupsSheet(makeCtx('openAccountGroupsSheet'));
    openDuplicateAccountsSheet(makeCtx('openDuplicateAccountsSheet'));
    openFinancePrefsSheet(makeCtx('openFinancePrefsSheet'));
    openFeatureTogglesSheet(makeCtx('openFeatureTogglesSheet'));
    openPinSetupSheet(makeCtx('openPinSetupSheet'));
    openDisablePinSheet(makeCtx('openDisablePinSheet'));
    openSecurityHubSheet(makeCtx('openSecurityHubSheet'));
    openExportEncryptedVaultSheet(makeCtx('openExportEncryptedVaultSheet'), false);
    openCloudBackupHubSheet(makeCtx('openCloudBackupHubSheet'), null);
    openCsvToolsSheet(makeCtx('openCsvToolsSheet'));
    openPrivacyAndLegalSheet(makeCtx('openPrivacyAndLegalSheet'), null);
    openRecycleBinSheet(makeCtx('openRecycleBinSheet'));
    openSnapshotsSheet(makeCtx('openSnapshotsSheet'), [
      { id: 'snap_1', savedAt: '2026-12-28T00:00:00Z', reason: '清空全部資料前自動備份', txCount: 2, payload: state },
    ]);
    openApplePayShortcutSheet(makeCtx('openApplePayShortcutSheet'));

    expect(captured.length).toBeGreaterThanOrEqual(38);

    const failures: string[] = [];
    for (const item of captured) {
      const leaks = findVisibleCjkLeaks(item.html);
      if (leaks.length > 0) {
        failures.push(`${item.name} (${item.title}):\n  - ${leaks.slice(0, 10).join('\n  - ')}`);
      }
    }
    expect(failures, failures.join('\n\n')).toEqual([]);
  });
});
