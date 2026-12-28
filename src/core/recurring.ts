import type { LedgerState, RecurringFrequency, RecurringTransaction, Transaction } from '../types/ledger.ts';
import { createUniqueId, deepClone, financeMoney, getCurrencyRate, getLocalDateStr, safeDateISO } from './money.ts';
import { accountCurrency, rebuildFinanceState } from './ledger.ts';
import { computeCardRebate } from './cards.ts';

export function addRecurringDate(
  iso: string,
  frequency: RecurringFrequency,
  anchorDay: number | null = null
): string {
  const s = safeDateISO(iso, '');
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  if (frequency === '每日') {
    const dt = new Date(y, m - 1, d + 1);
    return getLocalDateStr(dt);
  }
  if (frequency === '每週') {
    const dt = new Date(y, m - 1, d + 7);
    return getLocalDateStr(dt);
  }
  const targetDay = anchorDay && anchorDay >= 1 && anchorDay <= 31 ? anchorDay : d;
  if (frequency === '每月') {
    const nextMonthIdx = m; // 0-indexed next month
    const targetYear = y + Math.floor(nextMonthIdx / 12);
    const targetMonth = (nextMonthIdx % 12) + 1;
    const maxDay = new Date(targetYear, targetMonth, 0).getDate();
    return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(Math.min(targetDay, maxDay)).padStart(2, '0')}`;
  }
  // 每年
  const targetYear = y + 1;
  const maxDay = new Date(targetYear, m, 0).getDate();
  return `${targetYear}-${String(m).padStart(2, '0')}-${String(Math.min(targetDay, maxDay)).padStart(2, '0')}`;
}

export function saveRecurringSchedule(
  state: LedgerState,
  draft: Omit<RecurringTransaction, 'id' | 'dayOfMonth' | 'postedCount'> & { id?: string }
): { ok: boolean; error?: string; item?: RecurringTransaction } {
  const nextDate = safeDateISO(draft.nextDate, '');
  if (!draft.title.trim() || !(draft.amountOriginal > 0) || !nextDate) {
    return { ok: false, error: '請輸入有效名稱、正數金額與下次入帳日期' };
  }
  if (draft.endMode === 'count' && (!Number.isInteger(draft.totalCount) || draft.totalCount < 1)) {
    return { ok: false, error: '請輸入至少 1 次的有效重覆次數' };
  }
  if (draft.endMode === 'date') {
    const endIso = safeDateISO(draft.endDate, '');
    if (!endIso || endIso < nextDate) {
      return { ok: false, error: '結束日期必須有效且不能早於下次入帳日期' };
    }
  }
  const idx = draft.id ? state.recurringTransactions.findIndex((r) => r.id === draft.id) : -1;
  const old = idx >= 0 ? state.recurringTransactions[idx] : undefined;
  // Preserve month-end dayOfMonth anchor (e.g. 31) when editing without changing nextDate!
  const dayOfMonth =
    old && old.nextDate === nextDate && old.dayOfMonth >= 1 && old.dayOfMonth <= 31
      ? old.dayOfMonth
      : Number(nextDate.slice(8, 10));

  const item: RecurringTransaction = {
    ...old,
    ...draft,
    id: draft.id || createUniqueId('rec'),
    title: draft.title.trim(),
    nextDate,
    postedCount: old ? Number(old.postedCount || 0) : 0,
    dayOfMonth,
    enabled: draft.enabled ?? true,
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) state.recurringTransactions[idx] = item;
  else state.recurringTransactions.push(item);
  return { ok: true, item };
}

/**
 * Batch-replay all due recurring transactions & credit card installments in a single atomic rebuild.
 */
export function processDueSchedules(state: LedgerState, todayISO = getLocalDateStr()): { posted: number; warnings: string[] } {
  const backup = deepClone(state);
  let posted = 0;
  let earliestDate = todayISO;
  const warnings: string[] = [];

  for (const r of state.recurringTransactions || []) {
    if (!r.enabled || r.paused) continue;
    let guard = 0;
    while (r.enabled && r.nextDate && r.nextDate <= todayISO && guard < 1500) {
      guard++;
      if (r.endMode === 'date' && r.endDate && r.nextDate > r.endDate) {
        r.enabled = false;
        r.nextDate = '';
        break;
      }
      if (r.endMode === 'count' && r.totalCount > 0 && r.postedCount >= r.totalCount) {
        r.enabled = false;
        r.nextDate = '';
        break;
      }
      const ccy = String(r.originalCurrency || 'HKD').toUpperCase();
      const fx = getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides);
      if (!(fx > 0)) {
        warnings.push(`「${r.title}」缺少 ${ccy} 匯率`);
        break;
      }
      const amtHKD = financeMoney(r.amountOriginal * fx);
      const tx: Transaction = {
        id: createUniqueId('txrec'),
        date: r.nextDate,
        type: r.flowType === 'income' ? 'income' : 'expense',
        title: r.title,
        merchant: r.merchant || r.title,
        category: r.category || '訂閱',
        amountHKD: amtHKD,
        grossAmountHKD: amtHKD,
        originalCurrency: ccy,
        originalAmount: financeMoney(r.amountOriginal),
        txFxRate: fx,
        accountRef: r.accountRef,
        accountName: r.accountName,
        isCard: r.accountRef.startsWith('card:'),
        recurringId: r.id,
        note: r.note || '定期交易自動入帳',
        _financeEngineVersion: 1,
        _financeSeq: state.financeEngine.nextSeq++,
        createdAt: new Date().toISOString(),
      };
      if (r.accountRef.startsWith('acc:')) {
        const a = state.accounts.find((x) => x.id === r.accountRef.slice(4));
        if (!a || a.type === 'loan') {
          warnings.push(`「${r.title}」戶口無效`);
          break;
        }
        const aFx = getCurrencyRate(accountCurrency(a), state.fxRates, state.fxManualOverrides);
        tx.accountCurrency = accountCurrency(a);
        tx.accountFxRate = aFx;
        tx.accountAmount = financeMoney(amtHKD / aFx);
      } else if (r.accountRef.startsWith('card:')) {
        const c = state.creditCards.find((x) => x.id === r.accountRef.slice(5));
        if (!c || tx.type !== 'expense') {
          warnings.push(`「${r.title}」信用卡無效`);
          break;
        }
        const rw = computeCardRebate(c, amtHKD, tx.category, tx.merchant || tx.title, tx.date, state.transactions);
        tx.rebateEarned = rw.rebate;
        tx.rebateUnit = rw.unit;
        tx.rebateRuleId = rw.ruleId;
        tx.rebateRuleName = rw.ruleName;
        tx.isPromo = rw.isPromo;
      }

      if (tx.date < earliestDate) earliestDate = tx.date;
      state.transactions.unshift(tx);
      posted++;
      r.postedCount = Number(r.postedCount || 0) + 1;

      if (r.endMode === 'count' && r.totalCount > 0 && r.postedCount >= r.totalCount) {
        r.enabled = false;
        r.nextDate = '';
        break;
      }
      const next = addRecurringDate(r.nextDate, r.frequency, r.dayOfMonth);
      if (!next || next <= r.nextDate) break;
      if (r.endMode === 'date' && r.endDate && next > r.endDate) {
        r.enabled = false;
        r.nextDate = '';
        break;
      }
      r.nextDate = next;
    }
  }

  // Post due credit card installment slices
  for (const plan of state.installmentPlans || []) {
    if (!plan.enabled) continue;
    let guard = 0;
    while (plan.enabled && plan.nextDate && plan.nextDate <= todayISO && plan.postedMonths < plan.totalMonths && guard < 120) {
      guard++;
      const card = state.creditCards.find((c) => c.id === plan.cardId);
      if (!card) break;
      const isLast = plan.postedMonths + 1 >= plan.totalMonths;
      const alreadyPosted = financeMoney(plan.monthlyAmountHKD * plan.postedMonths);
      const sliceAmt = isLast
        ? Math.max(0.01, financeMoney(plan.totalAmountHKD - alreadyPosted))
        : financeMoney(plan.monthlyAmountHKD);
      const tx: Transaction = {
        id: createUniqueId('txinst'),
        date: plan.nextDate,
        type: 'expense',
        title: `${plan.title}（分期 ${plan.postedMonths + 1}/${plan.totalMonths}）`,
        category: plan.category || '分期',
        amountHKD: sliceAmt,
        grossAmountHKD: sliceAmt,
        originalCurrency: 'HKD',
        originalAmount: sliceAmt,
        txFxRate: 1,
        accountRef: `card:${card.id}`,
        accountName: card.name,
        isCard: true,
        installmentId: plan.id,
        note: '信用卡免息分期自動入帳',
        _financeEngineVersion: 1,
        _financeSeq: state.financeEngine.nextSeq++,
        createdAt: new Date().toISOString(),
      };
      if (tx.date < earliestDate) earliestDate = tx.date;
      state.transactions.unshift(tx);
      posted++;
      plan.postedMonths += 1;
      if (plan.postedMonths >= plan.totalMonths) {
        plan.enabled = false;
        plan.nextDate = '';
      } else {
        plan.nextDate = addRecurringDate(plan.nextDate, '每月', Number(plan.startDate.slice(8, 10)));
      }
    }
  }

  if (posted > 0) {
    const res = rebuildFinanceState(state, earliestDate);
    if (!res.ok) {
      Object.assign(state, backup);
      return { posted: 0, warnings: [res.error || '定期排程入帳重播失敗'] };
    }
  }
  return { posted, warnings };
}

export function processDueCardStatements(state: LedgerState, todayISO = getLocalDateStr()): number {
  let closed = 0;
  const [ty, tm, td] = todayISO.split('-').map(Number);

  const lastDayOfMonth = new Date(ty, tm, 0).getDate();

  for (const c of state.creditCards || []) {
    const rawStmtDay = Math.min(31, Math.max(1, Number(c.statementDay || 18)));
    const stmtDay = Math.min(rawStmtDay, lastDayOfMonth);
    if (td < stmtDay) continue;
    const stmtDate = `${ty}-${String(tm).padStart(2, '0')}-${String(stmtDay).padStart(2, '0')}`;
    const periodKey = `${c.id}:${stmtDate}`;
    const alreadyClosed = state.transactions.some(
      (tx) => tx.type === 'statement_close' && tx.statementPeriodKey === periodKey
    );
    if (alreadyClosed || c.unbilledAmount <= 0) continue;

    state.transactions.unshift({
      id: createUniqueId('txstmt'),
      date: stmtDate,
      type: 'statement_close',
      title: `${c.name} 月結單結轉`,
      category: '月結單結轉',
      amountHKD: c.unbilledAmount,
      cardId: c.id,
      accountName: c.name,
      statementPeriodKey: periodKey,
      _financeEngineVersion: 1,
      _financeSeq: state.financeEngine.nextSeq++,
      createdAt: new Date().toISOString(),
    });
    closed++;
  }

  if (closed > 0) {
    rebuildFinanceState(state);
  }
  return closed;
}
