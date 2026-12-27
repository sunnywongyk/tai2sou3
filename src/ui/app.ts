import type {
  AnalyticsSubTab,
  AssetsSubTab,
  LedgerState,
  PrimaryTab,
  SummaryPeriod,
  ThemeMode,
} from '../types/ledger.ts';
import { LedgerStorage, type LocalSnapshotRecord, type StorageHealthReport } from '../core/storage.ts';
import {
  commitTransaction,
  createEmptyState,
  hydrateAndMigrateState,
  manualStatementRollover,
  rebuildFinanceState,
  restoreDeletedTransaction,
} from '../core/ledger.ts';
import { processDueCardStatements, processDueSchedules } from '../core/recurring.ts';
import { exportTransactionsCsv } from '../core/reconcile.ts';
import { buildHongKongDemoState } from '../core/demo.ts';
import { createUniqueId, escapeHtml, financeMoney, getLocalDateStr } from '../core/money.ts';
import { resolveLanguage, t } from '../core/i18n.ts';
import { exportFileCrossPlatform, initBoundVaultHandle, openVaultFromPersonalCloud, scheduleCardDueReminder, triggerHapticLight } from '../platform/bridge.ts';
import { PopupCalculator } from './calculator.ts';
import { svgIcon } from './icons.ts';
import { mountLockScreen } from './lockScreen.ts';
import { applyOnboardingForm, renderOnboardingView } from './onboarding.ts';
import { filterDashboardTransactions, renderDashboardTxFeed, renderDashboardView } from './views/dashboardView.ts';
import { renderAnalyticsView } from './views/analyticsView.ts';
import { computeNextDueDateISO } from '../core/cards.ts';
import { renderAssetsView } from './views/assetsView.ts';
import { renderSettingsView } from './views/settingsView.ts';
import { SheetManager, type AppContext } from './sheets/sheetManager.ts';
import { openAddTxSheet, openEditTxSheet } from './sheets/txSheets.ts';
import {
  openAddAccountSheet,
  openAddCardSheet,
  openAddInstallmentSheet,
  openBatchHoldingPricesSheet,
  openCardRulesSheet,
  openEarlySettleInstallmentSheet,
  openEditAccountSheet,
  openEditCardSheet,
  openEditHoldingSheet,
  openReconcileSheet,
  openRedeemRebateSheet,
  openStockSplitSheet,
  openUpdateHoldingPriceSheet,
} from './sheets/entitySheets.ts';
import {
  handleVaultFileImport,
  openBrokersFeeSheet,
  openBudgetAndSinkingSheet,
  openCategoriesManagerSheet,
  openCsvImportOptionsSheet,
  openCurrenciesSheet,
  openDisablePinSheet,
  openDuplicateAccountsSheet,
  openExportEncryptedVaultSheet,
  openFeatureTogglesSheet,
  openFxSheet,
  openPinSetupSheet,
  openPrivacyAndLegalSheet,
  openRecurringSheet,
  openTagsManagerSheet,
  openTemplatesManagerSheet,
} from './sheets/settingsSheets.ts';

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
  private searchQuery = '';
  private pageSize = 60;
  private txPeriodSync = false;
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

  constructor(root: HTMLElement) {
    this.root = root;
    this.sheets = new SheetManager(() => this.calc.close(false));
    this.toastHost = document.createElement('div');
    this.toastHost.className = 'toast-host';
    this.toastHost.setAttribute('aria-live', 'polite');
    document.body.appendChild(this.toastHost);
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
      openSheet: (title, html, onMount) => this.sheets.open(title, html, onMount),
      closeSheet: () => this.sheets.close(),
      openConfirmSheet: (opts) => this.sheets.openConfirm(opts),
      calc: this.calc,
      storage: this.storage,
      applyTheme: (m) => this.applyTheme(m),
      downloadTextFile: (f, c, m) => this.downloadTextFile(f, c, m),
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
        this.state.appVersion = '4.6.0 PWA';
        rebuildFinanceState(this.state);
        if (loaded.source === 'legacy-ls') {
          await this.storage.save(this.state, { snapshotReason: '由 v3.0 localStorage 升級遷移' });
        }
      } catch {
        this.state = createEmptyState();
      }
    }

    this.applyTheme(this.state.generalSettings.theme);
    this.bindGlobalEvents();

    // Multi-tab live sync via BroadcastChannel
    this.storage.onExternalUpdate(() => {
      void (async () => {
        const fresh = await this.storage.loadRaw();
        if (!fresh.raw) return;
        try {
          const activeTab = this.state.activeTab;
          this.state = hydrateAndMigrateState(fresh.raw);
          this.state.appVersion = '4.6.0 PWA';
          this.state.activeTab = activeTab;
          rebuildFinanceState(this.state);
          this.applyTheme(this.state.generalSettings.theme);
          await this.refreshStorageMeta();
          this.render();
          this.showToast('已自動同步另一分頁的最新帳本變更');
        } catch {
          // Ignore malformed external update
        }
      })();
    });

    const schedRes = processDueSchedules(this.state);
    const stmtClosed = processDueCardStatements(this.state);
    if (schedRes.posted > 0 || stmtClosed > 0) {
      await this.persist();
    }

    const params = new URLSearchParams(window.location.search);
    const reqTab = params.get('tab');
    if (reqTab === 'analytics' || reqTab === 'assets' || reqTab === 'settings') {
      this.state.activeTab = reqTab;
    }

    await this.refreshStorageMeta();
    this.render();

    if (this.state.security.pinEnabled && this.state.security.pinHash) {
      this.lockApp(() => {
        if (params.get('action') === 'add' && this.state.onboardingCompleted) {
          openAddTxSheet(this.ctx);
        }
      });
    } else if (params.get('action') === 'add' && this.state.onboardingCompleted) {
      openAddTxSheet(this.ctx);
    }

    if (schedRes.posted > 0) {
      this.showToast(`已自動入帳 ${schedRes.posted} 筆到期定期／分期交易`);
    }
  }

  private lockApp(onUnlock?: () => void): void {
    if (this.isLocked || !this.state.security.pinEnabled || !this.state.security.pinHash) return;
    this.isLocked = true;
    this.sheets.close();
    mountLockScreen(
      this.state.security,
      () => {
        this.isLocked = false;
        this.lastActivityMs = Date.now();
        onUnlock?.();
      },
      async () => {
        await this.storage.clearAllLocalData();
        this.state = createEmptyState();
        this.isLocked = false;
        this.lastActivityMs = Date.now();
        await this.refreshStorageMeta();
        this.render(true);
        this.showToast('已清除本機帳本，你可重新開帳或匯入個人雲端加密 Vault');
      }
    );
  }

  private async persist(snapshotReason?: string, allowEmptyOverwrite = false): Promise<void> {
    await this.storage.save(this.state, { snapshotReason, allowEmptyOverwrite });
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

    const bumpActivity = () => {
      this.lastActivityMs = Date.now();
    };
    window.addEventListener('pointerdown', bumpActivity, { passive: true });
    window.addEventListener('keydown', bumpActivity, { passive: true });

    // Background privacy blur + autoLockMinutes check on resume and periodic idle check
    document.addEventListener('visibilitychange', () => {
      if (this.state.security.blurOnBackground) {
        document.body.classList.toggle('privacy-blur', document.hidden);
      }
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
    });
    container.innerHTML = feed.html;
    const countEl = this.root.querySelector<HTMLElement>('[data-tx-count]');
    if (countEl) countEl.textContent = String(feed.count);
  }

  private handleRootInput(e: Event): void {
    const target = e.target as HTMLInputElement;
    if (target.id === 'dash-search') {
      if (this.isComposingSearch || (e as InputEvent).isComposing) return;
      this.searchQuery = target.value;
      this.updateDashboardTxFeedOnly();
    }
  }

  private async handleRootChange(e: Event): Promise<void> {
    const target = e.target as HTMLInputElement | HTMLSelectElement;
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
      await handleVaultFileImport(this.ctx, text);
    } else if (target.id === 'csv-file-input' && target instanceof HTMLInputElement && target.files?.[0]) {
      const text = await target.files[0].text();
      target.value = '';
      openCsvImportOptionsSheet(this.ctx, text);
    }
  }

  private async handleRootSubmit(e: Event): Promise<void> {
    const form = e.target as HTMLFormElement;
    if (form.id === 'onboarding-form') {
      e.preventDefault();
      applyOnboardingForm(this.state, form);
      await this.persist('完成初次開帳設定');
      this.render();
      this.showToast('帳本已準備就緒，歡迎使用睇數 v4.4！');
    }
  }

  private async handleRootClick(e: Event): Promise<void> {
    const target = e.target as HTMLElement;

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
        triggerHapticLight();
        if (this.state.txReconcileFilter === 'all') {
          recBtn.classList.toggle('checked', tx.reconciled);
          recBtn.title = tx.reconciled ? '已對帳核對' : '點擊標記為已核對';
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
      openEditTxSheet(this.ctx, editTxEl.dataset.editTx || '');
      return;
    }

    const gotoTab = target.closest<HTMLElement>('[data-goto-tab]')?.dataset.gotoTab as PrimaryTab | undefined;
    if (gotoTab) {
      this.state.activeTab = gotoTab;
      this.render(true);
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

    const typeFilter = target.closest<HTMLElement>('[data-type-filter]')?.dataset.typeFilter as LedgerState['txTypeFilter'] | undefined;
    if (typeFilter) {
      this.state.txTypeFilter = typeFilter;
      this.pageSize = 60;
      this.render();
      return;
    }

    const recFilter = target.closest<HTMLElement>('[data-reconcile-filter]')?.dataset.reconcileFilter as LedgerState['txReconcileFilter'] | undefined;
    if (recFilter) {
      this.state.txReconcileFilter = recFilter;
      this.render();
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
      if (tpl) openAddTxSheet(this.ctx, tpl);
      return;
    }

    const editAccId = target.closest<HTMLElement>('[data-edit-account]')?.dataset.editAccount;
    if (editAccId) {
      openEditAccountSheet(this.ctx, editAccId);
      return;
    }

    const editCardId = target.closest<HTMLElement>('[data-edit-card]')?.dataset.editCard;
    if (editCardId) {
      openEditCardSheet(this.ctx, editCardId);
      return;
    }

    const quickCardTx = target.closest<HTMLElement>('[data-quick-card-tx]')?.dataset.quickCardTx;
    if (quickCardTx) {
      const [mode, cardId] = quickCardTx.split('|');
      if ((mode === 'repay' || mode === 'cashout') && cardId) {
        openAddTxSheet(this.ctx, undefined, { mode, cardId });
      }
      return;
    }

    const rulesCardId = target.closest<HTMLElement>('[data-open-card-rules]')?.dataset.openCardRules;
    if (rulesCardId) {
      openCardRulesSheet(this.ctx, rulesCardId);
      return;
    }

    const redeemCardId = target.closest<HTMLElement>('[data-open-card-redeem]')?.dataset.openCardRedeem;
    if (redeemCardId) {
      openRedeemRebateSheet(this.ctx, redeemCardId);
      return;
    }

    const rolloverCardId = target.closest<HTMLElement>('[data-card-rollover]')?.dataset.cardRollover;
    if (rolloverCardId) {
      const card = this.state.creditCards.find((x) => x.id === rolloverCardId);
      if (card) {
        this.sheets.openConfirm({
          title: `結轉「${card.name}」未出帳單？`,
          message: `將把 $${card.unbilledAmount.toFixed(2)} 未出帳單結轉為已出月結單，並建立可追溯的月結單結轉紀錄。`,
          confirmLabel: '確認結轉',
          onConfirm: async () => {
            const res = manualStatementRollover(this.state, card.id);
            if (!res.ok) {
              this.showToast(res.error || '結轉失敗', { isError: true });
              return;
            }
            await this.persist();
            this.render();
            this.showToast(`已結轉 $${Number(res.rolledHKD || 0).toFixed(2)} 至已出月結單`);
          },
        });
      }
      return;
    }

    const settleId = target.closest<HTMLElement>('[data-settle-installment]')?.dataset.settleInstallment;
    if (settleId) {
      openEarlySettleInstallmentSheet(this.ctx, settleId);
      return;
    }

    const reconcileRef = target.closest<HTMLElement>('[data-open-reconcile]')?.dataset.openReconcile;
    if (reconcileRef) {
      openReconcileSheet(this.ctx, reconcileRef);
      return;
    }

    const reminderCardId = target.closest<HTMLElement>('[data-card-due-reminder]')?.dataset.cardDueReminder;
    if (reminderCardId) {
      const c = this.state.creditCards.find((x) => x.id === reminderCardId);
      if (c) {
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
      return;
    }

    const lockCardId = target.closest<HTMLElement>('[data-lock-statement]')?.dataset.lockStatement;
    if (lockCardId) {
      const c = this.state.creditCards.find((x) => x.id === lockCardId);
      if (c) {
        c.lockedStatementDate = c.lockedStatementDate ? undefined : getLocalDateStr();
        await this.persist();
        this.render();
        this.showToast(c.lockedStatementDate ? `已鎖定「${c.name}」至 ${c.lockedStatementDate} 的對帳期` : `已解鎖「${c.name}」結單鎖定`);
      }
      return;
    }

    const editHoldKey = target.closest<HTMLElement>('[data-edit-holding]')?.dataset.editHolding;
    if (editHoldKey) {
      const [ticker, accId] = editHoldKey.split('|');
      openEditHoldingSheet(this.ctx, ticker, accId);
      return;
    }

    const priceKey = target.closest<HTMLElement>('[data-update-price]')?.dataset.updatePrice;
    if (priceKey) {
      const [ticker, accId] = priceKey.split('|');
      openUpdateHoldingPriceSheet(this.ctx, ticker, accId);
      return;
    }

    const splitKey = target.closest<HTMLElement>('[data-open-split]')?.dataset.openSplit;
    if (splitKey) {
      const [ticker, accId] = splitKey.split('|');
      openStockSplitSheet(this.ctx, ticker, accId);
      return;
    }

    const zeroKey = target.closest<HTMLElement>('[data-zero-holding]')?.dataset.zeroHolding;
    if (zeroKey) {
      const [ticker, accId] = zeroKey.split('|');
      this.sheets.openConfirm({
        title: `確認將「${ticker}」持倉歸零？`,
        message: '此操作屬於帳面持倉調整，不會把任何金額加回銀行或證券戶口；原交易歷史會完整保留。',
        confirmLabel: '確認歸零',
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
            title: `持倉歸零：${ticker}`,
            category: '持倉調整',
          });
          if (res.ok) {
            await this.persist();
            this.render();
            this.showToast(`已將 ${ticker} 調整為零股數`);
          } else {
            this.showToast(res.error || '歸零失敗', { isError: true });
          }
        },
      });
      return;
    }

    const editRecId = target.closest<HTMLElement>('[data-edit-recurring]')?.dataset.editRecurring;
    if (editRecId) {
      const item = this.state.recurringTransactions.find((r) => r.id === editRecId);
      if (item) openRecurringSheet(this.ctx, item);
      return;
    }

    const toggleRecId = target.closest<HTMLElement>('[data-toggle-recurring]')?.dataset.toggleRecurring;
    if (toggleRecId) {
      const item = this.state.recurringTransactions.find((r) => r.id === toggleRecId);
      if (item) {
        item.paused = !item.paused;
        await this.persist();
        this.render();
        this.showToast(item.paused ? `已暫停「${item.title}」` : `已恢復「${item.title}」`);
      }
      return;
    }

    const delRecId = target.closest<HTMLElement>('[data-delete-recurring]')?.dataset.deleteRecurring;
    if (delRecId) {
      this.state.recurringTransactions = this.state.recurringTransactions.filter((r) => r.id !== delRecId);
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
      const snap = this.snapshots.find((s) => s.id === snapId);
      if (snap) {
        this.sheets.openConfirm({
          title: '回復至本機歷史快照？',
          message: `將還原至 ${snap.savedAt.replace('T', ' ').slice(0, 16)}（${snap.reason} · ${snap.txCount} 筆交易）。目前狀態會先自動保存為新快照。`,
          confirmLabel: '確認回復',
          onConfirm: async () => {
            await this.storage.createRollingSnapshot(this.state, '回復快照前自動備份');
            this.state = hydrateAndMigrateState(snap.payload);
            rebuildFinanceState(this.state);
            await this.persist();
            this.render();
            this.showToast('已成功回復至所選歷史快照');
          },
        });
      }
      return;
    }

    const forecastDaysAttr = target.closest<HTMLElement>('[data-forecast-days]')?.dataset.forecastDays;
    if (forecastDaysAttr === '30' || forecastDaysAttr === '90') {
      this.forecastDays = forecastDaysAttr === '90' ? 90 : 30;
      this.render();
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
        openAddTxSheet(this.ctx);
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
        const rows = filterDashboardTransactions(this.state, this.searchQuery, this.txPeriodSync);
        if (rows.length === 0) {
          this.showToast('目前篩選條件沒有可匯出的交易紀錄', { isError: true });
          break;
        }
        const csv = exportTransactionsCsv(rows);
        this.downloadTextFile(`tai2sou3_filtered_${getLocalDateStr()}.csv`, csv, 'text/csv;charset=utf-8');
        this.showToast(`已匯出 ${rows.length} 筆篩選流水 CSV（UTF-8 BOM，兼容 Excel）`);
        break;
      }
      case 'export-all-csv': {
        if (this.state.transactions.length === 0) {
          this.showToast('目前帳本尚無可匯出的交易紀錄', { isError: true });
          break;
        }
        const csv = exportTransactionsCsv(this.state.transactions);
        this.downloadTextFile(`tai2sou3_all_transactions_${getLocalDateStr()}.csv`, csv, 'text/csv;charset=utf-8');
        this.showToast(`已匯出全部 ${this.state.transactions.length} 筆流水 CSV（UTF-8 BOM）`);
        break;
      }
      case 'load-demo':
        this.state = buildHongKongDemoState();
        this.state.appVersion = '4.6.0 PWA';
        await this.persist('載入香港示範帳本');
        this.render(true);
        this.showToast('已載入香港全能示範帳本');
        break;
      case 'goto-import':
        this.state.onboardingCompleted = true;
        this.state.activeTab = 'settings';
        this.render(true);
        break;
      case 'open-add-account':
        openAddAccountSheet(this.ctx);
        break;
      case 'open-add-card':
        openAddCardSheet(this.ctx);
        break;
      case 'open-add-installment':
        openAddInstallmentSheet(this.ctx);
        break;
      case 'open-batch-stock-prices':
        openBatchHoldingPricesSheet(this.ctx);
        break;
      case 'open-budget-sheet':
        openBudgetAndSinkingSheet(this.ctx);
        break;
      case 'open-add-recurring':
        openRecurringSheet(this.ctx);
        break;
      case 'open-categories-sheet':
        openCategoriesManagerSheet(this.ctx);
        break;
      case 'open-tags-sheet':
        openTagsManagerSheet(this.ctx);
        break;
      case 'open-templates-sheet':
        openTemplatesManagerSheet(this.ctx);
        break;
      case 'open-brokers-sheet':
        openBrokersFeeSheet(this.ctx);
        break;
      case 'open-currencies-sheet':
        openCurrenciesSheet(this.ctx);
        break;
      case 'open-feature-toggles-sheet':
        openFeatureTogglesSheet(this.ctx);
        break;
      case 'open-duplicate-accounts-sheet':
        openDuplicateAccountsSheet(this.ctx);
        break;
      case 'open-fx-sheet':
        openFxSheet(this.ctx);
        break;
      case 'open-pin-setup':
        openPinSetupSheet(this.ctx);
        break;
      case 'open-privacy-sheet':
        openPrivacyAndLegalSheet(this.ctx);
        break;
      case 'disable-pin':
        openDisablePinSheet(this.ctx);
        break;
      case 'lock-now':
        this.lockApp();
        break;
      case 'export-encrypted-vault':
        openExportEncryptedVaultSheet(this.ctx, false);
        break;
      case 'rebind-encrypted-vault':
        openExportEncryptedVaultSheet(this.ctx, true);
        break;
      case 'export-plain-json': {
        const payload = JSON.stringify(
          { schemaVersion: this.state.schemaVersion, appVersion: this.state.appVersion, exportedAt: new Date().toISOString(), state: this.state },
          null,
          2
        );
        this.state.lastBackupAt = new Date().toISOString();
        await this.persist();
        this.downloadTextFile(`tai2sou3_backup_${getLocalDateStr()}.json`, payload, 'application/json');
        this.showToast('已匯出 JSON 備份檔案');
        break;
      }
      case 'trigger-import-vault': {
        try {
          const picked = await openVaultFromPersonalCloud();
          if (picked) {
            await handleVaultFileImport(this.ctx, picked.text);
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
      case 'clear-all-data':
        this.sheets.openConfirm({
          title: '永久清空全部帳本資料？',
          message: '清空前會自動建立本機還原點快照。確認清空後將回到空白狀態。',
          confirmLabel: '確認清空',
          danger: true,
          onConfirm: async () => {
            await this.storage.createRollingSnapshot(this.state, '清空全部資料前自動備份');
            this.state = createEmptyState();
            await this.persist(undefined, true);
            this.render(true);
            this.showToast('已清空全部資料（可隨時於本機還原點回復）');
          },
        });
        break;
    }
  }

  private showToast(msg: string, opts: { isError?: boolean; undoTxId?: string } = {}): void {
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastHost.innerHTML = `
      <div class="toast-bar ${opts.isError ? 'error' : ''}">
        <span>${escapeHtml(msg)}</span>
        ${opts.undoTxId ? `<button type="button" class="toast-undo-btn" data-undo-tx="${escapeHtml(opts.undoTxId)}">撤銷</button>` : ''}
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

  render(resetScroll = false): void {
    const savedScrollY = resetScroll ? 0 : window.scrollY;
    const showOnboarding = !this.state.onboardingCompleted && this.state.accounts.length === 0 && this.state.transactions.length === 0;
    const tab = this.state.activeTab;

    const mainHtml = showOnboarding
      ? renderOnboardingView(this.state)
      : tab === 'dashboard'
      ? renderDashboardView(this.state, {
          searchQuery: this.searchQuery,
          pageSize: this.pageSize,
          periodSync: this.txPeriodSync,
          health: this.health,
        })
      : tab === 'analytics'
      ? renderAnalyticsView(this.state, this.forecastDays)
      : tab === 'assets'
      ? renderAssetsView(this.state)
      : renderSettingsView(this.state, {
          health: this.health,
          snapshots: this.snapshots,
          canInstallPwa: this.deferredInstallPrompt !== null,
        });

    const lang = resolveLanguage(this.state.generalSettings.language);
    document.documentElement.lang = lang;

    const swUpdateBanner = this.pendingSwWorker
      ? `<div class="alert-banner info" style="margin-bottom:14px">
          <div><strong class="inline-icon-label">${svgIcon('sparkles', 'sm')}<span>${escapeHtml(t(lang, 'swUpdateTitle'))}</span></strong><div class="muted">${escapeHtml(t(lang, 'swUpdateDesc'))}</div></div>
          <button type="button" class="btn btn-primary btn-sm" data-action="apply-sw-update">${escapeHtml(t(lang, 'swUpdateBtn'))}</button>
        </div>`
      : '';

    const isDark = this.getResolvedTheme() === 'dark';
    const iconHome = svgIcon('home', 'lg');
    const iconAnalytics = svgIcon('analytics', 'lg');
    const iconAssets = svgIcon('card', 'lg');
    const iconSettings = svgIcon('settings', 'lg');
    const iconEye = svgIcon(this.state.hideBalance ? 'eyeOff' : 'eye', 'sm');
    const iconTheme = svgIcon(isDark ? 'sun' : 'moon', 'sm');
    const iconLock = svgIcon('lock', 'sm');

    const navItems: Array<[PrimaryTab, string, string]> = [
      ['dashboard', t(lang, 'navDashboard'), iconHome],
      ['analytics', t(lang, 'navAnalyticsLong'), iconAnalytics],
      ['assets', t(lang, 'navAssetsLong'), iconAssets],
      ['settings', t(lang, 'navSettingsLong'), iconSettings],
    ];

    this.root.innerHTML = `
      <div class="app-shell">
        <aside class="desktop-sidebar" aria-label="主導覽列">
          <div class="brand-lockup">
            <div class="brand-mark"><img class="brand-mark-img" src="./icons/icon-192.png" alt="LookUp$ 睇數" /></div>
            <div>
              <div class="brand-title">${escapeHtml(t(lang, 'brandTitle'))}</div>
              <div class="brand-sub">${escapeHtml(t(lang, 'brandSub'))} · v4.6</div>
            </div>
          </div>

          <button type="button" class="btn btn-block sidebar-cta" data-action="open-add-tx">${escapeHtml(t(lang, 'quickAdd'))}</button>

          <nav class="sidebar-nav" aria-label="桌面分頁切換">
            ${navItems
              .map(
                ([k, label, icon]) =>
                  `<button type="button" class="sidebar-btn ${tab === k ? 'active' : ''}" data-goto-tab="${k}" aria-current="${tab === k ? 'page' : 'false'}">${icon}<span>${escapeHtml(label)}</span></button>`
              )
              .join('')}
          </nav>

          <div class="sidebar-footer">
            <div>IndexedDB v2 本機優先 · 零追蹤</div>
            <div style="margin-top:3px">AES-256 端對端加密 · 離線 PWA</div>
          </div>
        </aside>

        <div class="app-main-wrap">
          <header class="top-header">
            <div class="brand-lockup">
              <div class="brand-mark"><img class="brand-mark-img" src="./icons/icon-192.png" alt="LookUp$ 睇數" /></div>
              <div>
                <div class="brand-title">${escapeHtml(t(lang, 'brandTitle'))}</div>
                <div class="brand-sub">${escapeHtml(t(lang, 'brandSub'))}</div>
              </div>
            </div>
            <div class="header-actions">
              <button type="button" class="icon-btn emerald-pill" data-goto-tab="analytics" title="報表與預算" aria-label="前往報表與預算">${iconAnalytics}</button>
              <button type="button" class="icon-btn ${this.state.hideBalance ? 'active' : ''}" data-action="toggle-privacy" title="隱藏或顯示資產金額" aria-label="切換資產隱私模式">${iconEye}</button>
              <button type="button" class="icon-btn" data-set-theme="${isDark ? 'light' : 'dark'}" title="切換深淺色模式" aria-label="切換深淺色主題">${iconTheme}</button>
              ${
                this.state.security.pinEnabled
                  ? `<button type="button" class="icon-btn" data-action="lock-now" title="立即上鎖" aria-label="立即鎖定帳本">${iconLock}</button>`
                  : ''
              }
            </div>
          </header>

          <main class="main-content">${swUpdateBanner}${mainHtml}</main>
        </div>

        <nav class="bottom-nav" aria-label="手機底部導覽">
          <button type="button" class="nav-item ${tab === 'dashboard' ? 'active' : ''}" data-goto-tab="dashboard" aria-label="總覽與流水">${iconHome}<span>${escapeHtml(t(lang, 'navDashboard'))}</span></button>
          <button type="button" class="nav-item ${tab === 'analytics' ? 'active' : ''}" data-goto-tab="analytics" aria-label="報表與預算">${iconAnalytics}<span>${escapeHtml(t(lang, 'navAnalytics'))}</span></button>
          <button type="button" class="nav-fab" data-action="open-add-tx" aria-label="新增記帳">+</button>
          <button type="button" class="nav-item ${tab === 'assets' ? 'active' : ''}" data-goto-tab="assets" aria-label="資產與卡股">${iconAssets}<span>${escapeHtml(t(lang, 'navAssets'))}</span></button>
          <button type="button" class="nav-item ${tab === 'settings' ? 'active' : ''}" data-goto-tab="settings" aria-label="設定與安全">${iconSettings}<span>${escapeHtml(t(lang, 'navSettings'))}</span></button>
        </nav>
      </div>
    `;

    window.scrollTo(0, savedScrollY);
  }
}
