import type { LedgerState, SummaryPeriod } from '../types/ledger.ts';
import { computeNetWorthSummary, computeAccountTotalHKD } from './ledger.ts';
import { computeCategoryBreakdown, computePeriodCashflowSummary, isTxCountedInSummary } from './analytics.ts';
import { financeMoney, formatMoney, getLocalDateStr } from './money.ts';
import { displayCardName, displayCategory, resolveLanguage, tr, type AppLanguage } from './i18n.ts';
import { getPlatformCapabilities } from '../platform/bridge.ts';

export interface PdfJpegPage {
  jpegBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
}

export interface MonthlyPdfOptions {
  period?: SummaryPeriod;
  includeTransactions?: boolean;
  hideBalance?: boolean;
  maxTransactions?: number;
}

export interface MonthlyPdfExportResult {
  ok: boolean;
  method?: 'share' | 'download' | 'cancelled';
  filename?: string;
  pageCount?: number;
  error?: string;
}

const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
const CANVAS_W = 1240;
const CANVAS_H = 1754;
const FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang HK", "PingFang TC", "Noto Sans CJK TC", "Microsoft JhengHei", "Helvetica Neue", Arial, sans-serif';

const BAR_COLORS = [
  '#10b981',
  '#3b82f6',
  '#8b5cf6',
  '#f59e0b',
  '#ef4444',
  '#06b6d4',
  '#ec4899',
  '#64748b',
];

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

/**
 * Pure zero-dependency PDF 1.4 builder that wraps one or more A4 JPEG pages
 * into a standards-compliant binary PDF document with accurate byte offsets.
 */
export function buildPdfFromJpegPages(pages: PdfJpegPage[]): Uint8Array {
  if (!pages.length) {
    throw new Error('At least one page is required to build a PDF');
  }

  // Object numbering:
  // 1 = Catalog
  // 2 = Pages
  // For each page i (0-based):
  //   pageObj = 3 + i * 3
  //   imgObj  = 4 + i * 3
  //   cntObj  = 5 + i * 3
  const totalObjects = 2 + pages.length * 3;
  const chunks: Uint8Array[] = [];
  const offsets: number[] = new Array(totalObjects + 1).fill(0);
  let cursor = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    cursor += bytes.length;
  };
  const pushAscii = (text: string) => pushBytes(asciiBytes(text));

  // PDF 1.4 header + binary comment marker
  pushAscii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // 1 0 obj: Catalog
  offsets[1] = cursor;
  pushAscii('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2 0 obj: Pages
  const kidsRefs = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  offsets[2] = cursor;
  pushAscii(`2 0 obj\n<< /Type /Pages /Kids [ ${kidsRefs} ] /Count ${pages.length} >>\nendobj\n`);

  pages.forEach((pg, i) => {
    const pageId = 3 + i * 3;
    const imgId = 4 + i * 3;
    const cntId = 5 + i * 3;

    // Page object
    offsets[pageId] = cursor;
    pushAscii(
      `${pageId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH_PT.toFixed(2)} ${A4_HEIGHT_PT.toFixed(2)}] ` +
        `/Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>\nendobj\n`
    );

    // Image XObject (JPEG /DCTDecode)
    offsets[imgId] = cursor;
    pushAscii(
      `${imgId} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${pg.widthPx} /Height ${pg.heightPx} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpegBytes.length} >>\nstream\n`
    );
    pushBytes(pg.jpegBytes);
    pushAscii('\nendstream\nendobj\n');

    // Page Content stream drawing image full-bleed onto A4 page
    const drawCmd = `q\n${A4_WIDTH_PT.toFixed(2)} 0 0 ${A4_HEIGHT_PT.toFixed(2)} 0 0 cm\n/Im${i} Do\nQ\n`;
    offsets[cntId] = cursor;
    pushAscii(`${cntId} 0 obj\n<< /Length ${drawCmd.length} >>\nstream\n${drawCmd}endstream\nendobj\n`);
  });

  // Cross-reference table
  const xrefPos = cursor;
  pushAscii(`xref\n0 ${totalObjects + 1}\n`);
  pushAscii('0000000000 65535 f \n');
  for (let id = 1; id <= totalObjects; id++) {
    pushAscii(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }

  pushAscii(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return concatUint8Arrays(chunks);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function clipText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const raw = String(text || '');
  if (ctx.measureText(raw).width <= maxWidth) return raw;
  let lo = 0;
  let hi = raw.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(raw.slice(0, mid) + '…').width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return raw.slice(0, Math.max(0, lo)) + '…';
}

function createA4Canvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  return { canvas, ctx };
}

async function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.92): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (blob) {
    return new Uint8Array(await blob.arrayBuffer());
  }
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function drawFooter(
  ctx: CanvasRenderingContext2D,
  lang: AppLanguage,
  pageNum: number,
  totalPages: number,
  dateStr: string
): void {
  const y = CANVAS_H - 58;
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(64, y - 24);
  ctx.lineTo(CANVAS_W - 64, y - 24);
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = `500 18px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.fillText(
    tr(
      lang,
      `LookUp$ 睇數 · 本機離線生成（${dateStr}）· 僅供個人財務參考`,
      `LookUp$ · Generated locally offline (${dateStr}) · Personal financial summary`
    ),
    64,
    y
  );
  ctx.textAlign = 'right';
  ctx.fillText(tr(lang, `第 ${pageNum} / ${totalPages} 頁`, `Page ${pageNum} of ${totalPages}`), CANVAS_W - 64, y);
  ctx.textAlign = 'left';
}

export async function renderMonthlyReportPages(
  state: LedgerState,
  opts: MonthlyPdfOptions = {}
): Promise<PdfJpegPage[]> {
  const lang = resolveLanguage(state.generalSettings.language);
  const period: SummaryPeriod = opts.period || state.summaryPeriod || 'month';
  const hide = Boolean(opts.hideBalance);
  const includeTxs = opts.includeTransactions !== false;
  const maxTxs = opts.maxTransactions ?? 32;
  const todayISO = getLocalDateStr();

  const nw = computeNetWorthSummary(state);
  const cashflow = computePeriodCashflowSummary(state, period);
  const breakdown = computeCategoryBreakdown(state, period);
  const savingsRate =
    cashflow.income > 0 ? Math.round(((cashflow.income - cashflow.expense) / cashflow.income) * 100) : null;

  const periodTxs = includeTxs
    ? state.transactions
        .filter((tx) => {
          if (!isTxCountedInSummary(state, tx)) return false;
          if (tx.type !== 'expense' && tx.type !== 'income') return false;
          if (cashflow.range.start && tx.date < cashflow.range.start) return false;
          if (cashflow.range.end && tx.date > cashflow.range.end) return false;
          return true;
        })
        .slice(0, maxTxs)
    : [];

  const totalPages = periodTxs.length > 0 ? 2 : 1;
  const pages: PdfJpegPage[] = [];

  // ==================== PAGE 1: Executive Summary & Balance Sheet ====================
  const { canvas: c1, ctx } = createA4Canvas();
  const M = 64;
  const innerW = CANVAS_W - M * 2;

  // Brand header banner
  drawRoundedRect(ctx, M, 52, innerW, 136, 20);
  ctx.fillStyle = '#0f172a';
  ctx.fill();

  ctx.fillStyle = '#34d399';
  ctx.font = `800 34px ${FONT_FAMILY}`;
  ctx.fillText(tr(lang, 'LookUp$ 睇數', 'LookUp$'), M + 32, 108);

  ctx.fillStyle = '#f8fafc';
  ctx.font = `700 24px ${FONT_FAMILY}`;
  ctx.fillText(
    tr(lang, '個人財務月報與資產負債摘要', 'Personal Monthly Financial Statement'),
    M + 32,
    152
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = '#e2e8f0';
  ctx.font = `700 22px ${FONT_FAMILY}`;
  ctx.fillText(
    tr(lang, `統計區間：${cashflow.periodLabel}`, `Period: ${cashflow.periodLabel}`),
    CANVAS_W - M - 32,
    108
  );
  ctx.fillStyle = '#94a3b8';
  ctx.font = `500 18px ${FONT_FAMILY}`;
  const rangeText =
    cashflow.range.start && cashflow.range.end
      ? `${cashflow.range.start} – ${cashflow.range.end}`
      : tr(lang, `截至 ${todayISO}`, `As of ${todayISO}`);
  ctx.fillText(rangeText, CANVAS_W - M - 32, 148);
  ctx.textAlign = 'left';

  // Section 1: Balance Sheet KPI 4-Card Row
  let y = 224;
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 24px ${FONT_FAMILY}`;
  ctx.fillText(tr(lang, '一、資產負債總覽（HKD）', '1. Balance Sheet Overview (HKD)'), M, y);
  y += 22;

  const kpiCards = [
    {
      label: tr(lang, '總淨資產', 'Net Worth'),
      val: formatMoney(nw.netWorthHKD, { hideBalance: hide }),
      color: '#0f172a',
      bg: '#ecfdf5',
      border: '#a7f3d0',
    },
    {
      label: tr(lang, '流動現金／銀行', 'Liquid Cash'),
      val: formatMoney(nw.liquidHKD, { hideBalance: hide }),
      color: '#047857',
      bg: '#f8fafc',
      border: '#cbd5e1',
    },
    {
      label: tr(lang, '證券・定期・MPF', 'Stocks / Dep / MPF'),
      val: formatMoney(financeMoney(nw.stockHKD + nw.depositHKD + nw.mpfHKD), { hideBalance: hide }),
      color: '#1d4ed8',
      bg: '#f8fafc',
      border: '#cbd5e1',
    },
    {
      label: tr(lang, '信用卡及貸款負債', 'Total Debt'),
      val: formatMoney(nw.totalDebtHKD, { hideBalance: hide }),
      color: nw.totalDebtHKD > 0 ? '#dc2626' : '#047857',
      bg: nw.totalDebtHKD > 0 ? '#fef2f2' : '#f8fafc',
      border: nw.totalDebtHKD > 0 ? '#fecaca' : '#cbd5e1',
    },
  ];

  const cardGap = 18;
  const cardW = (innerW - cardGap * 3) / 4;
  kpiCards.forEach((k, idx) => {
    const cx = M + idx * (cardW + cardGap);
    drawRoundedRect(ctx, cx, y, cardW, 110, 14);
    ctx.fillStyle = k.bg;
    ctx.fill();
    ctx.strokeStyle = k.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.font = `600 18px ${FONT_FAMILY}`;
    ctx.fillText(clipText(ctx, k.label, cardW - 28), cx + 16, y + 38);

    ctx.fillStyle = k.color;
    ctx.font = `800 26px ${FONT_FAMILY}`;
    ctx.fillText(clipText(ctx, k.val, cardW - 28), cx + 16, y + 84);
  });

  // Section 2: Period Cashflow Summary Strip
  y += 156;
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 24px ${FONT_FAMILY}`;
  ctx.fillText(
    tr(lang, `二、${cashflow.periodLabel}收支表現`, `2. ${cashflow.periodLabel} Cashflow Summary`),
    M,
    y
  );
  y += 22;

  drawRoundedRect(ctx, M, y, innerW, 102, 14);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const netFlow = financeMoney(cashflow.income - cashflow.expense);
  const flowCols = [
    {
      label: tr(lang, '總收入', 'Total Income'),
      val: formatMoney(cashflow.income, { showSign: true, hideBalance: hide }),
      color: '#047857',
    },
    {
      label: tr(lang, '淨支出（已扣退款）', 'Net Spend'),
      val: formatMoney(-cashflow.expense, { showSign: true, hideBalance: hide }),
      color: '#dc2626',
    },
    {
      label: tr(lang, '期內淨收支', 'Net Cashflow'),
      val: formatMoney(netFlow, { showSign: true, hideBalance: hide }),
      color: netFlow >= 0 ? '#047857' : '#dc2626',
    },
    {
      label: tr(lang, '儲蓄率', 'Savings Rate'),
      val: savingsRate == null ? '—' : `${savingsRate}%`,
      color: '#0f172a',
    },
  ];
  const flowColW = innerW / 4;
  flowCols.forEach((fc, idx) => {
    const fx = M + idx * flowColW + 24;
    if (idx > 0) {
      ctx.strokeStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.moveTo(M + idx * flowColW, y + 18);
      ctx.lineTo(M + idx * flowColW, y + 84);
      ctx.stroke();
    }
    ctx.fillStyle = '#64748b';
    ctx.font = `600 17px ${FONT_FAMILY}`;
    ctx.fillText(fc.label, fx, y + 36);
    ctx.fillStyle = fc.color;
    ctx.font = `800 25px ${FONT_FAMILY}`;
    ctx.fillText(clipText(ctx, fc.val, flowColW - 36), fx, y + 78);
  });

  // Section 3: Top Spending Categories Bar Chart
  y += 148;
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 24px ${FONT_FAMILY}`;
  ctx.fillText(
    tr(lang, '三、主要支出分類分佈（含多分類拆帳）', '3. Top Spending Categories (incl. Splits)'),
    M,
    y
  );
  y += 22;

  const topCats = breakdown.items.slice(0, 7);
  const catBoxH = Math.max(120, topCats.length * 46 + 34);
  drawRoundedRect(ctx, M, y, innerW, catBoxH, 14);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  if (topCats.length === 0) {
    ctx.fillStyle = '#64748b';
    ctx.font = `500 20px ${FONT_FAMILY}`;
    ctx.fillText(tr(lang, '此區間暫無支出紀錄。', 'No spending recorded in this period.'), M + 28, y + 66);
  } else {
    const maxCatAmt = Math.max(1, topCats[0].amount);
    topCats.forEach((item, idx) => {
      const ry = y + 38 + idx * 46;
      const catLabel = displayCategory(item.category, lang);
      ctx.fillStyle = '#0f172a';
      ctx.font = `700 19px ${FONT_FAMILY}`;
      ctx.fillText(clipText(ctx, catLabel, 210), M + 24, ry + 6);

      const barX = M + 250;
      const barMaxW = innerW - 520;
      const barW = Math.max(8, (item.amount / maxCatAmt) * barMaxW);
      drawRoundedRect(ctx, barX, ry - 12, barMaxW, 20, 10);
      ctx.fillStyle = '#f1f5f9';
      ctx.fill();

      drawRoundedRect(ctx, barX, ry - 12, barW, 20, 10);
      ctx.fillStyle = BAR_COLORS[idx % BAR_COLORS.length];
      ctx.fill();

      ctx.textAlign = 'right';
      ctx.fillStyle = '#0f172a';
      ctx.font = `700 19px ${FONT_FAMILY}`;
      ctx.fillText(
        `${formatMoney(item.amount, { hideBalance: hide })} (${item.pct.toFixed(1)}%)`,
        CANVAS_W - M - 24,
        ry + 6
      );
      ctx.textAlign = 'left';
    });
  }

  // Section 4: Accounts & Credit Cards Snapshot (Side by Side)
  y += catBoxH + 44;
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 24px ${FONT_FAMILY}`;
  ctx.fillText(tr(lang, '四、主要戶口結餘與信用卡結欠', '4. Accounts & Credit Cards Snapshot'), M, y);
  y += 22;

  const colW = (innerW - 24) / 2;
  const maxSectionH = CANVAS_H - 110 - y;
  const panelH = Math.max(220, maxSectionH);

  // Left box: Accounts
  drawRoundedRect(ctx, M, y, colW, panelH, 14);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 20px ${FONT_FAMILY}`;
  ctx.fillText(tr(lang, '戶口與儲蓄（折合 HKD）', 'Accounts (HKD Equiv.)'), M + 20, y + 36);

  const maxRows = Math.max(3, Math.floor((panelH - 64) / 40));
  const topAccs = state.accounts.slice(0, maxRows);
  topAccs.forEach((acc, idx) => {
    const ry = y + 74 + idx * 40;
    const hkd = computeAccountTotalHKD(acc, state.fxRates, state.fxManualOverrides);
    ctx.fillStyle = '#334155';
    ctx.font = `600 18px ${FONT_FAMILY}`;
    ctx.fillText(clipText(ctx, acc.name, colW - 190), M + 20, ry);
    ctx.textAlign = 'right';
    ctx.fillStyle = acc.type === 'loan' ? '#dc2626' : '#0f172a';
    ctx.font = `700 18px ${FONT_FAMILY}`;
    ctx.fillText(formatMoney(acc.type === 'loan' ? -hkd : hkd, { hideBalance: hide }), M + colW - 20, ry);
    ctx.textAlign = 'left';
  });

  // Right box: Credit Cards
  const rx = M + colW + 24;
  drawRoundedRect(ctx, rx, y, colW, panelH, 14);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 20px ${FONT_FAMILY}`;
  ctx.fillText(tr(lang, '信用卡結欠與應繳', 'Credit Cards (Due / Total)'), rx + 20, y + 36);

  const topCards = state.creditCards.slice(0, maxRows);
  if (topCards.length === 0) {
    ctx.fillStyle = '#64748b';
    ctx.font = `500 18px ${FONT_FAMILY}`;
    ctx.fillText(tr(lang, '暫無信用卡紀錄', 'No credit cards'), rx + 20, y + 76);
  } else {
    topCards.forEach((card, idx) => {
      const ry = y + 74 + idx * 40;
      const totalDebt = financeMoney(card.billedAmount + card.unbilledAmount);
      ctx.fillStyle = '#334155';
      ctx.font = `600 18px ${FONT_FAMILY}`;
      ctx.fillText(clipText(ctx, displayCardName(card.name, lang), colW - 210), rx + 20, ry);
      ctx.textAlign = 'right';
      ctx.fillStyle = totalDebt > 0 ? '#dc2626' : '#047857';
      ctx.font = `700 18px ${FONT_FAMILY}`;
      ctx.fillText(formatMoney(totalDebt, { hideBalance: hide }), rx + colW - 20, ry);
      ctx.textAlign = 'left';
    });
  }

  drawFooter(ctx, lang, 1, totalPages, todayISO);
  pages.push({
    jpegBytes: await canvasToJpegBytes(c1),
    widthPx: CANVAS_W,
    heightPx: CANVAS_H,
  });

  // ==================== PAGE 2: Itemized Transactions Statement ====================
  if (periodTxs.length > 0) {
    const { canvas: c2, ctx: ctx2 } = createA4Canvas();
    let y2 = 96;
    ctx2.fillStyle = '#0f172a';
    ctx2.font = `800 28px ${FONT_FAMILY}`;
    ctx2.fillText(
      tr(
        lang,
        `交易明細表（${cashflow.periodLabel} · 最近 ${periodTxs.length} 筆）`,
        `Transaction Statement (${cashflow.periodLabel} · Latest ${periodTxs.length})`
      ),
      M,
      y2
    );
    y2 += 24;

    // Table header
    drawRoundedRect(ctx2, M, y2, innerW, 44, 8);
    ctx2.fillStyle = '#0f172a';
    ctx2.fill();

    ctx2.fillStyle = '#f8fafc';
    ctx2.font = `700 17px ${FONT_FAMILY}`;
    ctx2.fillText(tr(lang, '日期', 'Date'), M + 16, y2 + 28);
    ctx2.fillText(tr(lang, '商戶／描述', 'Merchant / Title'), M + 165, y2 + 28);
    ctx2.fillText(tr(lang, '分類', 'Category'), M + 560, y2 + 28);
    ctx2.fillText(tr(lang, '付款來源', 'Source'), M + 725, y2 + 28);
    ctx2.textAlign = 'right';
    ctx2.fillText(tr(lang, '金額 (HKD)', 'Amount (HKD)'), CANVAS_W - M - 16, y2 + 28);
    ctx2.textAlign = 'left';

    y2 += 50;
    const rowH = 44;
    periodTxs.forEach((tx, idx) => {
      if (y2 + rowH > CANVAS_H - 96) return;
      if (idx % 2 === 1) {
        ctx2.fillStyle = '#f8fafc';
        ctx2.fillRect(M, y2, innerW, rowH);
      }
      ctx2.strokeStyle = '#e2e8f0';
      ctx2.lineWidth = 1;
      ctx2.beginPath();
      ctx2.moveTo(M, y2 + rowH);
      ctx2.lineTo(CANVAS_W - M, y2 + rowH);
      ctx2.stroke();

      const ty = y2 + 28;
      ctx2.fillStyle = '#475569';
      ctx2.font = `500 16px ${FONT_FAMILY}`;
      ctx2.fillText(tx.date, M + 16, ty);

      ctx2.fillStyle = '#0f172a';
      ctx2.font = `600 17px ${FONT_FAMILY}`;
      ctx2.fillText(clipText(ctx2, tx.title || tx.category || '—', 375), M + 165, ty);

      ctx2.fillStyle = '#475569';
      ctx2.font = `500 16px ${FONT_FAMILY}`;
      ctx2.fillText(clipText(ctx2, displayCategory(tx.category || '其他', lang), 150), M + 560, ty);
      ctx2.fillText(clipText(ctx2, tx.accountName || '—', 210), M + 725, ty);

      ctx2.textAlign = 'right';
      const signed = tx.type === 'income' ? tx.amountHKD : -tx.amountHKD;
      ctx2.fillStyle = tx.type === 'income' ? '#047857' : '#dc2626';
      ctx2.font = `700 17px ${FONT_FAMILY}`;
      ctx2.fillText(formatMoney(signed, { showSign: true, hideBalance: hide }), CANVAS_W - M - 16, ty);
      ctx2.textAlign = 'left';

      y2 += rowH;
    });

    drawFooter(ctx2, lang, 2, totalPages, todayISO);
    pages.push({
      jpegBytes: await canvasToJpegBytes(c2),
      widthPx: CANVAS_W,
      heightPx: CANVAS_H,
    });
  }

  return pages;
}

/**
 * Generates an offline A4 PDF financial report and delivers it via native Web Share Sheet
 * (works on iOS Home Screen PWA & mobile) or direct PDF download on desktop browsers.
 */
export async function exportMonthlyReportPdf(
  state: LedgerState,
  opts: MonthlyPdfOptions = {}
): Promise<MonthlyPdfExportResult> {
  const lang = resolveLanguage(state.generalSettings.language);
  const dateStr = getLocalDateStr();
  const filename = `LookUp_Monthly_Report_${dateStr}.pdf`;

  try {
    const pages = await renderMonthlyReportPages(state, opts);
    const pdfBytes = buildPdfFromJpegPages(pages);
    const copy = new Uint8Array(pdfBytes.byteLength);
    copy.set(pdfBytes);
    const blob = new Blob([copy.buffer], { type: 'application/pdf' });
    const caps = getPlatformCapabilities();

    // Prefer native File Share Sheet on iOS / Standalone PWA / Mobile where window.print() is ignored
    if (
      (caps.isIOS || caps.isStandalonePwa) &&
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof File !== 'undefined'
    ) {
      const pdfFile = new File([blob], filename, { type: 'application/pdf' });
      const canShareFiles =
        typeof navigator.canShare !== 'function' || navigator.canShare({ files: [pdfFile] });
      if (canShareFiles) {
        try {
          await navigator.share({
            files: [pdfFile],
            title: tr(lang, `LookUp$ 睇數 財務月報 (${dateStr})`, `LookUp$ Financial Report (${dateStr})`),
          });
          return { ok: true, method: 'share', filename, pageCount: pages.length };
        } catch (shareErr) {
          if ((shareErr as Error)?.name === 'AbortError') {
            return { ok: true, method: 'cancelled', filename, pageCount: pages.length };
          }
          // Fall through to blob download if share failed
        }
      }
    }

    // Standard browser direct PDF download
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);

    return { ok: true, method: 'download', filename, pageCount: pages.length };
  } catch (err) {
    return {
      ok: false,
      error: (err as Error)?.message || tr(lang, '生成 PDF 失敗', 'Failed to generate PDF report'),
    };
  }
}
