import type { LedgerState, Transaction } from '../types/ledger.ts';
import { createUniqueId, financeMoney, getCurrencyRate, getLocalDateStr, safeDateISO } from './money.ts';
import { accountCurrency, commitTransaction } from './ledger.ts';

export interface ReconcileSummary {
  ref: string;
  currency: string;
  bookBalanceHKD: number;
  reconciledCount: number;
  unreconciledCount: number;
  unreconciledDeltaHKD: number;
  statementDiffHKD: number | null;
}

export function computeReconcileSummary(
  state: LedgerState,
  accountRef: string,
  statementBalance?: number | null
): ReconcileSummary {
  const isCard = accountRef.startsWith('card:');
  const id = accountRef.slice(isCard ? 5 : 4);
  let bookBalanceHKD = 0;
  let currency = 'HKD';
  if (isCard) {
    const c = state.creditCards.find((x) => x.id === id);
    if (c) bookBalanceHKD = financeMoney(c.billedAmount + c.unbilledAmount - c.prepaidBalance);
  } else {
    const a = state.accounts.find((x) => x.id === id);
    if (a) {
      bookBalanceHKD = financeMoney(a.balance);
      currency = accountCurrency(a);
    }
  }

  let reconciledCount = 0;
  let unreconciledCount = 0;
  let unreconciledDeltaHKD = 0;
  for (const tx of state.transactions) {
    const match =
      tx.accountRef === accountRef ||
      (isCard && tx.cardId === id) ||
      (!isCard && (tx.fromAccountId === id || tx.toAccountId === id || tx.destinationAccountId === id));
    if (!match) continue;
    if (tx.reconciled) {
      reconciledCount++;
    } else {
      unreconciledCount++;
      if (tx.type === 'expense') unreconciledDeltaHKD -= tx.amountHKD;
      else if (tx.type === 'income') unreconciledDeltaHKD += tx.amountHKD;
    }
  }

  const statementDiffHKD =
    statementBalance != null && Number.isFinite(statementBalance)
      ? financeMoney(statementBalance - bookBalanceHKD)
      : null;

  return {
    ref: accountRef,
    currency,
    bookBalanceHKD,
    reconciledCount,
    unreconciledCount,
    unreconciledDeltaHKD: financeMoney(unreconciledDeltaHKD),
    statementDiffHKD,
  };
}

export function createCalibrationTransaction(
  state: LedgerState,
  accountRef: string,
  statementBalance: number,
  dateISO = getLocalDateStr()
): { ok: boolean; error?: string; diff?: number; currency?: string } {
  const summary = computeReconcileSummary(state, accountRef, statementBalance);
  const diff = summary.statementDiffHKD || 0;
  const ccy = summary.currency || 'HKD';
  if (Math.abs(diff) < 0.005) {
    return { ok: true, diff: 0, currency: ccy };
  }
  const isCard = accountRef.startsWith('card:');
  const id = accountRef.slice(isCard ? 5 : 4);
  const entityName = isCard
    ? state.creditCards.find((c) => c.id === id)?.name || '信用卡'
    : state.accounts.find((a) => a.id === id)?.name || '戶口';

  // For bank/wallet/broker: positive diff = income adjustment, negative = expense adjustment
  // For card debt: positive diff (statement debt > book debt) = expense adjustment, negative = income/refund adjustment
  const txType: 'expense' | 'income' = isCard ? (diff > 0 ? 'expense' : 'income') : diff > 0 ? 'income' : 'expense';
  const absOrigDiff = financeMoney(Math.abs(diff));
  const fx = ccy === 'HKD' ? 1 : getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides) || 1;
  const absHKDDiff = financeMoney(absOrigDiff * fx);

  const tx: Transaction = {
    id: createUniqueId('txcal'),
    date: safeDateISO(dateISO),
    type: txType,
    title: `對帳餘額校準 · ${entityName}`,
    category: '其他',
    amountHKD: absHKDDiff,
    grossAmountHKD: absHKDDiff,
    originalCurrency: ccy,
    originalAmount: absOrigDiff,
    txFxRate: fx,
    accountRef,
    accountName: entityName,
    isCard,
    reconciled: true,
    excludeFromStats: true,
    note: `按月結單餘額 ${ccy} ${statementBalance.toFixed(2)} 自動校準（不計入收支預算）`,
  };
  const res = commitTransaction(state, tx);
  return { ...res, diff, currency: ccy };
}

export type CsvBankPreset = 'generic' | 'hsbc' | 'za' | 'mox';

export interface CsvImportResult {
  imported: number;
  duplicates: number;
  skipped: number;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function daysBetween(isoA: string, isoB: string): number {
  const a = new Date(isoA).getTime();
  const b = new Date(isoB).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.abs(Math.round((a - b) / 86_400_000));
}

/**
 * Smart statement CSV importer supporting HK banks (HSBC/ZA/Mox/Generic) with fuzzy deduplication (±2 days + exact amount).
 */
export function importStatementCsv(
  state: LedgerState,
  csvText: string,
  options: { accountRef?: string; accountName?: string; preset?: CsvBankPreset; adjustBalance?: boolean } = {}
): CsvImportResult {
  const lines = String(csvText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return { imported: 0, duplicates: 0, skipped: lines.length };

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const colIdx = (candidates: string[]) => headers.findIndex((h) => candidates.some((c) => h.includes(c)));
  const iDate = colIdx(['date', '日期', 'transaction date']);
  const iTitle = colIdx(['description', 'title', '商戶', '摘要', '詳情', 'merchant', 'name']);
  const iAmt = colIdx(['amount', '金額', 'hkd']);
  const iDebit = colIdx(['debit', '支出', 'withdrawal', 'out']);
  const iCredit = colIdx(['credit', '收入', 'deposit', 'in']);
  const iCat = colIdx(['category', '分類']);

  let imported = 0;
  let duplicates = 0;
  let skipped = 0;
  const existingSnapshot = state.transactions.slice();
  const matchedExistingIds = new Set<string>();

  for (let r = 1; r < lines.length; r++) {
    const cols = parseCsvLine(lines[r]);
    const rawDate = iDate >= 0 ? cols[iDate] : cols[0];
    // Support DD/MM/YYYY or YYYY/MM/DD or YYYY-MM-DD
    let isoDate = '';
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(rawDate)) {
      const [y, m, d] = rawDate.split(/[-/]/);
      isoDate = safeDateISO(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, '');
    } else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(rawDate)) {
      const [d, m, y] = rawDate.split('/');
      isoDate = safeDateISO(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, '');
    }
    const title = (iTitle >= 0 ? cols[iTitle] : cols[1]) || '銀行帳單交易';
    let signedAmt = 0;
    if (iAmt >= 0 && cols[iAmt]) {
      signedAmt = Number(cols[iAmt].replace(/[$,\sHKD]/gi, ''));
    } else {
      const deb = iDebit >= 0 ? Math.abs(Number((cols[iDebit] || '').replace(/[$,\s]/g, ''))) : 0;
      const cre = iCredit >= 0 ? Math.abs(Number((cols[iCredit] || '').replace(/[$,\s]/g, ''))) : 0;
      signedAmt = cre > 0 ? cre : -deb;
    }
    const absAmt = financeMoney(Math.abs(signedAmt));
    if (!isoDate || !Number.isFinite(signedAmt) || absAmt <= 0) {
      skipped++;
      continue;
    }
    const txType: 'expense' | 'income' = signedAmt < 0 ? 'expense' : 'income';
    const category = (iCat >= 0 && cols[iCat]) || (txType === 'income' ? '其他' : '日常');

    // 1-to-1 fuzzy deduplication against pre-existing ledger entries (±2 days, exact amount, same type & account)
    // Prevents falsely dropping two identical legitimate expenses on the same day inside the same statement CSV.
    const matchedExisting = existingSnapshot.find(
      (ex) =>
        !matchedExistingIds.has(ex.id) &&
        ex.type === txType &&
        Math.abs(ex.amountHKD - absAmt) < 0.005 &&
        daysBetween(ex.date, isoDate) <= 2 &&
        (!options.accountRef || !ex.accountRef || ex.accountRef === options.accountRef)
    );
    if (matchedExisting) {
      matchedExistingIds.add(matchedExisting.id);
      duplicates++;
      continue;
    }

    const tx: Transaction = {
      id: createUniqueId('txcsv'),
      date: isoDate,
      type: txType,
      title,
      category,
      amountHKD: absAmt,
      grossAmountHKD: absAmt,
      originalCurrency: 'HKD',
      originalAmount: absAmt,
      txFxRate: 1,
      accountRef: options.accountRef,
      accountName: options.accountName || 'CSV 匯入',
      isCard: !!options.accountRef?.startsWith('card:'),
      reconciled: true,
      importSource: 'CSV',
      _nonFinancial: !options.adjustBalance,
      importNotice: options.adjustBalance ? 'CSV 匯入並計入結餘' : 'CSV 歷史匯入：不調整結餘',
    };

    if (options.adjustBalance && options.accountRef) {
      const res = commitTransaction(state, tx);
      if (res.ok) imported++;
      else skipped++;
    } else {
      state.transactions.unshift(tx);
      imported++;
    }
  }

  return { imported, duplicates, skipped };
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Generates an Excel/Numbers-friendly UTF-8 BOM CSV file from a list of transactions.
 */
export function exportTransactionsCsv(transactions: Transaction[]): string {
  const header = [
    '日期',
    '類型',
    '標題／商戶',
    '主分類',
    '子分類',
    '港幣金額 (HKD)',
    '原始貨幣',
    '原始金額',
    '匯率',
    '戶口／信用卡',
    '回贈／里數',
    '已對帳',
    '待報銷',
    '標籤',
    '備註',
  ];
  const rows = transactions.map((tx) => {
    const signedHKD =
      tx.type === 'expense' ? -Math.abs(tx.amountHKD) : tx.type === 'income' || tx.type === 'stock_dividend' ? Math.abs(tx.amountHKD) : tx.amountHKD;
    return [
      tx.date,
      tx.type,
      tx.title,
      tx.category,
      tx.subcategory || '',
      signedHKD.toFixed(2),
      tx.originalCurrency || 'HKD',
      tx.originalAmount != null ? Number(tx.originalAmount).toFixed(2) : Math.abs(tx.amountHKD).toFixed(2),
      tx.txFxRate != null ? Number(tx.txFxRate).toFixed(4) : '1.0000',
      tx.accountName || '',
      tx.rebateEarned ? `${tx.rebateEarned} ${tx.rebateUnit || ''}`.trim() : '',
      tx.reconciled ? '是' : '否',
      tx.reimbursable ? (tx.reimbursed ? '已報銷' : '待報銷') : '',
      (tx.tags || []).join(';'),
      tx.note || '',
    ]
      .map(csvCell)
      .join(',');
  });
  return `\uFEFF${header.map(csvCell).join(',')}\r\n${rows.join('\r\n')}`;
}
