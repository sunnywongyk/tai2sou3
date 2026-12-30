import type { CreditCard, LedgerState } from '../types/ledger.ts';
import { displayCardName } from './i18n.ts';
import { financeMoney, getCurrencyRate, getLocalDateStr, safeDateISO } from './money.ts';
import { computeAccountTotalHKD } from './ledger.ts';
import { addRecurringDate } from './recurring.ts';
import { computeNextDueDateISO } from './cards.ts';

export interface ForecastEvent {
  date: string;
  label: string;
  kind: 'income' | 'expense' | 'card_due' | 'installment' | 'deposit_maturity';
  deltaHKD: number; // positive = inflow, negative = outflow
  projectedLiquidHKD: number;
}

export interface CashflowForecast {
  horizonDays: number;
  startingLiquidHKD: number;
  endingLiquidHKD: number;
  lowestLiquidHKD: number;
  lowestDate: string;
  shortfallEvents: ForecastEvent[];
  events: ForecastEvent[];
}

function addMonthsToDate(iso: string, months: number, targetDay: number): string {
  const [y, m] = safeDateISO(iso).split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + months;
  const ny = Math.floor(totalMonths / 12);
  const nm = (totalMonths % 12) + 1;
  const maxD = new Date(ny, nm, 0).getDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(targetDay, maxD)).padStart(2, '0')}`;
}

/**
 * Given a charge date on a credit card, returns the actual cash outflow due date
 * (the card's payment dueDate following the statement cycle in which the charge falls).
 */
function dueDateForCardCharge(card: CreditCard, chargeISO: string): string {
  const stmtDay = Math.min(31, Math.max(1, Number(card.statementDay || 18)));
  const dueDay = Math.min(31, Math.max(1, Number(card.dueDay || 12)));
  const [y, m, d] = safeDateISO(chargeISO).split('-').map(Number);
  const thisMonthLastDay = new Date(y, m, 0).getDate();
  const effectiveStmtDay = Math.min(stmtDay, thisMonthLastDay);
  // Statement closes on stmtDay of current month (if d <= effectiveStmtDay) or next month (if d > effectiveStmtDay)
  const stmtMonthOffset = d <= effectiveStmtDay ? 0 : 1;
  const stmtDate = addMonthsToDate(`${y}-${String(m).padStart(2, '0')}-01`, stmtMonthOffset, stmtDay);
  // Due date is dueDay of same month if dueDay > stmtDay, else following month
  const dueOffset = dueDay > stmtDay ? 0 : 1;
  return addMonthsToDate(stmtDate, dueOffset, dueDay);
}

/**
 * Predicts upcoming 30 or 90 days of liquid bank/wallet cashflow accurately:
 * - Excludes loan, MPF, and locked Time Deposit from starting liquid cash.
 * - Maturing Time Deposits automatically return principal + estimated interest on maturityDate.
 * - Current `billedAmount` leaves the bank on the card's immediately upcoming dueDate.
 * - Current `unbilledAmount` leaves the bank on the NEXT billing cycle's dueDate (not double-counted today).
 * - Credit-card recurring expenses & installment slices accumulate onto their corresponding future card dueDate
 *   instead of deducting from bank cash on the swipe date.
 */
export function computeCashflowForecast(
  state: LedgerState,
  horizonDays = 30,
  todayISO = getLocalDateStr()
): CashflowForecast {
  const [y, m, d] = safeDateISO(todayISO).split('-').map(Number);
  const endDt = new Date(y, m - 1, d + horizonDays);
  const endISO = getLocalDateStr(endDt);

  const isEn = state.generalSettings?.language === 'en';
  let startingLiquidHKD = 0;
  const rawEvents: Array<{ date: string; label: string; kind: ForecastEvent['kind']; deltaHKD: number }> = [];

  for (const a of state.accounts) {
    if (a.type === 'loan' || a.type === 'mpf') continue;
    const valHKD = computeAccountTotalHKD(a, state.fxRates, state.fxManualOverrides);
    if (a.type === 'deposit') {
      const mat = a.maturityDate ? safeDateISO(a.maturityDate, '') : '';
      if (mat && mat >= todayISO && mat <= endISO && valHKD > 0) {
        const startISO = a.createdDate ? safeDateISO(a.createdDate, todayISO) : todayISO;
        const termDays = Math.max(
          1,
          Math.round((new Date(mat).getTime() - new Date(startISO).getTime()) / 86_400_000) || 90
        );
        const apr = Math.max(0, Number(a.interestRateApr || 0));
        const estInterestHKD = apr > 0 ? financeMoney(valHKD * (apr / 100) * (termDays / 365)) : 0;
        rawEvents.push({
          date: mat,
          label: isEn
            ? `Deposit Maturity: ${a.name}${estInterestHKD > 0 ? ` (est. interest $${estInterestHKD.toFixed(0)})` : ''}`
            : `定期到期回流：${a.name}${estInterestHKD > 0 ? `（含息約 $${estInterestHKD.toFixed(0)}）` : ''}`,
          kind: 'deposit_maturity',
          deltaHKD: financeMoney(valHKD + estInterestHKD),
        });
      }
      continue;
    }
    startingLiquidHKD += valHKD;
  }
  startingLiquidHKD = financeMoney(startingLiquidHKD);

  // Bucket future credit-card bill outflows by `${cardId}|${dueDate}` so all charges due on the same date combine cleanly
  const cardDueBuckets = new Map<string, { cardName: string; date: string; amountHKD: number }>();
  const addCardDue = (card: CreditCard, dueDate: string, amountHKD: number) => {
    if (!(amountHKD > 0) || dueDate < todayISO || dueDate > endISO) return;
    const key = `${card.id}|${dueDate}`;
    const prev = cardDueBuckets.get(key);
    if (prev) {
      prev.amountHKD = financeMoney(prev.amountHKD + amountHKD);
    } else {
      cardDueBuckets.set(key, { cardName: card.name, date: dueDate, amountHKD: financeMoney(amountHKD) });
    }
  };

  // 1) Existing credit card billedAmount (upcoming dueDate) & unbilledAmount (next cycle's dueDate)
  for (const c of state.creditCards) {
    const prepaid = Math.max(0, Number(c.prepaidBalance || 0));
    const billedNet = Math.max(0, financeMoney(Math.max(0, c.billedAmount) - prepaid));
    const prepaidAfterBilled = Math.max(0, financeMoney(prepaid - Math.max(0, c.billedAmount)));
    const unbilledNet = Math.max(0, financeMoney(Math.max(0, c.unbilledAmount) - prepaidAfterBilled));

    if (billedNet > 0) {
      const upcomingDue = computeNextDueDateISO(c, todayISO);
      addCardDue(c, upcomingDue, billedNet);
    }
    if (unbilledNet > 0) {
      const unbilledDue = dueDateForCardCharge(c, todayISO);
      // Ensure unbilledDue is strictly after upcomingDue if billedAmount exists on same date
      const upcomingDue = computeNextDueDateISO(c, todayISO);
      const targetDue =
        unbilledDue <= upcomingDue
          ? addMonthsToDate(upcomingDue, 1, Math.min(31, Math.max(1, Number(c.dueDay || 12))))
          : unbilledDue;
      addCardDue(c, targetDue, unbilledNet);
    }
  }

  // 2) Upcoming recurring schedules: liquid bank/wallet/broker hits on exact date; card recurring routes to its statement due date!
  for (const r of state.recurringTransactions) {
    if (!r.enabled || r.paused || !r.nextDate) continue;
    const ccy = String(r.originalCurrency || 'HKD').trim().toUpperCase();
    const fx = getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides) || 1;
    const baseHKD = financeMoney(r.amountOriginal * fx);
    const isCardRec = String(r.accountRef || '').startsWith('card:');
    const card = isCardRec ? state.creditCards.find((c) => c.id === r.accountRef.slice(5)) : undefined;
    const linkedAcc = !isCardRec && String(r.accountRef || '').startsWith('acc:')
      ? state.accounts.find((a) => a.id === r.accountRef.slice(4))
      : undefined;
    // Skip non-liquid accounts (time deposits, MPF, loans) since they are excluded from startingLiquidHKD
    if (!isCardRec && linkedAcc && (linkedAcc.type === 'deposit' || linkedAcc.type === 'mpf' || linkedAcc.type === 'loan')) {
      continue;
    }
    const cardFxFeeHKD =
      isCardRec && card && r.flowType === 'expense' && ccy !== 'HKD' && Number(card.fxFeeRate || 0) > 0
        ? financeMoney(baseHKD * Number(card.fxFeeRate))
        : 0;
    const amtHKD = financeMoney(baseHKD + cardFxFeeHKD);

    let cursor = r.nextDate;
    let simulatedPosted = Number(r.postedCount || 0);
    let guard = 0;
    while (cursor && cursor <= endISO && guard < 180) {
      guard++;
      if (r.endMode === 'date' && r.endDate && cursor > r.endDate) break;
      if (r.endMode === 'count' && r.totalCount > 0 && simulatedPosted >= r.totalCount) break;
      if (cursor >= todayISO) {
        if (isCardRec && card && r.flowType === 'expense') {
          addCardDue(card, dueDateForCardCharge(card, cursor), amtHKD);
        } else {
          rawEvents.push({
            date: cursor,
            label: r.title,
            kind: r.flowType === 'income' ? 'income' : 'expense',
            deltaHKD: r.flowType === 'income' ? amtHKD : -amtHKD,
          });
        }
      }
      simulatedPosted++;
      const next = addRecurringDate(cursor, r.frequency, r.dayOfMonth);
      if (!next || next <= cursor) break;
      cursor = next;
    }
  }

  // 3) Upcoming credit card installment slices route to their statement due dates (actual cash outflow)
  for (const p of state.installmentPlans) {
    if (!p.enabled || !p.nextDate) continue;
    const card = state.creditCards.find((c) => c.id === p.cardId);
    if (!card) continue;
    let cursor = p.nextDate;
    let posted = p.postedMonths;
    let guard = 0;
    while (cursor && cursor <= endISO && posted < p.totalMonths && guard < 12) {
      guard++;
      if (cursor >= todayISO) {
        const isLast = posted + 1 >= p.totalMonths;
        const alreadyPosted = financeMoney(p.monthlyAmountHKD * posted);
        const sliceAmt = isLast
          ? Math.max(0.01, financeMoney(p.totalAmountHKD - alreadyPosted))
          : financeMoney(p.monthlyAmountHKD);
        addCardDue(card, dueDateForCardCharge(card, cursor), sliceAmt);
      }
      posted++;
      cursor = addRecurringDate(cursor, '每月', Number(p.startDate.slice(8, 10)));
    }
  }

  for (const bucket of cardDueBuckets.values()) {
    rawEvents.push({
      date: bucket.date,
      label: isEn ? `${displayCardName(bucket.cardName, 'en')} Card Bill Due` : `${bucket.cardName} 卡數還款`,
      kind: 'card_due',
      deltaHKD: -bucket.amountHKD,
    });
  }

  rawEvents.sort((a, b) => a.date.localeCompare(b.date));

  let running = startingLiquidHKD;
  let lowest = startingLiquidHKD;
  let lowestDate = todayISO;
  const events: ForecastEvent[] = [];
  const shortfallEvents: ForecastEvent[] = [];

  for (const ev of rawEvents) {
    running = financeMoney(running + ev.deltaHKD);
    const item: ForecastEvent = { ...ev, projectedLiquidHKD: running };
    events.push(item);
    if (running < lowest) {
      lowest = running;
      lowestDate = ev.date;
    }
    if (running < 0) {
      shortfallEvents.push(item);
    }
  }

  return {
    horizonDays,
    startingLiquidHKD,
    endingLiquidHKD: running,
    lowestLiquidHKD: lowest,
    lowestDate,
    shortfallEvents,
    events,
  };
}
