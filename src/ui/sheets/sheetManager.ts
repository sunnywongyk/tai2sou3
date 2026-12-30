import type { LedgerState, ThemeMode } from '../../types/ledger.ts';
import type { LedgerStorage } from '../../core/storage.ts';
import type { PopupCalculator } from '../calculator.ts';
import { escapeHtml } from '../../core/money.ts';
import { localizeElementTreeForEnglish, localizeTextForEnglish } from '../../core/i18n.ts';
import { svgIcon } from '../icons.ts';

export interface ConfirmSheetOpts {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

export interface AppContext {
  getState: () => LedgerState;
  setState: (next: LedgerState) => void;
  persist: (snapshotReason?: string, allowEmptyOverwrite?: boolean) => Promise<void>;
  render: () => void;
  showToast: (msg: string, opts?: { isError?: boolean; undoTxId?: string }) => void;
  openSheet: (
    title: string,
    bodyHtml: string,
    onMount?: (panel: HTMLElement) => void,
    headerActionsHtml?: string
  ) => void;
  closeSheet: () => void;
  openConfirmSheet: (opts: ConfirmSheetOpts) => void;
  calc: PopupCalculator;
  storage: LedgerStorage;
  applyTheme: (mode: ThemeMode) => void;
  downloadTextFile: (filename: string, content: string, mime: string) => void;
  navigateToAccountLedger: (accountRef: string) => void;
  openQuickTx: (preset: {
    mode: 'transfer' | 'repay' | 'cashout';
    accountId?: string;
    cardId?: string;
    inAccountFx?: boolean;
  }) => void;
  triggerCardReminder: (cardId: string) => Promise<void>;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export class SheetManager {
  private activeSheet: HTMLElement | null = null;
  private previousFocused: HTMLElement | null = null;
  private previousBodyOverflow = '';
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private onBeforeClose: () => void;
  private calc?: PopupCalculator;

  constructor(onBeforeClose: () => void, calc?: PopupCalculator) {
    this.onBeforeClose = onBeforeClose;
    this.calc = calc;
  }

  isOpen(): boolean {
    return this.activeSheet !== null;
  }

  open(
    title: string,
    bodyHtml: string,
    onMount?: (panel: HTMLElement) => void,
    headerActionsHtml?: string
  ): void {
    this.close();
    this.previousFocused = document.activeElement as HTMLElement | null;
    this.previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const isEn = document.documentElement.lang === 'en';
    const displayTitle = isEn ? localizeTextForEnglish(title) : title;

    const backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', displayTitle);
    backdrop.innerHTML = `
      <div class="sheet-panel" tabindex="-1">
        <div class="sheet-grab-wrap" aria-hidden="true"><span class="sheet-grab-handle"></span></div>
        <div class="sheet-header">
          <h2 class="sheet-title">${escapeHtml(displayTitle)}</h2>
          <div class="row-gap" style="gap:8px;flex-shrink:0">
            ${headerActionsHtml || ''}
            <button type="button" class="icon-btn" data-sheet-close aria-label="${isEn ? 'Close dialog' : '關閉視窗'}">${svgIcon('close', 'sm')}</button>
          </div>
        </div>
        <div class="sheet-body">${bodyHtml}</div>
      </div>
    `;
    let allowFocusCalc = false;
    backdrop.addEventListener('pointerdown', (e) => {
      if (!this.calc) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const calcInput = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-open-calc]');
      if (calcInput && !calcInput.readOnly && !calcInput.disabled) {
        e.preventDefault();
        this.calc.open(calcInput);
      }
    });
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || (e.target as HTMLElement).closest('[data-sheet-close]')) {
        this.close();
        return;
      }
      if (this.calc) {
        const calcInput = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-open-calc]');
        if (calcInput && !calcInput.readOnly && !calcInput.disabled) {
          this.calc.open(calcInput);
        }
      }
    });
    backdrop.addEventListener('focusin', (e) => {
      if (!allowFocusCalc || !this.calc) return;
      const calcInput = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-open-calc]');
      if (calcInput && !calcInput.readOnly && !calcInput.disabled) {
        this.calc.open(calcInput);
      }
    });
    document.body.appendChild(backdrop);
    this.activeSheet = backdrop;
    onMount?.(backdrop);
    if (isEn) {
      localizeElementTreeForEnglish(backdrop);
    }

    // Accessible Focus Trap: focus the dialog container itself (WAI-ARIA Dialog pattern)
    // so iOS/Android never auto-opens the virtual keyboard or native <select> picker on sheet open.
    const panel = backdrop.querySelector<HTMLElement>('.sheet-panel');
    const sheetBody = backdrop.querySelector<HTMLElement>('.sheet-body');
    const getFocusable = () =>
      Array.from(panel?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) || []).filter(
        (el) => el.offsetParent !== null
      );

    // Mobile Pull-to-Dismiss gesture on grab handle / header (or top of body when scrollTop === 0)
    if (panel) {
      let dragStartY = 0;
      let dragStartX = 0;
      let dragActive = false;
      let lastDy = 0;

      panel.addEventListener(
        'touchstart',
        (e: TouchEvent) => {
          dragActive = false;
          lastDy = 0;
          if (e.touches.length !== 1) return;
          const target = e.target as HTMLElement | null;
          if (!target) return;
          const onHandleOrHeader = Boolean(target.closest('.sheet-grab-wrap, .sheet-header'));
          const atBodyTop = !sheetBody || sheetBody.scrollTop <= 1;
          if (!onHandleOrHeader && (!atBodyTop || target.closest('input, select, textarea, button'))) return;
          if (onHandleOrHeader && target.closest('button')) return;
          dragStartY = e.touches[0].clientY;
          dragStartX = e.touches[0].clientX;
          dragActive = true;
        },
        { passive: true }
      );

      panel.addEventListener(
        'touchmove',
        (e: TouchEvent) => {
          if (!dragActive || e.touches.length !== 1) return;
          const dy = e.touches[0].clientY - dragStartY;
          const dx = e.touches[0].clientX - dragStartX;
          if (dy <= 0 || Math.abs(dx) > dy * 0.85) {
            if (lastDy === 0) dragActive = false;
            return;
          }
          lastDy = dy;
          panel.style.transition = 'none';
          panel.style.transform = `translateY(${Math.min(dy, 260)}px)`;
        },
        { passive: true }
      );

      const finishDrag = () => {
        if (!dragActive) return;
        dragActive = false;
        if (lastDy >= 84) {
          this.close();
        } else {
          panel.style.transition = 'transform 180ms ease';
          panel.style.transform = '';
        }
        lastDy = 0;
      };
      panel.addEventListener('touchend', finishDrag, { passive: true });
      panel.addEventListener('touchcancel', finishDrag, { passive: true });
    }

    panel?.focus({ preventScroll: true });
    queueMicrotask(() => {
      allowFocusCalc = true;
    });

    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.activeSheet) return;
      if (e.key === 'Escape') {
        // Let PopupCalculator handle Escape first if open
        if (document.querySelector('.calc-backdrop')) return;
        e.preventDefault();
        this.close();
        return;
      }
      if (e.key === 'Tab') {
        const list = getFocusable();
        if (list.length === 0) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (e.shiftKey) {
          if (
            document.activeElement === first ||
            document.activeElement === panel ||
            !panel?.contains(document.activeElement)
          ) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !panel?.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  openConfirm(opts: ConfirmSheetOpts): void {
    const isEn = typeof document !== 'undefined' && document.documentElement.lang === 'en';
    this.open(
      opts.title,
      `
        <div class="stack-md">
          <p style="margin:0;font-size:14px;color:var(--text-secondary)">${escapeHtml(opts.message)}</p>
          <div class="form-grid-2">
            <button type="button" class="btn btn-secondary" data-sheet-close>${isEn ? 'Cancel' : '取消'}</button>
            <button type="button" class="btn ${opts.danger ? 'btn-danger' : 'btn-primary'}" data-confirm-go>${escapeHtml(opts.confirmLabel)}</button>
          </div>
        </div>
      `,
      (panel) => {
        panel.querySelector('[data-confirm-go]')?.addEventListener('click', async () => {
          this.close();
          await opts.onConfirm();
        });
      }
    );
  }

  close(): void {
    this.onBeforeClose();
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
    if (this.activeSheet) {
      document.body.style.overflow = this.previousBodyOverflow;
    }
    this.activeSheet?.remove();
    this.activeSheet = null;
    if (
      this.previousFocused &&
      document.contains(this.previousFocused) &&
      !['INPUT', 'SELECT', 'TEXTAREA'].includes(this.previousFocused.tagName)
    ) {
      this.previousFocused.focus({ preventScroll: true });
    }
    this.previousFocused = null;
  }
}
