import type { LedgerState, Transaction } from '../types/ledger.ts';
import { createUniqueId, financeMoney, getCurrencyRate, getLocalDateStr, safeDateISO } from './money.ts';
import { accountCurrency, commitTransaction, getAccountCurrencyBalances, resolveAccountTargetCurrency } from './ledger.ts';
import { computeCardRebate } from './cards.ts';
import { displayCategory, displaySubcategory, type AppLanguage } from './i18n.ts';

export interface ReconcileSummary {
  ref: string;
  currency: string;
  bookBalanceHKD: number;
  reconciledCount: number;
  unreconciledCount: number;
  unreconciledDeltaHKD: number;
  statementDiffHKD: number | null;
}

function resolveNativeAmount(
  explicitNative: number | null | undefined,
  amountHKD: number,
  currency: string,
  state: LedgerState
): number {
  if (explicitNative != null && Number.isFinite(Number(explicitNative))) {
    return financeMoney(Math.abs(Number(explicitNative)));
  }
  const fx = getCurrencyRate(currency, state.fxRates, state.fxManualOverrides) || 1;
  return financeMoney(Math.abs(Number(amountHKD || 0)) / fx);
}

export function computeReconcileSummary(
  state: LedgerState,
  accountRef: string,
  statementBalance?: number | null,
  targetCurrency?: string
): ReconcileSummary {
  const isCard = accountRef.startsWith('card:');
  const id = accountRef.slice(isCard ? 5 : 4);
  let bookBalanceHKD = 0;
  let currency = 'HKD';
  let accPrimaryCcy = 'HKD';
  let isLoan = false;
  if (isCard) {
    const c = state.creditCards.find((x) => x.id === id);
    if (c) bookBalanceHKD = financeMoney(c.billedAmount + c.unbilledAmount - c.prepaidBalance);
  } else {
    const a = state.accounts.find((x) => x.id === id);
    if (a) {
      accPrimaryCcy = accountCurrency(a);
      isLoan = a.type === 'loan';
      const requestedCcy = String(targetCurrency || '').trim().toUpperCase();
      const pockets = getAccountCurrencyBalances(a);
      currency = requestedCcy && requestedCcy in pockets ? requestedCcy : accPrimaryCcy;
      bookBalanceHKD = financeMoney(pockets[currency] ?? a.balance);
    }
  }

  let reconciledCount = 0;
  let unreconciledCount = 0;
  let unreconciledDeltaHKD = 0;

  for (const tx of state.transactions) {
    let matched = false;
    let delta = 0;

    if (isCard) {
      const cardMatch = tx.accountRef === accountRef || tx.cardId === id || tx.rebateOffsetCardId === id;
      if (cardMatch) {
        matched = true;
        if (tx.type === 'expense') delta -= financeMoney(tx.amountHKD || 0);
        else if (tx.type === 'income') delta += financeMoney(tx.amountHKD || 0);
        else if (tx.type === 'repay') delta += financeMoney(tx.amountHKD || 0);
        else if (tx.type === 'cashout') delta -= financeMoney(tx.amountHKD || 0);
      }
    } else {
      if (tx.type === 'expense' || tx.type === 'income' || tx.type === 'stock_dividend') {
        if (tx.accountRef === accountRef) {
          const txCcy = String(tx.accountCurrency || accPrimaryCcy).toUpperCase();
          if (txCcy === currency) {
            matched = true;
            const nativeAmt = resolveNativeAmount(tx.accountAmount, tx.amountHKD, currency, state);
            if (tx.type === 'expense') delta += isLoan ? nativeAmt : -nativeAmt;
            else delta += isLoan ? -nativeAmt : nativeAmt;
          }
        }
      } else if (tx.type === 'transfer') {
        const fromId = tx.fromAccountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '');
        const toId = tx.toAccountId || '';
        const fromCcy = String(tx.fromCurrency || accPrimaryCcy).toUpperCase();
        const toCcy = String(tx.toCurrency || accPrimaryCcy).toUpperCase();
        if (fromId === id && fromCcy === currency) {
          matched = true;
          delta -= resolveNativeAmount(tx.fromAmount, tx.amountHKD, currency, state);
        }
        if (toId === id && toCcy === currency) {
          matched = true;
          const inflow = isLoan
            ? resolveNativeAmount(tx.loanPrincipalHKD ?? tx.toAmount, tx.loanPrincipalHKD ?? tx.amountHKD, currency, state)
            : resolveNativeAmount(tx.toAmount, tx.amountHKD, currency, state);
          delta += isLoan ? -inflow : inflow;
        }
      } else if (tx.type === 'repay') {
        const fromId = tx.fromAccountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '');
        if (fromId === id) {
          const txCcy = String(tx.fromCurrency || tx.accountCurrency || accPrimaryCcy).toUpperCase();
          if (txCcy === currency) {
            matched = true;
            delta -= resolveNativeAmount(tx.fromAmount ?? tx.accountAmount, tx.amountHKD, currency, state);
          }
        }
      } else if (tx.type === 'cashout') {
        const destId = tx.destinationAccountId || tx.bankId || tx.walletId || '';
        if (destId === id) {
          const txCcy = String(tx.accountCurrency || accPrimaryCcy).toUpperCase();
          if (txCcy === currency) {
            matched = true;
            delta += resolveNativeAmount(tx.destinationAmount, tx.netCashAmt ?? tx.amountHKD, currency, state);
          }
        }
      } else if (tx.type === 'stock') {
        const accId = tx.accountId || (tx.accountRef?.startsWith('acc:') ? tx.accountRef.slice(4) : '');
        if (accId === id) {
          const txCcy = String(tx.accountCurrency || tx.originalCurrency || accPrimaryCcy).toUpperCase();
          if (txCcy === currency) {
            matched = true;
            const nativeAmt = resolveNativeAmount(tx.accountAmount, tx.amountHKD, currency, state);
            delta += tx.stockAction === 'sell' ? nativeAmt : -nativeAmt;
          }
        }
      }
    }

    if (!matched) continue;
    if (tx.reconciled) {
      reconciledCount++;
    } else {
      unreconciledCount++;
      unreconciledDeltaHKD += delta;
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
  dateISO = getLocalDateStr(),
  targetCurrency?: string
): { ok: boolean; error?: string; diff?: number; currency?: string } {
  const summary = computeReconcileSummary(state, accountRef, statementBalance, targetCurrency);
  const diff = summary.statementDiffHKD || 0;
  const ccy = summary.currency || 'HKD';
  if (Math.abs(diff) < 0.005) {
    return { ok: true, diff: 0, currency: ccy };
  }
  const isCard = accountRef.startsWith('card:');
  const id = accountRef.slice(isCard ? 5 : 4);
  const acc = !isCard ? state.accounts.find((a) => a.id === id) : undefined;
  const isLoan = acc?.type === 'loan';
  const entityName = isCard
    ? state.creditCards.find((c) => c.id === id)?.name || '信用卡'
    : acc?.name || '戶口';

  // For bank/wallet/broker/deposit/mpf: positive diff = income adjustment, negative = expense adjustment
  // For card debt & loan debt: positive diff (statement debt > book debt) = expense adjustment (debt increases), negative = income adjustment (debt decreases)
  const txType: 'expense' | 'income' = isCard || isLoan ? (diff > 0 ? 'expense' : 'income') : diff > 0 ? 'income' : 'expense';
  const absOrigDiff = financeMoney(Math.abs(diff));
  const fx = ccy === 'HKD' ? 1 : getCurrencyRate(ccy, state.fxRates, state.fxManualOverrides) || 1;
  const absHKDDiff = financeMoney(absOrigDiff * fx);

  const tx: Transaction = {
    id: createUniqueId('txcal'),
    date: safeDateISO(dateISO),
    type: txType,
    title: `對帳餘額校準 · ${entityName}${!isCard && targetCurrency ? ` (${ccy})` : ''}`,
    category: '其他',
    amountHKD: absHKDDiff,
    grossAmountHKD: absHKDDiff,
    originalCurrency: ccy,
    originalAmount: absOrigDiff,
    txFxRate: fx,
    accountRef,
    accountName: entityName,
    accountCurrency: !isCard ? ccy : null,
    accountAmount: !isCard ? absOrigDiff : null,
    isCard,
    rebateEarned: 0,
    rebateRuleId: null,
    reconciled: true,
    excludeFromStats: true,
    note: `按月結單餘額 ${ccy} ${statementBalance.toFixed(2)} 自動校準（不計入收支預算）`,
  };
  const res = commitTransaction(state, tx);
  return { ...res, diff, currency: ccy };
}

export type CsvBankPreset = 'generic' | 'hsbc' | 'bochk' | 'hangseng' | 'scb' | 'citi' | 'za' | 'mox';

export interface CsvImportResult {
  imported: number;
  duplicates: number;
  skipped: number;
}

/**
 * RFC-4180 compliant CSV record splitter supporting quoted commas, escaped quotes (""),
 * and embedded newlines inside quoted fields.
 */
function parseCsvRecords(csvText: string): string[][] {
  const input = String(csvText || '').replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') {
      if (inQuotes && input[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      row.push(cur.trim());
      cur = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(cur.trim());
      cur = '';
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur.trim());
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
  }
  return records;
}

const CSV_CURRENCY_PREFIX_MAP: Array<{ code: string; regex: RegExp }> = [
  { code: 'HKD', regex: /(?:HKD|HK\$)/i },
  { code: 'USD', regex: /(?:USD|US\$)/i },
  { code: 'CNY', regex: /(?:CNY|RMB|CN¥)/i },
  { code: 'JPY', regex: /(?:JPY|JP¥|¥)/i },
  { code: 'EUR', regex: /(?:EUR|€)/i },
  { code: 'GBP', regex: /(?:GBP|£)/i },
  { code: 'AUD', regex: /(?:AUD|A\$)/i },
  { code: 'CAD', regex: /(?:CAD|C\$)/i },
  { code: 'SGD', regex: /(?:SGD|S\$)/i },
  { code: 'TWD', regex: /(?:TWD|NT\$)/i },
  { code: 'CHF', regex: /\bCHF\b/i },
  { code: 'KRW', regex: /(?:KRW|₩)/i },
  { code: 'THB', regex: /(?:THB|฿)/i },
  { code: 'MYR', regex: /(?:MYR|\bRM\b)/i },
  { code: 'NZD', regex: /\bNZD\b/i },
  { code: 'MOP', regex: /\bMOP\b/i },
];

function detectCurrencyInText(raw: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  for (const { code, regex } of CSV_CURRENCY_PREFIX_MAP) {
    if (regex.test(s)) return code;
  }
  return null;
}

function parseNumericAmountCell(rawCell: string): number {
  const cleaned = String(rawCell || '')
    .replace(/(?:HKD|USD|CNY|RMB|JPY|EUR|GBP|AUD|CAD|SGD|TWD|CHF|KRW|THB|MYR|NZD|MOP|HK\$|US\$|NT\$|A\$|S\$|C\$|JP¥|CN¥|RM)/gi, '')
    .replace(/\b(?:CR|DR)\b/gi, '')
    .replace(/[$,€£¥₩฿()\s]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '+') return NaN;
  return Number(cleaned);
}

function daysBetween(isoA: string, isoB: string): number {
  const a = new Date(isoA).getTime();
  const b = new Date(isoB).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.abs(Math.round((a - b) / 86_400_000));
}

function parseBankDateToISO(rawDate: string): string {
  const s = String(rawDate || '').trim();
  if (!s) return '';
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)) {
    const [y, m, d] = s.slice(0, 10).split(/[-/]/);
    return safeDateISO(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, '');
  }
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(s)) {
    const [d, m, y] = s.split(/[-/]/);
    return safeDateISO(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, '');
  }
  // Support "25 Dec 2026" (HSBC / SCB / Citi HK statements)
  const monMap: Record<string, string> = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
  };
  const mText = s.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
  if (mText) {
    const mm = monMap[mText[2].toLowerCase()];
    if (mm) return safeDateISO(`${mText[3]}-${mm}-${mText[1].padStart(2, '0')}`, '');
  }
  return '';
}

export interface CsvParsedRow {
  date: string;
  title: string;
  type: 'expense' | 'income';
  amountHKD: number;
  originalCurrency: string;
  originalAmount: number;
  fxRate: number;
  category: string;
  isDuplicate: boolean;
}

export interface CsvPreviewResult {
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  skippedCount: number;
  expenseTotalHKD: number;
  incomeTotalHKD: number;
  sampleRows: CsvParsedRow[];
  recommendedInvertSign: boolean;
}

export interface CsvImportOptions {
  accountRef?: string;
  accountName?: string;
  currency?: string;
  preset?: CsvBankPreset;
  adjustBalance?: boolean;
  invertSign?: boolean;
}

/**
 * Parses a Hong Kong bank/card CSV statement into normalized rows with duplicate detection,
 * multi-currency support (detecting Currency column, currency symbols, or target account currency),
 * and HK bank preset sign conventions.
 */
export function parseStatementCsvRows(
  state: LedgerState,
  csvText: string,
  options: CsvImportOptions = {}
): { rows: CsvParsedRow[]; skipped: number; recommendedInvertSign: boolean } {
  const records = parseCsvRecords(csvText);
  if (records.length < 2) return { rows: [], skipped: records.length, recommendedInvertSign: false };

  const headers = records[0].map((h) => h.toLowerCase());
  const colIdx = (candidates: string[]) => headers.findIndex((h) => candidates.some((c) => h.includes(c)));
  const iDate = colIdx(['transaction date', 'posting date', 'value date', 'date', '交易日期', '入帳日期', '日期']);
  const iTitle = colIdx(['description', 'transaction details', 'particulars', 'narrative', 'title', '商戶', '摘要', '詳情', '備註', 'merchant', 'name']);
  const iAmt = colIdx(['billing amount', 'transaction amount', 'amount', '金額', '交易金額', 'hkd']);
  const iDebit = colIdx(['debit', '支出', '提款', 'withdrawal', 'paid out', 'out']);
  const iCredit = colIdx(['credit', '收入', '存款', 'deposit', 'paid in', 'in']);
  const iCcy = colIdx(['currency', 'ccy', '貨幣', '幣種']);
  const iCat = colIdx(['category', '分類', '類別']);

  const isCardTarget = Boolean(options.accountRef?.startsWith('card:'));
  const targetAcc =
    !isCardTarget && options.accountRef?.startsWith('acc:')
      ? state.accounts.find((a) => a.id === options.accountRef!.slice(4))
      : undefined;
  const defaultCurrency = String(
    options.currency || (targetAcc ? accountCurrency(targetAcc) : 'HKD')
  )
    .trim()
    .toUpperCase() || 'HKD';

  // Hong Kong credit-card CSVs (HSBC / Hang Seng / Citi / SCB / Mox Card) frequently export charges as positive numbers
  // in a single Amount/Billing Amount column (without DR/CR suffix), and payments/refunds as negative or CR.
  const cardChargePositivePreset =
    isCardTarget &&
    (options.preset === 'hsbc' ||
      options.preset === 'hangseng' ||
      options.preset === 'citi' ||
      options.preset === 'scb' ||
      options.preset === 'mox');

  const existingSnapshot = state.transactions.slice();
  const matchedExistingIds = new Set<string>();
  const rows: CsvParsedRow[] = [];
  let skipped = 0;
  let unsignedSingleColPositives = 0;
  let unsignedSingleColTotal = 0;

  for (let r = 1; r < records.length; r++) {
    const cols = records[r];
    const rawDate = iDate >= 0 ? cols[iDate] : cols[0];
    const isoDate = parseBankDateToISO(rawDate);
    const title = ((iTitle >= 0 ? cols[iTitle] : cols[1]) || '銀行帳單交易').replace(/\s+/g, ' ').trim();
    let signedAmt = 0;
    let hadExplicitSignMarker = false;
    const rawAmtCell = iAmt >= 0 ? cols[iAmt] || '' : '';
    const explicitColCcy = iCcy >= 0 ? detectCurrencyInText(cols[iCcy] || '') || String(cols[iCcy] || '').trim().toUpperCase() : '';
    let rowCcy = explicitColCcy && /^[A-Z]{3}$/.test(explicitColCcy) ? explicitColCcy : '';

    if (rawAmtCell) {
      if (!rowCcy) rowCcy = detectCurrencyInText(rawAmtCell) || '';
      const isCR = /\bCR\b/i.test(rawAmtCell);
      const isDR = /\bDR\b/i.test(rawAmtCell);
      const numVal = parseNumericAmountCell(rawAmtCell);
      const isParenNeg = /^\(.*\)$/.test(rawAmtCell.trim());
      if (isDR || isParenNeg) {
        signedAmt = -Math.abs(numVal);
        hadExplicitSignMarker = true;
      } else if (isCR) {
        signedAmt = Math.abs(numVal);
        hadExplicitSignMarker = true;
      } else {
        signedAmt = numVal;
        unsignedSingleColTotal++;
        if (numVal > 0) unsignedSingleColPositives++;
      }
      if (!hadExplicitSignMarker && cardChargePositivePreset) {
        signedAmt = -signedAmt;
      }
    } else {
      const debRaw = iDebit >= 0 ? cols[iDebit] || '' : '';
      const creRaw = iCredit >= 0 ? cols[iCredit] || '' : '';
      if (!rowCcy) rowCcy = detectCurrencyInText(debRaw) || detectCurrencyInText(creRaw) || '';
      const debParsed = debRaw ? parseNumericAmountCell(debRaw) : 0;
      const creParsed = creRaw ? parseNumericAmountCell(creRaw) : 0;
      const deb = Number.isFinite(debParsed) ? Math.abs(debParsed) : 0;
      const cre = Number.isFinite(creParsed) ? Math.abs(creParsed) : 0;
      signedAmt = cre > 0 ? cre : -deb;
      hadExplicitSignMarker = true;
    }

    if (options.invertSign) {
      signedAmt = -signedAmt;
    }

    const origCcy = rowCcy || defaultCurrency;
    const fx = origCcy === 'HKD' ? 1 : getCurrencyRate(origCcy, state.fxRates, state.fxManualOverrides) || 1;
    const absOrig = financeMoney(Math.abs(signedAmt));
    const absHKD = origCcy === 'HKD' ? absOrig : financeMoney(absOrig * fx);
    if (!isoDate || !Number.isFinite(signedAmt) || absOrig <= 0) {
      skipped++;
      continue;
    }
    const txType: 'expense' | 'income' = signedAmt < 0 ? 'expense' : 'income';
    const category = (iCat >= 0 && cols[iCat]) || (txType === 'income' ? '其他' : '日常');

    const matchedExisting = existingSnapshot.find(
      (ex) =>
        !matchedExistingIds.has(ex.id) &&
        ex.type === txType &&
        (Math.abs(ex.amountHKD - absHKD) < 0.005 ||
          (origCcy !== 'HKD' &&
            String(ex.originalCurrency || '').toUpperCase() === origCcy &&
            Math.abs(Number(ex.originalAmount || 0) - absOrig) < 0.005)) &&
        daysBetween(ex.date, isoDate) <= 2 &&
        (!options.accountRef || !ex.accountRef || ex.accountRef === options.accountRef)
    );
    let isDuplicate = false;
    if (matchedExisting) {
      matchedExistingIds.add(matchedExisting.id);
      isDuplicate = true;
    }

    rows.push({
      date: isoDate,
      title,
      type: txType,
      amountHKD: absHKD,
      originalCurrency: origCcy,
      originalAmount: absOrig,
      fxRate: fx,
      category,
      isDuplicate,
    });
  }

  const recommendedInvertSign =
    isCardTarget &&
    !cardChargePositivePreset &&
    unsignedSingleColTotal >= 2 &&
    unsignedSingleColPositives / unsignedSingleColTotal >= 0.7;

  return { rows, skipped, recommendedInvertSign };
}

export function previewStatementCsv(
  state: LedgerState,
  csvText: string,
  options: CsvImportOptions = {}
): CsvPreviewResult {
  const parsed = parseStatementCsvRows(state, csvText, options);
  let validCount = 0;
  let duplicateCount = 0;
  let expenseTotalHKD = 0;
  let incomeTotalHKD = 0;

  for (const row of parsed.rows) {
    if (row.isDuplicate) {
      duplicateCount++;
    } else {
      validCount++;
      if (row.type === 'expense') expenseTotalHKD += row.amountHKD;
      else incomeTotalHKD += row.amountHKD;
    }
  }

  return {
    totalRows: parsed.rows.length + parsed.skipped,
    validCount,
    duplicateCount,
    skippedCount: parsed.skipped,
    expenseTotalHKD: financeMoney(expenseTotalHKD),
    incomeTotalHKD: financeMoney(incomeTotalHKD),
    sampleRows: parsed.rows.slice(0, 5),
    recommendedInvertSign: parsed.recommendedInvertSign,
  };
}

/**
 * Smart statement CSV importer supporting HK banks (HSBC/BOCHK/Hang Seng/SCB/Citi/ZA/Mox/Generic)
 * with fuzzy deduplication (±2 days + exact amount), multi-currency account pocket support,
 * credit-card sign handling, and automatic card reward computation.
 */
export function importStatementCsv(
  state: LedgerState,
  csvText: string,
  options: CsvImportOptions = {}
): CsvImportResult {
  const parsed = parseStatementCsvRows(state, csvText, options);
  let imported = 0;
  let duplicates = 0;
  let skipped = parsed.skipped;
  const isCard = Boolean(options.accountRef?.startsWith('card:'));
  const targetCard = isCard ? state.creditCards.find((c) => c.id === options.accountRef!.slice(5)) : undefined;
  const targetAcc =
    !isCard && options.accountRef?.startsWith('acc:')
      ? state.accounts.find((a) => a.id === options.accountRef!.slice(4))
      : undefined;

  for (const row of parsed.rows) {
    if (row.isDuplicate) {
      duplicates++;
      continue;
    }

    const accCcy = targetAcc ? resolveAccountTargetCurrency(targetAcc, options.currency, row.originalCurrency) : undefined;
    const tx: Transaction = {
      id: createUniqueId('txcsv'),
      date: row.date,
      type: row.type,
      title: row.title,
      merchant: row.title,
      category: row.category,
      amountHKD: row.amountHKD,
      grossAmountHKD: row.amountHKD,
      originalCurrency: row.originalCurrency,
      originalAmount: row.originalAmount,
      txFxRate: row.fxRate,
      accountRef: options.accountRef,
      accountName: options.accountName || targetCard?.name || targetAcc?.name || 'CSV 匯入',
      accountCurrency: accCcy,
      accountAmount: accCcy && accCcy === row.originalCurrency ? row.originalAmount : null,
      isCard,
      reconciled: true,
      importSource: 'CSV',
      _nonFinancial: !options.adjustBalance,
      importNotice: options.adjustBalance ? 'CSV 匯入並計入結餘' : 'CSV 歷史匯入：不調整結餘',
      updatedAt: new Date().toISOString(),
    };

    if (isCard && targetCard && row.type === 'expense' && options.adjustBalance) {
      const rw = computeCardRebate(
        targetCard,
        tx.amountHKD,
        tx.category,
        tx.merchant || tx.title,
        tx.date,
        state.transactions
      );
      tx.rebateEarned = rw.rebate;
      tx.rebateUnit = rw.unit;
      tx.rebateRuleId = rw.ruleId;
      tx.rebateRuleName = rw.ruleName;
      tx.isPromo = rw.isPromo;
    }

    if (options.adjustBalance && options.accountRef) {
      const res = commitTransaction(state, tx);
      if (res.ok) imported++;
      else skipped++;
    } else {
      state.transactions.unshift(tx);
      imported++;
    }
  }

  if (imported > 0 && !(options.adjustBalance && options.accountRef)) {
    state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
    state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + imported;
  }

  return { imported, duplicates, skipped };
}

function csvCell(val: unknown): string {
  let s = String(val ?? '');
  // Neutralize Excel/Sheets CSV Formula Injection on non-numeric text starting with =, +, -, @, tab, or CR
  const isNumericLiteral = /^[+-]?\d+(?:\.\d+)?$/.test(s.trim());
  if (!isNumericLiteral && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Generates an Excel/Numbers-friendly UTF-8 BOM CSV file from a list of transactions.
 */
export function exportTransactionsCsv(transactions: Transaction[], lang: AppLanguage = 'zh-HK'): string {
  const isEn = lang === 'en';
  const header = isEn
    ? [
        'Date',
        'Type',
        'Title / Merchant',
        'Category',
        'Subcategory',
        'Amount (HKD)',
        'Original Currency',
        'Original Amount',
        'FX Rate',
        'Account / Card',
        'Rebate / Miles',
        'Reconciled',
        'Reimbursement',
        'Tags',
        'Note',
      ]
    : [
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
    const catLabel = isEn ? displayCategory(tx.category, 'en') : tx.category;
    const subLabel = isEn && tx.subcategory ? displaySubcategory(tx.subcategory, 'en') : tx.subcategory || '';
    return [
      tx.date,
      tx.type,
      tx.title,
      catLabel,
      subLabel,
      signedHKD.toFixed(2),
      tx.originalCurrency || 'HKD',
      tx.originalAmount != null ? Number(tx.originalAmount).toFixed(2) : Math.abs(tx.amountHKD).toFixed(2),
      tx.txFxRate != null ? Number(tx.txFxRate).toFixed(4) : '1.0000',
      tx.accountName || '',
      tx.rebateEarned ? `${tx.rebateEarned} ${tx.rebateUnit || ''}`.trim() : '',
      tx.reconciled ? (isEn ? 'Yes' : '是') : isEn ? 'No' : '否',
      tx.reimbursable ? (tx.reimbursed ? (isEn ? 'Claimed' : '已報銷') : isEn ? 'Pending' : '待報銷') : '',
      (tx.tags || []).join(';'),
      tx.note || '',
    ]
      .map(csvCell)
      .join(',');
  });
  return `\uFEFF${header.map(csvCell).join(',')}\r\n${rows.join('\r\n')}`;
}
