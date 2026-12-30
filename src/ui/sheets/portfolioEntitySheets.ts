import type { AppContext } from './sheetManager.ts';
import {
  resolveLanguage,
  tr,
} from '../../core/i18n.ts';
import {
  createUniqueId,
  escapeHtml,
  financeMoney,
  getCurrencyRate,
  getLocalDateStr,
  parseFormAmount,
} from '../../core/money.ts';
import {
  commitTransaction,
  getAccountCurrencies,
  isFeatureEnabled,
  isMultiCurrencyAccount,
  settleMaturedDeposit,
  updateHoldingPrice,
} from '../../core/ledger.ts';
import { sortAccountsByType } from '../../core/accountCatalog.ts';
import { normalizeTicker, rememberStockName } from '../../core/stocks.ts';
import { fetchLiveStockQuote, fetchLiveStockQuotes } from '../../core/liveQuotes.ts';
import { computeReconcileSummary, createCalibrationTransaction } from '../../core/reconcile.ts';
import { buildAppNotifications } from '../../core/notifications.ts';
import type { StorageHealthReport } from '../../core/storage.ts';
import { svgIcon } from '../icons.ts';

export function openEditHoldingSheet(ctx: AppContext, ticker: string, accountId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const h = s.holdings.find((x) => x.ticker === ticker && x.accountId === accountId);
  if (!h) return;
  const isForeign = h.currency !== 'HKD';
  const defaultFx = Number(h.costBasisFxRate || getCurrencyRate(h.currency, s.fxRates, s.fxManualOverrides) || 1);

  ctx.openSheet(
    tr(lang, `管理證券持倉 · ${h.ticker}`, `Manage Holding · ${h.ticker}`),
    `
      <div class="sheet-quick-actions">
        <div class="sheet-quick-primary">
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-update-price>${tr(lang, '更新現價', 'Update Price')}</button>
          <button type="button" class="btn btn-sm btn-secondary" data-sheet-stock-split>${tr(lang, '拆股／合股', 'Stock Split')}</button>
          <button type="button" class="btn btn-sm btn-danger-soft" data-sheet-zero-holding>${tr(lang, '歸零', 'Zero Out')}</button>
        </div>
      </div>

      <form id="sheet-edit-holding-form" class="stack-sm">
        <label class="field">
          <span class="field-label">${tr(lang, '股票名稱', 'Stock Name')}</span>
          <input class="input" name="name" value="${escapeHtml(h.name || h.ticker)}" required />
        </label>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '持股數量', 'Shares Held')}</span>
            <input class="input tabular-nums" name="shares" type="text" inputmode="none" data-open-calc placeholder="100" value="${h.shares > 0 ? h.shares : ''}" required />
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, `每股平均成本（${escapeHtml(h.currency)}）`, `Avg Cost per Share (${escapeHtml(h.currency)})`)}</span>
            <input class="input tabular-nums" name="avgCost" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${(h.weightedAvgCost ?? h.avgCost) > 0 ? (h.weightedAvgCost ?? h.avgCost) : ''}" required />
          </label>
        </div>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, `現價（${escapeHtml(h.currency)}）`, `Current Price (${escapeHtml(h.currency)})`)}</span>
            <input class="input tabular-nums" name="currentPrice" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${h.currentPrice > 0 ? h.currentPrice : ''}" required />
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, `購入時匯率（HKD / ${escapeHtml(h.currency)}）`, `Cost Basis FX Rate (HKD / ${escapeHtml(h.currency)})`)}</span>
            <input class="input tabular-nums" name="fxRate" type="number" step="0.0001" min="0.0001" value="${defaultFx.toFixed(4)}" ${isForeign ? '' : 'readonly'} required />
          </label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '調整生效日期', 'Effective Date')}</span>
          <input class="input" name="date" type="date" value="${getLocalDateStr()}" required />
        </label>
        <p class="muted" style="margin:0">
          ${tr(lang, '儲存會建立一筆可追溯的「持倉調整」紀錄（不影響銀行現金，亦不會刪除過去股票交易）；日後如刪除該筆調整紀錄，即可回復先前重播結果。', 'Saving creates a traceable holding adjustment entry without affecting cash balances or deleting past trades. Deleting the adjustment later restores prior state.')}
        </p>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '儲存持倉調整', 'Save Holding Adjustment')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector('[data-sheet-update-price]')?.addEventListener('click', () => {
        openUpdateHoldingPriceSheet(ctx, h.ticker, h.accountId);
      });
      panel.querySelector('[data-sheet-stock-split]')?.addEventListener('click', () => {
        openStockSplitSheet(ctx, h.ticker, h.accountId);
      });
      panel.querySelector('[data-sheet-zero-holding]')?.addEventListener('click', () => {
        ctx.openConfirmSheet({
          title: tr(lang, `確認將「${h.ticker}」持倉歸零？`, `Zero out "${h.ticker}" position?`),
          message: tr(
            lang,
            '此操作屬於帳面持倉調整，不會把任何金額加回銀行或證券戶口；原交易歷史會完整保留。',
            'This is a book-only holding adjustment. No cash is returned to any account, and trade history is preserved.'
          ),
          confirmLabel: tr(lang, '確認歸零', 'Confirm Zero Out'),
          danger: true,
          onConfirm: async () => {
            const cur = ctx.getState().holdings.find((x) => x.ticker === h.ticker && x.accountId === h.accountId);
            if (!cur) return;
            const res = commitTransaction(ctx.getState(), {
              id: createUniqueId('txadj'),
              date: getLocalDateStr(),
              type: 'holding_adjustment',
              stockAction: 'adjust',
              ticker: cur.ticker,
              accountId: cur.accountId,
              stockName: cur.name,
              targetShares: 0,
              targetAvgCost: 0,
              targetCurrentPrice: cur.currentPrice,
              targetCostBasisHKD: 0,
              targetFxRate: cur.costBasisFxRate,
              currency: cur.currency,
              amountHKD: 0,
              title: tr(lang, `持倉歸零：${cur.ticker}`, `Zero out holding: ${cur.ticker}`),
              category: '持倉調整',
            });
            if (res.ok) {
              await ctx.persist();
              ctx.render();
              ctx.showToast(tr(lang, `已將 ${cur.ticker} 調整為零股數`, `Adjusted ${cur.ticker} to 0 shares`));
            } else {
              ctx.showToast(res.error || tr(lang, '歸零失敗', 'Failed to zero out holding'), { isError: true });
            }
          },
        });
      });

      panel.querySelector<HTMLFormElement>('#sheet-edit-holding-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const name = String(fd.get('name') || h.name || h.ticker).trim();
        rememberStockName(ctx.getState(), h.ticker, name);
        const targetShares = Math.max(0, parseFormAmount(fd.get('shares'), 0, { precision: 6 }));
        const targetAvgCost = Math.max(0, parseFormAmount(fd.get('avgCost'), 0, { precision: 6 }));
        const targetCurrentPrice = Math.max(0.0001, parseFormAmount(fd.get('currentPrice'), h.currentPrice || targetAvgCost, { precision: 6 }));
        const targetFxRate = isForeign ? Math.max(0.0001, parseFormAmount(fd.get('fxRate'), defaultFx, { precision: 6 })) : 1;
        const targetCostBasisHKD = financeMoney(targetShares * targetAvgCost * targetFxRate);
        const res = commitTransaction(ctx.getState(), {
          id: createUniqueId('txadj'),
          date: String(fd.get('date') || getLocalDateStr()),
          type: 'holding_adjustment',
          stockAction: 'adjust',
          ticker: h.ticker,
          accountId: h.accountId,
          stockName: name,
          targetShares,
          targetAvgCost,
          targetCurrentPrice,
          targetCostBasisHKD,
          targetFxRate,
          currency: h.currency,
          costBasisSource: 'user_adjusted',
          amountHKD: 0,
          title: tr(
            lang,
            `編輯持倉：${h.ticker} (${targetShares} 股 @ ${h.currency} ${targetAvgCost})`,
            `Adjust holding: ${h.ticker} (${targetShares} sh @ ${h.currency} ${targetAvgCost})`
          ),
          category: '持倉調整',
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '持倉調整失敗', 'Holding adjustment failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已更新「${h.ticker}」持倉（${targetShares} 股 · 均價 ${h.currency} ${targetAvgCost}）`,
            `Updated "${h.ticker}" (${targetShares} shares · Avg ${h.currency} ${targetAvgCost})`
          )
        );
      });
    }
  );
}

export function openUpdateHoldingPriceSheet(ctx: AppContext, ticker: string, accountId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const h = s.holdings.find((x) => x.ticker === ticker && x.accountId === accountId);
  if (!h) return;
  const allowLiveQuotes = isFeatureEnabled(s, 'liveStockQuotes');
  let fetchedPrevClose: number | undefined;
  let fetchedQuoteUpdatedAt: string | undefined;

  ctx.openSheet(
    tr(lang, `更新現價 · ${h.name} (${h.ticker})`, `Update Price · ${h.name} (${h.ticker})`),
    `
      <form id="sheet-price-form" class="stack-md">
        <div class="field">
          <div class="row-between" style="gap:6px">
            <span class="field-label">${tr(lang, `最新市價（${escapeHtml(h.currency)}）`, `Latest Market Price (${escapeHtml(h.currency)})`)}</span>
            ${allowLiveQuotes ? `<button type="button" class="btn btn-sm btn-secondary" data-fetch-single-quote>${svgIcon('refresh', 'xs')}<span>${tr(lang, '自動抓取現價', 'Fetch Live Price')}</span></button>` : ''}
          </div>
          <input class="input input-lg tabular-nums" name="price" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${h.currentPrice > 0 ? h.currentPrice : ''}" required />
        </div>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '更新市價與浮盈', 'Update Price & P&L')}</button>
      </form>
    `,
    (panel) => {
      const priceInput = panel.querySelector<HTMLInputElement>('input[name="price"]')!;
      panel.querySelector<HTMLButtonElement>('[data-fetch-single-quote]')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        const quote = await fetchLiveStockQuote(h.ticker);
        btn.disabled = false;
        if (quote && quote.price > 0) {
          priceInput.value = String(quote.price);
          fetchedPrevClose = quote.prevClose;
          fetchedQuoteUpdatedAt = new Date().toISOString();
          ctx.showToast(
            tr(
              lang,
              `已抓取 ${h.ticker} 最新市價：${h.currency} ${quote.price}`,
              `Fetched ${h.ticker} price: ${h.currency} ${quote.price}`
            )
          );
        } else {
          ctx.showToast(
            tr(
              lang,
              `未能自動抓取 ${h.ticker} 報價，請手動輸入`,
              `Unable to fetch quote for ${h.ticker}; please enter manually`
            ),
            { isError: true }
          );
        }
      });

      panel.querySelector<HTMLFormElement>('#sheet-price-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const price = parseFormAmount(new FormData(ev.target as HTMLFormElement).get('price'), 0, { precision: 6 });
        const res = updateHoldingPrice(ctx.getState(), ticker, accountId, price, {
          prevClose: fetchedPrevClose,
          quoteUpdatedAt: fetchedQuoteUpdatedAt || new Date().toISOString(),
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '更新失敗', 'Update failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(lang, `已更新 ${ticker} 現價為 ${h.currency} ${price}`, `Updated ${ticker} price to ${h.currency} ${price}`)
        );
      });
    }
  );
}

export function openStockSplitSheet(ctx: AppContext, ticker: string, accountId: string): void {
  const lang = resolveLanguage(ctx.getState().generalSettings?.language);
  ctx.openSheet(
    tr(lang, `拆股／合股公司行動 · ${ticker}`, `Stock Split / Consolidation · ${ticker}`),
    `
      <form id="sheet-split-form" class="stack-md">
        <label class="field">
          <span class="field-label">${tr(lang, '拆股倍數（例：1 拆 10 填 10；10 合 1 填 0.1）', 'Split Ratio (e.g. 10 for 10-for-1 split; 0.1 for 1-for-10 reverse split)')}</span>
          <input class="input tabular-nums" name="ratio" type="text" inputmode="none" data-open-calc placeholder="10" value="10" required />
        </label>
        <label class="field">
          <span class="field-label">${tr(lang, '生效日期', 'Effective Date')}</span>
          <input class="input" name="date" type="date" value="${getLocalDateStr()}" required />
        </label>
        <p class="muted" style="margin:0">${tr(lang, '總持股成本與現金不變，系統會自動按比例重算股數、會計均價及攤薄回本價。', 'Total cost basis and cash remain unchanged; share count, average cost, and breakeven price recalculate proportionally.')}</p>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '套用拆股／合股', 'Apply Split / Consolidation')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-split-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const ratio = parseFormAmount(fd.get('ratio'), 0, { precision: 6 });
        const res = commitTransaction(ctx.getState(), {
          id: createUniqueId('txsplit'),
          date: String(fd.get('date') || getLocalDateStr()),
          type: 'stock_split',
          stockAction: 'split',
          ticker,
          accountId,
          splitRatio: ratio,
          amountHKD: 0,
          title: tr(
            lang,
            `公司行動：${ticker} (${ratio >= 1 ? `1拆${ratio}` : `合股×${ratio}`})`,
            `Corporate action: ${ticker} (${ratio >= 1 ? `${ratio}:1 split` : `consolidate ×${ratio}`})`
          ),
          category: '投資',
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '拆股失敗', 'Stock split failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(lang, `已為 ${ticker} 套用 ×${ratio} 拆股／合股調整`, `Applied ×${ratio} split adjustment to ${ticker}`)
        );
      });
    }
  );
}

export function openBatchHoldingPricesSheet(ctx: AppContext): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const active = s.holdings.filter((h) => h.shares > 0);
  if (active.length === 0) {
    ctx.showToast(tr(lang, '目前未有持股倉位', 'No active stock holdings'), { isError: true });
    return;
  }
  const allowLiveQuotes = isFeatureEnabled(s, 'liveStockQuotes');
  const fetchedPrevCloseMap = new Map<string, number>();

  ctx.openSheet(
    tr(lang, `批次更新全部持股現價（${active.length} 隻）`, `Batch Update Stock Prices (${active.length})`),
    `
      <form id="sheet-batch-prices-form" class="stack-md">
        <div class="row-between" style="flex-wrap:wrap;gap:8px">
          <p class="muted" style="margin:0;flex:1">${
            allowLiveQuotes
              ? tr(lang, '可一鍵自動抓取港／美／A 股最新市價，或逐隻微調後儲存。', 'Fetch live prices for HK/US/A-share holdings in one tap, or adjust manually before saving.')
              : tr(lang, '逐隻填入最新市價後按下方儲存（即時自動報價已於設定關閉）。', 'Enter latest market prices below and save (live auto-quotes are disabled in Settings).')
          }</p>
          ${allowLiveQuotes ? `<button type="button" class="btn btn-sm btn-secondary" data-batch-auto-fetch>${svgIcon('refresh', 'xs')}<span>${tr(lang, '自動抓取現價', 'Fetch Live Prices')}</span></button>` : ''}
        </div>
        <div class="stack-sm">
          ${active
            .map((h, idx) => {
              const brokerName = s.accounts.find((a) => a.id === h.accountId)?.name || '';
              return `
            <div class="row-between card" style="padding:10px 12px;gap:10px">
              <div style="min-width:0;flex:1">
                <div class="row-gap" style="gap:6px;flex-wrap:wrap">
                  <strong style="font-size:13px">${escapeHtml(h.ticker)}</strong>
                  ${brokerName ? `<span class="badge" style="font-size:10.5px">${escapeHtml(brokerName)}</span>` : ''}
                </div>
                <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(h.name)} · ${h.shares} ${tr(lang, '股', 'sh')} (${escapeHtml(h.currency)})</div>
              </div>
              <input class="input tabular-nums" style="width:120px;flex-shrink:0" name="hp_${idx}" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${h.currentPrice > 0 ? h.currentPrice : ''}" required />
            </div>`;
            })
            .join('')}
        </div>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '確認更新全部市價', 'Update All Prices')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLButtonElement>('[data-batch-auto-fetch]')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        ctx.showToast(tr(lang, '正在抓取全部持股最新市價…', 'Fetching live quotes for all holdings...'));
        const res = await fetchLiveStockQuotes(
          active.map((h) => h.ticker),
          globalThis.fetch,
          { bypassCache: true }
        );
        btn.disabled = false;
        let filled = 0;
        active.forEach((h, idx) => {
          const norm = normalizeTicker(h.ticker);
          const q = res.quotes.get(norm);
          const inp = panel.querySelector<HTMLInputElement>(`input[name="hp_${idx}"]`);
          if (q && q.price > 0 && inp) {
            inp.value = String(q.price);
            if (q.prevClose && q.prevClose > 0) fetchedPrevCloseMap.set(norm, q.prevClose);
            filled++;
          }
        });
        if (filled > 0) {
          ctx.showToast(
            res.unsupported.length > 0
              ? tr(
                  lang,
                  `已填入 ${filled} 隻最新市價（${res.unsupported.join('、')} 請手動輸入），按下方確認儲存`,
                  `Filled ${filled} live price(s) (enter ${res.unsupported.join(', ')} manually), then tap Update All Prices`
                )
              : tr(
                  lang,
                  `已自動填入 ${filled} 隻最新市價，請按下方「確認更新全部市價」儲存`,
                  `Filled ${filled} live price(s) — tap "Update All Prices" below to save`
                )
          );
        } else {
          ctx.showToast(res.networkError || tr(lang, '未能自動取得報價，請手動輸入', 'Unable to fetch quotes; please enter manually'), {
            isError: true,
          });
        }
      });

      panel.querySelector<HTMLFormElement>('#sheet-batch-prices-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        let updated = 0;
        const nowIso = new Date().toISOString();
        active.forEach((h, idx) => {
          const nextPrice = parseFormAmount(fd.get(`hp_${idx}`), 0, { precision: 6 });
          const prevClose = fetchedPrevCloseMap.get(normalizeTicker(h.ticker));
          if (Number.isFinite(nextPrice) && nextPrice > 0 && (nextPrice !== h.currentPrice || prevClose != null)) {
            const res = updateHoldingPrice(ctx.getState(), h.ticker, h.accountId, nextPrice, {
              prevClose,
              quoteUpdatedAt: nowIso,
            });
            if (res.ok) updated++;
          }
        });
        if (updated > 0) {
          ctx.getState().stockQuotesUpdatedAt = nowIso;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          updated > 0
            ? tr(lang, `已批次更新 ${updated} 隻持股最新市價與浮盈`, `Updated prices & P&L for ${updated} holding(s)`)
            : tr(lang, '未偵測到股價變動', 'No price changes detected')
        );
      });
    }
  );
}

export function openReconcileSheet(ctx: AppContext, accountRef: string, targetCurrency?: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const isCard = accountRef.startsWith('card:');
  const id = accountRef.slice(isCard ? 5 : 4);
  const acc = !isCard ? s.accounts.find((a) => a.id === id) : undefined;
  const multiCcys = acc && isMultiCurrencyAccount(acc) ? getAccountCurrencies(acc) : [];
  const selectedCcy =
    targetCurrency && multiCcys.includes(targetCurrency.toUpperCase())
      ? targetCurrency.toUpperCase()
      : undefined;
  const rec = computeReconcileSummary(s, accountRef, undefined, selectedCcy);
  const ccy = rec.currency || 'HKD';
  const unreconciledTxs = s.transactions
    .filter((tx) => {
      if (tx.reconciled) return false;
      return (
        tx.accountRef === accountRef ||
        (isCard && tx.cardId === id) ||
        (!isCard && (tx.fromAccountId === id || tx.toAccountId === id || tx.destinationAccountId === id))
      );
    })
    .slice(0, 30);

  ctx.openSheet(
    tr(lang, '月結單對帳與餘額校準', 'Statement Reconciliation & Calibration'),
    `
      <div class="stack-md">
        ${
          multiCcys.length > 1
            ? `<div class="stack-sm">
                <span class="field-label" style="margin:0">${tr(lang, '選擇對帳幣種子倉', 'Select Currency Pocket to Reconcile')}</span>
                <div class="seg-tabs" style="width:100%;flex-wrap:wrap">
                  ${multiCcys
                    .map(
                      (code) =>
                        `<button type="button" class="seg-tab ${code === ccy ? 'active' : ''}" data-reconcile-ccy="${escapeHtml(code)}" style="flex:1">${escapeHtml(code)}</button>`
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
        <div class="card" style="background:var(--bg-surface-muted);padding:12px">
          <div class="row-between"><span>${tr(lang, '帳面結餘', 'Book Balance')} (${escapeHtml(ccy)})</span><strong class="tabular-nums">${escapeHtml(ccy)} ${rec.bookBalanceHKD.toFixed(2)}</strong></div>
          <div class="row-between muted" style="margin-top:4px"><span>${tr(lang, `已核對 ${rec.reconciledCount} 筆`, `Reconciled: ${rec.reconciledCount}`)}</span><span>${tr(lang, `未對帳 ${rec.unreconciledCount} 筆`, `Unreconciled: ${rec.unreconciledCount}`)}</span></div>
        </div>

        ${
          unreconciledTxs.length > 0
            ? `<div class="stack-sm" style="padding-bottom:10px;border-bottom:1px solid var(--border-subtle)">
                <div class="row-between">
                  <strong style="font-size:13px">${tr(lang, `批量勾選未對帳流水（${unreconciledTxs.length} 筆）`, `Select Unreconciled Transactions (${unreconciledTxs.length})`)}</strong>
                  <button type="button" class="btn btn-sm btn-secondary" data-batch-select-all>${tr(lang, '全選', 'Select All')}</button>
                </div>
                <div class="stack-sm" style="max-height:200px;overflow-y:auto;padding-right:2px">
                  ${unreconciledTxs
                    .map(
                      (t) => `
                    <label class="row-between card" style="padding:8px 10px;cursor:pointer;gap:8px;font-size:12.5px">
                      <span class="row-gap" style="min-width:0">
                        <input type="checkbox" data-batch-rec-tx="${escapeHtml(t.id)}" />
                        <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(t.date)} · ${escapeHtml(t.title)}</span>
                      </span>
                      <strong class="tabular-nums" style="flex-shrink:0">$${t.amountHKD.toFixed(2)}</strong>
                    </label>`
                    )
                    .join('')}
                </div>
                <button type="button" class="btn btn-secondary btn-block" data-batch-mark-reconciled>${tr(lang, '標記已勾選為「已核對」', 'Mark Selected as Reconciled')}</button>
              </div>`
            : ''
        }

        <form id="sheet-reconcile-form" class="stack-sm">
          <label class="field">
            <span class="field-label">${tr(lang, `銀行／信用卡／貸款月結單實際餘額 (${escapeHtml(ccy)}，支援負數)`, `Actual Statement Balance (${escapeHtml(ccy)}, negative allowed)`)}</span>
            <input class="input tabular-nums" name="stmtBalance" type="text" inputmode="none" data-open-calc data-allow-negative="1" required placeholder="${rec.bookBalanceHKD.toFixed(2)}" />
          </label>
          <p class="muted" style="margin:0">${tr(lang, `儲存後會按原幣 (${escapeHtml(ccy)}) 自動建立「對帳餘額校準」紀錄並標記已核對，令帳面與結單完全吻合，且不會污染本月支出與預算統計。`, `Creates a reconciled balance calibration entry in ${escapeHtml(ccy)} to match your statement without affecting monthly spend or budget stats.`)}</p>
          <button type="submit" class="btn btn-primary btn-block">${tr(lang, `確認校準 ${escapeHtml(ccy)} 餘額`, `Calibrate ${escapeHtml(ccy)} Balance`)}</button>
        </form>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-reconcile-ccy]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openReconcileSheet(ctx, accountRef, btn.dataset.reconcileCcy || ccy);
        });
      });

      panel.querySelector('[data-batch-select-all]')?.addEventListener('click', () => {
        const boxes = Array.from(panel.querySelectorAll<HTMLInputElement>('[data-batch-rec-tx]'));
        const allChecked = boxes.every((b) => b.checked);
        boxes.forEach((b) => {
          b.checked = !allChecked;
        });
      });

      panel.querySelector('[data-batch-mark-reconciled]')?.addEventListener('click', async () => {
        const checkedIds = Array.from(panel.querySelectorAll<HTMLInputElement>('[data-batch-rec-tx]:checked'))
          .map((b) => b.dataset.batchRecTx || '')
          .filter(Boolean);
        if (checkedIds.length === 0) {
          ctx.showToast(tr(lang, '請先勾選最少一筆待核對交易', 'Please select at least one transaction to reconcile'), {
            isError: true,
          });
          return;
        }
        const idSet = new Set(checkedIds);
        const nowIso = new Date().toISOString();
        for (const tx of ctx.getState().transactions) {
          if (idSet.has(tx.id)) {
            tx.reconciled = true;
            tx.updatedAt = nowIso;
          }
        }
        await ctx.persist();
        ctx.render();
        openReconcileSheet(ctx, accountRef, ccy);
        ctx.showToast(
          tr(lang, `已批量標記 ${checkedIds.length} 筆交易為「已核對」`, `Marked ${checkedIds.length} transaction(s) as reconciled`)
        );
      });

      panel.querySelector<HTMLFormElement>('#sheet-reconcile-form')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const val = parseFormAmount(new FormData(ev.target as HTMLFormElement).get('stmtBalance'), NaN, { allowNegative: true });
        if (!Number.isFinite(val)) {
          ctx.showToast(tr(lang, '請輸入有效的月結單餘額', 'Please enter a valid statement balance'), { isError: true });
          return;
        }
        const res = createCalibrationTransaction(
          ctx.getState(),
          accountRef,
          val,
          getLocalDateStr(),
          multiCcys.length > 1 ? ccy : undefined
        );
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '校準失敗', 'Calibration failed'), { isError: true });
          return;
        }
        await ctx.persist();
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          Math.abs(res.diff || 0) < 0.005
            ? tr(lang, `${ccy} 帳面與月結單已完全相符！`, `${ccy} book balance already matches your statement!`)
            : tr(
                lang,
                `已完成 ${res.currency || ccy} 對帳校準（差額 ${res.currency || ccy} ${Number(res.diff).toFixed(2)}）`,
                `Calibrated ${res.currency || ccy} balance (diff ${res.currency || ccy} ${Number(res.diff).toFixed(2)})`
              )
        );
      });
    }
  );
}


export function openSettleDepositSheet(ctx: AppContext, depositAccountId: string): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const dep = s.accounts.find((a) => a.id === depositAccountId && a.type === 'deposit');
  if (!dep) return;
  const destAccounts = sortAccountsByType(s.accounts.filter((a) => a.id !== dep.id && a.type !== 'loan' && a.type !== 'mpf'));
  if (destAccounts.length === 0) {
    ctx.showToast(
      tr(lang, '請先建立至少一個收款銀行／現金戶口', 'Please create at least one bank or cash account to receive funds'),
      { isError: true }
    );
    return;
  }

  // Estimate default interest using APR & term days (default 90 days if createdDate unavailable)
  const todayISO = getLocalDateStr();
  let estInterest = 0;
  if (dep.interestRateApr && dep.interestRateApr > 0 && dep.balance > 0) {
    const startISO = dep.createdDate || todayISO;
    const endISO = dep.maturityDate || todayISO;
    const diffDays = Math.round((new Date(endISO).getTime() - new Date(startISO).getTime()) / 86_400_000);
    const termDays = diffDays > 0 ? diffDays : 90;
    estInterest = financeMoney(dep.balance * (dep.interestRateApr / 100) * (termDays / 365));
  }

  ctx.openSheet(
    tr(lang, `定期到期結算 · ${dep.name}`, `Settle Matured Deposit · ${dep.name}`),
    `
      <form id="sheet-settle-deposit" class="stack-md">
        <div class="card" style="background:var(--bg-surface-muted);padding:12px;font-size:13px">
          <div>${tr(lang, '定期本金：', 'Principal: ')}<strong class="tabular-nums">${escapeHtml(dep.currency)} ${dep.balance.toFixed(2)}</strong>${dep.interestRateApr ? ` · ${dep.interestRateApr}% APR` : ''}</div>
          <div class="muted" style="margin-top:4px">${tr(lang, '確認後將自動建立「本金轉回銀行戶口」及「定期存款利息收入」兩筆正式紀錄。', 'Automatically creates two records: principal transfer back to bank and time deposit interest income.')}</div>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '本息收款銀行／現金戶口', 'Destination Bank / Cash Account')}</span>
          <select class="select" name="destId" required>
            ${destAccounts.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}${a.note ? tr(lang, `（${escapeHtml(a.note)}）`, ` (${escapeHtml(a.note)})`) : ''} (${escapeHtml(a.currency)})</option>`).join('')}
          </select>
        </label>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">${tr(lang, '轉回本金', 'Principal to Return')} (${escapeHtml(dep.currency)})</span>
            <input class="input tabular-nums" name="principalOrig" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${dep.balance > 0 ? dep.balance.toFixed(2) : ''}" required />
          </label>
          <label class="field">
            <span class="field-label">${tr(lang, '實收定期利息', 'Interest Earned')} (${escapeHtml(dep.currency)})</span>
            <input class="input tabular-nums" name="interestOrig" type="text" inputmode="none" data-open-calc placeholder="0.00" value="${estInterest > 0 ? estInterest.toFixed(2) : ''}" />
          </label>
        </div>
        <label class="field">
          <span class="field-label">${tr(lang, '結算入帳日期', 'Settlement Date')}</span>
          <input class="input" name="dateISO" type="date" value="${escapeHtml(dep.maturityDate || todayISO)}" required />
        </label>
        <button type="submit" class="btn btn-primary btn-block">${tr(lang, '一鍵本息轉回銀行戶口', 'Transfer Principal & Interest to Bank')}</button>
      </form>
    `,
    (panel) => {
      panel.querySelector<HTMLFormElement>('#sheet-settle-deposit')?.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target as HTMLFormElement);
        const res = settleMaturedDeposit(ctx.getState(), {
          depositAccountId: dep.id,
          destinationAccountId: String(fd.get('destId') || ''),
          principalOrig: parseFormAmount(fd.get('principalOrig'), 0),
          interestOrig: parseFormAmount(fd.get('interestOrig'), 0),
          dateISO: String(fd.get('dateISO') || todayISO),
        });
        if (!res.ok) {
          ctx.showToast(res.error || tr(lang, '定期結算失敗', 'Deposit settlement failed'), { isError: true });
          return;
        }
        await ctx.persist(tr(lang, `定期到期結算：${dep.name}`, `Deposit maturity settlement: ${dep.name}`));
        ctx.closeSheet();
        ctx.render();
        ctx.showToast(
          tr(
            lang,
            `已完成定期結算：本金 ${dep.currency} ${Number(res.principalMovedOrig || 0).toFixed(2)} 已轉回銀行，利息 $${Number(res.interestHKD || 0).toFixed(2)} HKD 已入帳`,
            `Deposit settled: ${dep.currency} ${Number(res.principalMovedOrig || 0).toFixed(2)} principal returned, $${Number(res.interestHKD || 0).toFixed(2)} HKD interest recorded`
          )
        );
      });
    }
  );
}

export function openNotificationsSheet(
  ctx: AppContext,
  health: StorageHealthReport | null,
  callbacks: {
    onGotoTab: (tab: 'analytics' | 'assets' | 'settings') => void;
    onExportVault: () => Promise<void> | void;
  }
): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings?.language);
  const summary = buildAppNotifications(s, health);

  const cardsHtml =
    summary.items.length > 0
      ? summary.items
          .map(
            (item) => `
          <div class="alert-banner ${item.severity}" style="flex-direction:column;align-items:stretch;gap:8px">
            <div class="row-between" style="align-items:flex-start;gap:10px">
              <div style="min-width:0;flex:1">
                <strong class="inline-icon-label">${svgIcon(item.icon, 'sm')}<span>${escapeHtml(item.title)}</span></strong>
                <div style="margin-top:4px;line-height:1.45">${escapeHtml(item.body)}</div>
              </div>
            </div>
            ${
              item.subItems && item.subItems.length > 0
                ? `<div class="stack-sm" style="gap:4px;padding-top:6px;border-top:1px solid var(--border-subtle);font-size:11.5px;color:var(--text-secondary)">
                    ${item.subItems.map((line) => `<div class="tabular-nums">• ${escapeHtml(line)}</div>`).join('')}
                  </div>`
                : ''
            }
            ${
              item.actionLabel && item.actionType
                ? `<div style="display:flex;justify-content:flex-end">
                    <button type="button" class="btn btn-sm ${item.severity === 'danger' ? 'btn-danger-soft' : 'btn-secondary'}" data-notif-action="${escapeHtml(item.actionType)}">${escapeHtml(item.actionLabel)}</button>
                  </div>`
                : ''
            }
          </div>`
          )
          .join('')
      : `<div class="empty-state-card">
          <div class="empty-state-icon">${svgIcon('check', 'md')}</div>
          <strong>${tr(lang, '目前一切正常，沒有待處理提醒', 'All clear — no pending alerts')}</strong>
          <div class="muted">${tr(lang, '未來 30 日現金流與加密備份狀態均為最新。', 'Your 30-day cashflow forecast and encrypted backups are up to date.')}</div>
        </div>`;

  ctx.openSheet(
    tr(lang, '通知與提醒中心', 'Notifications & Alerts'),
    `
      <div class="stack-sm">
        ${cardsHtml}
        <div class="muted" style="font-size:11px;text-align:center;padding-top:4px">
          ${tr(lang, '首頁已精簡隱藏例行提示，讓你一開 App 即見最新流水帳。', 'Routine alerts are kept here so your Dashboard opens straight to your latest transactions.')}
        </div>
      </div>
    `,
    (panel) => {
      panel.querySelectorAll<HTMLElement>('[data-notif-action]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = btn.dataset.notifAction;
          ctx.closeSheet();
          if (act === 'goto-analytics') callbacks.onGotoTab('analytics');
          else if (act === 'goto-settings') callbacks.onGotoTab('settings');
          else if (act === 'goto-assets') callbacks.onGotoTab('assets');
          else if (act === 'export-vault') await callbacks.onExportVault();
        });
      });
    }
  );
}

