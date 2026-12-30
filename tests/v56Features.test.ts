import { describe, expect, it, vi } from 'vitest';
import { LedgerStorage } from '../src/core/storage.ts';
import {
  DEFAULT_EXPENSE_CATEGORIES,
  DEFAULT_INCOME_CATEGORIES,
  commitTransaction,
  createEmptyState,
  editTransaction,
  ensureCustomCategory,
  hydrateAndMigrateState,
  mergeDefaultCategories,
  settleInstallmentPlanEarly,
} from '../src/core/ledger.ts';
import { importStatementCsv, previewStatementCsv } from '../src/core/reconcile.ts';
import { mergeVaultStates } from '../src/core/cloudSync.ts';
import {
  batchUpdateTransactions,
  computeAnnualTaxAndClaimsSummary,
  computeMonthlyWrapUp,
  exportAnnualTaxSummaryCsv,
} from '../src/core/insights.ts';
import { displayCategory, displaySubcategory, localizeToastForEnglish } from '../src/core/i18n.ts';
import { registerCapacitorLifecycleHandlers } from '../src/platform/bridge.ts';
import { buildHongKongDemoState } from '../src/core/demo.ts';
import { filterDashboardTransactions, renderDashboardView } from '../src/ui/views/dashboardView.ts';
import { renderAnalyticsView } from '../src/ui/views/analyticsView.ts';
import { renderAssetsView } from '../src/ui/views/assetsView.ts';
import { renderSettingsView } from '../src/ui/views/settingsView.ts';
import { renderOnboardingView } from '../src/ui/onboarding.ts';
import {
  decideBottomTabAction,
  evaluateHorizontalSwipe,
  getEnabledAnalyticsSubTabs,
  getEnabledAssetsSubTabs,
  renderSubTabDotsHtml,
  resolveNextSubTab,
} from '../src/ui/tabNavHelpers.ts';

describe('v5.6 Pack G — Storage Safety, CSV Live Preview, Sync & Capacitor Lifecycle', () => {
  it('locks storage writes in Safe-Recovery Mode and prevents silent overwrites', async () => {
    const storage = new LedgerStorage();
    const state = buildHongKongDemoState();
    expect(storage.isWriteLocked()).toBe(false);

    storage.lockWrites();
    expect(storage.isWriteLocked()).toBe(true);
    const savedWhileLocked = await storage.save(state, { allowEmptyOverwrite: true });
    expect(savedWhileLocked).toBe(false);

    const healthLocked = await storage.getHealth(state);
    expect(healthLocked.writeLocked).toBe(true);

    storage.unlockWrites();
    expect(storage.isWriteLocked()).toBe(false);
  });

  it('previews and imports HK credit-card CSV statements with positive charges mapped to expenses', () => {
    const state = createEmptyState();
    state.creditCards.push({
      id: 'card_hsbc',
      name: 'HSBC Red',
      bank: 'HSBC',
      limit: 50000,
      statementDay: 15,
      dueDay: 5,
      rewardUnit: '獎賞錢',
      fxFeeRate: 0.0195,
      unbilledAmount: 0,
      billedAmount: 0,
      prepaidBalance: 0,
      rebateBalance: 0,
      rules: [],
    });

    const csv = [
      'Date,Description,Amount',
      '2026-04-02,HKTVmall Online,450.50',
      '2026-04-03,Starbucks Central,48.00',
      '2026-04-05,Autopay Payment Thank You,-1000.00',
    ].join('\n');

    const preview = previewStatementCsv(state, csv, {
      accountRef: 'card:card_hsbc',
      preset: 'hsbc',
      invertSign: false,
    });
    expect(preview.totalRows).toBe(3);
    expect(preview.validCount).toBe(3);
    expect(preview.expenseTotalHKD).toBe(498.5);
    expect(preview.incomeTotalHKD).toBe(1000);
    expect(preview.recommendedInvertSign).toBe(false);

    const invertedPreview = previewStatementCsv(state, csv, {
      accountRef: 'card:card_hsbc',
      preset: 'hsbc',
      invertSign: true,
    });
    expect(invertedPreview.expenseTotalHKD).toBe(1000);
    expect(invertedPreview.incomeTotalHKD).toBe(498.5);

    const res = importStatementCsv(state, csv, {
      accountRef: 'card:card_hsbc',
      accountName: 'HSBC Red',
      preset: 'hsbc',
      invertSign: false,
    });
    expect(res.imported).toBe(3);
    const hktv = state.transactions.find((t) => t.title.includes('HKTVmall'));
    expect(hktv?.type).toBe('expense');
    expect(hktv?.amountHKD).toBe(450.5);
    expect(hktv?.updatedAt).toBeTruthy();
  });

  it('merges budgets, recurring schedules, installments, templates and tombstones across devices', () => {
    const local = buildHongKongDemoState();
    const remote = structuredClone(local);

    // Local updates budget newer than remote
    local.budgets.monthlyTotal = 22000;
    local.budgets.updatedAt = '2026-05-10T10:00:00.000Z';
    remote.budgets.monthlyTotal = 18000;
    remote.budgets.updatedAt = '2026-05-01T10:00:00.000Z';

    // Remote pauses a recurring schedule with a newer timestamp
    const recId = remote.recurringTransactions[0]?.id || 'rec_sync_1';
    if (!local.recurringTransactions.length) {
      local.recurringTransactions.push({
        id: recId,
        title: 'Netflix',
        type: 'expense',
        category: '訂閱',
        amountOriginal: 78,
        currency: 'HKD',
        accountRef: `acc:${local.accounts[0].id}`,
        frequency: 'monthly',
        nextDate: '2026-06-01',
        anchorDay: 1,
        paused: false,
        updatedAt: '2026-05-01T00:00:00.000Z',
      });
      remote.recurringTransactions = structuredClone(local.recurringTransactions);
    } else {
      local.recurringTransactions[0].paused = false;
      local.recurringTransactions[0].updatedAt = '2026-05-01T00:00:00.000Z';
    }
    remote.recurringTransactions[0].paused = true;
    remote.recurringTransactions[0].updatedAt = '2026-05-12T08:00:00.000Z';

    // Local deletes a recurring schedule via tombstone; remote still has an older copy
    const deletedRecId = 'rec_deleted_local';
    remote.recurringTransactions.push({
      id: deletedRecId,
      title: 'Old Gym',
      type: 'expense',
      category: '健身',
      amountOriginal: 500,
      currency: 'HKD',
      accountRef: `acc:${remote.accounts[0].id}`,
      frequency: 'monthly',
      nextDate: '2026-06-01',
      anchorDay: 1,
      updatedAt: '2026-05-01T00:00:00.000Z',
    });
    local.entityTombstones = { [`rec:${deletedRecId}`]: '2026-05-11T09:00:00.000Z' };

    // Remote adds a new quick template and early-settles an installment plan
    remote.quickTemplates.push({
      id: 'tpl_remote_coffee',
      name: '早啡',
      flowType: 'expense',
      title: 'Pacific Coffee',
      category: '飲食',
      amountOriginal: 42,
      originalCurrency: 'HKD',
      updatedAt: '2026-05-12T07:00:00.000Z',
    });

    if (remote.installmentPlans[0]) {
      const settleRes = settleInstallmentPlanEarly(remote, remote.installmentPlans[0].id, false);
      expect(settleRes.ok).toBe(true);
      expect(remote.installmentPlans[0].updatedAt).toBeTruthy();
    }

    const { merged } = mergeVaultStates(local, remote);
    expect(merged.budgets.monthlyTotal).toBe(22000);
    expect(merged.recurringTransactions.find((r) => r.id === recId)?.paused).toBe(true);
    expect(merged.recurringTransactions.find((r) => r.id === deletedRecId)).toBeUndefined();
    expect(merged.quickTemplates.some((q) => q.id === 'tpl_remote_coffee')).toBe(true);
    if (remote.installmentPlans[0]) {
      const mergedPlan = merged.installmentPlans.find((p) => p.id === remote.installmentPlans[0].id);
      expect(mergedPlan?.enabled).toBe(false);
    }
  });

  it('dispatches Capacitor appUrlOpen deep links and Android backButton handlers', () => {
    let urlCb: ((ev: { url: string }) => void) | null = null;
    let backCb: ((ev: { canGoBack: boolean }) => void) | null = null;
    const exitApp = vi.fn();

    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      Capacitor: {
        isNativePlatform: () => true,
        Plugins: {
          App: {
            addListener: (event: string, cb: (ev: never) => void) => {
              if (event === 'appUrlOpen') urlCb = cb as (ev: { url: string }) => void;
              if (event === 'backButton') backCb = cb as (ev: { canGoBack: boolean }) => void;
            },
            exitApp,
          },
        },
      },
    };

    try {
      const onDeepLinkUrl = vi.fn();
      let consumed = true;
      registerCapacitorLifecycleHandlers({
        onDeepLinkUrl,
        onBackButton: () => consumed,
      });

      expect(urlCb).not.toBeNull();
      expect(backCb).not.toBeNull();

      urlCb!({ url: 'lookup://open?action=quick-add&amount=68&title=Lunch' });
      expect(onDeepLinkUrl).toHaveBeenCalledWith('lookup://open?action=quick-add&amount=68&title=Lunch');

      backCb!({ canGoBack: false });
      expect(exitApp).not.toHaveBeenCalled();

      consumed = false;
      backCb!({ canGoBack: false });
      expect(exitApp).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });
});

describe('v5.6 Pack H — Batch Actions, Advanced Search, Monthly Wrap-up, Tax Export & EN Toasts', () => {
  it('computes Monthly Wrap-up, HK Annual Tax Summary CSV, and executes Batch Updates', () => {
    const state = buildHongKongDemoState();
    const accId = state.accounts[0].id;

    // Add previous-month transactions & HK tax-deductible items
    commitTransaction(state, {
      id: 'tx_tvc_2026',
      date: '2026-03-15',
      type: 'expense',
      title: '宏利可扣稅自願性供款 TVC',
      category: '投資儲蓄',
      amountHKD: 12000,
      grossAmountHKD: 12000,
      originalCurrency: 'HKD',
      originalAmount: 12000,
      accountRef: `acc:${accId}`,
      accountName: state.accounts[0].name,
      tags: ['TVC'],
    });
    commitTransaction(state, {
      id: 'tx_vhis_2026',
      date: '2026-03-20',
      type: 'expense',
      title: '自願醫保 VHIS 保費',
      category: '醫療保險',
      amountHKD: 6800,
      grossAmountHKD: 6800,
      originalCurrency: 'HKD',
      originalAmount: 6800,
      accountRef: `acc:${accId}`,
      accountName: state.accounts[0].name,
      tags: ['VHIS'],
    });
    commitTransaction(state, {
      id: 'tx_claim_2026',
      date: '2026-03-22',
      type: 'expense',
      title: '見客的士費',
      category: '交通',
      amountHKD: 240,
      grossAmountHKD: 240,
      originalCurrency: 'HKD',
      originalAmount: 240,
      accountRef: `acc:${accId}`,
      accountName: state.accounts[0].name,
      reimbursable: true,
      reimbursed: false,
    });

    const wrap = computeMonthlyWrapUp(state, new Date('2026-04-02T10:00:00'));
    expect(wrap.isCycleStartWindow).toBe(true);
    // Reimbursable claims are excluded from personal monthly wrap-up; TVC + VHIS = 2 personal tx
    expect(wrap.txCount).toBeGreaterThanOrEqual(2);
    expect(wrap.expenseHKD).toBeGreaterThanOrEqual(18800);

    const tax = computeAnnualTaxAndClaimsSummary(state, 2026);
    expect(tax.buckets.find((b) => b.key === 'tvc')?.totalHKD).toBeGreaterThanOrEqual(12000);
    expect(tax.buckets.find((b) => b.key === 'vhis')?.totalHKD).toBeGreaterThanOrEqual(6800);
    expect(tax.buckets.find((b) => b.key === 'claims_pending')?.totalHKD).toBeGreaterThanOrEqual(240);

    const csv = exportAnnualTaxSummaryCsv(tax);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('TVC');
    expect(csv).toContain('VHIS');

    const changed = batchUpdateTransactions(state, ['tx_claim_2026'], {
      category: '公幹交通',
      addTag: '公司報銷',
      markReimbursed: true,
      markReconciled: true,
    });
    expect(changed).toBe(1);
    const updated = state.transactions.find((t) => t.id === 'tx_claim_2026');
    expect(updated?.category).toBe('公幹交通');
    expect(updated?.tags).toContain('公司報銷');
    expect(updated?.reimbursed).toBe(true);
    expect(updated?.reconciled).toBe(true);
  });

  it('filters dashboard transactions by date range and min/max HKD amounts', () => {
    const state = buildHongKongDemoState();
    const accId = state.accounts[0].id;
    commitTransaction(state, {
      id: 'tx_range_hit',
      date: '2026-01-15',
      type: 'expense',
      title: 'Range Hit Item',
      category: '飲食',
      amountHKD: 350,
      grossAmountHKD: 350,
      originalCurrency: 'HKD',
      originalAmount: 350,
      accountRef: `acc:${accId}`,
      accountName: state.accounts[0].name,
    });
    commitTransaction(state, {
      id: 'tx_range_small',
      date: '2026-01-16',
      type: 'expense',
      title: 'Too Small Item',
      category: '飲食',
      amountHKD: 40,
      grossAmountHKD: 40,
      originalCurrency: 'HKD',
      originalAmount: 40,
      accountRef: `acc:${accId}`,
      accountName: state.accounts[0].name,
    });

    const filtered = filterDashboardTransactions(state, '', false, '', 'all', {
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      minAmount: 100,
      maxAmount: 500,
    });
    expect(filtered.some((t) => t.id === 'tx_range_hit')).toBe(true);
    expect(filtered.some((t) => t.id === 'tx_range_small')).toBe(false);
  });

  it('localizes common Chinese toast feedback into English when EN mode is active', () => {
    expect(localizeToastForEnglish('已批次更新 3 筆交易')).toBe('Batch updated 3 transactions');
    expect(localizeToastForEnglish('已將 2 筆交易標記為已對帳')).toBe('Marked 2 transactions as reconciled');
    expect(localizeToastForEnglish('已撤銷刪除並還原交易')).toBe('Undo successful — transaction restored');
  });
});

describe('v5.6 Pack I — Automated UI View HTML Smoke Tests (zh-HK & en)', () => {
  it('renders all 5 primary views cleanly in both zh-HK and en without NaN or undefined', () => {
    const state = buildHongKongDemoState();
    // Flag one holding as legacyCostNeedsReview to verify warning banner renders
    if (state.holdings[0]) {
      state.holdings[0].legacyCostNeedsReview = true;
    }

    for (const lang of ['zh-HK', 'en'] as const) {
      state.generalSettings.language = lang;

      const onboardingHtml = renderOnboardingView(createEmptyState());
      expect(onboardingHtml).toContain('onboarding-form');
      expect(onboardingHtml).not.toContain('undefined');

      const dashHtml = renderDashboardView(state, {
        searchQuery: '',
        pageSize: 60,
        periodSync: false,
        health: {
          storageEngine: 'IndexedDB',
          persisted: true,
          quotaMB: 512,
          usedMB: 2.1,
          snapshotCount: 3,
          daysSinceBackup: 0,
          backupReminderDue: false,
          lastSaveFailed: true,
          writeLocked: false,
        },
        batchMode: true,
        showAdvFilters: true,
        selectedTxIds: new Set([state.transactions[0]?.id || '']),
      });
      expect(dashHtml).toContain('data-action="toggle-batch-mode"');
      expect(dashHtml).toContain('data-adv-filter="dateFrom"');
      expect(dashHtml).toContain('data-action="batch-mark-reconciled"');
      expect(dashHtml).toContain(lang === 'en' ? 'Local Storage Write Warning' : '本機儲存寫入失敗警告');
      expect(dashHtml).not.toContain('NaN');

      state.analyticsSubTab = 'tags';
      const analyticsHtml = renderAnalyticsView(state, 30, new Date().getFullYear());
      expect(analyticsHtml).toContain('data-action="export-tax-csv"');
      expect(analyticsHtml).not.toContain('NaN');

      state.assetsSubTab = 'stocks';
      const assetsHtml = renderAssetsView(state);
      expect(assetsHtml).toContain(
        lang === 'en' ? 'legacy foreign holding(s) need cost FX rate' : '由舊版遷移之外幣持倉待補填購入匯率'
      );
      expect(assetsHtml).not.toContain('NaN');

      const settingsHtml = renderSettingsView(state, {
        health: null,
        snapshots: [],
        canInstallPwa: false,
      });
      expect(settingsHtml).toContain('data-action="export-encrypted-vault"');
      expect(settingsHtml).toContain('settings-group');
      expect(settingsHtml).toContain('data-action="open-finance-prefs-sheet"');
      expect(settingsHtml).toContain('data-action="open-cloud-backup-hub"');
      expect(settingsHtml).toContain('data-action="open-security-hub"');
      expect(settingsHtml).toContain('data-action="open-recycle-bin-sheet"');
      expect(settingsHtml).toContain('data-action="open-snapshots-sheet"');
      expect(settingsHtml).not.toContain('PBKDF2');
      expect(settingsHtml).not.toContain('IndexedDB v3');
      expect(settingsHtml).not.toContain('USD 7.');
      expect(settingsHtml).not.toContain('NaN');
    }
  });

  it('persists inline-created expense and income categories/subcategories without duplicates', () => {
    const state = createEmptyState();
    const res1 = ensureCustomCategory(state, 'expense', '寵物', '貓糧');
    expect(res1).toEqual({ category: '寵物', subcategory: '貓糧', addedCategory: true, addedSubcategory: true });
    expect(state.customCategories['寵物']).toEqual(['貓糧']);

    const res2 = ensureCustomCategory(state, 'expense', '寵物', '獸醫');
    expect(res2).toEqual({ category: '寵物', subcategory: '獸醫', addedCategory: false, addedSubcategory: true });
    expect(state.customCategories['寵物']).toEqual(['貓糧', '獸醫']);

    const resDup = ensureCustomCategory(state, 'expense', ' 寵物 ', ' 貓糧 ');
    expect(resDup).toEqual({ category: '寵物', subcategory: '貓糧', addedCategory: false, addedSubcategory: false });
    expect(state.customCategories['寵物']).toEqual(['貓糧', '獸醫']);

    const resInc = ensureCustomCategory(state, 'income', '租金收入', '車位');
    expect(resInc).toEqual({ category: '租金收入', subcategory: '車位', addedCategory: true, addedSubcategory: true });
    expect(state.customIncomeCategories['租金收入']).toEqual(['車位']);
    expect(state.customCategories['租金收入']).toBeUndefined();
  });

  it('ships merged v3.0+v5.7 categories with E-Wallet Top-Up, pure English labels, and safe migration', () => {
    expect(DEFAULT_EXPENSE_CATEGORIES['訂閱']).toContain('流動數據');
    expect(DEFAULT_EXPENSE_CATEGORIES['家居']).toContain('樓宇按揭');
    expect(DEFAULT_EXPENSE_CATEGORIES['家居']).toContain('差餉及地租');
    expect(DEFAULT_EXPENSE_CATEGORIES['飲食']).toContain('下午茶');
    expect(DEFAULT_EXPENSE_CATEGORIES['飲食']).toContain('宵夜');
    expect(DEFAULT_EXPENSE_CATEGORIES['醫療']).toContain('中醫');
    expect(DEFAULT_EXPENSE_CATEGORIES['增值電子錢包']).toEqual(['八達通', 'PayMe', 'AlipayHK', 'WeChat Pay HK']);
    expect(DEFAULT_INCOME_CATEGORIES['增值電子錢包']).toEqual([]);

    // Every default category & subcategory translates cleanly to English with zero CJK
    for (const [cat, subs] of [...Object.entries(DEFAULT_EXPENSE_CATEGORIES), ...Object.entries(DEFAULT_INCOME_CATEGORIES)]) {
      expect(displayCategory(cat, 'en')).not.toMatch(/[\u4e00-\u9fff]/);
      for (const sub of subs) {
        expect(displaySubcategory(sub, 'en')).not.toMatch(/[\u4e00-\u9fff]/);
      }
    }

    // Untouched legacy v5.7 defaults auto-upgrade on hydrate
    const legacyUntouched = hydrateAndMigrateState(
      JSON.stringify({
        customCategories: {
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
        },
        customIncomeCategories: {
          薪金: ['月薪', '花紅', '雙糧', '津貼'],
          投資: ['股息', '定期利息', '賣股獲利'],
          退款: ['網購退款', '信用卡退款', '報銷收回'],
          兼職: ['自由業', '二手出售'],
          其他: ['利是', '雜項收入'],
        },
      })
    );
    expect(legacyUntouched.customCategories['增值電子錢包']).toEqual(['八達通', 'PayMe', 'AlipayHK', 'WeChat Pay HK']);
    expect(legacyUntouched.customCategories['訂閱']).toContain('流動數據');
    expect(legacyUntouched.customIncomeCategories['增值電子錢包']).toEqual([]);

    // Customized user categories are preserved and can be non-destructively merged
    const customized = hydrateAndMigrateState(
      JSON.stringify({
        customCategories: { 飲食: ['早餐'], 寵物: ['貓糧'] },
        customIncomeCategories: { 薪金: ['月薪'] },
      })
    );
    expect(customized.customCategories['增值電子錢包']).toBeUndefined();
    expect(customized.customIncomeCategories['增值電子錢包']).toBeUndefined();
    const mergedRes = mergeDefaultCategories(customized);
    expect(mergedRes.addedCategories).toBeGreaterThan(0);
    expect(customized.customCategories['寵物']).toEqual(['貓糧']);
    expect(customized.customCategories['增值電子錢包']).toContain('八達通');
    expect(customized.customIncomeCategories['增值電子錢包']).toEqual([]);
  });

  it('allows atomically editing transfer From and To accounts and reconciles all account balances', () => {
    const state = createEmptyState();
    state.accounts.push(
      { id: 'acc_a', name: 'HSBC', type: 'bank', currency: 'HKD', balance: 10000 },
      { id: 'acc_b', name: 'BOCHK', type: 'bank', currency: 'HKD', balance: 5000 },
      { id: 'acc_c', name: 'PayMe', type: 'wallet', currency: 'HKD', balance: 1000 }
    );

    const commitRes = commitTransaction(state, {
      id: 'tx_xfer_1',
      date: '2026-05-01',
      type: 'transfer',
      title: '戶口轉帳：HSBC → BOCHK',
      category: '戶口轉帳',
      amountHKD: 2000,
      accountRef: 'acc:acc_a',
      accountName: 'HSBC',
      fromAccountId: 'acc_a',
      toAccountId: 'acc_b',
      fromCurrency: 'HKD',
      toCurrency: 'HKD',
      fromAmount: 2000,
      toAmount: null,
    });
    expect(commitRes.ok).toBe(true);
    expect(state.accounts.find((a) => a.id === 'acc_a')?.balance).toBe(8000);
    expect(state.accounts.find((a) => a.id === 'acc_b')?.balance).toBe(7000);
    expect(state.accounts.find((a) => a.id === 'acc_c')?.balance).toBe(1000);

    // Reject same-account same-currency transfer edit cleanly with full rollback
    const badRes = editTransaction(state, 'tx_xfer_1', {
      fromAccountId: 'acc_b',
      toAccountId: 'acc_b',
    });
    expect(badRes.ok).toBe(false);
    expect(state.accounts.find((a) => a.id === 'acc_a')?.balance).toBe(8000);
    expect(state.accounts.find((a) => a.id === 'acc_b')?.balance).toBe(7000);

    // Change transfer from HSBC→BOCHK ($2000) to BOCHK→PayMe ($1500)
    const editRes = editTransaction(state, 'tx_xfer_1', {
      title: '戶口轉帳：BOCHK → PayMe',
      fromAccountId: 'acc_b',
      toAccountId: 'acc_c',
      amountHKD: 1500,
    });
    expect(editRes.ok).toBe(true);
    expect(state.accounts.find((a) => a.id === 'acc_a')?.balance).toBe(10000);
    expect(state.accounts.find((a) => a.id === 'acc_b')?.balance).toBe(3500);
    expect(state.accounts.find((a) => a.id === 'acc_c')?.balance).toBe(2500);
    const updatedTx = state.transactions.find((t) => t.id === 'tx_xfer_1')!;
    expect(updatedTx.fromAccountId).toBe('acc_b');
    expect(updatedTx.toAccountId).toBe('acc_c');
    expect(updatedTx.accountRef).toBe('acc:acc_b');
    expect(updatedTx.accountName).toBe('BOCHK');
  });

  it('supports smart bottom-tab re-tap (scroll-top vs cycle with cooldown), sub-tab dots, and horizontal swipe gestures', () => {
    // Primary switching vs scroll-top vs cooldown vs cycle
    expect(
      decideBottomTabAction({ currentTab: 'dashboard', targetTab: 'assets', scrollY: 400, msSinceTabSwitch: 0 })
    ).toBe('switch-primary');
    expect(
      decideBottomTabAction({ currentTab: 'assets', targetTab: 'assets', scrollY: 240, msSinceTabSwitch: 1000 })
    ).toBe('scroll-top');
    expect(
      decideBottomTabAction({ currentTab: 'assets', targetTab: 'assets', scrollY: 20, msSinceTabSwitch: 180 })
    ).toBe('noop');
    expect(
      decideBottomTabAction({ currentTab: 'assets', targetTab: 'assets', scrollY: 20, msSinceTabSwitch: 500 })
    ).toBe('cycle-subtab');
    expect(
      decideBottomTabAction({ currentTab: 'analytics', targetTab: 'analytics', scrollY: 0, msSinceTabSwitch: 500 })
    ).toBe('cycle-subtab');
    expect(
      decideBottomTabAction({ currentTab: 'dashboard', targetTab: 'dashboard', scrollY: 0, msSinceTabSwitch: 500 })
    ).toBe('noop');

    // Feature-toggle aware sub-tab cycling & non-wrapping swipe bounds
    const state = createEmptyState();
    expect(getEnabledAssetsSubTabs(state)).toEqual(['accounts', 'cards', 'stocks']);
    expect(resolveNextSubTab(getEnabledAssetsSubTabs(state), 'stocks', 1, true)).toBe('accounts');
    expect(resolveNextSubTab(getEnabledAssetsSubTabs(state), 'stocks', 1, false)).toBeNull();
    expect(resolveNextSubTab(getEnabledAssetsSubTabs(state), 'accounts', -1, false)).toBeNull();

    state.featureToggles!.stocks = false;
    expect(getEnabledAssetsSubTabs(state)).toEqual(['accounts', 'cards']);
    expect(resolveNextSubTab(getEnabledAssetsSubTabs(state), 'cards', 1, true)).toBe('accounts');

    state.featureToggles!.budget = false;
    state.featureToggles!.tags = false;
    expect(getEnabledAnalyticsSubTabs(state)).toEqual(['breakdown', 'trend']);

    // Horizontal swipe evaluation
    expect(evaluateHorizontalSwipe({ dx: -80, dy: 12, durationMs: 220 })).toBe(1);
    expect(evaluateHorizontalSwipe({ dx: 85, dy: -18, durationMs: 260 })).toBe(-1);
    expect(evaluateHorizontalSwipe({ dx: -30, dy: 5, durationMs: 180 })).toBe(0); // too short
    expect(evaluateHorizontalSwipe({ dx: -70, dy: 65, durationMs: 200 })).toBe(0); // diagonal scroll
    expect(evaluateHorizontalSwipe({ dx: -90, dy: 5, durationMs: 900 })).toBe(0); // too slow

    // Sub-tab indicator dots
    const dotsHtml = renderSubTabDotsHtml(3, 1);
    expect(dotsHtml).toContain('nav-sub-dots');
    expect(dotsHtml.match(/<i class="nav-sub-dot/g)?.length).toBe(3);
    expect(dotsHtml.match(/nav-sub-dot active/g)?.length).toBe(1);
    expect(renderSubTabDotsHtml(1, 0)).toBe('');
  });
});



