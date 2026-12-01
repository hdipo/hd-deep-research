import { jsPDF } from 'jspdf';
import type {
  LockedSystemCall,
  NewsCatalystSetup,
  ParameterCheck,
  StockDeepReport,
} from '../types';

export interface PdfRuleItem {
  category: string;
  name: string;
  target: string;
}

export interface PdfHighlightItem {
  label: string;
  value: string;
}

/**
 * Sanitize Unicode symbols for standard PDF Helvetica fonts so Indian Rupee (₹),
 * arrows (→), dashes (—/–), and bullets (·) never render as garbled glyphs.
 */
export function pdfClean(input?: string | number | null): string {
  if (input === null || input === undefined) return '-';
  return String(input)
    .replace(/₹/g, 'Rs.')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/·/g, ' | ')
    .replace(/[—–]/g, '-')
    .replace(/×/g, 'x')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s*IST\b/gi, '')
    .replace(/[^\x20-\x7E\n]/g, '')
    .replace(/\s+\|\s+\|/g, ' |')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function fmtPdfPrice(val: number | undefined | null, currency: '₹' | '$'): string {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return '-';
  const prefix = currency === '₹' ? 'Rs.' : '$';
  const locale = currency === '₹' ? 'en-IN' : 'en-US';
  return `${prefix}${val.toLocaleString(locale, {
    minimumFractionDigits: val >= 1000 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtPdfPctDiff(from: number, to: number): string {
  if (!from || !to) return '';
  const pct = ((to - from) / from) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function fmtPdfDateTime(iso?: string, fallback?: string): string {
  if (!iso) return pdfClean(fallback || '-');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return pdfClean(fallback || iso);
  try {
    return pdfClean(
      d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      })
    );
  } catch {
    return pdfClean(fallback || iso);
  }
}

class PdfBuilder {
  doc: jsPDF;
  y = 16;
  readonly margin = 14;
  readonly pageWidth = 210;
  readonly pageHeight = 297;
  readonly contentWidth = 182;

  constructor() {
    this.doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  }

  ensureSpace(neededMm: number): void {
    if (this.y + neededMm > this.pageHeight - 18) {
      this.doc.addPage();
      this.y = 16;
    }
  }

  addBanner(title: string, subtitle: string, rightMeta?: string): void {
    this.doc.setFillColor(15, 23, 42); // Slate-900
    this.doc.roundedRect(this.margin, this.y, this.contentWidth, 24, 3, 3, 'F');

    this.doc.setTextColor(147, 197, 253); // Blue-300
    this.doc.setFont('helvetica', 'bold');
    this.doc.setFontSize(8.5);
    this.doc.text('HD DEEP RESEARCH', this.margin + 5, this.y + 6.5);

    if (rightMeta) {
      this.doc.setTextColor(203, 213, 225);
      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8);
      this.doc.text(pdfClean(rightMeta), this.margin + this.contentWidth - 5, this.y + 6.5, {
        align: 'right',
      });
    }

    this.doc.setTextColor(255, 255, 255);
    this.doc.setFont('helvetica', 'bold');
    this.doc.setFontSize(14);
    this.doc.text(pdfClean(title).slice(0, 68), this.margin + 5, this.y + 13.5);

    this.doc.setTextColor(226, 232, 240);
    this.doc.setFont('helvetica', 'normal');
    this.doc.setFontSize(8.5);
    const subLines = this.doc.splitTextToSize(pdfClean(subtitle), this.contentWidth - 10);
    this.doc.text(subLines[0] || '', this.margin + 5, this.y + 19.5);

    this.y += 29;
  }

  addHighlights(items: PdfHighlightItem[]): void {
    if (!items.length) return;
    this.ensureSpace(16);
    const count = Math.min(items.length, 4);
    const gap = 3;
    const boxW = (this.contentWidth - gap * (count - 1)) / count;

    items.slice(0, count).forEach((item, idx) => {
      const x = this.margin + idx * (boxW + gap);
      this.doc.setFillColor(241, 245, 249);
      this.doc.setDrawColor(203, 213, 225);
      this.doc.roundedRect(x, this.y, boxW, 13.5, 2, 2, 'FD');

      this.doc.setTextColor(71, 85, 105);
      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(7.5);
      this.doc.text(pdfClean(item.label).toUpperCase(), x + 3, this.y + 4.8);

      this.doc.setTextColor(15, 23, 42);
      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(9.5);
      const valText = this.doc.splitTextToSize(pdfClean(item.value), boxW - 6)[0] || '-';
      this.doc.text(valText, x + 3, this.y + 10.5);
    });

    this.y += 17.5;
  }

  addSectionTitle(label: string): void {
    this.ensureSpace(12);
    this.doc.setFillColor(239, 246, 255); // Blue-50
    this.doc.roundedRect(this.margin, this.y, this.contentWidth, 7.5, 1.5, 1.5, 'F');
    this.doc.setTextColor(29, 78, 216); // Blue-700
    this.doc.setFont('helvetica', 'bold');
    this.doc.setFontSize(9.5);
    this.doc.text(pdfClean(label).toUpperCase(), this.margin + 3.5, this.y + 5.2);
    this.y += 10.5;
  }

  addKeyValues(rows: Array<[string, string]>): void {
    for (const [k, v] of rows) {
      if (!v) continue;
      const valLines = this.doc.splitTextToSize(pdfClean(v), this.contentWidth - 46);
      const rowH = Math.max(5.5, valLines.length * 4.4 + 1.5);
      this.ensureSpace(rowH + 1);

      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(8.5);
      this.doc.setTextColor(71, 85, 105);
      this.doc.text(`${pdfClean(k)}:`, this.margin + 2, this.y + 3.8);

      this.doc.setFont('helvetica', 'normal');
      this.doc.setTextColor(15, 23, 42);
      this.doc.text(valLines, this.margin + 44, this.y + 3.8);

      this.y += rowH;
    }
    this.y += 2;
  }

  addParagraph(label: string, text: string): void {
    if (!text) return;
    const lines = this.doc.splitTextToSize(pdfClean(text), this.contentWidth - 4);
    const blockH = 5 + lines.length * 4.3 + 2.5;
    this.ensureSpace(blockH);

    this.doc.setFont('helvetica', 'bold');
    this.doc.setFontSize(8.5);
    this.doc.setTextColor(30, 64, 175);
    this.doc.text(pdfClean(label), this.margin + 2, this.y + 3.5);
    this.y += 5;

    this.doc.setFont('helvetica', 'normal');
    this.doc.setFontSize(8.5);
    this.doc.setTextColor(30, 41, 59);
    this.doc.text(lines, this.margin + 2, this.y + 3);
    this.y += lines.length * 4.3 + 3;
  }

  addBulletList(items: string[]): void {
    for (const item of items) {
      const lines = this.doc.splitTextToSize(`- ${pdfClean(item)}`, this.contentWidth - 6);
      const h = lines.length * 4.3 + 1.2;
      this.ensureSpace(h);
      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8.5);
      this.doc.setTextColor(30, 41, 59);
      this.doc.text(lines, this.margin + 3, this.y + 3.4);
      this.y += h;
    }
    this.y += 2;
  }

  addRulesList(rules: PdfRuleItem[]): void {
    rules.forEach((rule, idx) => {
      const targetLines = this.doc.splitTextToSize(pdfClean(rule.target), this.contentWidth - 14);
      const cardH = 7.5 + targetLines.length * 4.3 + 3;
      this.ensureSpace(cardH + 2);

      this.doc.setFillColor(248, 250, 252);
      this.doc.setDrawColor(226, 232, 240);
      this.doc.roundedRect(this.margin, this.y, this.contentWidth, cardH, 2, 2, 'FD');

      // Left accent bar
      this.doc.setFillColor(37, 99, 235);
      this.doc.rect(this.margin, this.y, 1.8, cardH, 'F');

      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(9);
      this.doc.setTextColor(15, 23, 42);
      this.doc.text(`${idx + 1}. ${pdfClean(rule.name)}`, this.margin + 5, this.y + 5.3);

      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(7.5);
      this.doc.setTextColor(29, 78, 216);
      this.doc.text(
        `[${pdfClean(rule.category).toUpperCase()}]`,
        this.margin + this.contentWidth - 4,
        this.y + 5.3,
        { align: 'right' }
      );

      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8.3);
      this.doc.setTextColor(51, 65, 85);
      this.doc.text(targetLines, this.margin + 5, this.y + 10.2);

      this.y += cardH + 2.2;
    });
  }

  addParametersAudit(parameters: ParameterCheck[]): void {
    if (!parameters || !parameters.length) return;
    parameters.forEach((p, idx) => {
      const valLine = `${pdfClean(p.value)}  |  ${pdfClean(p.note)}`;
      const detailLines = this.doc.splitTextToSize(valLine, this.contentWidth - 10);
      const cardH = 6.5 + detailLines.length * 4.1 + 2.5;
      this.ensureSpace(cardH + 1.5);

      this.doc.setFillColor(248, 250, 252);
      this.doc.setDrawColor(226, 232, 240);
      this.doc.roundedRect(this.margin, this.y, this.contentWidth, cardH, 1.8, 1.8, 'FD');

      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(8.5);
      this.doc.setTextColor(15, 23, 42);
      this.doc.text(
        `${idx + 1}. ${pdfClean(p.name)} (${pdfClean(p.category)})`,
        this.margin + 3.5,
        this.y + 4.8
      );

      const statusUpper = String(p.status || '').toUpperCase();
      if (statusUpper === 'PASS') this.doc.setTextColor(4, 120, 87);
      else if (statusUpper === 'FAIL') this.doc.setTextColor(220, 38, 38);
      else this.doc.setTextColor(180, 83, 9);

      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(8);
      this.doc.text(statusUpper, this.margin + this.contentWidth - 3.5, this.y + 4.8, {
        align: 'right',
      });

      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8);
      this.doc.setTextColor(51, 65, 85);
      this.doc.text(detailLines, this.margin + 3.5, this.y + 9.2);

      this.y += cardH + 1.8;
    });
  }

  finalizeAndSave(filename: string, footerNote?: string): void {
    const pageCount = this.doc.getNumberOfPages();
    const note = pdfClean(
      footerNote ||
        'Educational stock research report only (not SEBI advisory). Verify live broker price & risk before placing orders.'
    );
    for (let i = 1; i <= pageCount; i++) {
      this.doc.setPage(i);
      this.doc.setDrawColor(226, 232, 240);
      this.doc.line(this.margin, this.pageHeight - 13, this.pageWidth - this.margin, this.pageHeight - 13);
      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(7.2);
      this.doc.setTextColor(100, 116, 139);
      this.doc.text(note.slice(0, 112), this.margin, this.pageHeight - 8.5);
      this.doc.text(`Page ${i} of ${pageCount}`, this.pageWidth - this.margin, this.pageHeight - 8.5, {
        align: 'right',
      });
    }
    this.doc.save(filename);
  }
}

const PRO_MASTER_FORMULAS: PdfRuleItem[] = [
  {
    category: 'Entry & RSI',
    name: 'Strict RSI & 20 EMA Entry Discipline',
    target:
      'RSI 45-65 & price within 3% of 20 EMA -> CMP Entry Allowed. RSI 65-68 -> WAIT. RSI > 68 -> Wait for Pullback near 20 EMA (no fresh CMP chase). RSI < 45 -> No Fresh BUY.',
  },
  {
    category: 'Risk & SL',
    name: 'ATR & 10-Day Swing Support Stoploss',
    target:
      'Strict SL = min(min(Pivot Support, 20 EMA) - 0.5 x ATR_Rs, 10D Swing Low x 0.985). Hierarchy strictly enforced: SL < Entry Min <= Entry Max < Target 1 < Target 2.',
  },
  {
    category: 'Targets & Exit',
    name: 'Target 1 (30% Book) & 50% Trailing SL Rule',
    target:
      'Target 1 = Entry_Mid + 1.5 x Risk (Book 30% profit & trail Stoploss up by 50% towards Entry). Target 2 = max(52W High, Entry_Mid + 3 x Risk) for remaining 70%.',
  },
  {
    category: 'News Window',
    name: 'After-Close Batch (03:30 PM -> 09:00 AM) & Live Freeze',
    target:
      'Verified corporate news calls (Order Win, Results, Approval, Corporate Action, Brokerage Upgrade) lock between 03:30 PM close and 09:00 AM next morning ranked #1 Top Pick first. Live market (09:00 AM - 03:30 PM) me naye call band; sirf subah ke locked Intraday calls (09:15 Open -> 03:30 Exit) track hote hain.',
  },
  {
    category: 'Swing Expiry',
    name: 'Multi-Angle Dynamic Swing Expiry (10-48 Days)',
    target:
      'Swing calls ko flat 2 month nahi milta; har stock ka exact expiry ATR speed, 5D velocity, volume confirmation aur 20/50/200 EMA alignment check karke 10 se 48 days ke beech calculate hota hai.',
  },
  {
    category: 'Data Integrity',
    name: 'Original NSE + BSE Data & Sector Fundamentals',
    target:
      'Market Cap raw INR ko ek baar 1e7 se divide karke Crores me verify kiya jata hai. Banking/Financials me PAT, ROE, P/B priority; missing fields par fake number nahi balki DATA NOT AVAILABLE dikhta hai.',
  },
];

export function downloadSectionRulesPdf(params: {
  sectionKey: string;
  title: string;
  subtitle: string;
  highlights: PdfHighlightItem[];
  rules: PdfRuleItem[];
  footerNote?: string;
}): void {
  const pdf = new PdfBuilder();
  const nowLabel = fmtPdfDateTime(new Date().toISOString());

  pdf.addBanner(params.title, params.subtitle, `Generated: ${nowLabel}`);
  pdf.addHighlights(params.highlights);
  pdf.addSectionTitle(`${params.title} (${params.rules.length} Strict Points)`);
  pdf.addRulesList(params.rules);
  pdf.addSectionTitle('Complete Pro Analysis Master Rules & Formulas (All Sections)');
  pdf.addRulesList(PRO_MASTER_FORMULAS);

  const safeSlug = params.sectionKey.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const datePart = new Date().toISOString().slice(0, 10);
  pdf.finalizeAndSave(`HD-Full-Rules-${safeSlug}-${datePart}.pdf`, params.footerNote);
}

export function downloadNewsCallPdf(call: NewsCatalystSetup): void {
  const pdf = new PdfBuilder();
  const refMid = call.entryPriceRef || (call.entryMin + call.entryMax) / 2;
  const displayPrice = call.isClosed && call.closedPrice ? call.closedPrice : call.currentPrice;
  const verifiedTime = fmtPdfDateTime(call.calledAt || call.newsPublishedAt);
  const newsPubTime = fmtPdfDateTime(call.newsPublishedAt);
  const statusLabel = call.callStatus || (call.isClosed ? 'CLOSED' : 'ACTIVE');

  pdf.addBanner(
    `${call.symbol} - News Intraday Call Report`,
    `${call.companyName} | ${call.exchange} | ${call.sector} | ${call.catalystType}`,
    `Verified: ${verifiedTime}`
  );

  pdf.addHighlights([
    {
      label: 'Rank & Accuracy',
      value: `${typeof call.rank === 'number' ? `#${call.rank} | ` : ''}${call.accuracyScore ?? '-'}% Acc`,
    },
    { label: 'HD Rating', value: `${call.hdRating.toFixed(1)}/10 (${call.passCount}/${call.totalChecks})` },
    { label: 'Status', value: statusLabel },
    { label: 'R:R Ratio', value: call.riskReward },
  ]);

  pdf.addSectionTitle('News Catalyst & Verification Details');
  pdf.addKeyValues([
    ['Headline', call.newsHeadline],
    ['News Source', call.newsSource],
    ['News Published', newsPubTime],
    ['Verified / Locked', verifiedTime],
    ['Session Window', call.entryWindowLabel || '09:15 AM Entry -> 03:30 PM Exit'],
    ...(call.newsUrl ? [['Source Link', call.newsUrl] as [string, string]] : []),
  ]);

  pdf.addSectionTitle('Exact Trade Levels (Intraday Open-to-Close)');
  pdf.addKeyValues([
    [
      'Entry Zone',
      `${fmtPdfPrice(call.entryMin, call.currency)} - ${fmtPdfPrice(call.entryMax, call.currency)} (Ref ${fmtPdfPrice(refMid, call.currency)})`,
    ],
    [
      'Strict Stoploss',
      `${fmtPdfPrice(call.stopLoss, call.currency)} (${fmtPdfPctDiff(refMid, call.stopLoss)})`,
    ],
    [
      'Target 1 (30%)',
      `${fmtPdfPrice(call.target1, call.currency)} (${fmtPdfPctDiff(refMid, call.target1)})`,
    ],
    [
      'Target 2 (70%)',
      `${fmtPdfPrice(call.target2, call.currency)} (${fmtPdfPctDiff(refMid, call.target2)}) | R:R ${call.riskReward}`,
    ],
    [
      call.isClosed ? 'Exit Price' : statusLabel === 'UPCOMING_OPEN' ? 'Pre-Open CMP' : 'Live Price',
      `${fmtPdfPrice(displayPrice, call.currency)}${statusLabel === 'UPCOMING_OPEN' ? ' (Entry 09:15 AM)' : ` (${(call.liveReturnPct ?? 0) >= 0 ? '+' : ''}${(call.liveReturnPct ?? 0).toFixed(2)}%)`}`,
    ],
  ]);

  pdf.addSectionTitle('Entry Plan, Exit Plan & Risk Basis');
  pdf.addParagraph('Why Selected', call.rationale);
  pdf.addParagraph('Kab Entry Karein', call.entryRule);
  pdf.addParagraph('Kab Exit Karein', call.exitRule);
  pdf.addParagraph('Stoploss Logic', call.slLogic);
  pdf.addParagraph('Target Logic', call.targetLogic);

  if (call.parameters && call.parameters.length > 0) {
    pdf.addSectionTitle(`Complete 8-Point News Audit (${call.passCount}/${call.totalChecks} Passed)`);
    pdf.addParametersAudit(call.parameters);
  }

  const datePart = (call.calledAt || call.newsPublishedAt || new Date().toISOString()).slice(0, 10);
  pdf.finalizeAndSave(`HD-News-Call-${call.symbol}-${datePart}.pdf`);
}

export function downloadLockedCallPdf(call: LockedSystemCall): void {
  const pdf = new PdfBuilder();
  const isLong = call.section === 'long_term';
  const callTime = fmtPdfDateTime(call.calledAt, call.callDateLabel);

  pdf.addBanner(
    `${call.symbol} - ${isLong ? 'Long Term' : 'Swing'} Call Report`,
    `${call.companyName} | ${call.exchange} | ${call.sector}`,
    `Called: ${callTime}`
  );

  pdf.addHighlights([
    { label: 'Strategy', value: isLong ? 'Long Term (1Y+)' : call.holdingWindow || 'Swing' },
    { label: 'HD Rating', value: `${call.hdRating.toFixed(1)}/10 (${call.passCount}/${call.totalChecks})` },
    { label: 'Status', value: call.status },
    { label: 'R:R Ratio', value: call.riskReward },
  ]);

  pdf.addSectionTitle('Exact Trade Levels & Tracking');
  pdf.addKeyValues([
    ['Call Locked Time', callTime],
    ...(!isLong && call.callExpiryLabel ? [['Call Expiry', call.callExpiryLabel] as [string, string]] : []),
    [
      'Entry Zone',
      `${fmtPdfPrice(call.entryMin, call.currency)} - ${fmtPdfPrice(call.entryMax, call.currency)} (Ref ${fmtPdfPrice(call.entryPriceRef, call.currency)})`,
    ],
    [
      'Strict Stoploss',
      `${fmtPdfPrice(call.stopLoss, call.currency)} (${fmtPdfPctDiff(call.entryPriceRef, call.stopLoss)})`,
    ],
    [
      'Target 1 (30%)',
      `${fmtPdfPrice(call.target1, call.currency)} (${fmtPdfPctDiff(call.entryPriceRef, call.target1)})`,
    ],
    [
      'Target 2 (70%)',
      `${fmtPdfPrice(call.target2, call.currency)} (${fmtPdfPctDiff(call.entryPriceRef, call.target2)})`,
    ],
    [
      'Live Price & P&L',
      `${fmtPdfPrice(call.currentPrice, call.currency)} (${call.liveReturnPct >= 0 ? '+' : ''}${call.liveReturnPct.toFixed(2)}%)`,
    ],
  ]);

  pdf.addSectionTitle('Full Selection Reason & Execution Plan');
  pdf.addParagraph('Why Selected', call.rationale);
  pdf.addParagraph('Kab Entry Karein', call.entryRule);
  pdf.addParagraph('Kab Exit Karein', call.exitRule);
  pdf.addParagraph('Stoploss Logic', call.slLogic);
  pdf.addParagraph('Target Logic', call.targetLogic);

  if (call.parameters && call.parameters.length > 0) {
    pdf.addSectionTitle(`Complete 8-Point Audit (${call.passCount}/${call.totalChecks} Passed)`);
    pdf.addParametersAudit(call.parameters);
  }

  pdf.finalizeAndSave(`HD-${isLong ? 'LongTerm' : 'Swing'}-${call.symbol}-${call.calledAt.slice(0, 10)}.pdf`);
}

export function downloadDeepReportPdf(report: StockDeepReport): void {
  const pdf = new PdfBuilder();

  pdf.addBanner(
    `${report.symbol} - Pro Stock Research Report`,
    `${report.companyName} | ${report.exchange} | ${report.sector}`,
    `Data Date: ${report.asOfDate}`
  );

  pdf.addHighlights([
    { label: 'HD Rating', value: `${report.hdRating.toFixed(1)}/10` },
    { label: 'Verdict', value: report.verdict },
    { label: 'Live Price', value: fmtPdfPrice(report.currentPrice, report.currency) },
    { label: 'R:R Ratio', value: report.riskReward },
  ]);

  pdf.addSectionTitle('Price & Action Levels');
  pdf.addKeyValues([
    ['Suitability', report.suitabilityTag || report.bestFitSection],
    ['Action Signal', report.actionLabel || report.verdict],
    [
      'Live / Prev Close',
      `${fmtPdfPrice(report.currentPrice, report.currency)} (Prev Close ${fmtPdfPrice(report.prevClose, report.currency)})`,
    ],
    [
      'Fair Value',
      report.fairValue && report.fairValue > 0
        ? fmtPdfPrice(report.fairValue, report.currency)
        : 'DATA NOT AVAILABLE',
    ],
    [
      'Entry Zone',
      `${fmtPdfPrice(report.entryMin, report.currency)} - ${fmtPdfPrice(report.entryMax, report.currency)}`,
    ],
    ['Strict Stoploss', fmtPdfPrice(report.stopLoss, report.currency)],
    ['Target 1 (30%)', fmtPdfPrice(report.target1, report.currency)],
    ['Target 2 (70%)', `${fmtPdfPrice(report.target2, report.currency)} | Holding: ${report.holdingWindow}`],
  ]);

  if (report.shortTermAnalysis && report.longTermAnalysis) {
    pdf.addSectionTitle('Independent Horizon Analysis');
    pdf.addKeyValues([
      [
        `Short-Term (${report.shortTermAnalysis.timeframe})`,
        `${report.shortTermAnalysis.rating.toFixed(1)}/10 | ${report.shortTermAnalysis.recommendation} | ${report.shortTermAnalysis.actionLabel} | Entry ${fmtPdfPrice(report.shortTermAnalysis.entryMin, report.currency)}-${fmtPdfPrice(report.shortTermAnalysis.entryMax, report.currency)} | SL ${fmtPdfPrice(report.shortTermAnalysis.stopLoss, report.currency)} | T1 ${fmtPdfPrice(report.shortTermAnalysis.target1, report.currency)} | T2 ${fmtPdfPrice(report.shortTermAnalysis.target2, report.currency)}`,
      ],
      [
        `Long-Term (${report.longTermAnalysis.timeframe})`,
        `${report.longTermAnalysis.rating.toFixed(1)}/10 | ${report.longTermAnalysis.recommendation} | ${report.longTermAnalysis.actionLabel} | Entry ${fmtPdfPrice(report.longTermAnalysis.entryMin, report.currency)}-${fmtPdfPrice(report.longTermAnalysis.entryMax, report.currency)} | SL ${fmtPdfPrice(report.longTermAnalysis.stopLoss, report.currency)} | T1 ${fmtPdfPrice(report.longTermAnalysis.target1, report.currency)} | T2 ${fmtPdfPrice(report.longTermAnalysis.target2, report.currency)}`,
      ],
    ]);
  }

  if (report.trendBreakdown) {
    pdf.addSectionTitle('Trend, Momentum & Volume');
    pdf.addKeyValues([
      ['Short-Term Trend', report.trendBreakdown.shortTermTrend],
      ['Long-Term Trend', report.trendBreakdown.longTermTrend],
      ['Momentum', report.trendBreakdown.momentumStatus],
      ['Volume', report.trendBreakdown.volumeConfirmation],
    ]);
  }

  pdf.addSectionTitle('Executive Summary & Execution Rules');
  pdf.addParagraph('Summary', report.simpleSummary);
  if (report.trapAlert) pdf.addParagraph('Trap & Safety Alert', report.trapAlert);
  pdf.addParagraph('Kab Entry Karein', report.entryRule);
  pdf.addParagraph('Kab Exit Karein', report.exitRule);

  if (report.sectorFundamentals && report.sectorFundamentals.items.length > 0) {
    pdf.addSectionTitle(
      `Sector Fundamentals (${report.sectorFundamentals.mode === 'banking' ? 'Banking / Financial' : 'Non-Banking'})`
    );
    pdf.addKeyValues(
      report.sectorFundamentals.items.map((it) => [
        it.label,
        `${it.value} [${it.status}] - ${it.note}`,
      ])
    );
  }

  if (report.keyIndicators && report.keyIndicators.length > 0) {
    pdf.addSectionTitle('Key Technical & Valuation Indicators');
    pdf.addKeyValues(report.keyIndicators.map((k) => [k.label, k.value]));
  }

  if (report.strengths && report.strengths.length > 0) {
    pdf.addSectionTitle('Key Strengths');
    pdf.addBulletList(report.strengths);
  }

  if (report.weaknesses && report.weaknesses.length > 0) {
    pdf.addSectionTitle('Risks & Watchouts');
    pdf.addBulletList(report.weaknesses);
  }

  if (report.parameters && report.parameters.length > 0) {
    pdf.addSectionTitle('Complete 8-Point Audit Parameters');
    pdf.addParametersAudit(report.parameters);
  }

  pdf.finalizeAndSave(`HD-Pro-Report-${report.symbol}-${report.asOfDate}.pdf`);
}
