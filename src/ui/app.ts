import type {
  AnalyticsSubTab,
  AssetsSubTab,
  LedgerState,
  PrimaryTab,
  SummaryPeriod,
  ThemeMode,
} from '../types/ledger.ts';
import {
  LedgerStorage,
  collectReferencedAttachmentIds,
  type LocalSnapshotRecord,
  type StorageHealthReport,
} from '../core/storage.ts';
import {
  commitTransaction,
  createEmptyState,
  hydrateAndMigrateState,
  isFeatureEnabled,
  manualStatementRollover,
  pruneExpiredDeletedTransactions,
  rebuildFinanceState,
  recalibrateNetWorthHistory,
  restoreDeletedTransaction,
} from '../core/ledger.ts';
import { processDueCardStatements, processDueSchedules } from '../core/recurring.ts';
import { exportTransactionsCsv } from '../core/reconcile.ts';
import {
  createUniqueId,
  escapeHtml,
  financeMoney,
  getCurrencyRate,
  getLocalDateStr,
  parseFormAmount,
} from '../core/money.ts';
import { localizeElementTreeForEnglish, localizeToastForEnglish, resolveLanguage, t, tr } from '../core/i18n.ts';
import {
  exportFileCrossPlatform,
  initBoundVaultHandle,
  openVaultFromPersonalCloud,
  registerCapacitorLifecycleHandlers,
  registerWebAuthnBiometric,
  scheduleCardDueReminder,
  syncNativeStatusBar,
  syncNativeWidgetSnapshot,
  triggerHapticLight,
} from '../platform/bridge.ts';
import {
  batchUpdateTransactionsDetailed,
  computeAnnualTaxAndClaimsSummary,
  exportAnnualTaxSummaryCsv,
  type TaxYearBasis,
} from '../core/insights.ts';
import { buildAppNotifications } from '../core/notifications.ts';
import { PopupCalculator } from './calculator.ts';
import { svgIcon } from './icons.ts';
import {
  filterDashboardTransactions,
  renderDashboardTxFeed,
  renderDashboardView,
  type DashboardExtraFilters,
  type SmartTxFilter,
} from './views/dashboardView.ts';
import { computeCardRebate, computeNextDueDateISO } from '../core/cards.ts';
import { APP_SEMVER, APP_VERSION } from '../core/version.ts';
import { SheetManager, type AppContext } from './sheets/sheetManager.ts';
import {
  decideBottomTabAction,
  evaluateHorizontalSwipe,
  getEnabledAnalyticsSubTabs,
  getEnabledAssetsSubTabs,
  renderSubTabDotsHtml,
  resolveNextSubTab,
} from './tabNavHelpers.ts';

interface BeforeInstallPromptEventLike extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export class Tai2Sou3App {
  private root: HTMLElement;
  private storage = new LedgerStorage();
  private state: LedgerState = createEmptyState();
  private calc = new PopupCalculator();
  private sheets: SheetManager;
  private shellMounted = false;
  private txSheetsMod: Promise<typeof import('./sheets/txSheets.ts')> | null = null;
  private entitySheetsMod: Promise<typeof import('./sheets/entitySheets.ts')> | null = null;
  private settingsSheetsMod: Promise<typeof import('./sheets/settingsSheets.ts')> | null = null;
  private analyticsViewMod: Promise<typeof import('./views/analyticsView.ts')> | null = null;
  private analyticsViewLoaded: typeof import('./views/analyticsView.ts') | null = null;
  private assetsViewMod: Promise<typeof import('./views/assetsView.ts')> | null = null;
  private assetsViewLoaded: typeof import('./views/assetsView.ts') | null = null;
  private settingsViewMod: Promise<typeof import('./views/settingsView.ts')> | null = null;
  private settingsViewLoaded: typeof import('./views/settingsView.ts') | null = null;
  private onboardingMod: Promise<typeof import('./onboarding.ts')> | null = null;
  private onboardingLoaded: typeof import('./onboarding.ts') | null = null;
  private lockScreenMod: Promise<typeof import('./lockScreen.ts')> | null = null;
  private liveQuotesMod: Promise<typeof import('../core/liveQuotes.ts')> | null = null;
  private remoteCatalogMod: Promise<typeof import('../core/remoteCatalog.ts')> | null = null;
  private notificationParserMod: Promise<typeof import('../core/notificationParser.ts')> | null = null;
  private searchQuery = '';
  private pageSize = 60;
  private txPeriodSync = false;
  private smartFilter: SmartTxFilter = 'all';
  private extraFilters: DashboardExtraFilters = {};
  private showAdvFilters = false;
  private showSearchBar = false;
  private showTxTools = false;
  private batchMode = false;
  private selectedTxIds = new Set<string>();
  private dismissedWrapUpKey = '';
  private taxYear = new Date().getMonth() < 3 ? new Date().getFullYear() - 1 : new Date().getFullYear();
  private taxBasis: TaxYearBasis = 'hk_tax';
  private stateLoadError = false;
  private pendingExternalSync = false;
  private pendingDeepLinkParams: URLSearchParams | null = null;
  private txViewMode: 'list' | 'calendar' = 'list';
  private calYear = new Date().getFullYear();
  private calMonthZero = new Date().getMonth();
  private selectedDateISO = '';
  private isComposingSearch = false;
  private forecastDays: 30 | 90 = 30;
  private health: StorageHealthReport | null = null;
  private snapshots: LocalSnapshotRecord[] = [];
  private toastTimer: number | null = null;
  private toastHost: HTMLElement;
  private deferredInstallPrompt: BeforeInstallPromptEventLike | null = null;
  private pendingSwWorker: ServiceWorker | null = null;
  private isLocked = false;
  private lastActivityMs = Date.now();
  private hiddenSinceMs: number | null = null;
  private lastPrimaryTabSwitchMs = 0;
  private pendingSubTabAnim: 'next' | 'prev' | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.sheets = new SheetManager(() => {
      this.calc.close(false);
      if (this.pendingExternalSync && !this.isLocked) {
        this.pendingExternalSync = false;
        void this.applyExternalSyncFromStorage();
      }
    }, this.calc);
    this.toastHost = document.createElement('div');
    this.toastHost.className = 'toast-host';
    this.toastHost.setAttribute('aria-live', 'polite');
    document.body.appendChild(this.toastHost);
  }

  private async applyExternalSyncFromStorage(): Promise<void> {
    const fresh = await this.storage.loadRaw();
    if (!fresh.raw) return;
    try {
      const activeTab = this.state.activeTab;
      this.state = hydrateAndMigrateState(fresh.raw);
      this.state.appVersion = APP_VERSION;
      this.state.activeTab = activeTab;
      rebuildFinanceState(this.state);
      this.storage.unlockWrites();
      this.stateLoadError = false;
      this.applyTheme(this.state.generalSettings.theme);
      await this.refreshStorageMeta();
      this.render();
      this.showToast('已自動同步另一分頁的最新帳本變更');
    } catch {
      // Ignore malformed external update
    }
  }

  private loadTxSheets() {
    return (this.txSheetsMod ??= import('./sheets/txSheets.ts'));
  }

  private loadEntitySheets() {
    return (this.entitySheetsMod ??= import('./sheets/entitySheets.ts'));
  }

  private loadSettingsSheets() {
    return (this.settingsSheetsMod ??= import('./sheets/settingsSheets.ts'));
  }

  private loadAnalyticsView() {
    return (this.analyticsViewMod ??= import('./views/analyticsView.ts').then((m) => {
      this.analyticsViewLoaded = m;
      return m;
    }));
  }

  private loadAssetsView() {
    return (this.assetsViewMod ??= import('./views/assetsView.ts').then((m) => {
      this.assetsViewLoaded = m;
      return m;
    }));
  }

  private loadSettingsView() {
    return (this.settingsViewMod ??= import('./views/settingsView.ts').then((m) => {
      this.settingsViewLoaded = m;
      return m;
    }));
  }

  private loadOnboarding() {
    return (this.onboardingMod ??= import('./onboarding.ts').then((m) => {
      this.onboardingLoaded = m;
      return m;
    }));
  }

  private loadLockScreen() {
    return (this.lockScreenMod ??= import('./lockScreen.ts'));
  }

  private loadLiveQuotes() {
    return (this.liveQuotesMod ??= import('../core/liveQuotes.ts'));
  }

  private loadRemoteCatalog() {
    return (this.remoteCatalogMod ??= import('../core/remoteCatalog.ts'));
  }

  private loadNotificationParser() {
    return (this.notificationParserMod ??= import('../core/notificationParser.ts'));
  }

  private scheduleIdlePreload(): void {
    const run = () => {
      void this.loadAssetsView();
      void this.loadAnalyticsView();
      void this.loadSettingsView();
    };
    const w = window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => void };
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(run, { timeout: 1500 });
    } else {
      window.setTimeout(run, 800);
    }
  }

  private async triggerCardDueReminder(cardId: string): Promise<void> {
    const c = this.state.creditCards.find((x) => x.id === cardId);
    if (!c) return;
    const dueISO = computeNextDueDateISO(c, getLocalDateStr());
    const dueAmt = Math.max(0, financeMoney(c.billedAmount + c.unbilledAmount - c.prepaidBalance));
    const mode = await scheduleCardDueReminder(c.name, dueISO, dueAmt, c.dueDay);
    if (mode === 'capacitor') {
      this.showToast(`已排程原生通知：${c.name} 將於 ${dueISO} 09:00 提醒還款`);
    } else if (mode === 'ics') {
      this.showToast(`已匯出「${c.name}」每月 ${c.dueDay} 號還款日曆提醒（.ics）`);
    } else if (mode === 'web') {
      this.showToast(`已發送「${c.name}」還款提醒通知`);
    } else {
      this.showToast('目前裝置不支援通知或日曆匯出', { isError: true });
    }
  }

  private get ctx(): AppContext {
    return {
      getState: () => this.state,
      setState: (next: LedgerState) => {
        this.state = next;
      },
      persist: (reason?: string, allowEmptyOverwrite?: boolean) => this.persist(reason, allowEmptyOverwrite),
      render: () => this.render(),
      showToast: (msg, opts) => this.showToast(msg, opts),
      openSheet: (title, html, onMount, headerActionsHtml) =>
        this.sheets.open(title, html, onMount, headerActionsHtml),
      closeSheet: () => this.sheets.close(),
      openConfirmSheet: (opts) => this.sheets.openConfirm(opts),
      calc: this.calc,
      storage: this.storage,
      applyTheme: (m) => this.applyTheme(m),
      downloadTextFile: (f, c, m) => this.downloadTextFile(f, c, m),
      navigateToAccountLedger: (accountRef: string) => {
        this.sheets.close();
        this.state.txAccountFilter = accountRef;
        this.state.activeTab = 'dashboard';
        this.render(true);
      },
      openQuickTx: (preset) => {
        void this.loadTxSheets().then((m) => m.openAddTxSheet(this.ctx, undefined, preset));
      },
      triggerCardReminder: (cardId: string) => this.triggerCardDueReminder(cardId),
    };
  }

  notifyUpdateAvailable(worker: ServiceWorker): void {
    this.pendingSwWorker = worker;
    this.render();
  }

  async init(): Promise<void> {
    await initBoundVaultHandle(this.storage);
    const loaded = await this.storage.loadRaw();
    if (loaded.raw) {
      try {
        this.state = hydrateAndMigrateState(loaded.raw);
        this.state.appVersion = APP_VERSION;
        rebuildFinanceState(this.state);
        if (loaded.source === 'legacy-ls') {
          await this.storage.save(this.state, { snapshotReason: '由 v3.0 localStorage 升級遷移' });
        }
      } catch {
        // Safe-Recovery Mode: lock writes so corrupted data is NEVER overwritten silently!
        this.storage.lockWrites();
        this.stateLoadError = true;
        this.state = createEmptyState();
      }
    }

    this.applyTheme(this.state.generalSettings.theme);
    this.bindGlobalEvents();

    // Native Capacitor lifecycle: warm deep links (Apple Pay / Universal Links) & Android hardware back button
    registerCapacitorLifecycleHandlers({
      onDeepLinkUrl: (rawUrl: string) => {
        try {
          const parsed = new URL(rawUrl.replace(/^[a-zA-Z0-9+.-]+:\/\//, 'https://app.local/'));
          const urlParams = parsed.searchParams;
          if (!urlParams.get('action') && !urlParams.get('tab')) return;
          const reqTab = urlParams.get('tab');
          if (reqTab === 'analytics' || reqTab === 'assets' || reqTab === 'settings' || reqTab === 'dashboard') {
            this.state.activeTab = reqTab;
            this.render(true);
          }
          if (this.isLocked) {
            this.pendingDeepLinkParams = urlParams;
          } else {
            void this.handleDeepLink(urlParams);
          }
        } catch {
          // Ignore malformed deep link
        }
      },
      onBackButton: () => {
        if (this.calc.isOpen()) {
          this.calc.close(false);
          return true;
        }
        if (this.sheets.isOpen()) {
          this.sheets.close();
          return true;
        }
        if (this.batchMode) {
          this.batchMode = false;
          this.selectedTxIds.clear();
          this.render();
          return true;
        }
        if (this.state.activeTab !== 'dashboard') {
          this.state.activeTab = 'dashboard';
          this.render(true);
          return true;
        }
        return false;
      },
    });

    // Multi-tab live sync via BroadcastChannel (deferred safely while a form sheet is open or app is locked)
    this.storage.onExternalUpdate(() => {
      if (this.sheets.isOpen() || this.isLocked) {
        this.pendingExternalSync = true;
        if (!this.isLocked) {
          this.showToast('另一分頁已更新帳本，關閉目前視窗後將自動同步');
        }
        return;
      }
      void this.applyExternalSyncFromStorage();
    });

    let schedRes = { posted: 0 };
    if (!this.stateLoadError) {
      const prunedTrash = pruneExpiredDeletedTransactions(this.state, 30);
      if (prunedTrash > 0) {
        await this.storage.pruneOrphanAttachments(collectReferencedAttachmentIds(this.state));
      }
      schedRes = processDueSchedules(this.state);
      const stmtClosed = processDueCardStatements(this.state);
      if (schedRes.posted > 0 || stmtClosed > 0 || prunedTrash > 0) {
        await this.persist();
      }
    }

    const params = new URLSearchParams(window.location.search);
    const reqTab = params.get('tab');
    if (reqTab === 'analytics' || reqTab === 'assets' || reqTab === 'settings') {
      this.state.activeTab = reqTab;
    }

    await this.refreshStorageMeta();
    this.render();
    this.scheduleIdlePreload();

    const triggerUrlAction = () => {
      void this.handleDeepLink(params);
    };

    if (this.state.security.pinEnabled && this.state.security.pinHash) {
      this.lockApp(triggerUrlAction);
    } else {
      triggerUrlAction();
    }

    if (schedRes.posted > 0) {
      this.showToast(`已自動入帳 ${schedRes.posted} 筆到期定期／分期交易`);
    }
  }

  private async handleDeepLink(params: URLSearchParams): Promise<void> {
    const action = params.get('action');
    if (!action || !this.state.onboardingCompleted) return;

    const cleanUrl = () => {
      try {
        window.history.replaceState({}, '', window.location.pathname);
      } catch {
        // Ignore in restricted history contexts
      }
    };

    if (action === 'add') {
      cleanUrl();
      (await this.loadTxSheets()).openAddTxSheet(this.ctx);
      return;
    }

    if (action === 'test-shortcut') {
      cleanUrl();
      try {
        localStorage.setItem('lookup_shortcut_tested_at', new Date().toISOString());
      } catch {
        // Ignore storage restrictions
      }
      triggerHapticLight();
      this.showToast('捷徑連線測試成功！LookUp$ 睇數已準備好接收自動記帳。');
      (await this.loadSettingsSheets()).openApplePayShortcutSheet(this.ctx, 5);
      return;
    }

    if (action === 'parse-text') {
      cleanUrl();
      const rawText = String(params.get('text') || params.get('body') || '').trim();
      const appHint = String(params.get('app') || '').trim();
      const cardHint = String(params.get('card') || '').trim();
      const fallbackSource = String(params.get('source') || '').trim();
      const autoCommit = params.get('auto') === '1';

      const { parsePaymentNotificationText } = await this.loadNotificationParser();
      const parsed = parsePaymentNotificationText(rawText, this.state, {
        appHint,
        cardHint,
        fallbackSourceRef: fallbackSource,
      });

      const matchedCard = parsed.matchedCardId
        ? this.state.creditCards.find((c) => c.id === parsed.matchedCardId)
        : undefined;
      const matchedAcc = !matchedCard && parsed.matchedAccountId
        ? this.state.accounts.find((a) => a.id === parsed.matchedAccountId)
        : undefined;

      if (
        autoCommit &&
        parsed.amount > 0 &&
        (matchedCard || matchedAcc || this.state.creditCards[0] || this.state.accounts.find((a) => a.type !== 'loan'))
      ) {
        const card = parsed.txType === 'expense' ? matchedCard || (!matchedAcc ? this.state.creditCards[0] : undefined) : undefined;
        const acc = !card ? matchedAcc || this.state.accounts.find((a) => a.type !== 'loan') : undefined;
        if (card || acc) {
          const fx = getCurrencyRate(parsed.currency, this.state.fxRates, this.state.fxManualOverrides) || 1;
          let grossHKD = financeMoney(parsed.amount * fx);
          let fxFeeHKD = 0;
          if (card && parsed.currency !== 'HKD' && Number(card.fxFeeRate || 0) > 0) {
            fxFeeHKD = financeMoney(grossHKD * Number(card.fxFeeRate));
            grossHKD = financeMoney(grossHKD + fxFeeHKD);
          }
          const date = getLocalDateStr();
          let rebateEarned = 0;
          let rebateUnit = null;
          let rebateRuleId = null;
          let rebateRuleName = null;
          if (card) {
            const rw = computeCardRebate(
              card,
              grossHKD,
              parsed.suggestedCategory,
              parsed.merchant,
              date,
              this.state.transactions,
              undefined,
              fxFeeHKD
            );
            rebateEarned = rw.rebate;
            rebateUnit = rw.unit;
            rebateRuleId = rw.ruleId;
            rebateRuleName = rw.ruleName;
          }
          const res = commitTransaction(this.state, {
            id: createUniqueId('tx'),
            date,
            type: parsed.txType,
            title: parsed.merchant,
            merchant: parsed.merchant,
            category: parsed.suggestedCategory,
            amountHKD: grossHKD,
            grossAmountHKD: grossHKD,
            originalCurrency: parsed.currency,
            originalAmount: parsed.amount,
            txFxRate: parsed.currency === 'HKD' ? 1 : Number((grossHKD / parsed.amount).toFixed(6)),
            fxFeeHKD,
            accountRef: card ? `card:${card.id}` : `acc:${acc!.id}`,
            accountName: card ? card.name : acc!.name,
            isCard: Boolean(card),
            rebateEarned,
            rebateUnit,
            rebateRuleId,
            rebateRuleName,
            tags: [parsed.sourceApp ? parsed.sourceApp.replace(/\s+/g, '') : '通知記帳'],
            updatedAt: new Date().toISOString(),
          });
          if (res.ok) {
            triggerHapticLight();
            await this.persist();
            this.render();
            this.showToast(
              `已從通知自動記帳：${parsed.merchant} ${parsed.txType === 'income' ? '+' : '-'}$${grossHKD.toFixed(2)}（${card ? card.name : acc!.name}）`
            );
            return;
          }
        }
      }

      (await this.loadTxSheets()).openAddTxSheet(this.ctx, undefined, {
        mode: parsed.txType === 'income' ? 'income' : 'expense',
        cardId: matchedCard?.id,
        accountId: matchedAcc?.id,
        amount: parsed.amount > 0 ? parsed.amount : undefined,
        title: parsed.merchant || undefined,
        category: parsed.suggestedCategory || undefined,
        currency: parsed.currency,
      });
      if (parsed.amount > 0) {
        this.showToast(`已解析通知：${parsed.merchant} · ${parsed.currency} ${parsed.amount.toFixed(2)}`);
      }
      return;
    }

    if (action === 'quick-add') {
      cleanUrl();
      if (!isFeatureEnabled(this.state, 'applePayShortcut')) {
        (await this.loadTxSheets()).openAddTxSheet(this.ctx);
        return;
      }

      const rawAmt = Number(String(params.get('amount') || '').replace(/[^0-9.]/g, ''));
      const amount = Number.isFinite(rawAmt) && rawAmt > 0 ? financeMoney(rawAmt) : 0;
      const title = String(params.get('title') || '').trim();
      const currency = String(params.get('currency') || 'HKD').trim().toUpperCase();
      const category = String(params.get('category') || '').trim();
      const sourceQuery = String(params.get('source') || '').trim();
      const cardHint = String(params.get('card') || '').trim();
      const autoCommit = params.get('auto') === '1';

      // Resolve source against cards then accounts (cardHint -> ID -> fuzzy name)
      const lookupKey = cardHint || sourceQuery;
      let matchedCard = this.state.creditCards.find(
        (c) => c.id === sourceQuery || `card:${c.id}` === sourceQuery
      );
      if (!matchedCard && lookupKey) {
        const q = lookupKey.toLowerCase();
        matchedCard = this.state.creditCards.find(
          (c) => c.name.toLowerCase().includes(q) || c.bank.toLowerCase().includes(q) || (c.last4 && q.includes(c.last4))
        );
      }
      let matchedAcc = !matchedCard
        ? this.state.accounts.find((a) => a.id === sourceQuery || `acc:${a.id}` === sourceQuery)
        : undefined;
      if (!matchedCard && !matchedAcc && lookupKey) {
        const q = lookupKey.toLowerCase();
        matchedAcc = this.state.accounts.find((a) => a.type !== 'loan' && a.name.toLowerCase().includes(q));
      }

      const { parsePaymentNotificationText } = await this.loadNotificationParser();
      const parsedGuess = parsePaymentNotificationText(title, this.state);
      const resolvedCat =
        category && this.state.customCategories[category]
          ? category
          : parsedGuess.suggestedCategory || Object.keys(this.state.customCategories)[0] || '飲食';

      if (autoCommit && amount > 0 && (matchedCard || matchedAcc || this.state.creditCards[0] || this.state.accounts.find((a) => a.type !== 'loan'))) {
        const card = matchedCard || (!matchedAcc ? this.state.creditCards[0] : undefined);
        const acc = !card ? matchedAcc || this.state.accounts.find((a) => a.type !== 'loan') : undefined;
        const fx = getCurrencyRate(currency, this.state.fxRates, this.state.fxManualOverrides) || 1;
        let grossHKD = financeMoney(amount * fx);
        let fxFeeHKD = 0;
        if (card && currency !== 'HKD' && Number(card.fxFeeRate || 0) > 0) {
          fxFeeHKD = financeMoney(grossHKD * Number(card.fxFeeRate));
          grossHKD = financeMoney(grossHKD + fxFeeHKD);
        }
        const date = getLocalDateStr();
        const txTitle = title || 'Apple Pay 消費';
        let rebateEarned = 0;
        let rebateUnit = null;
        let rebateRuleId = null;
        let rebateRuleName = null;
        if (card) {
          const rw = computeCardRebate(card, grossHKD, resolvedCat, txTitle, date, this.state.transactions, undefined, fxFeeHKD);
          rebateEarned = rw.rebate;
          rebateUnit = rw.unit;
          rebateRuleId = rw.ruleId;
          rebateRuleName = rw.ruleName;
        }
        const res = commitTransaction(this.state, {
          id: createUniqueId('tx'),
          date,
          type: 'expense',
          title: txTitle,
          merchant: txTitle,
          category: resolvedCat,
          amountHKD: grossHKD,
          grossAmountHKD: grossHKD,
          originalCurrency: currency,
          originalAmount: amount,
          txFxRate: currency === 'HKD' ? 1 : Number((grossHKD / amount).toFixed(6)),
          fxFeeHKD,
          accountRef: card ? `card:${card.id}` : `acc:${acc!.id}`,
          accountName: card ? card.name : acc!.name,
          isCard: Boolean(card),
          rebateEarned,
          rebateUnit,
          rebateRuleId,
          rebateRuleName,
          tags: ['ApplePay'],
          updatedAt: new Date().toISOString(),
        });
        if (res.ok) {
          triggerHapticLight();
          await this.persist();
          this.render();
          this.showToast(`已自動記帳：${txTitle} $${grossHKD.toFixed(2)}（${card ? card.name : acc!.name}）`);
          return;
        }
      }

      (await this.loadTxSheets()).openAddTxSheet(this.ctx, undefined, {
        mode: 'expense',
        cardId: matchedCard?.id,
        accountId: matchedAcc?.id,
        amount: amount > 0 ? amount : undefined,
        title: title || undefined,
        category: resolvedCat || undefined,
        currency,
      });
    }
  }

  private lockApp(onUnlock?: () => void): void {
    if (this.settingsSheetsMod) {
      void this.settingsSheetsMod.then((m) => m.clearSessionVaultPassphrase());
    }
    if (this.isLocked || !this.state.security.pinEnabled || !this.state.security.pinHash) return;
    this.isLocked = true;
    this.sheets.close();
    void this.loadLockScreen().then(({ mountLockScreen }) => {
      mountLockScreen(
        this.state.security,
        () => {
          this.isLocked = false;
          this.lastActivityMs = Date.now();
          if (this.pendingExternalSync) {
            this.pendingExternalSync = false;
            void this.applyExternalSyncFromStorage();
          }
          onUnlock?.();
          if (this.pendingDeepLinkParams) {
            const pending = this.pendingDeepLinkParams;
            this.pendingDeepLinkParams = null;
            void this.handleDeepLink(pending);
          }
        },
        async () => {
          if (this.settingsSheetsMod) {
            (await this.settingsSheetsMod).clearSessionVaultPassphrase();
          }
          this.storage.unlockWrites();
          this.stateLoadError = false;
          await this.storage.clearAllLocalData();
          this.state = createEmptyState();
          this.isLocked = false;
          this.lastActivityMs = Date.now();
          await this.refreshStorageMeta();
          this.render(true);
          this.showToast('已清除本機帳本，你可重新開帳或匯入個人雲端加密 Vault');
        }
      );
    });
  }

  private async persist(snapshotReason?: string, allowEmptyOverwrite = false): Promise<void> {
    const ok = await this.storage.save(this.state, { snapshotReason, allowEmptyOverwrite });
    if (!ok && !this.storage.isWriteLocked()) {
      this.showToast('本機儲存寫入失敗（可能為私密瀏覽模式或空間不足），請立即匯出加密 Vault 備份！', {
        isError: true,
      });
    }
    void syncNativeWidgetSnapshot(this.state);
    await this.refreshStorageMeta();
  }

  private async refreshStorageMeta(): Promise<void> {
    this.health = await this.storage.getHealth(this.state);
    this.snapshots = await this.storage.listSnapshots();
  }

  private getResolvedTheme(mode: ThemeMode = this.state.generalSettings.theme): 'light' | 'dark' {
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    return mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
  }

  private applyTheme(mode: ThemeMode): void {
    const resolved = this.getResolvedTheme(mode);
    document.documentElement.setAttribute('data-theme', resolved);
    const themeColor = resolved === 'dark' ? '#0f172a' : '#f8fafc';
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
      meta.setAttribute('content', themeColor);
    });
    void syncNativeStatusBar(resolved);
  }

  private bindGlobalEvents(): void {
    window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      if (this.state.generalSettings.theme === 'system') {
        this.applyTheme('system');
        this.render();
      }
    });

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e as BeforeInstallPromptEventLike;
      this.render();
    });

    // Desktop keyboard shortcuts: N = Quick Add, / = Focus Search, 1-4 = Switch Primary Tabs
    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (this.isLocked || this.sheets.isOpen() || this.calc.isOpen() || !this.state.onboardingCompleted) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && (['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName) || active.isContentEditable)) {
        return;
      }
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        void this.loadTxSheets().then((m) => m.openAddTxSheet(this.ctx));
      } else if (e.key === '/') {
        e.preventDefault();
        const needRender = this.state.activeTab !== 'dashboard' || !this.showSearchBar;
        this.state.activeTab = 'dashboard';
        this.showSearchBar = true;
        if (needRender) this.render(true);
        const searchEl = document.getElementById('dash-search') as HTMLInputElement | null;
        searchEl?.focus();
      } else if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
        const tabs: PrimaryTab[] = ['dashboard', 'analytics', 'assets', 'settings'];
        const nextTab = tabs[Number(e.key) - 1];
        if (nextTab && this.state.activeTab !== nextTab) {
          e.preventDefault();
          this.state.activeTab = nextTab;
          this.render(true);
        }
      }
    });

    const bumpActivity = () => {
      this.lastActivityMs = Date.now();
    };
    window.addEventListener('pointerdown', bumpActivity, { passive: true });
    window.addEventListener('keydown', bumpActivity, { passive: true });

    // Background privacy blur + full-screen frosted shield + autoLockMinutes check on resume
    let shield = document.getElementById('privacy-shield');
    if (!shield) {
      shield = document.createElement('div');
      shield.id = 'privacy-shield';
      shield.className = 'privacy-shield';
      shield.setAttribute('aria-hidden', 'true');
      const initLang = resolveLanguage(this.state.generalSettings.language);
      shield.innerHTML = `
        <div style="width:52px;height:52px;border-radius:16px;background:rgba(16,185,129,0.18);color:#34d399;display:flex;align-items:center;justify-content:center">${svgIcon('lock', 'lg')}</div>
        <div data-privacy-shield-title style="font-size:17px;font-weight:800;letter-spacing:-0.01em">${escapeHtml(t(initLang, 'brandTitle'))}</div>
        <div data-privacy-shield-sub style="font-size:12.5px;opacity:0.72">${tr(initLang, '私隱保護中 · 返回畫面自動解除', 'Privacy Protected · Return to continue')}</div>
      `;
      shield.addEventListener('pointerdown', () => {
        document.body.classList.remove('privacy-blur');
      });
      document.body.appendChild(shield);
    }

    const setPrivacyBlur = (blurred: boolean) => {
      if (!this.state.security.blurOnBackground) {
        document.body.classList.remove('privacy-blur');
        return;
      }
      document.body.classList.toggle('privacy-blur', blurred);
    };

    document.addEventListener('visibilitychange', () => {
      setPrivacyBlur(document.hidden);
      if (document.hidden) {
        this.hiddenSinceMs = Date.now();
      } else {
        const mins = Number(this.state.security.autoLockMinutes || 0);
        if (mins > 0 && this.hiddenSinceMs && Date.now() - this.hiddenSinceMs >= mins * 60_000) {
          this.lockApp();
        }
        this.hiddenSinceMs = null;
      }
    });
    window.addEventListener('blur', () => {
      setPrivacyBlur(true);
    });
    window.addEventListener('pagehide', () => {
      setPrivacyBlur(true);
    });
    window.addEventListener('focus', () => {
      if (!document.hidden) setPrivacyBlur(false);
    });
    window.addEventListener('pageshow', () => {
      if (!document.hidden) setPrivacyBlur(false);
    });

    window.setInterval(() => {
      const mins = Number(this.state.security.autoLockMinutes || 0);
      if (mins > 0 && !this.isLocked && Date.now() - this.lastActivityMs >= mins * 60_000) {
        this.lockApp();
      }
    }, 30_000);

    this.root.addEventListener('click', (e) => void this.handleRootClick(e));
    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target as HTMLElement;
      if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(target.tagName)) return;
      const roleBtn = target.closest<HTMLElement>('[role="button"]');
      if (roleBtn) {
        e.preventDefault();
        roleBtn.click();
      }
    });
    this.root.addEventListener('compositionstart', (e) => {
      if ((e.target as HTMLElement)?.id === 'dash-search') this.isComposingSearch = true;
    });
    this.root.addEventListener('compositionend', (e) => {
      const target = e.target as HTMLInputElement;
      if (target?.id === 'dash-search') {
        this.isComposingSearch = false;
        this.searchQuery = target.value;
        this.updateDashboardTxFeedOnly();
      }
    });
    this.root.addEventListener('input', (e) => this.handleRootInput(e));
    this.root.addEventListener('change', (e) => void this.handleRootChange(e));
    this.root.addEventListener('submit', (e) => void this.handleRootSubmit(e));
    this.root.addEventListener('mouseover', (e) => this.handleChartHover(e));
    this.root.addEventListener('click', (e) => this.handleChartHover(e));

    // Horizontal swipe gesture on Assets & Analytics views to switch sub-tabs (safely skips scrollable tables/charts)
    let swipeStart: { x: number; y: number; t: number } | null = null;
    const isInsideHorizontalScroller = (startEl: HTMLElement | null, boundary: HTMLElement): boolean => {
      let cur: HTMLElement | null = startEl;
      while (cur && cur !== boundary) {
        if (cur.scrollWidth > cur.clientWidth + 6) {
          const ox = window.getComputedStyle(cur).overflowX;
          if (ox === 'auto' || ox === 'scroll') return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };

    this.root.addEventListener(
      'touchstart',
      (e: TouchEvent) => {
        swipeStart = null;
        if (e.touches.length !== 1) return;
        if (this.isLocked || this.sheets.isOpen() || this.calc.isOpen() || !this.state.onboardingCompleted) return;
        if (this.state.activeTab !== 'assets' && this.state.activeTab !== 'analytics') return;
        const target = e.target as HTMLElement | null;
        const mainEl = this.root.querySelector<HTMLElement>('[data-shell-main]');
        if (!target || !mainEl || !mainEl.contains(target)) return;
        if (target.closest('input, textarea, select, [contenteditable="true"], .seg-tabs')) return;
        if (isInsideHorizontalScroller(target, mainEl)) return;
        const touch = e.touches[0];
        swipeStart = { x: touch.clientX, y: touch.clientY, t: Date.now() };
      },
      { passive: true }
    );

    this.root.addEventListener(
      'touchend',
      (e: TouchEvent) => {
        if (!swipeStart || e.changedTouches.length !== 1) {
          swipeStart = null;
          return;
        }
        const start = swipeStart;
        swipeStart = null;
        if (this.isLocked || this.sheets.isOpen() || this.calc.isOpen()) return;
        const tab = this.state.activeTab;
        if (tab !== 'assets' && tab !== 'analytics') return;
        const touch = e.changedTouches[0];
        const dir = evaluateHorizontalSwipe({
          dx: touch.clientX - start.x,
          dy: touch.clientY - start.y,
          durationMs: Date.now() - start.t,
        });
        if (dir !== 0) {
          this.stepSubTab(tab, dir, false);
        }
      },
      { passive: true }
    );

    this.root.addEventListener(
      'touchcancel',
      () => {
        swipeStart = null;
      },
      { passive: true }
    );
  }

  private stepSubTab(tab: 'assets' | 'analytics', direction: 1 | -1, wrap: boolean): boolean {
    if (tab === 'assets') {
      const list = getEnabledAssetsSubTabs(this.state);
      const next = resolveNextSubTab(list, this.state.assetsSubTab, direction, wrap);
      if (!next) return false;
      this.state.assetsSubTab = next;
    } else {
      const list = getEnabledAnalyticsSubTabs(this.state);
      const next = resolveNextSubTab(list, this.state.analyticsSubTab, direction, wrap);
      if (!next) return false;
      this.state.analyticsSubTab = next;
    }
    this.pendingSubTabAnim = direction > 0 ? 'next' : 'prev';
    triggerHapticLight();
    this.render(true);
    return true;
  }

  private handleChartHover(e: Event): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tooltip]');
    if (!el) return;
    const bar = el.closest('.card')?.querySelector<HTMLElement>('[data-chart-tooltip]');
    if (bar) bar.textContent = el.dataset.tooltip || '';
  }

  private updateDashboardTxFeedOnly(): void {
    const container = this.root.querySelector<HTMLElement>('[data-tx-feed-container]');
    if (!container) {
      this.render();
      return;
    }
    const feed = renderDashboardTxFeed(this.state, {
      searchQuery: this.searchQuery,
      pageSize: this.pageSize,
      periodSync: this.txPeriodSync,
      selectedDateISO: this.txViewMode === 'calendar' ? this.selectedDateISO : '',
      smartFilter: this.smartFilter,
      extraFilters: this.extraFilters,
      batchMode: this.batchMode,
      selectedTxIds: this.selectedTxIds,
    });
    container.innerHTML = feed.html;
    if (resolveLanguage(this.state.generalSettings.language) === 'en') {
      localizeElementTreeForEnglish(container);
    }
    const countEl = this.root.querySelector<HTMLElement>('[data-tx-count]');
    if (countEl) countEl.textContent = String(feed.count);
  }

  private applyAdvFilterInput(target: HTMLInputElement): boolean {
    const advKey = target.dataset.advFilter;
    if (!advKey) return false;
    const raw = target.value.trim();
    if (advKey === 'dateFrom') {
      this.extraFilters.dateFrom = raw || undefined;
    } else if (advKey === 'dateTo') {
      this.extraFilters.dateTo = raw || undefined;
    } else if (advKey === 'minAmount') {
      this.extraFilters.minAmount = raw ? parseFormAmount(raw) : undefined;
    } else if (advKey === 'maxAmount') {
      this.extraFilters.maxAmount = raw ? parseFormAmount(raw) : undefined;
    }
    this.pageSize = 60;
    this.updateDashboardTxFeedOnly();
    return true;
  }

  private handleRootInput(e: Event): void {
    const target = e.target as HTMLInputElement;
    if (target.id === 'dash-search') {
      if (this.isComposingSearch || (e as InputEvent).isComposing) return;
      this.searchQuery = target.value;
      this.updateDashboardTxFeedOnly();
      return;
    }
    if (target.dataset.advFilter) {
      this.applyAdvFilterInput(target);
    }
  }

  private async handleRootChange(e: Event): Promise<void> {
    const target = e.target as HTMLInputElement | HTMLSelectElement;
    if (target instanceof HTMLInputElement && target.dataset.advFilter) {
      this.applyAdvFilterInput(target);
      return;
    }
    const toggleKey = target.dataset.toggleSetting;
    const selectKey = target.dataset.settingSelect;

    if (toggleKey === 'hideReimbursableFromBudget' && target instanceof HTMLInputElement) {
      this.state.generalSettings.hideReimbursableFromBudget = target.checked;
      await this.persist();
      this.showToast('已更新代墊報銷預算設定');
      this.render();
    } else if (toggleKey === 'includeCsvInSummary' && target instanceof HTMLInputElement) {
      this.state.generalSettings.includeCsvInSummary = target.checked;
      await this.persist();
      this.showToast('已更新 CSV 紀錄納入收支摘要設定');
      this.render();
    } else if (toggleKey === 'showTxTime' && target instanceof HTMLInputElement) {
      this.state.generalSettings.showTxTime = target.checked;
      await this.persist();
      this.showToast(target.checked ? '已開啟流水帳交易時間顯示' : '已關閉流水帳交易時間顯示');
      this.render();
    } else if (toggleKey === 'includeInvestInExpense' && target instanceof HTMLInputElement) {
      this.state.generalSettings.includeInvestInExpense = target.checked;
      await this.persist();
      this.showToast(target.checked ? '已將股票買入計入現金流支出' : '已將股票買入從現金流支出排除');
      this.render();
    } else if (toggleKey === 'showHkHolidays' && target instanceof HTMLInputElement) {
      this.state.generalSettings.showHkHolidays = target.checked;
      await this.persist();
      this.showToast(target.checked ? '已開啟香港公眾假期標註' : '已隱藏香港公眾假期標註');
      this.render();
    } else if (selectKey === 'monthStartDay') {
      const day = Math.max(1, Math.min(31, Math.round(Number(target.value) || 1)));
      this.state.generalSettings.monthStartDay = day;
      await this.persist();
      this.showToast(`已將每月糧期起始日設為每月 ${day} 號`);
      this.render();
    } else if (selectKey === 'dateFormat') {
      this.state.generalSettings.dateFormat = target.value === 'DD/MM/YYYY' ? 'DD/MM/YYYY' : 'YYYY-MM-DD';
      await this.persist();
      this.showToast(`日期格式已切換為 ${this.state.generalSettings.dateFormat}`);
      this.render();
    } else if (selectKey === 'stockCostMethod') {
      this.state.generalSettings.stockCostMethod = target.value === 'average' ? 'average' : 'diluted';
      await this.persist();
      this.showToast(`股票成本計法已更新為${this.state.generalSettings.stockCostMethod === 'average' ? '移動加權平均' : '攤薄成本'}`);
      this.render();
    } else if (target.dataset.toggleSecurity === 'blurOnBackground' && target instanceof HTMLInputElement) {
      this.state.security.blurOnBackground = target.checked;
      await this.persist();
      this.showToast('已更新背景私隱模糊設定');
    } else if (target.id === 'vault-file-input' && target instanceof HTMLInputElement && target.files?.[0]) {
      const text = await target.files[0].text();
      target.value = '';
      await (await this.loadSettingsSheets()).handleVaultFileImport(this.ctx, text);
    } else if (target.id === 'csv-file-input' && target instanceof HTMLInputElement && target.files?.[0]) {
      const text = await target.files[0].text();
      target.value = '';
      (await this.loadSettingsSheets()).openCsvImportOptionsSheet(this.ctx, text);
    } else if (target.closest('#onboarding-form')) {
      const form = target.closest<HTMLFormElement>('#onboarding-form');
      if (form) {
        (await this.loadOnboarding()).syncOnboardingFormUI(form, this.state, target);
      }
    }
  }

  private async handleRootSubmit(e: Event): Promise<void> {
    const form = e.target as HTMLFormElement;
    if (form.id === 'onboarding-form') {
      e.preventDefault();
      (await this.loadOnboarding()).applyOnboardingForm(this.state, form);
      await this.persist('完成初次開帳設定');
      this.render();
      this.showToast(
        this.state.accounts.length === 0 && this.state.creditCards.length === 0
          ? '已進入純記帳模式，隨時點「+」即可記帳！'
          : '帳本已準備就緒，歡迎使用 LookUp$ 睇數 v5.7！'
      );
    }
  }

  private async handleRootClick(e: Event): Promise<void> {
    const target = e.target as HTMLElement;

    const calcInput = target.closest<HTMLInputElement>('input[data-open-calc]');
    if (calcInput && !calcInput.readOnly && !calcInput.disabled) {
      this.calc.open(calcInput);
      return;
    }

    const svgEl = target.closest<HTMLElement>('[data-tooltip]');
    if (svgEl) {
      const bar = svgEl.closest('.card')?.querySelector<HTMLElement>('[data-chart-tooltip]');
      if (bar) bar.textContent = svgEl.dataset.tooltip || '';
    }

    // Reconcile toggle: update DOM button IN PLACE (zero scroll jump, zero DOM wipe!)
    const recBtn = target.closest<HTMLElement>('[data-toggle-reconcile]');
    if (recBtn) {
      e.stopPropagation();
      const txId = recBtn.dataset.toggleReconcile || '';
      const tx = this.state.transactions.find((x) => x.id === txId);
      if (tx) {
        tx.reconciled = !tx.reconciled;
        tx.updatedAt = new Date().toISOString();
        triggerHapticLight();
        if (this.state.txReconcileFilter === 'all') {
          recBtn.classList.toggle('checked', tx.reconciled);
          const recLang = resolveLanguage(this.state.generalSettings.language);
        recBtn.title = tx.reconciled
          ? tr(recLang, '已對帳核對', 'Reconciled')
          : tr(recLang, '點擊標記為已核對', 'Tap to mark reconciled');
          await this.persist();
        } else {
          await this.persist();
          this.render();
        }
      }
      return;
    }

    const editTxEl = target.closest<HTMLElement>('[data-edit-tx]');
    if (editTxEl) {
      (await this.loadTxSheets()).openEditTxSheet(this.ctx, editTxEl.dataset.editTx || '');
      return;
    }

    const gotoTab = target.closest<HTMLElement>('[data-goto-tab]')?.dataset.gotoTab as PrimaryTab | undefined;
    if (gotoTab) {
      const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
      const action = decideBottomTabAction({
        currentTab: this.state.activeTab,
        targetTab: gotoTab,
        scrollY,
        msSinceTabSwitch: Date.now() - this.lastPrimaryTabSwitchMs,
      });
      if (action === 'switch-primary') {
        this.state.activeTab = gotoTab;
        this.lastPrimaryTabSwitchMs = Date.now();
        this.render(true);
      } else if (action === 'scroll-top') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (action === 'cycle-subtab' && (gotoTab === 'assets' || gotoTab === 'analytics')) {
        this.stepSubTab(gotoTab, 1, true);
      }
      return;
    }

    const analyticsTab = target.closest<HTMLElement>('[data-analytics-tab]')?.dataset.analyticsTab as AnalyticsSubTab | undefined;
    if (analyticsTab) {
      this.state.analyticsSubTab = analyticsTab;
      this.render();
      return;
    }

    const assetsTab = target.closest<HTMLElement>('[data-assets-tab]')?.dataset.assetsTab as AssetsSubTab | undefined;
    if (assetsTab) {
      this.state.assetsSubTab = assetsTab;
      this.render();
      return;
    }

    const period = target.closest<HTMLElement>('[data-summary-period]')?.dataset.summaryPeriod as SummaryPeriod | undefined;
    if (period) {
      this.state.summaryPeriod = period;
      this.render();
      return;
    }

    const txViewMode = target.closest<HTMLElement>('[data-tx-view-mode]')?.dataset.txViewMode as 'list' | 'calendar' | undefined;
    if (txViewMode) {
      this.txViewMode = txViewMode;
      if (txViewMode === 'list') this.selectedDateISO = '';
      this.render();
      return;
    }

    const calNav = target.closest<HTMLElement>('[data-cal-nav]')?.dataset.calNav;
    if (calNav === '-1' || calNav === '1') {
      const next = new Date(this.calYear, this.calMonthZero + Number(calNav), 1);
      this.calYear = next.getFullYear();
      this.calMonthZero = next.getMonth();
      this.selectedDateISO = '';
      this.render();
      return;
    }

    const calDateEl = target.closest<HTMLElement>('[data-cal-select-date]');
    if (calDateEl) {
      const picked = calDateEl.dataset.calSelectDate || '';
      this.selectedDateISO = this.selectedDateISO === picked ? '' : picked;
      this.render();
      return;
    }

    const smartFilterAttr = target.closest<HTMLElement>('[data-smart-filter]')?.dataset.smartFilter as SmartTxFilter | undefined;
    if (smartFilterAttr) {
      this.smartFilter = this.smartFilter === smartFilterAttr ? 'all' : smartFilterAttr;
      this.pageSize = 60;
      if (this.txViewMode === 'list' && this.root.querySelector('[data-tx-feed-container]')) {
        this.root.querySelectorAll<HTMLElement>('[data-smart-filter]').forEach((el) => {
          el.classList.toggle('active', el.dataset.smartFilter === this.smartFilter);
        });
        this.updateDashboardTxFeedOnly();
      } else {
        this.render();
      }
      return;
    }

    const typeFilter = target.closest<HTMLElement>('[data-type-filter]')?.dataset.typeFilter as LedgerState['txTypeFilter'] | undefined;
    if (typeFilter) {
      this.state.txTypeFilter = typeFilter;
      this.pageSize = 60;
      if (this.txViewMode === 'list' && this.root.querySelector('[data-tx-feed-container]')) {
        this.root.querySelectorAll<HTMLElement>('[data-type-filter]').forEach((el) => {
          el.classList.toggle('active', el.dataset.typeFilter === this.state.txTypeFilter);
        });
        this.updateDashboardTxFeedOnly();
      } else {
        this.render();
      }
      return;
    }

    const recFilter = target.closest<HTMLElement>('[data-reconcile-filter]')?.dataset.reconcileFilter as LedgerState['txReconcileFilter'] | undefined;
    if (recFilter) {
      this.state.txReconcileFilter = recFilter;
      if (this.txViewMode === 'list' && this.root.querySelector('[data-tx-feed-container]')) {
        this.root.querySelectorAll<HTMLElement>('[data-reconcile-filter]').forEach((el) => {
          el.classList.toggle('active', el.dataset.reconcileFilter === this.state.txReconcileFilter);
        });
        this.updateDashboardTxFeedOnly();
      } else {
        this.render();
      }
      return;
    }

    const stockView = target.closest<HTMLElement>('[data-stock-view]')?.dataset.stockView as 'merged' | 'byAccount' | undefined;
    if (stockView) {
      this.state.stockViewMode = stockView;
      this.render();
      return;
    }

    const switchByAcc = target.closest<HTMLElement>('[data-switch-by-account]')?.dataset.switchByAccount;
    if (switchByAcc) {
      this.state.stockViewMode = 'byAccount';
      this.render();
      this.showToast(`「${switchByAcc}」分佈於多個證券倉，已切換至「按券商分倉」編輯`);
      return;
    }

    const themeBtn = target.closest<HTMLElement>('[data-set-theme]')?.dataset.setTheme as ThemeMode | undefined;
    if (themeBtn) {
      this.state.generalSettings.theme = themeBtn;
      this.applyTheme(themeBtn);
      await this.persist();
      this.render();
      return;
    }

    const langBtn = target.closest<HTMLElement>('[data-set-lang]')?.dataset.setLang as 'zh-HK' | 'en' | undefined;
    if (langBtn) {
      this.state.generalSettings.language = langBtn;
      document.documentElement.lang = langBtn;
      await this.persist();
      this.render();
      this.showToast(langBtn === 'en' ? 'Language switched to English' : '已切換為繁體中文（香港）');
      return;
    }

    const filterTag = target.closest<HTMLElement>('[data-filter-tag]')?.dataset.filterTag;
    if (filterTag) {
      this.state.txTagFilter = filterTag;
      this.state.activeTab = 'dashboard';
      this.render(true);
      return;
    }
    if (target.closest('[data-clear-tag]')) {
      this.state.txTagFilter = '';
      this.render();
      return;
    }

    const filterAcc = target.closest<HTMLElement>('[data-filter-account]')?.dataset.filterAccount;
    if (filterAcc) {
      this.state.txAccountFilter = filterAcc;
      this.state.activeTab = 'dashboard';
      this.render(true);
      return;
    }
    if (target.closest('[data-clear-account-filter]')) {
      this.state.txAccountFilter = '';
      this.render();
      return;
    }

    const tplId = target.closest<HTMLElement>('[data-use-template]')?.dataset.useTemplate;
    if (tplId) {
      const tpl = this.state.quickTemplates.find((t) => t.id === tplId);
      if (tpl) (await this.loadTxSheets()).openAddTxSheet(this.ctx, tpl);
      return;
    }

    const settleDepositId = target.closest<HTMLElement>('[data-settle-deposit]')?.dataset.settleDeposit;
    if (settleDepositId) {
      (await this.loadEntitySheets()).openSettleDepositSheet(this.ctx, settleDepositId);
      return;
    }

    const editAccId = target.closest<HTMLElement>('[data-edit-account]')?.dataset.editAccount;
    if (editAccId) {
      (await this.loadEntitySheets()).openEditAccountSheet(this.ctx, editAccId);
      return;
    }

    const editCardId = target.closest<HTMLElement>('[data-edit-card]')?.dataset.editCard;
    if (editCardId) {
      (await this.loadEntitySheets()).openEditCardSheet(this.ctx, editCardId);
      return;
    }

    const quickCardTx = target.closest<HTMLElement>('[data-quick-card-tx]')?.dataset.quickCardTx;
    if (quickCardTx) {
      const [mode, cardId] = quickCardTx.split('|');
      if ((mode === 'repay' || mode === 'cashout') && cardId) {
        (await this.loadTxSheets()).openAddTxSheet(this.ctx, undefined, { mode, cardId });
      }
      return;
    }

    const rulesCardId = target.closest<HTMLElement>('[data-open-card-rules]')?.dataset.openCardRules;
    if (rulesCardId) {
      (await this.loadEntitySheets()).openCardRulesSheet(this.ctx, rulesCardId);
      return;
    }

    const redeemCardId = target.closest<HTMLElement>('[data-open-card-redeem]')?.dataset.openCardRedeem;
    if (redeemCardId) {
      (await this.loadEntitySheets()).openRedeemRebateSheet(this.ctx, redeemCardId);
      return;
    }

    const rolloverCardId = target.closest<HTMLElement>('[data-card-rollover]')?.dataset.cardRollover;
    if (rolloverCardId) {
      const card = this.state.creditCards.find((x) => x.id === rolloverCardId);
      const lang = resolveLanguage(this.state.generalSettings.language);
      if (card) {
        this.sheets.openConfirm({
          title: tr(lang, `結轉「${card.name}」未出帳單？`, `Roll Over "${card.name}" Unbilled Balance?`),
          message: tr(
            lang,
            `將把 $${card.unbilledAmount.toFixed(2)} 未出帳單結轉為已出月結單，並建立可追溯的月結單結轉紀錄。`,
            `Moves $${card.unbilledAmount.toFixed(2)} from unbilled to statement due and records a traceable statement-close entry.`
          ),
          confirmLabel: tr(lang, '確認結轉', 'Confirm Rollover'),
          onConfirm: async () => {
            const res = manualStatementRollover(this.state, card.id);
            if (!res.ok) {
              this.showToast(res.error || tr(lang, '結轉失敗', 'Rollover failed'), { isError: true });
              return;
            }
            await this.persist();
            this.render();
            this.showToast(
              tr(
                lang,
                `已結轉 $${Number(res.rolledHKD || 0).toFixed(2)} 至已出月結單`,
                `Rolled over $${Number(res.rolledHKD || 0).toFixed(2)} to statement due`
              )
            );
          },
        });
      }
      return;
    }

    const settleId = target.closest<HTMLElement>('[data-settle-installment]')?.dataset.settleInstallment;
    if (settleId) {
      (await this.loadEntitySheets()).openEarlySettleInstallmentSheet(this.ctx, settleId);
      return;
    }

    const fxAccId = target.closest<HTMLElement>('[data-open-account-fx]')?.dataset.openAccountFx;
    if (fxAccId) {
      (await this.loadTxSheets()).openAddTxSheet(this.ctx, undefined, {
        mode: 'transfer',
        accountId: fxAccId,
        inAccountFx: true,
      });
      return;
    }

    const reconcileRef = target.closest<HTMLElement>('[data-open-reconcile]')?.dataset.openReconcile;
    if (reconcileRef) {
      (await this.loadEntitySheets()).openReconcileSheet(this.ctx, reconcileRef);
      return;
    }

    const reminderCardId = target.closest<HTMLElement>('[data-card-due-reminder]')?.dataset.cardDueReminder;
    if (reminderCardId) {
      await this.triggerCardDueReminder(reminderCardId);
      return;
    }

    const lockCardId = target.closest<HTMLElement>('[data-lock-statement]')?.dataset.lockStatement;
    if (lockCardId) {
      const c = this.state.creditCards.find((x) => x.id === lockCardId);
      const lang = resolveLanguage(this.state.generalSettings.language);
      if (c) {
        c.lockedStatementDate = c.lockedStatementDate ? undefined : getLocalDateStr();
        await this.persist();
        this.render();
        this.showToast(
          c.lockedStatementDate
            ? tr(lang, `已鎖定「${c.name}」至 ${c.lockedStatementDate} 的對帳期`, `Locked "${c.name}" statement through ${c.lockedStatementDate}`)
            : tr(lang, `已解鎖「${c.name}」結單鎖定`, `Unlocked "${c.name}" statement lock`)
        );
      }
      return;
    }

    const editHoldKey = target.closest<HTMLElement>('[data-edit-holding]')?.dataset.editHolding;
    if (editHoldKey) {
      const [ticker, accId] = editHoldKey.split('|');
      (await this.loadEntitySheets()).openEditHoldingSheet(this.ctx, ticker, accId);
      return;
    }

    const priceKey = target.closest<HTMLElement>('[data-update-price]')?.dataset.updatePrice;
    if (priceKey) {
      const [ticker, accId] = priceKey.split('|');
      (await this.loadEntitySheets()).openUpdateHoldingPriceSheet(this.ctx, ticker, accId);
      return;
    }

    const splitKey = target.closest<HTMLElement>('[data-open-split]')?.dataset.openSplit;
    if (splitKey) {
      const [ticker, accId] = splitKey.split('|');
      (await this.loadEntitySheets()).openStockSplitSheet(this.ctx, ticker, accId);
      return;
    }

    const zeroKey = target.closest<HTMLElement>('[data-zero-holding]')?.dataset.zeroHolding;
    if (zeroKey) {
      const [ticker, accId] = zeroKey.split('|');
      const lang = resolveLanguage(this.state.generalSettings.language);
      this.sheets.openConfirm({
        title: tr(lang, `確認將「${ticker}」持倉歸零？`, `Zero Out "${ticker}" Holding?`),
        message: tr(
          lang,
          '此操作屬於帳面持倉調整，不會把任何金額加回銀行或證券戶口；原交易歷史會完整保留。',
          'This is a book holding adjustment. No cash will be credited back to any bank or broker account, and past trade history remains intact.'
        ),
        confirmLabel: tr(lang, '確認歸零', 'Confirm Zero Out'),
        danger: true,
        onConfirm: async () => {
          const h = this.state.holdings.find((x) => x.ticker === ticker && x.accountId === accId);
          if (!h) return;
          const res = commitTransaction(this.state, {
            id: createUniqueId('txadj'),
            date: getLocalDateStr(),
            type: 'holding_adjustment',
            stockAction: 'adjust',
            ticker,
            accountId: accId,
            stockName: h.name,
            targetShares: 0,
            targetAvgCost: 0,
            targetCurrentPrice: h.currentPrice,
            targetCostBasisHKD: 0,
            targetFxRate: h.costBasisFxRate,
            currency: h.currency,
            amountHKD: 0,
            title: tr(lang, `持倉歸零：${ticker}`, `Zero Holding: ${ticker}`),
            category: '持倉調整',
          });
          if (res.ok) {
            await this.persist();
            this.render();
            this.showToast(tr(lang, `已將 ${ticker} 調整為零股數`, `Adjusted ${ticker} to 0 shares`));
          } else {
            this.showToast(res.error || tr(lang, '歸零失敗', 'Adjustment failed'), { isError: true });
          }
        },
      });
      return;
    }

    const editRecId = target.closest<HTMLElement>('[data-edit-recurring]')?.dataset.editRecurring;
    if (editRecId) {
      const item = this.state.recurringTransactions.find((r) => r.id === editRecId);
      if (item) (await this.loadSettingsSheets()).openRecurringSheet(this.ctx, item);
      return;
    }

    const toggleRecId = target.closest<HTMLElement>('[data-toggle-recurring]')?.dataset.toggleRecurring;
    if (toggleRecId) {
      const item = this.state.recurringTransactions.find((r) => r.id === toggleRecId);
      if (item) {
        item.paused = !item.paused;
        item.updatedAt = new Date().toISOString();
        await this.persist();
        this.render();
        this.showToast(item.paused ? `已暫停「${item.title}」` : `已恢復「${item.title}」`);
      }
      return;
    }

    const delRecId = target.closest<HTMLElement>('[data-delete-recurring]')?.dataset.deleteRecurring;
    if (delRecId) {
      this.state.recurringTransactions = this.state.recurringTransactions.filter((r) => r.id !== delRecId);
      if (!this.state.entityTombstones) this.state.entityTombstones = {};
      this.state.entityTombstones[`rec:${delRecId}`] = new Date().toISOString();
      await this.persist();
      this.render();
      this.showToast('已刪除定期交易排程');
      return;
    }

    const restoreTxId = target.closest<HTMLElement>('[data-restore-tx]')?.dataset.restoreTx;
    if (restoreTxId) {
      const res = restoreDeletedTransaction(this.state, restoreTxId);
      if (res.ok) {
        await this.persist();
        this.render();
        this.showToast('已從回收筒還原交易並重算結餘');
      } else {
        this.showToast(res.error || '還原失敗', { isError: true });
      }
      return;
    }

    const snapId = target.closest<HTMLElement>('[data-restore-snapshot]')?.dataset.restoreSnapshot;
    if (snapId) {
      this.confirmRestoreSnapshot(snapId);
      return;
    }

    const forecastDaysAttr = target.closest<HTMLElement>('[data-forecast-days]')?.dataset.forecastDays;
    if (forecastDaysAttr === '30' || forecastDaysAttr === '90') {
      this.forecastDays = forecastDaysAttr === '90' ? 90 : 30;
      this.render();
      return;
    }

    const dismissWrapKey = target.closest<HTMLElement>('[data-dismiss-wrapup]')?.dataset.dismissWrapup;
    if (dismissWrapKey) {
      this.dismissedWrapUpKey = dismissWrapKey;
      this.render();
      return;
    }

    const taxYearAttr = target.closest<HTMLElement>('[data-tax-year]')?.dataset.taxYear;
    if (taxYearAttr) {
      const yr = Number(taxYearAttr);
      if (Number.isInteger(yr) && yr >= 2000 && yr <= 2100) {
        this.taxYear = yr;
        this.render();
      }
      return;
    }

    const taxBasisAttr = target.closest<HTMLElement>('[data-tax-basis]')?.dataset.taxBasis;
    if (taxBasisAttr === 'hk_tax' || taxBasisAttr === 'calendar') {
      this.taxBasis = taxBasisAttr;
      this.render();
      return;
    }

    const batchToggleTxId = target.closest<HTMLElement>('[data-batch-toggle-tx]')?.dataset.batchToggleTx;
    if (batchToggleTxId && this.batchMode) {
      if (this.selectedTxIds.has(batchToggleTxId)) {
        this.selectedTxIds.delete(batchToggleTxId);
      } else {
        this.selectedTxIds.add(batchToggleTxId);
      }
      this.updateDashboardTxFeedOnly();
      return;
    }

    const topupSfId = target.closest<HTMLElement>('[data-topup-sf]')?.dataset.topupSf;
    if (topupSfId) {
      const sf = this.state.budgets.sinkingFunds.find((x) => x.id === topupSfId);
      if (sf) {
        const remaining = Math.max(0, financeMoney(sf.targetHKD - sf.savedHKD));
        const delta = Math.min(remaining, Math.max(100, financeMoney(sf.monthlyContributionHKD || Math.round(sf.targetHKD / 12))));
        if (delta > 0) {
          sf.savedHKD = financeMoney(sf.savedHKD + delta);
          sf.updatedAt = new Date().toISOString();
          triggerHapticLight();
          await this.persist();
          this.render();
          this.showToast(`已為「${sf.name}」存入本月儲備 $${delta.toFixed(2)}`);
        }
      }
      return;
    }

    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    if (!action) return;
    await this.handleAction(action, target);
  }

  private async handleAction(action: string, target: HTMLElement): Promise<void> {
    switch (action) {
      case 'apply-sw-update': {
        let reloaded = false;
        const doReload = () => {
          if (reloaded) return;
          reloaded = true;
          window.location.reload();
        };
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          navigator.serviceWorker.addEventListener('controllerchange', doReload, { once: true });
        }
        this.pendingSwWorker?.postMessage({ type: 'SKIP_WAITING' });
        window.setTimeout(doReload, 1500);
        break;
      }
      case 'toggle-tx-period-sync':
        this.txPeriodSync = !this.txPeriodSync;
        this.render();
        break;
      case 'toggle-batch-mode':
        this.batchMode = !this.batchMode;
        if (this.batchMode) this.showTxTools = false;
        if (!this.batchMode) this.selectedTxIds.clear();
        this.render();
        break;
      case 'batch-select-visible': {
        const visible = filterDashboardTransactions(
          this.state,
          this.searchQuery,
          this.txPeriodSync,
          this.txViewMode === 'calendar' ? this.selectedDateISO : '',
          this.smartFilter,
          this.extraFilters
        ).slice(0, this.pageSize);
        const allPicked = visible.length > 0 && visible.every((tx) => this.selectedTxIds.has(tx.id));
        if (allPicked) {
          visible.forEach((tx) => this.selectedTxIds.delete(tx.id));
        } else {
          visible.forEach((tx) => this.selectedTxIds.add(tx.id));
        }
        this.updateDashboardTxFeedOnly();
        break;
      }
      case 'batch-apply-meta': {
        if (this.selectedTxIds.size === 0) {
          this.showToast('請先點選至少 1 筆交易', { isError: true });
          break;
        }
        const catEl = this.root.querySelector<HTMLSelectElement>('[data-batch-cat-select]');
        const tagEl = this.root.querySelector<HTMLInputElement>('[data-batch-tag-input]');
        const cat = catEl?.value.trim() || '';
        const tag = tagEl?.value.trim() || '';
        if (!cat && !tag) {
          this.showToast('請先選擇新分類或輸入要加上的 #標籤', { isError: true });
          break;
        }
        const res = batchUpdateTransactionsDetailed(this.state, Array.from(this.selectedTxIds), {
          category: cat || undefined,
          addTag: tag || undefined,
        });
        if (res.updated > 0) {
          await this.persist();
          this.selectedTxIds.clear();
          this.render();
          if (res.skippedLocked > 0) {
            this.showToast(`已批次更新 ${res.updated} 筆交易（略過 ${res.skippedLocked} 筆已鎖定月結單交易）`);
          } else {
            this.showToast(`已批次更新 ${res.updated} 筆交易`);
          }
        } else if (res.skippedLocked > 0) {
          this.showToast('所選交易均位於已鎖定月結單內，未能批次更改分類', { isError: true });
        }
        break;
      }
      case 'batch-mark-reimbursed': {
        if (this.selectedTxIds.size === 0) {
          this.showToast('請先點選至少 1 筆交易', { isError: true });
          break;
        }
        const res = batchUpdateTransactionsDetailed(this.state, Array.from(this.selectedTxIds), {
          markReimbursed: true,
        });
        if (res.updated > 0) {
          await this.persist();
          this.selectedTxIds.clear();
          this.render();
          if (res.skippedAaSplits > 0) {
            this.showToast(`已將 ${res.updated} 筆交易標記為已報銷（另有 ${res.skippedAaSplits} 筆 AA 夾錢請點「收齊夾錢」以入帳收款戶口）`);
          } else {
            this.showToast(`已將 ${res.updated} 筆交易標記為已報銷`);
          }
        } else if (res.skippedAaSplits > 0) {
          this.showToast('AA 夾錢分帳請於單筆交易按「收齊夾錢」，以選擇收款銀行或電子錢包入帳', { isError: true });
        } else {
          this.showToast('所選交易皆已標記報銷');
        }
        break;
      }
      case 'batch-mark-reconciled': {
        if (this.selectedTxIds.size === 0) {
          this.showToast('請先點選至少 1 筆交易', { isError: true });
          break;
        }
        const res = batchUpdateTransactionsDetailed(this.state, Array.from(this.selectedTxIds), {
          markReconciled: true,
        });
        if (res.updated > 0) {
          await this.persist();
          this.selectedTxIds.clear();
          this.render();
        }
        this.showToast(res.updated > 0 ? `已將 ${res.updated} 筆交易標記為已對帳` : '所選交易皆已對帳');
        break;
      }
      case 'toggle-tx-search': {
        const opening = !(this.showSearchBar || Boolean(this.searchQuery.trim()));
        this.showSearchBar = opening;
        if (!opening) this.searchQuery = '';
        this.render();
        if (opening) {
          requestAnimationFrame(() => {
            const el = document.getElementById('dash-search') as HTMLInputElement | null;
            el?.focus();
          });
        }
        break;
      }
      case 'close-tx-search':
        this.searchQuery = '';
        this.showSearchBar = false;
        this.render();
        break;
      case 'toggle-tx-tools':
        this.showTxTools = !this.showTxTools;
        this.render();
        break;
      case 'toggle-adv-filters':
        this.showAdvFilters = !this.showAdvFilters;
        this.render();
        break;
      case 'clear-all-tx-filters':
        this.searchQuery = '';
        this.showSearchBar = false;
        this.smartFilter = 'all';
        this.extraFilters = {};
        this.selectedDateISO = '';
        this.txPeriodSync = false;
        this.state.txTagFilter = '';
        this.state.txAccountFilter = '';
        this.state.txTypeFilter = 'all';
        this.state.txReconcileFilter = 'all';
        this.pageSize = 60;
        this.render();
        break;
      case 'export-tax-csv': {
        const lang = resolveLanguage(this.state.generalSettings.language);
        const taxSummary = computeAnnualTaxAndClaimsSummary(this.state, this.taxYear, this.taxBasis);
        const totalBucketTx = taxSummary.buckets.reduce((s, b) => s + b.txCount, 0);
        if (
          taxSummary.totalIncomeHKD === 0 &&
          taxSummary.totalExpenseHKD === 0 &&
          taxSummary.totalDividendHKD === 0 &&
          totalBucketTx === 0
        ) {
          this.showToast(
            tr(
              lang,
              `${taxSummary.periodLabelZh}尚無符合報稅或公司報銷條件的紀錄`,
              `No tax-deductible or reimbursement entries found for ${taxSummary.periodLabelEn}`
            ),
            { isError: true }
          );
          break;
        }
        const csv = exportAnnualTaxSummaryCsv(taxSummary, lang);
        const fileTag = this.taxBasis === 'hk_tax' ? `${this.taxYear}_${String(this.taxYear + 1).slice(-2)}_ird` : String(this.taxYear);
        this.downloadTextFile(`lookup_hk_tax_claims_${fileTag}.csv`, csv, 'text/csv;charset=utf-8');
        this.showToast(
          tr(
            lang,
            `已匯出 ${this.taxYear} 年度報稅／報銷清單 CSV（${taxSummary.periodLabelZh}）`,
            `Exported Tax & Claims CSV (${taxSummary.periodLabelEn})`
          )
        );
        break;
      }
      case 'unlock-corrupt-reset': {
        const lang = resolveLanguage(this.state.generalSettings.language);
        this.sheets.openConfirm({
          title: tr(lang, '解鎖寫入並建立全新空白帳本？', 'Unlock Writes & Start Fresh?'),
          message: tr(
            lang,
            '此動作會解除安全恢復鎖定並重新開始。如果你曾匯出加密 Vault 備份或看到上方本機快照，建議優先選擇回復備份。',
            'This unlocks Safe Recovery write protection and starts a blank ledger. If you have a local snapshot or encrypted .lookupbackup file, restore that first.'
          ),
          confirmLabel: tr(lang, '確認重新開始', 'Start Fresh'),
          danger: true,
          onConfirm: async () => {
            this.storage.unlockWrites();
            this.stateLoadError = false;
            this.state = createEmptyState();
            this.state.appVersion = APP_VERSION;
            await this.persist('由安全恢復模式重設全新帳本', true);
            this.render(true);
            this.showToast(tr(lang, '已解除寫入保護並建立全新帳本', 'Write protection unlocked — started fresh ledger'));
          },
        });
        break;
      }
      case 'toggle-hide-zero-holdings':
        this.state.hideZeroHoldings = !this.state.hideZeroHoldings;
        await this.persist();
        this.render();
        break;
      case 'install-pwa':
        if (this.deferredInstallPrompt) {
          await this.deferredInstallPrompt.prompt();
          this.deferredInstallPrompt = null;
          this.render();
        }
        break;
      case 'toggle-privacy':
        this.state.hideBalance = !this.state.hideBalance;
        await this.persist();
        this.render();
        this.showToast(this.state.hideBalance ? '已隱藏資產金額（交易流水保持顯示）' : '已顯示全部資產金額');
        break;
      case 'open-add-tx':
        (await this.loadTxSheets()).openAddTxSheet(this.ctx);
        break;
      case 'load-more-tx':
        this.pageSize += 60;
        this.render();
        break;
      case 'show-all-tx':
        this.pageSize = Math.max(this.state.transactions.length, 10000);
        this.render();
        break;
      case 'export-filtered-csv': {
        const rows = filterDashboardTransactions(
          this.state,
          this.searchQuery,
          this.txPeriodSync,
          this.txViewMode === 'calendar' ? this.selectedDateISO : '',
          this.smartFilter,
          this.extraFilters
        );
        if (rows.length === 0) {
          this.showToast('目前篩選條件沒有可匯出的交易紀錄', { isError: true });
          break;
        }
        const csv = exportTransactionsCsv(rows, resolveLanguage(this.state.generalSettings.language));
        this.downloadTextFile(`lookup_filtered_${getLocalDateStr()}.csv`, csv, 'text/csv;charset=utf-8');
        this.showToast(`已匯出 ${rows.length} 筆篩選流水 CSV（UTF-8 BOM，兼容 Excel）`);
        break;
      }
      case 'export-all-csv': {
        if (this.state.transactions.length === 0) {
          this.showToast('目前帳本尚無可匯出的交易紀錄', { isError: true });
          break;
        }
        const csv = exportTransactionsCsv(this.state.transactions, resolveLanguage(this.state.generalSettings.language));
        this.downloadTextFile(`lookup_all_transactions_${getLocalDateStr()}.csv`, csv, 'text/csv;charset=utf-8');
        this.showToast(`已匯出全部 ${this.state.transactions.length} 筆流水 CSV（UTF-8 BOM）`);
        break;
      }
      case 'load-demo': {
        const prevLang = resolveLanguage(this.state.generalSettings.language);
        const { buildHongKongDemoState } = await import('../core/demo.ts');
        this.storage.unlockWrites();
        this.stateLoadError = false;
        this.state = buildHongKongDemoState();
        this.state.generalSettings.language = prevLang;
        this.state.appVersion = APP_VERSION;
        await this.persist('載入香港示範帳本');
        this.render(true);
        this.showToast('已載入香港全能示範帳本（含定期、MPF、拆單與港美股）');
        break;
      }
      case 'goto-import':
        this.state.onboardingCompleted = true;
        this.state.activeTab = 'settings';
        this.render(true);
        break;
      case 'open-notifications': {
        const entity = await this.loadEntitySheets();
        entity.openNotificationsSheet(this.ctx, this.health, {
          onGotoTab: (nextTab) => {
            this.state.activeTab = nextTab;
            this.render(true);
          },
          onExportVault: async () => {
            (await this.loadSettingsSheets()).openExportEncryptedVaultSheet(this.ctx, false);
          },
        });
        break;
      }
      case 'open-card-advisor': {
        const entity = await this.loadEntitySheets();
        const txMod = await this.loadTxSheets();
        entity.openCardAdvisorSheet(this.ctx, (cardId, amountOrig, currency, category, merchant) => {
          txMod.openAddTxSheet(this.ctx, undefined, {
            mode: 'expense',
            cardId,
            amount: amountOrig,
            currency,
            category,
            title: merchant,
          });
        });
        break;
      }
      case 'open-apple-pay-sheet':
        (await this.loadSettingsSheets()).openApplePayShortcutSheet(this.ctx);
        break;
      case 'print-pdf-report':
        (await this.loadSettingsSheets()).openPdfReportSheet(this.ctx);
        break;
      case 'toggle-webauthn': {
        if (!this.state.security.pinEnabled) {
          this.showToast('請先設定 6 位數字密碼鎖，再啟用 Face ID／指紋解鎖', { isError: true });
          break;
        }
        if (this.state.security.biometricEnabled) {
          this.state.security.biometricEnabled = false;
          this.state.security.webAuthnCredentialId = undefined;
          await this.persist();
          this.render();
          this.showToast('已停用本機 Face ID／指紋解鎖');
        } else {
          const res = await registerWebAuthnBiometric();
          if (res.ok && res.credentialId) {
            this.state.security.biometricEnabled = true;
            this.state.security.webAuthnCredentialId = res.credentialId;
            await this.persist();
            this.render();
            this.showToast('已成功綁定本機 Face ID／指紋生物辨識解鎖');
          } else {
            this.showToast(res.error || '未能啟用生物辨識解鎖', { isError: true });
          }
        }
        break;
      }
      case 'open-add-account':
        (await this.loadEntitySheets()).openAddAccountSheet(this.ctx);
        break;
      case 'open-add-card':
        (await this.loadEntitySheets()).openAddCardSheet(this.ctx);
        break;
      case 'open-sort-cards':
        (await this.loadEntitySheets()).openSortCardsSheet(this.ctx);
        break;
      case 'open-add-installment':
        (await this.loadEntitySheets()).openAddInstallmentSheet(this.ctx);
        break;
      case 'auto-update-all-stock-prices': {
        if (!isFeatureEnabled(this.state, 'liveStockQuotes')) {
          this.showToast('股票即時自動報價已關閉，請先於「設定 → 功能模組開關」啟用', { isError: true });
          break;
        }
        const triggerBtn = target.closest<HTMLButtonElement>('[data-action="auto-update-all-stock-prices"]');
        if (triggerBtn) triggerBtn.disabled = true;
        this.showToast('正在自動抓取全部持股最新現價…');
        const { syncAllHoldingPrices } = await this.loadLiveQuotes();
        const res = await syncAllHoldingPrices(this.state);
        if (triggerBtn) triggerBtn.disabled = false;
        if (!res.ok) {
          this.showToast(res.error || '未能自動取得股票報價，請檢查網絡或手動更新', { isError: true });
          break;
        }
        await this.persist();
        this.render();
        const extraSkipped = [...res.unsupportedTickers, ...res.failedTickers];
        const summary =
          res.updatedCount > 0
            ? `已自動更新 ${res.updatedCount} 隻股票現價並重算浮盈`
            : `全部 ${res.unchangedCount} 隻股票現價已為最新`;
        this.showToast(
          extraSkipped.length > 0
            ? `${summary}（${extraSkipped.join('、')} 需手動更新）`
            : summary
        );
        break;
      }
      case 'sync-public-catalog': {
        const triggerBtn = target.closest<HTMLButtonElement>('[data-action="sync-public-catalog"]');
        if (triggerBtn) triggerBtn.disabled = true;
        this.showToast('正在同步香港信用卡／券商公開費率範本…');
        const { syncPublicCatalogRules } = await this.loadRemoteCatalog();
        const res = await syncPublicCatalogRules(this.state);
        if (triggerBtn) triggerBtn.disabled = false;
        if (!res.ok) {
          this.showToast(res.error || '未能連線同步規則範本', { isError: true });
          break;
        }
        await this.persist('同步香港公開卡／券商範本');
        this.render();
        this.showToast(
          `範本同步完成（${res.version || 'v1'}）：更新 ${res.updatedBrokers} 間券商、${res.updatedCards} 張信用卡規則`
        );
        break;
      }
      case 'open-batch-stock-prices':
        (await this.loadEntitySheets()).openBatchHoldingPricesSheet(this.ctx);
        break;
      case 'open-budget-sheet':
        (await this.loadSettingsSheets()).openBudgetAndSinkingSheet(this.ctx);
        break;
      case 'open-add-recurring':
        (await this.loadSettingsSheets()).openRecurringSheet(this.ctx);
        break;
      case 'open-finance-prefs-sheet':
        (await this.loadSettingsSheets()).openFinancePrefsSheet(this.ctx);
        break;
      case 'open-recurring-list-sheet':
        (await this.loadSettingsSheets()).openRecurringListSheet(this.ctx);
        break;
      case 'open-cloud-backup-hub':
        (await this.loadSettingsSheets()).openCloudBackupHubSheet(this.ctx, this.health, {
          onTriggerImport: () => this.handleAction('trigger-import-vault', target),
          onExportPlainJson: () => {
            void this.handleAction('export-plain-json', target);
          },
        });
        break;
      case 'open-security-hub':
        (await this.loadSettingsSheets()).openSecurityHubSheet(this.ctx, {
          onToggleBiometric: () => this.handleAction('toggle-webauthn', target),
          onLockNow: () => this.lockApp(),
        });
        break;
      case 'open-csv-tools-sheet':
        (await this.loadSettingsSheets()).openCsvToolsSheet(this.ctx, {
          onTriggerCsvImport: () => {
            void this.handleAction('trigger-csv-import', target);
          },
          onExportAllCsv: () => {
            void this.handleAction('export-all-csv', target);
          },
        });
        break;
      case 'open-recycle-bin-sheet':
        (await this.loadSettingsSheets()).openRecycleBinSheet(this.ctx, {
          onClearTrash: () => {
            void this.handleAction('clear-trash', target);
          },
        });
        break;
      case 'open-snapshots-sheet':
        (await this.loadSettingsSheets()).openSnapshotsSheet(this.ctx, this.snapshots, {
          onRestoreSnapshot: (snapId) => {
            this.confirmRestoreSnapshot(snapId);
          },
        });
        break;
      case 'open-categories-sheet':
        (await this.loadSettingsSheets()).openCategoriesManagerSheet(this.ctx);
        break;
      case 'open-account-groups-sheet':
        (await this.loadSettingsSheets()).openAccountGroupsSheet(this.ctx);
        break;
      case 'open-tags-sheet':
        (await this.loadSettingsSheets()).openTagsManagerSheet(this.ctx);
        break;
      case 'open-templates-sheet':
        (await this.loadSettingsSheets()).openTemplatesManagerSheet(this.ctx);
        break;
      case 'open-brokers-sheet':
        (await this.loadSettingsSheets()).openBrokersFeeSheet(this.ctx);
        break;
      case 'open-currencies-sheet':
        (await this.loadSettingsSheets()).openCurrenciesSheet(this.ctx);
        break;
      case 'open-feature-toggles-sheet':
        (await this.loadSettingsSheets()).openFeatureTogglesSheet(this.ctx);
        break;
      case 'open-duplicate-accounts-sheet':
        (await this.loadSettingsSheets()).openDuplicateAccountsSheet(this.ctx);
        break;
      case 'open-fx-sheet':
        (await this.loadSettingsSheets()).openFxSheet(this.ctx);
        break;
      case 'open-pin-setup':
        (await this.loadSettingsSheets()).openPinSetupSheet(this.ctx);
        break;
      case 'open-privacy-sheet':
        (await this.loadSettingsSheets()).openPrivacyAndLegalSheet(this.ctx);
        break;
      case 'disable-pin':
        (await this.loadSettingsSheets()).openDisablePinSheet(this.ctx);
        break;
      case 'lock-now':
        this.lockApp();
        break;
      case 'recalibrate-networth-history': {
        const lang = resolveLanguage(this.state.generalSettings.language);
        const res = recalibrateNetWorthHistory(this.state);
        triggerHapticLight();
        await this.persist();
        this.render();
        this.showToast(
          tr(
            lang,
            `已根據最新交易重算歷史淨資產走勢（共 ${res.points} 個紀錄點）`,
            `Recalibrated historical net worth curve (${res.points} points)`
          )
        );
        break;
      }
      case 'export-encrypted-vault':
        (await this.loadSettingsSheets()).openExportEncryptedVaultSheet(this.ctx, false);
        break;
      case 'rebind-encrypted-vault':
        (await this.loadSettingsSheets()).openExportEncryptedVaultSheet(this.ctx, true);
        break;
      case 'export-plain-json': {
        const lang = resolveLanguage(this.state.generalSettings.language);
        this.sheets.openConfirm({
          title: tr(lang, '匯出未加密明文 JSON？', 'Export Unencrypted Plain JSON?'),
          message: tr(
            lang,
            '明文 JSON 包含完整財務明細且未經加密，請勿直接上載至公開雲端或通訊軟件。若用於 iCloud Drive／Google Drive 同步，強烈建議改用「匯出加密備份 (.lookupbackup)」。',
            'Plain JSON contains full unencrypted financial records. Do not upload to public clouds or chat apps. For iCloud / Google Drive sync, use Encrypted Backup (.lookupbackup) instead.'
          ),
          confirmLabel: tr(lang, '明白，仍要匯出明文 JSON', 'Export Plain JSON'),
          onConfirm: async () => {
            const payload = JSON.stringify(
              { schemaVersion: this.state.schemaVersion, appVersion: this.state.appVersion, exportedAt: new Date().toISOString(), state: this.state },
              null,
              2
            );
            this.state.lastBackupAt = new Date().toISOString();
            await this.persist();
            this.downloadTextFile(`lookup_emergency_${getLocalDateStr()}.json`, payload, 'application/json');
            this.showToast(tr(lang, '已匯出緊急明文 JSON 備份檔案', 'Exported emergency plain JSON backup'));
          },
        });
        break;
      }
      case 'trigger-import-vault': {
        try {
          const picked = await openVaultFromPersonalCloud();
          if (picked) {
            await (await this.loadSettingsSheets()).handleVaultFileImport(this.ctx, picked.text);
            break;
          }
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') break;
        }
        (document.getElementById('vault-file-input') as HTMLInputElement | null)?.click();
        break;
      }
      case 'trigger-csv-import':
        (document.getElementById('csv-file-input') as HTMLInputElement | null)?.click();
        break;
      case 'clear-trash': {
        const lang = resolveLanguage(this.state.generalSettings.language);
        this.sheets.openConfirm({
          title: tr(
            lang,
            `永久清空回收筒（${this.state.deletedTransactions.length} 筆）？`,
            `Empty Recycle Bin (${this.state.deletedTransactions.length} tx)?`
          ),
          message: tr(
            lang,
            '清空後回收筒內的交易與孤立收據相片將無法再還原，但不影響現有帳本結餘。',
            'Deleted items and orphaned receipt photos will be permanently removed. Current ledger balances are unaffected.'
          ),
          confirmLabel: tr(lang, '確認清空回收筒', 'Empty Recycle Bin'),
          danger: true,
          onConfirm: async () => {
            this.state.deletedTransactions = [];
            const freed = await this.storage.pruneOrphanAttachments(collectReferencedAttachmentIds(this.state));
            await this.persist();
            this.render();
            this.showToast(
              freed > 0
                ? tr(
                    lang,
                    `已永久清空 30 日交易回收筒（同步清理 ${freed} 張孤立收據相片）`,
                    `Recycle Bin emptied (${freed} orphaned receipt photo(s) cleaned)`
                  )
                : tr(lang, '已永久清空 30 日交易回收筒', 'Recycle Bin permanently emptied')
            );
          },
        });
        break;
      }
      case 'clear-all-data': {
        const lang = resolveLanguage(this.state.generalSettings.language);
        this.sheets.openConfirm({
          title: tr(lang, '永久清空全部帳本資料？', 'Clear All Ledger Data?'),
          message: tr(
            lang,
            '清空前會自動建立本機還原點快照。確認清空後將回到空白狀態。',
            'A local rolling snapshot will be saved automatically before resetting your ledger to blank.'
          ),
          confirmLabel: tr(lang, '確認清空', 'Clear All'),
          danger: true,
          onConfirm: async () => {
            await this.storage.createRollingSnapshot(this.state, '清空全部資料前自動備份');
            this.state = createEmptyState();
            this.state.generalSettings.language = lang;
            await this.persist(undefined, true);
            this.render(true);
            this.showToast(tr(lang, '已清空全部資料（可隨時於本機還原點回復）', 'All local data cleared (snapshot saved)'));
          },
        });
        break;
      }
    }
  }

  private confirmRestoreSnapshot(snapId: string): void {
    const snap = this.snapshots.find((s) => s.id === snapId);
    if (!snap) return;
    const lang = resolveLanguage(this.state.generalSettings.language);
    this.sheets.openConfirm({
      title: tr(lang, '回復至本機歷史快照？', 'Restore Local Snapshot?'),
      message: tr(
        lang,
        `將還原至 ${snap.savedAt.replace('T', ' ').slice(0, 16)}（${snap.reason} · ${snap.txCount} 筆交易）。目前狀態會先自動保存為新快照。`,
        `Restores to ${snap.savedAt.replace('T', ' ').slice(0, 16)} (${snap.txCount} transactions). Your current state will be saved as a new snapshot first.`
      ),
      confirmLabel: tr(lang, '確認回復', 'Restore Snapshot'),
      onConfirm: async () => {
        if (!this.stateLoadError) {
          await this.storage.createRollingSnapshot(this.state, '回復快照前自動備份');
        }
        this.storage.unlockWrites();
        this.stateLoadError = false;
        this.state = hydrateAndMigrateState(snap.payload);
        this.state.appVersion = APP_VERSION;
        rebuildFinanceState(this.state);
        await this.persist(undefined, true);
        this.render(true);
        this.showToast(tr(lang, '已成功回復至所選歷史快照', 'Restored selected local snapshot'));
      },
    });
  }

  private showToast(msg: string, opts: { isError?: boolean; undoTxId?: string } = {}): void {
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    const lang = resolveLanguage(this.state.generalSettings.language);
    const displayMsg = lang === 'en' ? localizeToastForEnglish(msg) : msg;
    const undoLabel = lang === 'en' ? 'Undo' : '撤銷';
    this.toastHost.innerHTML = `
      <div class="toast-bar ${opts.isError ? 'error' : ''}">
        <span>${escapeHtml(displayMsg)}</span>
        ${opts.undoTxId ? `<button type="button" class="toast-undo-btn" data-undo-tx="${escapeHtml(opts.undoTxId)}">${undoLabel}</button>` : ''}
      </div>
    `;
    const undoBtn = this.toastHost.querySelector<HTMLElement>('[data-undo-tx]');
    if (undoBtn) {
      undoBtn.addEventListener('click', async () => {
        const res = restoreDeletedTransaction(this.state, undoBtn.dataset.undoTx || '');
        if (res.ok) {
          await this.persist();
          this.render();
          this.showToast('已撤銷刪除並還原交易');
        }
      });
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastHost.innerHTML = '';
    }, opts.undoTxId ? 5500 : 3400);
  }

  private downloadTextFile(filename: string, content: string, mime: string): void {
    void exportFileCrossPlatform(filename, content, mime).catch(() => {
      // User canceled Share Sheet or export failed gracefully
    });
  }

  private ensurePersistentShell(): void {
    if (this.shellMounted && this.root.querySelector('.app-shell')) return;
    this.root.innerHTML = `
      <div class="app-shell">
        <aside class="desktop-sidebar" data-shell-sidebar aria-label="Main navigation">
          <div class="brand-lockup">
            <div class="brand-mark"><img class="brand-mark-img" src="./icons/icon-192.png" alt="LookUp$" data-shell-brand-img /></div>
            <div>
              <div class="brand-title" data-shell-sidebar-title></div>
              <div class="brand-sub" data-shell-sidebar-sub></div>
            </div>
          </div>

          <button type="button" class="btn btn-block sidebar-cta" data-action="open-add-tx" data-shell-sidebar-cta></button>

          <nav class="sidebar-nav" data-shell-sidebar-nav aria-label="Desktop navigation"></nav>

          <div class="sidebar-footer" data-shell-sidebar-footer></div>
        </aside>

        <div class="app-main-wrap">
          <header class="top-header">
            <div class="brand-lockup">
              <div class="brand-mark"><img class="brand-mark-img" src="./icons/icon-192.png" alt="LookUp$" data-shell-brand-img /></div>
              <div>
                <div class="brand-title" data-shell-header-title></div>
                <div class="brand-sub" data-shell-header-sub></div>
              </div>
            </div>
            <div class="header-actions" data-shell-header-actions></div>
          </header>

          <main class="main-content" data-shell-main></main>
        </div>

        <nav class="bottom-nav" data-shell-bottom-nav aria-label="Bottom navigation"></nav>
      </div>
    `;
    this.shellMounted = true;
  }

  render(resetScroll = false): void {
    const savedScrollY = resetScroll ? 0 : window.scrollY;
    if (this.stateLoadError && !this.storage.isWriteLocked()) {
      this.stateLoadError = false;
    }
    const showOnboarding =
      !this.stateLoadError &&
      !this.state.onboardingCompleted &&
      this.state.accounts.length === 0 &&
      this.state.transactions.length === 0;
    const tab = this.state.activeTab;

    const lang = resolveLanguage(this.state.generalSettings.language);
    document.documentElement.lang = lang;
    document.title =
      lang === 'en'
        ? 'LookUp$ - Expense · Cards · Stocks · Personal Finance'
        : 'LookUp$ 睇數 - 記賬．卡數．股票．個人理財．睇實自己盤數';

    const shieldTitle = document.querySelector<HTMLElement>('[data-privacy-shield-title]');
    const shieldSub = document.querySelector<HTMLElement>('[data-privacy-shield-sub]');
    if (shieldTitle) shieldTitle.textContent = t(lang, 'brandTitle');
    if (shieldSub) shieldSub.textContent = tr(lang, '私隱保護中 · 返回畫面自動解除', 'Privacy Protected · Return to continue');

    const lazyLoadingCard = `<section class="card muted" style="padding:36px 20px;text-align:center;font-size:13px">${tr(lang, '正在載入頁面…', 'Loading view…')}</section>`;
    let mainHtml = '';
    if (showOnboarding) {
      if (this.onboardingLoaded) {
        mainHtml = this.onboardingLoaded.renderOnboardingView(this.state);
      } else {
        mainHtml = lazyLoadingCard;
        void this.loadOnboarding().then(() => this.render());
      }
    } else if (tab === 'dashboard') {
      mainHtml = renderDashboardView(this.state, {
        searchQuery: this.searchQuery,
        pageSize: this.pageSize,
        periodSync: this.txPeriodSync,
        health: this.health,
        txViewMode: this.txViewMode,
        calYear: this.calYear,
        calMonthZero: this.calMonthZero,
        selectedDateISO: this.selectedDateISO,
        smartFilter: this.smartFilter,
        extraFilters: this.extraFilters,
        showAdvFilters: this.showAdvFilters,
        showSearchBar: this.showSearchBar,
        showTxTools: this.showTxTools,
        batchMode: this.batchMode,
        selectedTxIds: this.selectedTxIds,
        dismissedWrapUpKey: this.dismissedWrapUpKey,
      });
    } else if (tab === 'analytics') {
      if (this.analyticsViewLoaded) {
        mainHtml = this.analyticsViewLoaded.renderAnalyticsView(this.state, this.forecastDays, this.taxYear, this.taxBasis);
      } else {
        mainHtml = lazyLoadingCard;
        void this.loadAnalyticsView().then(() => this.render());
      }
    } else if (tab === 'assets') {
      if (this.assetsViewLoaded) {
        mainHtml = this.assetsViewLoaded.renderAssetsView(this.state);
      } else {
        mainHtml = lazyLoadingCard;
        void this.loadAssetsView().then(() => this.render());
      }
    } else {
      if (this.settingsViewLoaded) {
        mainHtml = this.settingsViewLoaded.renderSettingsView(this.state, {
          health: this.health,
          snapshots: this.snapshots,
          canInstallPwa: this.deferredInstallPrompt !== null,
        });
      } else {
        mainHtml = lazyLoadingCard;
        void this.loadSettingsView().then(() => this.render());
      }
    }

    const safeRecoveryBanner = this.stateLoadError
      ? `<section class="card stack-sm" role="alert" style="margin-bottom:14px;border-color:var(--danger);background:var(--bg-surface)">
          <div class="row-gap" style="gap:8px;color:var(--danger)">
            ${svgIcon('alert', 'md')}
            <strong>${tr(lang, '安全恢復模式：偵測到本機帳本資料異常，已自動鎖定寫入以防覆蓋原資料', 'Safe Recovery Mode: Local ledger issue detected. Writes are locked to protect your data.')}</strong>
          </div>
          <p class="muted" style="font-size:12.5px">
            ${tr(lang, '請先選擇下方的本機滾動快照或匯入你曾保存的加密備份 (.lookupbackup) 進行還原；如確定不再需要舊資料，才按「解鎖並重新開始」。', 'Restore from a local rolling snapshot below or import your encrypted .lookupbackup file. Only unlock and start fresh if you no longer need the old data.')}
          </p>
          ${
            this.snapshots.length > 0
              ? `<div class="stack-sm">
                  <div class="muted" style="font-size:12px;font-weight:600">${tr(lang, `可即時回復的本機快照（共 ${this.snapshots.length} 個）：`, `Available local snapshots (${this.snapshots.length}):`)}</div>
                  ${this.snapshots
                    .slice(0, 4)
                    .map(
                      (s) => `
                    <div class="row-between" style="padding:8px 10px;border:1px solid var(--border);border-radius:10px;gap:8px">
                      <div>
                        <div style="font-size:12.5px;font-weight:700">${escapeHtml(s.reason)}</div>
                        <div class="muted" style="font-size:11px">${escapeHtml(s.savedAt.replace('T', ' ').slice(0, 16))} · ${s.txCount} ${tr(lang, '筆交易', 'tx')}</div>
                      </div>
                      <button type="button" class="btn btn-sm btn-primary" data-restore-snapshot="${escapeHtml(s.id)}">${tr(lang, '回復此快照', 'Restore')}</button>
                    </div>`
                    )
                    .join('')}
                </div>`
              : ''
          }
          <div class="row-gap" style="flex-wrap:wrap;gap:8px">
            <button type="button" class="btn btn-sm btn-primary" data-action="trigger-import-vault">${svgIcon('upload', 'xs')}<span>${tr(lang, '匯入加密備份還原', 'Import Encrypted Backup')}</span></button>
            <button type="button" class="btn btn-sm btn-danger-soft" data-action="unlock-corrupt-reset">${tr(lang, '解鎖並重新開始', 'Unlock & Start Fresh')}</button>
          </div>
          <input id="vault-file-input" type="file" style="display:none" />
        </section>`
      : '';

    const swUpdateBanner = this.pendingSwWorker
      ? `<div class="alert-banner info" style="margin-bottom:14px">
          <div><strong class="inline-icon-label">${svgIcon('sparkles', 'sm')}<span>${escapeHtml(t(lang, 'swUpdateTitle'))}</span></strong><div class="muted">${escapeHtml(t(lang, 'swUpdateDesc'))}</div></div>
          <button type="button" class="btn btn-primary btn-sm" data-action="apply-sw-update">${escapeHtml(t(lang, 'swUpdateBtn'))}</button>
        </div>`
      : '';

    const isDark = this.getResolvedTheme() === 'dark';
    const showSyncDot =
      isFeatureEnabled(this.state, 'syncReminder') && Number(this.state.cloudSync?.unsyncedChangesCount || 0) >= 5;
    const notifSummary = buildAppNotifications(this.state, this.health);

    const iconHome = svgIcon('home', 'lg');
    const iconAnalytics = svgIcon('analytics', 'lg');
    const iconAssets = svgIcon('card', 'lg');
    const iconSettings = svgIcon('settings', 'lg');
    const iconBell = svgIcon('bell', 'sm');
    const iconEye = svgIcon(this.state.hideBalance ? 'eyeOff' : 'eye', 'sm');
    const iconTheme = svgIcon(isDark ? 'sun' : 'moon', 'sm');
    const iconLock = svgIcon('lock', 'sm');

    const navItems: Array<[PrimaryTab, string, string]> = [
      ['dashboard', t(lang, 'navDashboard'), iconHome],
      ['analytics', t(lang, 'navAnalyticsLong'), iconAnalytics],
      ['assets', t(lang, 'navAssetsLong'), iconAssets],
      ['settings', t(lang, 'navSettingsLong'), iconSettings],
    ];

    this.ensurePersistentShell();

    const sidebarEl = this.root.querySelector<HTMLElement>('[data-shell-sidebar]');
    const sidebarTitle = this.root.querySelector<HTMLElement>('[data-shell-sidebar-title]');
    const sidebarSub = this.root.querySelector<HTMLElement>('[data-shell-sidebar-sub]');
    const sidebarCta = this.root.querySelector<HTMLElement>('[data-shell-sidebar-cta]');
    const sidebarNav = this.root.querySelector<HTMLElement>('[data-shell-sidebar-nav]');
    const sidebarFooter = this.root.querySelector<HTMLElement>('[data-shell-sidebar-footer]');
    const headerTitle = this.root.querySelector<HTMLElement>('[data-shell-header-title]');
    const headerSub = this.root.querySelector<HTMLElement>('[data-shell-header-sub]');
    const headerActions = this.root.querySelector<HTMLElement>('[data-shell-header-actions]');
    const mainEl = this.root.querySelector<HTMLElement>('[data-shell-main]');
    const bottomNav = this.root.querySelector<HTMLElement>('[data-shell-bottom-nav]');

    this.root.querySelectorAll<HTMLImageElement>('[data-shell-brand-img]').forEach((img) => {
      img.alt = t(lang, 'brandTitle');
    });
    if (sidebarEl) sidebarEl.setAttribute('aria-label', tr(lang, '主導覽列', 'Main navigation'));
    if (sidebarNav) sidebarNav.setAttribute('aria-label', tr(lang, '桌面分頁切換', 'Desktop tabs'));
    if (bottomNav) bottomNav.setAttribute('aria-label', tr(lang, '手機底部導覽', 'Mobile bottom navigation'));

    if (sidebarTitle) sidebarTitle.textContent = t(lang, 'brandTitle');
    if (sidebarSub) sidebarSub.textContent = `${t(lang, 'brandSub')} · v${APP_SEMVER}`;
    if (sidebarCta) sidebarCta.textContent = t(lang, 'quickAdd');
    if (sidebarFooter) {
      sidebarFooter.innerHTML = `
        <div>${tr(lang, 'IndexedDB v3 本機優先 · 零追蹤', 'IndexedDB v3 Local-First · Zero Tracking')}</div>
        <div style="margin-top:3px">${tr(lang, 'AES-256 端對端加密 · 離線 PWA', 'AES-256 E2E Encryption · Offline PWA')}</div>
      `;
    }
    if (headerTitle) headerTitle.textContent = t(lang, 'brandTitle');
    if (headerSub) headerSub.textContent = t(lang, 'brandSub');

    if (sidebarNav) {
      const unsyncedAria = tr(lang, '有未同步變更', 'Unsynced changes');
      sidebarNav.innerHTML = navItems
        .map(
          ([k, label, icon]) =>
            `<button type="button" class="sidebar-btn ${tab === k ? 'active' : ''}" data-goto-tab="${k}" aria-current="${tab === k ? 'page' : 'false'}" style="position:relative">${icon}<span>${escapeHtml(label)}</span>${k === 'settings' && showSyncDot ? `<span class="nav-dot-badge" aria-label="${unsyncedAria}"></span>` : ''}</button>`
        )
        .join('');
    }

    if (headerActions) {
      const bellBadge =
        notifSummary.urgentCount > 0
          ? `<span class="icon-badge-dot ${notifSummary.hasDanger ? 'danger' : ''}" aria-hidden="true">${notifSummary.urgentCount}</span>`
          : '';
      const bellAria =
        notifSummary.urgentCount > 0
          ? tr(lang, `通知與提醒中心（${notifSummary.urgentCount} 項待處理提醒）`, `Notifications (${notifSummary.urgentCount} pending)`)
          : tr(lang, '通知與提醒中心（現金流與備份狀態）', 'Notifications (Cashflow & Backup Status)');
      headerActions.innerHTML = `
        <button type="button" class="icon-btn ${notifSummary.urgentCount > 0 ? 'active' : ''}" data-action="open-notifications" title="${tr(lang, '通知與提醒中心', 'Notifications')}" aria-label="${bellAria}">${iconBell}${bellBadge}</button>
        <button type="button" class="icon-btn ${this.state.hideBalance ? 'active' : ''}" data-action="toggle-privacy" title="${tr(lang, '隱藏或顯示資產金額', 'Hide or show balances')}" aria-label="${tr(lang, '切換資產隱私模式', 'Toggle balance privacy')}">${iconEye}</button>
        <button type="button" class="icon-btn" data-set-theme="${isDark ? 'light' : 'dark'}" title="${tr(lang, '切換深淺色模式', 'Switch light/dark theme')}" aria-label="${tr(lang, '切換深淺色主題', 'Switch light/dark theme')}">${iconTheme}</button>
        ${
          this.state.security.pinEnabled
            ? `<button type="button" class="icon-btn" data-action="lock-now" title="${tr(lang, '立即上鎖', 'Lock now')}" aria-label="${tr(lang, '立即鎖定帳本', 'Lock ledger now')}">${iconLock}</button>`
            : ''
        }
      `;
    }

    if (sidebarEl) {
      sidebarEl.classList.toggle('hidden', showOnboarding);
    }

    if (bottomNav) {
      bottomNav.classList.toggle('hidden', showOnboarding);
      const unsyncedAria = tr(lang, '有未同步變更', 'Unsynced changes');
      const analyticsSubTabs = getEnabledAnalyticsSubTabs(this.state);
      const analyticsDots =
        tab === 'analytics'
          ? renderSubTabDotsHtml(analyticsSubTabs.length, Math.max(0, analyticsSubTabs.indexOf(this.state.analyticsSubTab)))
          : '';
      const assetsSubTabs = getEnabledAssetsSubTabs(this.state);
      const assetsDots =
        tab === 'assets'
          ? renderSubTabDotsHtml(assetsSubTabs.length, Math.max(0, assetsSubTabs.indexOf(this.state.assetsSubTab)))
          : '';
      bottomNav.innerHTML = `
        <button type="button" class="nav-item ${tab === 'dashboard' ? 'active' : ''}" data-goto-tab="dashboard" aria-label="${tr(lang, '總覽與流水', 'Home & Ledger')}">${iconHome}<span>${escapeHtml(t(lang, 'navDashboard'))}</span></button>
        <button type="button" class="nav-item ${tab === 'analytics' ? 'active' : ''}" data-goto-tab="analytics" aria-label="${tr(lang, '報表與預算', 'Reports & Budget')}">${iconAnalytics}<span>${escapeHtml(t(lang, 'navAnalytics'))}</span>${analyticsDots}</button>
        <button type="button" class="nav-fab" data-action="open-add-tx" aria-label="${tr(lang, '新增記帳', 'Quick Record')}">+</button>
        <button type="button" class="nav-item ${tab === 'assets' ? 'active' : ''}" data-goto-tab="assets" aria-label="${tr(lang, '資產與卡股', 'Assets, Cards & Stocks')}">${iconAssets}<span>${escapeHtml(t(lang, 'navAssets'))}</span>${assetsDots}</button>
        <button type="button" class="nav-item ${tab === 'settings' ? 'active' : ''}" data-goto-tab="settings" aria-label="${tr(lang, '設定與安全', 'Settings & Security')}">${iconSettings}<span>${escapeHtml(t(lang, 'navSettings'))}</span>${showSyncDot ? `<span class="nav-dot-badge" aria-label="${unsyncedAria}"></span>` : ''}</button>
      `;
    }

    if (mainEl) {
      mainEl.innerHTML = `${safeRecoveryBanner}${swUpdateBanner}${mainHtml}`;
      if (this.pendingSubTabAnim) {
        const cls = this.pendingSubTabAnim === 'next' ? 'subtab-enter-next' : 'subtab-enter-prev';
        const firstBlock = mainEl.lastElementChild as HTMLElement | null;
        firstBlock?.classList.add(cls);
        this.pendingSubTabAnim = null;
      }
      if (lang === 'en') {
        localizeElementTreeForEnglish(mainEl);
      }
    }

    window.scrollTo(0, savedScrollY);
  }
}
