import type { LedgerState, RecurringFrequency, RecurringTransaction, Transaction } from '../types/ledger.ts';
import { createUniqueId, deepClone, financeMoney, getCurrencyRate, getLocalDateStr, safeDateISO } from './money.ts';
import { checkPeriodLockViolation, rebuildFinanceState, resolveAccountTargetCurrency } from './ledger.ts';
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
  const existingTxIds = new Set(state.transactions.map((t) => t.id));
  const tombstones = state.tombstoneTxIds || {};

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

      // Deterministic idempotency ID so two offline devices posting the same due occurrence deduplicate on Smart Merge
      const deterministicId = `txrec_${r.id}_${r.nextDate}`;
      if (existingTxIds.has(deterministicId) || Boolean(tombstones[deterministicId])) {
        r.postedCount = Number(r.postedCount || 0) + 1;
        r.updatedAt = new Date().toISOString();
        if (r.endMode === 'count' && r.totalCount > 0 && r.postedCount >= r.totalCount) {
          r.enabled = false;
          r.nextDate = '';
          break;
        }
        const nextSkip = addRecurringDate(r.nextDate, r.frequency, r.dayOfMonth);
        if (!nextSkip || nextSkip <= r.nextDate) break;
        if (r.endMode === 'date' && r.endDate && nextSkip > r.endDate) {
          r.enabled = false;
          r.nextDate = '';
          break;
        }
        r.nextDate = nextSkip;
        continue;
      }

      const ccy = String(r.originalCurrency || 'HKD').toUpperCase();
      const fx = getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides);
      if (!(fx > 0)) {
        warnings.push(`「${r.title}」缺少 ${ccy} 匯率`);
        break;
      }
      const baseHKD = financeMoney(r.amountOriginal * fx);
      let amtHKD = baseHKD;
      let fxFeeHKD = 0;

      const tx: Transaction = {
        id: deterministicId,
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
        fxFeeHKD: 0,
        accountRef: r.accountRef,
        accountName: r.accountName,
        isCard: r.accountRef.startsWith('card:'),
        recurringId: r.id,
        note: r.note || '定期交易自動入帳',
        _financeEngineVersion: 1,
        _financeSeq: state.financeEngine.nextSeq++,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      if (r.accountRef.startsWith('acc:')) {
        const a = state.accounts.find((x) => x.id === r.accountRef.slice(4));
        if (!a || a.type === 'loan') {
          warnings.push(`「${r.title}」戶口無效`);
          break;
        }
        const accCcy = resolveAccountTargetCurrency(a, undefined, ccy);
        const aFx = getCurrencyRate(accCcy, state.fxRates, state.fxManualOverrides);
        if (!(aFx > 0)) {
          warnings.push(`「${r.title}」缺少戶口貨幣 ${accCcy} 匯率`);
          break;
        }
        tx.accountCurrency = accCcy;
        tx.accountFxRate = aFx;
        tx.accountAmount = accCcy === ccy ? financeMoney(r.amountOriginal) : financeMoney(amtHKD / aFx);
      } else if (r.accountRef.startsWith('card:')) {
        const c = state.creditCards.find((x) => x.id === r.accountRef.slice(5));
        if (!c || tx.type !== 'expense') {
          warnings.push(`「${r.title}」信用卡無效`);
          break;
        }
        const lockErr = checkPeriodLockViolation(state, tx);
        if (lockErr) {
          warnings.push(`「${r.title}」${lockErr}`);
          break;
        }
        if (ccy !== 'HKD' && Number(c.fxFeeRate || 0) > 0) {
          fxFeeHKD = financeMoney(baseHKD * Number(c.fxFeeRate));
          amtHKD = financeMoney(baseHKD + fxFeeHKD);
          tx.amountHKD = amtHKD;
          tx.grossAmountHKD = amtHKD;
          tx.fxFeeHKD = fxFeeHKD;
        }
        const rw = computeCardRebate(c, amtHKD, tx.category, tx.merchant || tx.title, tx.date, state.transactions, undefined, fxFeeHKD);
        tx.rebateEarned = rw.rebate;
        tx.rebateUnit = rw.unit;
        tx.rebateRuleId = rw.ruleId;
        tx.rebateRuleName = rw.ruleName;
        tx.isPromo = rw.isPromo;
      }

      if (tx.date < earliestDate) earliestDate = tx.date;
      state.transactions.unshift(tx);
      existingTxIds.add(tx.id);
      posted++;
      r.postedCount = Number(r.postedCount || 0) + 1;
      r.updatedAt = new Date().toISOString();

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
      const sliceNumber = plan.postedMonths + 1;
      const deterministicInstId = `txinst_${plan.id}_${sliceNumber}`;
      if (existingTxIds.has(deterministicInstId) || Boolean(tombstones[deterministicInstId])) {
        plan.postedMonths += 1;
        plan.updatedAt = new Date().toISOString();
        if (plan.postedMonths >= plan.totalMonths) {
          plan.enabled = false;
          plan.nextDate = '';
        } else {
          plan.nextDate = addRecurringDate(plan.nextDate, '每月', Number(plan.startDate.slice(8, 10)));
        }
        continue;
      }
      const lockErr = checkPeriodLockViolation(state, {
        date: plan.nextDate,
        accountRef: `card:${card.id}`,
        type: 'expense',
      });
      if (lockErr) {
        warnings.push(`「${plan.title}」${lockErr}`);
        break;
      }
      const isLast = sliceNumber >= plan.totalMonths;
      const alreadyPosted = financeMoney(plan.monthlyAmountHKD * plan.postedMonths);
      const sliceAmt = isLast
        ? Math.max(0.01, financeMoney(plan.totalAmountHKD - alreadyPosted))
        : financeMoney(plan.monthlyAmountHKD);
      const tx: Transaction = {
        id: deterministicInstId,
        date: plan.nextDate,
        type: 'expense',
        title: `${plan.title}（分期 ${sliceNumber}/${plan.totalMonths}）`,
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
        updatedAt: new Date().toISOString(),
      };
      if (tx.date < earliestDate) earliestDate = tx.date;
      state.transactions.unshift(tx);
      existingTxIds.add(tx.id);
      posted++;
      plan.postedMonths += 1;
      plan.updatedAt = new Date().toISOString();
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

  // Build candidate statement dates: previous month (in case app wasn't opened across month-end) & current month
  const prevDate = new Date(ty, tm - 2, 1);
  const candidateMonths: Array<[number, number]> = [
    [prevDate.getFullYear(), prevDate.getMonth() + 1],
    [ty, tm],
  ];

  for (const c of state.creditCards || []) {
    const rawStmtDay = Math.min(31, Math.max(1, Number(c.statementDay || 18)));
    for (const [cy, cm] of candidateMonths) {
      const lastDay = new Date(cy, cm, 0).getDate();
      const stmtDay = Math.min(rawStmtDay, lastDay);
      if (cy === ty && cm === tm && td < stmtDay) continue;
      const stmtDate = `${cy}-${String(cm).padStart(2, '0')}-${String(stmtDay).padStart(2, '0')}`;
      if (stmtDate > todayISO) continue;
      // Only auto-rollover previous month if there was actually unbilled activity on or before that statement date
      const periodKey = `${c.id}:${stmtDate}`;
      const detStmtId = `txstmt_${c.id}_${stmtDate}`;
      const alreadyClosed =
        Boolean(state.tombstoneTxIds?.[detStmtId]) ||
        state.transactions.some(
          (tx) => tx.id === detStmtId || (tx.type === 'statement_close' && tx.statementPeriodKey === periodKey)
        );
      if (alreadyClosed) continue;
      if (c.lastStatementDate && stmtDate <= c.lastStatementDate) continue;

      const hasUnbilledOnOrBefore =
        cy === ty && cm === tm
          ? c.unbilledAmount > 0
          : c.unbilledAmount > 0 &&
            state.transactions.some(
              (tx) =>
                tx._financeEngineVersion === 1 &&
                (tx.type === 'expense' || tx.type === 'cashout') &&
                (tx.accountRef === `card:${c.id}` || tx.cardId === c.id) &&
                tx.date <= stmtDate &&
                (!c.lastStatementDate || tx.date > c.lastStatementDate)
            );
      if (!hasUnbilledOnOrBefore) continue;

      state.transactions.unshift({
        id: detStmtId,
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
        updatedAt: new Date().toISOString(),
      });
      closed++;
      // Rebuild immediately so c.unbilledAmount & c.lastStatementDate reflect the rollover before checking current month
      rebuildFinanceState(state, stmtDate);
    }
  }

  return closed;
}
