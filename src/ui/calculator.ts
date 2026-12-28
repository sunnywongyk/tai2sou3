import { evalSafeAmountExpression, escapeHtml } from '../core/money.ts';

export class PopupCalculator {
  private expr = '';
  private originalValue = '';
  private allowNegative = false;
  private fieldTitle = '';
  private targetInput: HTMLInputElement | null = null;
  private onApply: ((val: number) => void) | null = null;
  private root: HTMLElement | null = null;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  isOpen(): boolean {
    return this.root !== null;
  }

  open(input: HTMLInputElement, onApply?: (val: number) => void): void {
    if (this.root && this.targetInput === input) return;
    if (this.root && this.targetInput && this.targetInput !== input) {
      this.close(true);
    }
    this.targetInput = input;
    this.onApply = onApply || null;
    this.allowNegative = input.dataset.allowNegative === '1';
    const raw = String(input.value || '').trim();
    this.originalValue = raw;
    // Never force users to delete a pre-filled zero before typing
    this.expr = raw === '0' || raw === '0.0' || raw === '0.00' ? '' : raw;
    const labelEl = input.closest('.field')?.querySelector<HTMLElement>('.field-label');
    this.fieldTitle = labelEl?.textContent?.trim().replace(/（點擊彈出.*）$/, '') || '';
    this.render();
    this.bindKeyboard();
  }

  close(apply = false): void {
    if (this.targetInput) {
      if (apply) {
        const trimmed = this.expr.trim();
        if (!trimmed) {
          this.targetInput.value = '';
          this.targetInput.dispatchEvent(new Event('input', { bubbles: true }));
          this.targetInput.dispatchEvent(new Event('change', { bubbles: true }));
          this.onApply?.(0);
        } else {
          const val = evalSafeAmountExpression(trimmed);
          const valid = Number.isFinite(val) && (this.allowNegative || val >= 0);
          if (valid) {
            this.targetInput.value = String(val);
            this.targetInput.dispatchEvent(new Event('input', { bubbles: true }));
            this.targetInput.dispatchEvent(new Event('change', { bubbles: true }));
            this.onApply?.(val);
          } else {
            // Never leave an unevaluated expression string behind
            this.targetInput.value = this.originalValue;
            this.targetInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      } else {
        // Cancel / Collapse restores original value cleanly (no lingering raw expression like "100+50")
        this.targetInput.value = this.originalValue;
        this.targetInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    this.unbindKeyboard();
    this.root?.remove();
    this.root = null;
    this.targetInput = null;
    this.fieldTitle = '';
    this.originalValue = '';
    this.allowNegative = false;
  }

  getExpression(): string {
    return this.expr;
  }

  press(key: string): void {
    if (key === 'C') {
      this.expr = '';
    } else if (key === 'BACK') {
      this.expr = this.expr.slice(0, -1);
    } else if (key === '=') {
      const val = evalSafeAmountExpression(this.expr);
      if (Number.isFinite(val) && (this.allowNegative || val >= 0)) this.expr = String(val);
    } else if (key === 'OK') {
      this.close(true);
      return;
    } else {
      const display = key === '*' ? '×' : key === '/' ? '÷' : key;
      const isOp = ['+', '-', '×', '÷'].includes(display);
      const currentSegment = this.expr.split(/[+\-×÷]/).pop() || '';
      if (isOp && !this.expr) {
        if (display === '-' && this.allowNegative) {
          this.expr = '-';
          this.updateScreen();
        }
        return;
      }
      if (isOp && ['+', '-', '×', '÷'].includes(this.expr.slice(-1))) {
        if (this.expr === '-' && display !== '-') return;
        this.expr = this.expr.slice(0, -1) + display;
      } else if (display === '.') {
        if (currentSegment.includes('.')) return;
        this.expr += currentSegment === '' ? '0.' : '.';
      } else if (display === '00') {
        if (currentSegment === '' || currentSegment === '0') {
          if (currentSegment === '') this.expr += '0';
          return;
        }
        this.expr += '00';
      } else if (/^[0-9]$/.test(display) && currentSegment === '0') {
        this.expr = this.expr.slice(0, -1) + display;
      } else {
        this.expr += display;
      }
    }
    // Live-update input only with evaluated numeric value when safe, keeping raw expression on calc screen
    if (this.targetInput) {
      if (!this.expr.trim()) {
        this.targetInput.value = '';
      } else {
        const evalNow = evalSafeAmountExpression(this.expr);
        if (Number.isFinite(evalNow) && (this.allowNegative || evalNow >= 0)) {
          this.targetInput.value = String(evalNow);
          this.targetInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    }
    this.updateScreen();
  }

  private bindKeyboard(): void {
    this.unbindKeyboard();
    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.root) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.close(true);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        this.press('BACK');
      } else if (/^[0-9.+\-*/]$/.test(e.key)) {
        e.preventDefault();
        this.press(e.key);
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  private unbindKeyboard(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
  }

  private updateScreen(): void {
    if (!this.root) return;
    const exprEl = this.root.querySelector<HTMLElement>('[data-calc-expr]');
    const resEl = this.root.querySelector<HTMLElement>('[data-calc-res]');
    if (exprEl) exprEl.textContent = this.expr || ' ';
    const val = this.expr.trim() ? evalSafeAmountExpression(this.expr) : NaN;
    const valid = Number.isFinite(val) && (this.allowNegative || val >= 0);
    if (resEl) {
      resEl.textContent = valid
        ? `= ${val.toLocaleString('en-HK', { minimumFractionDigits: 0, maximumFractionDigits: 4 })}`
        : '—';
    }
  }

  private render(): void {
    this.root?.remove();
    const wrap = document.createElement('div');
    wrap.className = 'calc-backdrop';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', '金額小算盤');
    const keys: Array<[string, string, string]> = [
      ['C', 'C', 'op'], ['BACK', '⌫', 'op'], ['/', '÷', 'op'], ['*', '×', 'op'],
      ['7', '7', ''], ['8', '8', ''], ['9', '9', ''], ['-', '−', 'op'],
      ['4', '4', ''], ['5', '5', ''], ['6', '6', ''], ['+', '+', 'op'],
      ['1', '1', ''], ['2', '2', ''], ['3', '3', ''], ['=', '=', 'op'],
      ['0', '0', ''], ['00', '00', ''], ['.', '.', ''], ['OK', '確定', 'confirm'],
    ];

    const headerTitle = this.fieldTitle
      ? `小算盤 · ${this.fieldTitle}${this.allowNegative ? '（支援負數）' : ''}`
      : '小算盤（支援鍵盤與算式）';

    wrap.innerHTML = `
      <div class="calc-sheet">
        <div class="row-between" style="margin-bottom:10px;gap:8px">
          <strong style="font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(headerTitle)}</strong>
          <button type="button" class="btn btn-secondary btn-sm" data-calc-close aria-label="取消並關閉小算盤">取消</button>
        </div>
        <div class="calc-screen">
          <div class="calc-expr" data-calc-expr>${escapeHtml(this.expr || ' ')}</div>
          <div class="calc-result tabular-nums" data-calc-res>—</div>
        </div>
        <div class="calc-grid">
          ${keys
            .map(
              ([k, label, cls]) =>
                `<button type="button" class="calc-key ${cls}" data-calc-key="${escapeHtml(k)}" aria-label="${escapeHtml(label)}">${escapeHtml(label)}</button>`
            )
            .join('')}
        </div>
      </div>
    `;

    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) {
        this.close(true);
        return;
      }
      const target = e.target as HTMLElement;
      if (target.closest('[data-calc-close]')) {
        this.close(false);
        return;
      }
      const btn = target.closest<HTMLElement>('[data-calc-key]');
      if (btn) this.press(btn.dataset.calcKey || '');
    });

    document.body.appendChild(wrap);
    this.root = wrap;
    this.updateScreen();
  }
}
