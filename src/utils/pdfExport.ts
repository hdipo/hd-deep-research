import { jsPDF } from 'jspdf';
import type {
  LockedSystemCall,
  NewsCatalystSetup,
  ParameterCheck,
  StockDeepReport,
} from '../types';
import {
  NEWS_DESK_CONFIG,
  formatIstMinutes12h,
  formatIstMinutes24h,
  type NewsDeskQuantConfig,
} from '../../server/newsDeskConfig.ts';
import { getIstDateIso } from './safeHelpers';

export interface PdfRuleItem {
  category: string;
  name: string;
  target: string;
  simpleNote?: string;
}

export interface PdfHighlightItem {
  label: string;
  value: string;
  subValue?: string;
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
    .replace(/[^\x20-\x7E\n]/g, '')
    .replace(/\s+\|\s+\|/g, ' |')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function fmtPdfPrice(val: number | undefined | null, _currency: '₹' = '₹'): string {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return '-';
  return `Rs.${val.toLocaleString('en-IN', {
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
    const hasSub = items.some((i) => Boolean(i.subValue && i.subValue.trim()));
    const boxH = hasSub ? 17.5 : 13.5;
    this.ensureSpace(boxH + 4);
    const count = Math.min(items.length, 4);
    const gap = 3;
    const boxW = (this.contentWidth - gap * (count - 1)) / count;
    const innerW = boxW - 6;

    items.slice(0, count).forEach((item, idx) => {
      const x = this.margin + idx * (boxW + gap);
      this.doc.setFillColor(241, 245, 249);
      this.doc.setDrawColor(203, 213, 225);
      this.doc.roundedRect(x, this.y, boxW, boxH, 2, 2, 'FD');

      // Label (auto-fit font so header never overflows box)
      this.doc.setTextColor(71, 85, 105);
      this.doc.setFont('helvetica', 'bold');
      const labelText = pdfClean(item.label).toUpperCase();
      let labelSize = 7.2;
      this.doc.setFontSize(labelSize);
      while (labelSize > 5.8 && this.doc.getTextWidth(labelText) > innerW) {
        labelSize -= 0.3;
        this.doc.setFontSize(labelSize);
      }
      this.doc.text(labelText, x + 3, this.y + 4.8);

      // Main value on a single clean line (auto-fit font so it never truncates or overflows)
      this.doc.setTextColor(15, 23, 42);
      this.doc.setFont('helvetica', 'bold');
      const rawVal = pdfClean(item.value) || '-';
      let valSize = 9.5;
      this.doc.setFontSize(valSize);
      while (valSize > 7.2 && this.doc.getTextWidth(rawVal) > innerW) {
        valSize -= 0.3;
        this.doc.setFontSize(valSize);
      }
      const valLines = this.doc.splitTextToSize(rawVal, innerW) as string[];
      this.doc.text(valLines[0] || '-', x + 3, this.y + 10.4);

      // Optional compact sub-line (e.g., "fallback 09:16", "max 2 per day", "90-day TTL")
      if (item.subValue && item.subValue.trim()) {
        this.doc.setTextColor(71, 85, 105);
        this.doc.setFont('helvetica', 'normal');
        const subClean = pdfClean(item.subValue);
        let subSize = 7.2;
        this.doc.setFontSize(subSize);
        while (subSize > 6.0 && this.doc.getTextWidth(subClean) > innerW) {
          subSize -= 0.25;
          this.doc.setFontSize(subSize);
        }
        const subLines = this.doc.splitTextToSize(subClean, innerW) as string[];
        this.doc.text(subLines[0] || '', x + 3, this.y + 14.8);
      }
    });

    this.y += boxH + 4;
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
      const catBadge = `[${pdfClean(rule.category).toUpperCase()}]`;
      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(7.4);
      const catWidth = this.doc.getTextWidth(catBadge);

      // Measure title with exact font before splitting so title never collides with category badge
      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(8.8);
      const titleMaxW = Math.max(70, this.contentWidth - 12 - catWidth - 4);
      const titleLines = this.doc.splitTextToSize(
        `${idx + 1}. ${pdfClean(rule.name)}`,
        titleMaxW
      ) as string[];

      // Measure body lines with exact body font before splitting
      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8.2);
      const bodyMaxW = this.contentWidth - 10;
      const targetLines = this.doc.splitTextToSize(pdfClean(rule.target), bodyMaxW) as string[];

      // Measure optional simple Hinglish explanation line(s)
      let simpleLines: string[] = [];
      if (rule.simpleNote && rule.simpleNote.trim()) {
        this.doc.setFont('helvetica', 'italic');
        this.doc.setFontSize(8.0);
        simpleLines = this.doc.splitTextToSize(
          `Aasan bhasa: ${pdfClean(rule.simpleNote)}`,
          bodyMaxW - 2
        ) as string[];
      }

      const titleLineH = 4.2;
      const bodyLineH = 4.0;
      const simpleLineH = 3.9;
      const headerH = 2.8 + titleLines.length * titleLineH + 1.2;
      const bodyH = targetLines.length * bodyLineH;
      const simpleBoxH = simpleLines.length > 0 ? simpleLines.length * simpleLineH + 4.0 : 0;
      const cardH = headerH + bodyH + (simpleBoxH > 0 ? simpleBoxH + 2.2 : 0) + 2.8;

      this.ensureSpace(cardH + 2.5);

      this.doc.setFillColor(248, 250, 252);
      this.doc.setDrawColor(226, 232, 240);
      this.doc.roundedRect(this.margin, this.y, this.contentWidth, cardH, 2, 2, 'FD');

      // Left accent bar
      this.doc.setFillColor(37, 99, 235);
      this.doc.rect(this.margin, this.y, 1.8, cardH, 'F');

      // Title
      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(8.8);
      this.doc.setTextColor(15, 23, 42);
      this.doc.text(titleLines, this.margin + 5, this.y + 5.2, { lineHeightFactor: 1.22 });

      // Category badge top-right
      this.doc.setFont('helvetica', 'bold');
      this.doc.setFontSize(7.4);
      this.doc.setTextColor(29, 78, 216);
      this.doc.text(catBadge, this.margin + this.contentWidth - 4, this.y + 5.2, {
        align: 'right',
      });

      // Technical rule body
      const bodyStartY = this.y + headerH + 2.0;
      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8.2);
      this.doc.setTextColor(51, 65, 85);
      this.doc.text(targetLines, this.margin + 5, bodyStartY, { lineHeightFactor: 1.25 });

      // Plain Hinglish explanation strip
      if (simpleLines.length > 0) {
        const simpleY = bodyStartY + bodyH + 0.8;
        this.doc.setFillColor(239, 246, 255);
        this.doc.setDrawColor(191, 219, 254);
        this.doc.roundedRect(
          this.margin + 4.5,
          simpleY,
          this.contentWidth - 8.5,
          simpleBoxH,
          1.4,
          1.4,
          'FD'
        );
        this.doc.setFont('helvetica', 'italic');
        this.doc.setFontSize(8.0);
        this.doc.setTextColor(30, 58, 138);
        this.doc.text(simpleLines, this.margin + 6.5, simpleY + 3.8, { lineHeightFactor: 1.24 });
      }

      this.y += cardH + 2.4;
    });
  }

  addParametersAudit(
    parameters: Array<
      Pick<ParameterCheck, 'name' | 'value' | 'status' | 'note'> & { category: string }
    >
  ): void {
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
    category: `News Desk v${NEWS_DESK_CONFIG.SPEC_VERSION}`,
    name: `Strict 1-Session Intraday News Desk (${formatIstMinutes24h(NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN)} Static SL-Limit Lock & ${formatIstMinutes24h(NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN)}-${formatIstMinutes24h(NEWS_DESK_CONFIG.ENTRY_WINDOW_END_MIN)} Window)`,
    target: `Morning window: previous trading day ${formatIstMinutes24h(NEWS_DESK_CONFIG.NIGHT_INGEST_START_MIN)} IST to ${formatIstMinutes24h(NEWS_DESK_CONFIG.MORNING_NEWS_CUTOFF_MIN)} IST (NSE holiday calendar). Stage 2 (${formatIstMinutes24h(NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN)}-${formatIstMinutes24h(NEWS_DESK_CONFIG.STAGE2_LOCK_END_MIN)}) locks Final Rank 1-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} using the completed 09:15-09:20 5m candle (SL-Limit Trigger/Limit + Static SL + Static Target, Dual R:R >= ${NEWS_DESK_CONFIG.MIN_REAL_RR.toFixed(1)} trigger / >= ${NEWS_DESK_CONFIG.MIN_LIMIT_REAL_RR.toFixed(1)} limit). Entry window ${formatIstMinutes24h(NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN)}-${formatIstMinutes24h(NEWS_DESK_CONFIG.ENTRY_WINDOW_END_MIN)} IST, day caps max ${NEWS_DESK_CONFIG.DAY_MAX_OPEN_TRADES} trades / <= ${NEWS_DESK_CONFIG.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% open risk / max ${NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR} per sector, ${NEWS_DESK_CONFIG.COST_R_LIQUID}R/${NEWS_DESK_CONFIG.COST_R_LOW_LIQUIDITY}R tiered cost, mandatory ${formatIstMinutes24h(NEWS_DESK_CONFIG.HARD_EXIT_MIN)} hard exit, and ${NEWS_DESK_CONFIG.RETENTION_DAYS}-day ledger.`,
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
  const datePart = getIstDateIso();
  pdf.finalizeAndSave(`HD-Full-Rules-${safeSlug}-${datePart}.pdf`, params.footerNote);
}

function fmtConfigNumber(n: number, fixedDecimals?: number): string {
  if (typeof fixedDecimals === 'number') return n.toFixed(fixedDecimals);
  return Number.isInteger(n) ? String(n) : String(n);
}

function fmtSignedPctConfig(n: number, decimals = 1): string {
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(decimals)}%`;
}

function resolveNewsDeskConfigArg(maybeCfg?: unknown): NewsDeskQuantConfig {
  if (
    maybeCfg &&
    typeof maybeCfg === 'object' &&
    'NIGHT_INGEST_START_MIN' in maybeCfg &&
    'RETENTION_DAYS' in maybeCfg
  ) {
    return maybeCfg as NewsDeskQuantConfig;
  }
  return NEWS_DESK_CONFIG;
}

export function downloadNewsDeskRulesV3Pdf(maybeCfg?: NewsDeskQuantConfig | unknown): void {
  const cfg = resolveNewsDeskConfigArg(maybeCfg);

  // All time windows formatted directly from NEWS_DESK_CONFIG (zero hardcoded numbers)
  const nightStart24 = formatIstMinutes24h(cfg.NIGHT_INGEST_START_MIN);
  const cutoff24 = formatIstMinutes24h(cfg.MORNING_NEWS_CUTOFF_MIN);
  const stage1Start24 = formatIstMinutes24h(cfg.STAGE1_DRAFT_START_MIN);
  const stage1End24 = formatIstMinutes24h(cfg.STAGE1_DRAFT_END_MIN);
  const stage2Start24 = formatIstMinutes24h(cfg.STAGE2_LOCK_START_MIN);
  const stage2End24 = formatIstMinutes24h(cfg.STAGE2_LOCK_END_MIN);
  const fallback24 = formatIstMinutes24h(cfg.FALLBACK_LOCK_MIN);
  const marketOpen24 = formatIstMinutes24h(cfg.MARKET_OPEN_MIN);
  const entryStart24 = formatIstMinutes24h(cfg.ENTRY_WINDOW_START_MIN);
  const entryEnd24 = formatIstMinutes24h(cfg.ENTRY_WINDOW_END_MIN);
  const liveIngest24 = formatIstMinutes24h(cfg.LIVE_INGEST_START_MIN);
  const liveStart24 = formatIstMinutes24h(cfg.LIVE_ENTRY_START_MIN);
  const liveEnd24 = formatIstMinutes24h(cfg.LIVE_ENTRY_END_MIN);
  const hardExit24 = formatIstMinutes24h(cfg.HARD_EXIT_MIN);

  const nightStart12 = formatIstMinutes12h(cfg.NIGHT_INGEST_START_MIN);
  const cutoff12 = formatIstMinutes12h(cfg.MORNING_NEWS_CUTOFF_MIN);
  const stage2Start12 = formatIstMinutes12h(cfg.STAGE2_LOCK_START_MIN);
  const stage2End12 = formatIstMinutes12h(cfg.STAGE2_LOCK_END_MIN);
  const fallback12 = formatIstMinutes12h(cfg.FALLBACK_LOCK_MIN);
  const marketOpen12 = formatIstMinutes12h(cfg.MARKET_OPEN_MIN);
  const entryStart12 = formatIstMinutes12h(cfg.ENTRY_WINDOW_START_MIN);
  const liveIngest12 = formatIstMinutes12h(cfg.LIVE_INGEST_START_MIN);
  const liveStart12 = formatIstMinutes12h(cfg.LIVE_ENTRY_START_MIN);
  const liveEnd12 = formatIstMinutes12h(cfg.LIVE_ENTRY_END_MIN);
  const hardExit12 = formatIstMinutes12h(cfg.HARD_EXIT_MIN);

  const entryEnd12 = formatIstMinutes12h(cfg.ENTRY_WINDOW_END_MIN);
  const buyIgnoredPctStr = fmtSignedPctConfig(cfg.NEWS_IGNORED_DROP_PCT, 1);
  const sellIgnoredPctStr = fmtSignedPctConfig(Math.abs(cfg.NEWS_IGNORED_DROP_PCT), 1);
  const niftyMinGapStr = fmtSignedPctConfig(cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT, 1);
  const niftyUpGapStr = fmtSignedPctConfig(cfg.MARKET_FILTER_NIFTY_GAP_UP_PCT, 1);
  const minScoreStr = cfg.MIN_NEWS_SCORE.toFixed(1);
  const partlyPricedScoreStr = cfg.PARTLY_PRICED_MIN_SCORE.toFixed(1);
  const minRrStr = cfg.MIN_REAL_RR.toFixed(1);
  const minLimitRrStr = cfg.MIN_LIMIT_REAL_RR.toFixed(1);
  const targetRiskMultStr = cfg.TARGET_RISK_MULT.toFixed(1);
  const entryAtrOffsetStr = fmtConfigNumber(cfg.ENTRY_ATR_OFFSET_MULT);
  const slLimitBufAtrStr = fmtConfigNumber(cfg.SL_LIMIT_BUFFER_ATR_MULT);
  const riskBaseAtrStr = fmtConfigNumber(cfg.RISK_BASE_ATR_MULT);
  const riskMinAtrStr = fmtConfigNumber(cfg.RISK_MIN_ATR_MULT);
  const riskMaxAtrStr = fmtConfigNumber(cfg.RISK_MAX_ATR_MULT);
  const tickSizeStr = cfg.TICK_SIZE.toFixed(2);
  const maxLossRAbsStr = Math.abs(cfg.DAY_MAX_LOSS_R).toFixed(1);
  const maxLossRStr = cfg.DAY_MAX_LOSS_R.toFixed(1);
  const maxLossCapPctStr = `${fmtConfigNumber(cfg.DAY_MAX_LOSS_CAPITAL_PCT)}%`;
  const maxLossCapPctAbsStr = `${fmtConfigNumber(Math.abs(cfg.DAY_MAX_LOSS_CAPITAL_PCT))}%`;
  const costRStr = fmtConfigNumber(cfg.COST_R);
  const lowLiqCostRStr = fmtConfigNumber(cfg.COST_R_LOW_LIQUIDITY);
  const defaultRiskPctStr = cfg.DEFAULT_RISK_PCT.toFixed(1);
  const maxRiskPctStr = cfg.MAX_RISK_PCT.toFixed(1);
  const stage2StartTimeOnly = stage2Start12.replace(/\s*(AM|PM)$/, '');
  const marketOpenTimeOnly = marketOpen12.replace(/\s*(AM|PM)$/, '');
  const tenDayLeftAtrStr = cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR.toFixed(1);
  const tenDayMaxAtrStr = cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR.toFixed(1);
  const tenDayLeftAtrShortStr = fmtConfigNumber(cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR);
  const tenDayMaxAtrShortStr = fmtConfigNumber(cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR);
  const partlyPricedScoreShortStr = fmtConfigNumber(cfg.PARTLY_PRICED_MIN_SCORE);
  const sellDroppedAtrStr = fmtConfigNumber(cfg.SELL_ALREADY_DROPPED_MAX_ATR);

  const rules: PdfRuleItem[] = [
    {
      category: '1. Window & Calendar',
      name: `${nightStart24} Prev Trading Day -> ${cutoff24} IST Cutoff`,
      target:
        `All trading dates follow the official NSE holiday calendar (Asia/Kolkata IST). Friday night news maps to Monday (or the next trading day). Zero synthetic or default values: if ATR14, completed 09:15-09:20 5m candle, prev close, turnover, Nifty gap, or VIX is missing, the call is SKIPPED and logged.`,
      simpleNote:
        `Pichhle market din ${nightStart12} se aaj subah ${cutoff12} tak ki khabar hi morning list me aati hai. Agar koi bhi zaroori data (jaise ATR = stock ka rozana average move, ya price) na mile to andaza nahi lagate, us stock ko chhod dete hain.`,
    },
    {
      category: '2. Morning 2-Stage Lock',
      name: `WATCHLIST -> DRAFT (${stage1Start24}-${stage1End24}) -> LOCK (${stage2Start24}-${stage2End24}) -> ${fallback24} Cleanup`,
      target:
        `Night ingest (every ${cfg.NIGHT_INGEST_INTERVAL_MIN} min) creates WATCHLIST cards (rank ${cfg.WATCHLIST_RANK}, levels Pending ${stage2Start24}). Stage 1 (${stage1Start24}-${stage1End24}) shortlists hidden DRAFTs (max ${cfg.STAGE1_MAX_DRAFTS}). Stage 2 (${stage2Start24}-${stage2End24}) locks up to ${cfg.MORNING_MAX_LOCKED} PENDING SL-Limit calls using the completed ${marketOpen24}-${stage2Start24} 5m candle + fail-closed Gemini AI verification. After ${fallback24} cleanup, all unlocked WATCHLIST/DRAFT calls move to news_rejects (${cfg.RETENTION_DAYS}-day TTL; no late locking).`,
      simpleNote:
        `Raat bhar har ${cfg.NIGHT_INGEST_INTERVAL_MIN} min me achhi khabar wale stock WATCHLIST me dikhte hain (levels ${stage2Start12} par aayenge). ${stage2StartTimeOnly} se ${stage2End12} ke beech ${marketOpenTimeOnly} ke baad bani pehli 5m candle se top ${cfg.MORNING_MAX_LOCKED} calls lock hoti hain; ${fallback12} ke baad unlocked items hat jati hain.`,
    },
    {
      category: '3. Verified News & Score',
      name: `${cfg.VERIFIED_CATEGORIES_COUNT} Official Categories | 0-${cfg.SCORE_MAX_TOTAL} Score (>= ${minScoreStr}) | F&O-Only SELL`,
      target:
        `Only NSE/BSE filings, official press releases, and exchange data pass (${cfg.VERIFIED_CATEGORIES_COUNT} categories): Results, Major Order Wins/Contracts, M&A/Demergers, Bulk/Block Deals (clear direction), Regulatory Approvals/Actions, Brokerage Upgrades/Guidance, and Corporate Actions (Tender Buyback >= ${cfg.BUYBACK_MIN_PREMIUM_PCT}% premium, Bonus/Split on Board Approval day, Special Dividend >= ${cfg.SPECIAL_DIVIDEND_MIN_YIELD_PCT}% yield). Score = Freshness ${cfg.SCORE_MAX_FRESHNESS.toFixed(1)} + Surprise ${cfg.SCORE_MAX_SURPRISE.toFixed(1)} + Earnings Impact ${cfg.SCORE_MAX_EARNINGS_IMPACT.toFixed(1)} + Sector Tailwind ${cfg.SCORE_MAX_SECTOR_TAILWIND.toFixed(1)} (live NSE sectoral delta ${cfg.SCORE_MIN_SECTOR_TAILWIND}..+${cfg.SCORE_MAX_SECTOR_TAILWIND}, neutral 0.0; min ${minScoreStr}). Positive = BUY; Negative = SELL strictly on F&O stocks only.`,
      simpleNote:
        `Sirf pakki NSE/BSE aur company ki official khabar lete hain, WhatsApp ya afwah nahi. Har khabar ko ${cfg.SCORE_MAX_TOTAL} me se number milte hain (${minScoreStr} se kam = skip). Negative khabar par SELL (girne par munafa) sirf F&O (Futures & Options) stocks me hi allowed hai.`,
    },
    {
      category: '4. Safety & Priced-In',
      name: `Regime Guard, Liquidity, Priced-In Gap & ${cfg.TEN_DAY_LOOKBACK_DAYS}-Day Move Checks`,
      target:
        `Nifty pre-open gap < ${niftyMinGapStr} or India VIX > ${cfg.MARKET_FILTER_MAX_INDIA_VIX} skips all BUY calls; Nifty gap > ${niftyUpGapStr} halves SELL Qty Guide. Skips ASM/GSM, T2T (BE/BZ/T/Z), circuit-locked (>= ${cfg.CIRCUIT_LOCK_MIN_MOVE_PCT}% 5%/10%/20% band or flat OHLC), and turnover < Rs. ${cfg.MIN_TURNOVER_SKIP_CR} Cr (Rs. ${cfg.MIN_TURNOVER_SKIP_CR}-${cfg.MIN_DAILY_TURNOVER_CR} Cr tagged LOW LIQUIDITY, 0.5x qty & ${lowLiqCostRStr}R cost; stale ASM/GSM feed caps qty at 0.5x). Priced-In skip if |PreOpenGap%| >= ${cfg.PRICED_IN_GAP_ATR_MULT}x ATR%; BUY gap <= ${buyIgnoredPctStr} = NEWS_IGNORED; SELL news par gap >= ${sellIgnoredPctStr} = NEWS_IGNORED. News ke baad move > ${cfg.POST_NEWS_MOVE_MAX_ATR}x ATR = skip. ${cfg.TEN_DAY_LOOKBACK_DAYS}-day move > ${tenDayMaxAtrStr}x ATR = skip (${tenDayLeftAtrStr}-${tenDayMaxAtrStr}x ATR needs score >= ${partlyPricedScoreStr}, tagged PARTLY PRICED). SELL news par stock pehle hi ${sellDroppedAtrStr}x ATR gira ho = skip.`,
      simpleNote:
        `Agar poora market gir raha ho (Nifty ${niftyMinGapStr} se neeche ya VIX = market darr > ${cfg.MARKET_FILTER_MAX_INDIA_VIX}) to BUY nahi lete. News ke baad price pehle hi zyada bhaag chuka ho (> ${cfg.POST_NEWS_MOVE_MAX_ATR}x ATR ya gap >= ${cfg.PRICED_IN_GAP_ATR_MULT}x ATR%), ya khabar ke ulta chale (BUY me ${buyIgnoredPctStr} / SELL me ${sellIgnoredPctStr}), ya SELL se pehle hi ${sellDroppedAtrStr}x ATR gir chuka ho to us stock ko chhod do. Pichle ${cfg.TEN_DAY_LOOKBACK_DAYS} din me stock news ki direction me pehle hi ${tenDayMaxAtrShortStr}x ATR se zyada chal chuka ho to use chhod do; ${tenDayLeftAtrShortStr}x se ${tenDayMaxAtrShortStr}x ATR ho to sirf score ${partlyPricedScoreShortStr} ya zyada par lo.`,
    },
    {
      category: '5. Levels & SL-Limit Entry',
      name: `09:20 SL-Limit + Dual R:R (>= ${minRrStr} / ${minLimitRrStr}) | Window ${entryStart24}-${entryEnd24} (+${cfg.ENTRY_CHECK_GRACE_SEC}s) | ${hardExit24} Exit`,
      target:
        `${stage2Start24}-${stage2End24} Static Lock (5m exhaustion guard: range <= ${cfg.FIRST_5M_EXHAUSTION_MAX_ATR_MULT}x ATR, no opposite close > ${cfg.FIRST_5M_OPPOSITE_CLOSE_ATR_MULT}x ATR): Trigger = 5m High/Low +/- 1 NSE tiered tick (base Rs. ${tickSizeStr}; <250: 0.01, 250-1k: 0.05, 1k-5k: 0.10, 5k-10k: 0.50, 10k-20k: 1.00, >20k: 5.00), Limit = Trigger +/- ${slLimitBufAtrStr}x ATR (offset ref PreOpen +/- ${entryAtrOffsetStr}x ATR), Risk = ${riskBaseAtrStr}x ATR (clamped 1.0%-2.5% of trigger; legacy ref ${riskMinAtrStr}-${riskMaxAtrStr}x ATR), Target = ${targetRiskMultStr}x Risk after Prev-Day High/Low path-clear check (Dual R:R >= ${minRrStr} from trigger AND >= ${minLimitRrStr} from limit). Trigger window strictly ${entryStart24}:00-${entryEnd24} IST (+${cfg.ENTRY_CHECK_GRACE_SEC}s; |LTP - Entry| <= ${cfg.TRIGGER_CHASE_MAX_ATR_MULT}x ATR); untouched after ${entryEnd24} = OUT_OF_RANGE. Conservative fill & zero look-ahead: triggering ${cfg.MARKET_BAR_INTERVAL_MIN}-min bar checks SL only (never TARGET_HIT on entry bar); open trades close at ${hardExit24} IST (CLOSED_1515).`,
      simpleNote:
        `${stage2Start12} par pehli 5-min candle complete hote hi SL-Limit Trigger, Limit, SL aur Target (${targetRiskMultStr}x risk, kam se kam R:R 1:${minRrStr} / limit 1:${minLimitRrStr}) lock ho jate hain. ${entryStart12} se ${entryEnd12} tak (${cfg.ENTRY_CHECK_GRACE_SEC} sec delay) entry active rehti hai, aur ${hardExit12} par sab open trades band kar diye jate hain.`,
    },
    {
      category: '6. Day Caps & 90d Ledger',
      name: `Max ${cfg.DAY_MAX_OPEN_TRADES} Trades | <= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% Risk | Max ${cfg.DAY_MAX_TRADES_PER_SECTOR}/Sector | ${costRStr}R/${lowLiqCostRStr}R Cost`,
      target:
        `From ${entryStart24}:00 IST in strict rank order: max ${cfg.DAY_MAX_OPEN_TRADES} filled trades/day, total open risk <= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital, and max ${cfg.DAY_MAX_TRADES_PER_SECTOR} trades from any single sector (excess valid calls marked SKIPPED_CAP). Live Breaking News is ${cfg.LIVE_NEWS_ENABLED ? `ENABLED (${liveStart24}-${liveEnd24}, max ${cfg.LIVE_MAX_DAILY_CALLS}/day)` : 'DISABLED (LIVE_NEWS_ENABLED=false)'}. Risk % defaults to ${defaultRiskPctStr}% (max ${maxRiskPctStr}%). Server-enforced STOP FOR TODAY kill switch triggers at ${cfg.DAY_MAX_SL_HITS} SL hits, <= ${maxLossRStr}R net loss, or <= ${maxLossCapPctStr} capital (${costRStr}R cost liquid / ${lowLiqCostRStr}R low-liq), marking remaining PENDING calls SKIPPED_KILL_SWITCH. Win Rate uses ONLY TARGET_HIT, SL_HIT, CLOSED_1515 (min ${cfg.MIN_WINRATE_SAMPLE_SIZE} decided trades); skip statuses are counted separately in the ${cfg.RETENTION_DAYS}-day ledger.`,
      simpleNote:
        `${entryStart12} open se rank order me max ${cfg.DAY_MAX_OPEN_TRADES} trades fill honge (total risk <= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital, ek sector se max ${cfg.DAY_MAX_TRADES_PER_SECTOR} trades); baaki valid calls SKIPPED_CAP hongi. Ek din me ${cfg.DAY_MAX_SL_HITS} SL hit, ${maxLossRAbsStr}R nuksaan, ya ${maxLossCapPctAbsStr} capital nuksaan (har trade par ${costRStr}R cost) par STOP FOR TODAY kill switch baki PENDING calls rok deta hai. Win Rate sirf poore trades (Target, SL, ${hardExit24}) se gina jata hai; skip calls alag count hoti hain.`,
    },
  ];

  const pdf = new PdfBuilder();
  const nowLabel = fmtPdfDateTime(new Date().toISOString());
  pdf.addBanner(
    `Intraday News Desk - Master Spec v${cfg.SPEC_VERSION} Rules`,
    `NSE / BSE (INR) | Asia/Kolkata IST | ${stage2Start24} Static SL-Limit Lock & ${entryStart24}-${entryEnd24} Entry`,
    `Generated: ${nowLabel}`
  );
  pdf.addHighlights([
    { label: 'MORNING CUTOFF', value: `${nightStart24} -> ${cutoff24}` },
    { label: 'LOCK WINDOW', value: `${stage2Start24}-${stage2End24}`, subValue: `cleanup ${fallback24}` },
    {
      label: 'SL-LIMIT & CAPS',
      value: `${entryStart24}-${entryEnd24}`,
      subValue: `max ${cfg.DAY_MAX_OPEN_TRADES} | <=${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% | ${cfg.DAY_MAX_TRADES_PER_SECTOR}/sec`,
    },
    {
      label: 'HARD EXIT & COST',
      value: hardExit24,
      subValue: `${cfg.RETENTION_DAYS}d TTL | ${costRStr}R/${lowLiqCostRStr}R`,
    },
  ]);
  pdf.addSectionTitle(`Master Spec v${cfg.SPEC_VERSION} Rules (Zero Defaults | ${stage2Start24} SL-Limit Lock -> ${entryStart24}-${entryEnd24} Entry)`);
  pdf.addRulesList(rules);

  const datePart = getIstDateIso();
  pdf.finalizeAndSave(
    `HD-Intraday-News-v${cfg.SPEC_VERSION}-Rules-${datePart}.pdf`,
    'Educational research only, SEBI registered advisory nahi.'
  );
}

export function downloadNewsCallPdf(
  call: NewsCatalystSetup,
  winRateLabel = 'Insufficient data'
): void {
  const pdf = new PdfBuilder();
  const refMid = call.entryPriceRef || (call.entryMin + call.entryMax) / 2;
  const displayPrice = call.isClosed && call.closedPrice ? call.closedPrice : call.currentPrice;
  const verifiedTime = fmtPdfDateTime(call.calledAt || call.newsPublishedAt);
  const newsPubTime = fmtPdfDateTime(call.newsPublishedAt);
  const statusLabel = call.callStatus || (call.isClosed ? 'CLOSED' : 'ACTIVE');
  const checksText = call.checksLabel || `Checks ${call.passCount}/${call.totalChecks}`;
  const horizonTitle =
    call.callHorizonType === 'BTST'
      ? 'BTST (Overnight) News Call Report'
      : call.callHorizonType === 'SWING'
        ? `SHORT SWING (${call.expiryDays}d) Call Report`
        : 'News Intraday Call Report';
  const batchTypeDisplay =
    call.batchType === 'LIVE_MARKET'
      ? 'Live Market News (09:15-03:30)'
      : 'Morning Batch (09:00 Frozen)';
  const entryGateDisplay =
    call.entryAvailability === 'ENTRY_MISSED_MOVE_DONE'
      ? 'ENTRY MISSED - MOVE DONE (NO FRESH ENTRY)'
      : call.entryAvailability === 'PULLBACK_ONLY'
        ? 'PULLBACK ONLY (NO CMP CHASE)'
        : call.entryAvailability === 'WAITING_OPEN'
          ? 'WAITING 09:15 OPEN'
          : call.entryAvailability === 'CLOSED'
            ? 'SESSION CLOSED'
            : 'ENTRY OPEN - MOVE REMAINING';
  const t1ProgressDisplay =
    typeof call.t1ProgressPct === 'number'
      ? `${call.t1ProgressPct.toFixed(1)}% of Entry->T1 used`
      : 'DATA NOT AVAILABLE';
  const preOpenDisplay =
    typeof call.preOpenPrice === 'number' && call.preOpenPrice > 0
      ? fmtPdfPrice(call.preOpenPrice, call.currency)
      : 'DATA NOT AVAILABLE';
  const p0Display =
    typeof call.priceAtNewsP0 === 'number' && call.priceAtNewsP0 > 0
      ? fmtPdfPrice(call.priceAtNewsP0, call.currency)
      : 'DATA NOT AVAILABLE';
  const moveDisplay =
    typeof call.moveSinceNewsPct === 'number'
      ? `${call.moveSinceNewsPct >= 0 ? '+' : ''}${call.moveSinceNewsPct.toFixed(2)}%`
      : 'DATA NOT AVAILABLE';
  const gapDisplay =
    typeof call.gapPct === 'number'
      ? `${call.gapPct >= 0 ? '+' : ''}${call.gapPct.toFixed(2)}%`
      : 'DATA NOT AVAILABLE';
  const pricedInDisplay =
    call.pricedInVerdict === 'PARTIAL'
      ? 'PARTIAL (Pullback Only)'
      : call.pricedInVerdict || 'DATA NOT AVAILABLE';

  pdf.addBanner(
    `${call.symbol} - ${horizonTitle}`,
    `${call.companyName} | ${call.exchange} | ${call.sector} | ${batchTypeDisplay}`,
    `${call.marketFilterStatusLabel || 'Market filter: ON'} | Locked: ${verifiedTime}`
  );

  pdf.addHighlights([
    {
      label: 'Checks & Rank',
      value: `${typeof call.rank === 'number' ? `#${call.rank} | ` : ''}${checksText}`,
    },
    { label: 'Entry Gate', value: entryGateDisplay },
    { label: '90d Win-rate', value: winRateLabel },
    { label: 'HD Rating & R:R', value: `${call.hdRating.toFixed(1)}/10 | ${call.riskReward}` },
  ]);

  pdf.addSectionTitle('News Catalyst, Live Entry Gate & Market Filter');
  pdf.addKeyValues([
    ['Batch & Trade Style', `${batchTypeDisplay} | ${horizonTitle}`],
    ['Entry Availability', `${entryGateDisplay}${call.entryAvailabilityReason ? ` - ${call.entryAvailabilityReason}` : ''}`],
    ['T1 Move Progress', t1ProgressDisplay],
    ['Headline', call.newsHeadline],
    ['Event Type', `${call.eventType || call.catalystType}${call.newsSourceTier ? ` (${call.newsSourceTier})` : ''}`],
    ['News Source', call.newsSource],
    ['Earliest News Time', `${newsPubTime} IST`],
    ['Price at News (P0)', p0Display],
    ['Move Since News %', moveDisplay],
    ['Gap %', gapDisplay],
    ['Priced-In Verdict', pricedInDisplay],
    ['Real Pre-Open Price', preOpenDisplay],
    ['15m VWAP Confirm', `${call.entryConfirmationStatus || 'DATA NOT AVAILABLE'}${call.confirmEntryNote ? ` - ${call.confirmEntryNote}` : ''}`],
    ['Market Filter', call.marketFilterStatusLabel || 'Market filter: ON'],
    ['Session / Horizon', call.entryWindowLabel || call.holdingWindow || '09:15 AM Entry -> 03:30 PM Exit'],
    ...(call.newsUrl ? [['Original Source Link', call.newsUrl] as [string, string]] : []),
  ]);

  pdf.addSectionTitle(
    call.callHorizonType === 'BTST'
      ? 'Locked Trade Levels (BTST Overnight -> Next Morning Review)'
      : call.callHorizonType === 'SWING'
        ? `Locked Trade Levels (SHORT SWING ${call.expiryDays}d)`
        : 'Locked Trade Levels (Intraday Open-to-Close)'
  );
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
      call.isClosed
        ? 'Exit Price'
        : statusLabel === 'WAITING' || statusLabel === 'UPCOMING_OPEN'
          ? 'Real Pre-Open Price'
          : 'Live Price',
      statusLabel === 'WAITING' || statusLabel === 'UPCOMING_OPEN'
        ? `${preOpenDisplay} (${statusLabel})`
        : `${fmtPdfPrice(displayPrice, call.currency)} (${(call.liveReturnPct ?? 0) >= 0 ? '+' : ''}${(call.liveReturnPct ?? 0).toFixed(2)}%)`,
    ],
  ]);

  pdf.addSectionTitle('Entry Plan, Exit Plan & Risk Basis');
  pdf.addParagraph('Why Selected', call.rationale);
  if (call.horizonReason) {
    pdf.addParagraph('Trade Style Classification', call.horizonReason);
  }
  if (call.btstOvernightNote) {
    pdf.addParagraph('BTST Overnight Gap Risk', call.btstOvernightNote);
  }
  pdf.addParagraph('Kab Entry Karein', call.entryRule);
  pdf.addParagraph('Kab Exit Karein', call.exitRule);
  pdf.addParagraph('Stoploss Logic', call.slLogic);
  pdf.addParagraph('Target Logic', call.targetLogic);
  if (call.intradayGateNote) {
    pdf.addParagraph('ATR Feasibility Gate', call.intradayGateNote);
  }

  if (call.parameters && call.parameters.length > 0) {
    pdf.addSectionTitle(`Complete 8-Point News Audit (${checksText})`);
    pdf.addParametersAudit(call.parameters);
  }

  const datePart = (call.calledAt || call.newsPublishedAt || new Date().toISOString()).slice(0, 10);
  pdf.finalizeAndSave(
    `HD-News-Call-${call.symbol}-${datePart}.pdf`,
    'Educational research only - not SEBI registered investment advisory.'
  );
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
    ...(typeof call.activeTrailingSl === 'number' && call.activeTrailingSl > call.stopLoss
      ? [
          [
            'Active Trailed SL',
            `${fmtPdfPrice(call.activeTrailingSl, call.currency)} (${fmtPdfPctDiff(call.entryPriceRef, call.activeTrailingSl)})`,
          ] as [string, string],
        ]
      : []),
    [
      'Target 1 (30%)',
      `${fmtPdfPrice(call.target1, call.currency)} (${fmtPdfPctDiff(call.entryPriceRef, call.target1)})`,
    ],
    [
      'Target 2 (70%)',
      `${fmtPdfPrice(call.target2, call.currency)} (${fmtPdfPctDiff(call.entryPriceRef, call.target2)})`,
    ],
    [
      call.isClosed && typeof call.netReturnPct === 'number'
        ? 'Closed Net P&L (after 0.45% cost)'
        : 'Live Price & P&L',
      call.isClosed && typeof call.netReturnPct === 'number'
        ? `${fmtPdfPrice(call.closedPrice ?? call.currentPrice, call.currency)} (Net ${call.netReturnPct >= 0 ? '+' : ''}${call.netReturnPct.toFixed(2)}%${typeof call.netR === 'number' ? ` / ${call.netR >= 0 ? '+' : ''}${call.netR.toFixed(2)}R` : ''})`
        : `${fmtPdfPrice(call.currentPrice, call.currency)} (${call.liveReturnPct >= 0 ? '+' : ''}${call.liveReturnPct.toFixed(2)}%)`,
    ],
    ...(!isLong && (call.earningsDateMissingFlag || call.nextEarningsDateIso)
      ? [
          [
            'Upcoming Earnings',
            call.earningsDateMissingFlag
              ? 'Earnings Date Missing (Review before entry)'
              : String(call.nextEarningsDateIso),
          ] as [string, string],
        ]
      : []),
    ...(isLong && call.thesisStatus
      ? [
          [
            '90-Day Thesis Audit',
            call.thesisStatus === 'FUNDAMENTAL_BREAK'
              ? `FUNDAMENTAL_BREAK (${(call.fundamentalBreakReasons || []).join('; ') || 'EXIT SUGGESTED'})`
              : 'INTACT',
          ] as [string, string],
        ]
      : []),
    ...(isLong && typeof call.cfoToPatRatio === 'number'
      ? [['Cash Flow Quality (CFO/PAT)', `${call.cfoToPatRatio.toFixed(2)}x`] as [string, string]]
      : []),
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

  pdf.addSectionTitle('Compliance Disclaimer & Data Provenance');
  pdf.addParagraph(
    'SEBI Retail Research Notice',
    call.complianceDisclaimer ||
      'Rule-Based Quantitative Model / Educational Research Output — Not SEBI-Registered Investment Advice'
  );
  pdf.addKeyValues([
    ['Data Source', 'Yahoo Finance Live NSE/BSE Feed & NSE ASM/GSM/Series Surveillance'],
    ['Report Timestamp', fmtPdfDateTime(call.lastCheckedAt || call.calledAt)],
  ]);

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

  const activeHorizonKey = report.selectedPurpose || (report.bestFitSection === 'long_term' ? 'long_term' : 'short_term');
  const isLongReport = activeHorizonKey === 'long_term';
  const safeSuitabilityLabel =
    report.suitabilityTag ||
    (report.bestFitSection === 'long_term'
      ? 'Long-Term (6M-5Y)'
      : report.bestFitSection === 'avoid'
        ? 'Avoid / Wait'
        : 'Short-Term (15D-3M)');

  if (report.positionAudit) {
    const pa = report.positionAudit;
    const pnlSign = pa.pnlRs >= 0 ? '+' : '';
    const paPurposeLabel = pa.purpose === 'long_term' ? 'LONG-TERM (6M-5Y)' : 'SHORT-TERM (15D-3M)';
    const paSlLabel = pa.purpose === 'long_term' ? 'Positional SL' : 'Strict SL';
    pdf.addSectionTitle(`Personal Position Advisory (${pa.actionTitle})`);
    pdf.addKeyValues([
      ['Action Verdict', `${pa.actionTitle} (${paPurposeLabel})`],
      ['Buy Price / Qty', `${fmtPdfPrice(pa.buyPrice, report.currency)} x ${pa.quantity} shares (Buy Date: ${pa.buyDate})`],
      ['Invested / Current', `${fmtPdfPrice(pa.investedValue, report.currency)} -> ${fmtPdfPrice(pa.currentValue, report.currency)}`],
      ['Unrealized P&L', `${pnlSign}${fmtPdfPrice(pa.pnlRs, report.currency)} (${pnlSign}${pa.pnlPct.toFixed(2)}%)`],
      ['Holding & Tax', `${pa.holdingDays} days | ${pa.taxStatus}`],
      [
        'Active Levels',
        `${paSlLabel} ${fmtPdfPrice(pa.activeStopLoss, report.currency)} | Trailed SL ${fmtPdfPrice(pa.trailedStopLoss, report.currency)} | T1 ${fmtPdfPrice(pa.target1, report.currency)} | T2 ${fmtPdfPrice(pa.target2, report.currency)}`,
      ],
      ...(pa.averagePlan
        ? [
            [
              'Averaging Plan',
              `Zone ${fmtPdfPrice(pa.averagePlan.averageBuyZoneMin, report.currency)}-${fmtPdfPrice(pa.averagePlan.averageBuyZoneMax, report.currency)} | Add +${pa.averagePlan.suggestedAddQty} qty | New Avg ${fmtPdfPrice(pa.averagePlan.projectedNewAvgPrice, report.currency)} | Common SL ${fmtPdfPrice(pa.averagePlan.commonStopLoss, report.currency)}`,
            ] as [string, string],
          ]
        : []),
    ]);
    pdf.addParagraph('Position Action Note', pa.actionDetail);
  }

  pdf.addSectionTitle(`Price & Action Levels (${isLongReport ? 'Long-Term 6M-5Y' : 'Short-Term 15D-3M'})`);
  pdf.addKeyValues([
    ['Suitability', safeSuitabilityLabel],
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
    [isLongReport ? 'Positional SL' : 'Strict Stoploss', fmtPdfPrice(report.stopLoss, report.currency)],
    [isLongReport ? 'Target 1 (Book 30%)' : 'Target 1 (Book 50%)', fmtPdfPrice(report.target1, report.currency)],
    [
      isLongReport ? 'Target 2 (Core 70%)' : 'Target 2 (Book 50%)',
      `${fmtPdfPrice(report.target2, report.currency)} | Holding: ${report.holdingWindow}`,
    ],
  ]);

  if (report.shortTermAnalysis && report.longTermAnalysis) {
    const stHold = report.shortTermAnalysis.holdingWindow || report.shortTermAnalysis.timeframe;
    const ltHold = report.longTermAnalysis.holdingWindow || report.longTermAnalysis.timeframe;
    pdf.addSectionTitle('Independent 2-Horizon Plans (Short-Term vs Long-Term)');
    pdf.addKeyValues([
      [
        `Short-Term (15D-3M | ${stHold})`,
        `${report.shortTermAnalysis.rating.toFixed(1)}/10 | ${report.shortTermAnalysis.recommendation} | ${report.shortTermAnalysis.actionLabel} | Entry ${fmtPdfPrice(report.shortTermAnalysis.entryMin, report.currency)}-${fmtPdfPrice(report.shortTermAnalysis.entryMax, report.currency)} | Strict SL ${fmtPdfPrice(report.shortTermAnalysis.stopLoss, report.currency)} | T1 (50%) ${fmtPdfPrice(report.shortTermAnalysis.target1, report.currency)} | T2 (50%) ${fmtPdfPrice(report.shortTermAnalysis.target2, report.currency)} | R:R ${report.shortTermAnalysis.riskReward}`,
      ],
      [
        `Long-Term (6M-5Y | ${ltHold})`,
        `${report.longTermAnalysis.rating.toFixed(1)}/10 | ${report.longTermAnalysis.recommendation} | ${report.longTermAnalysis.actionLabel} | Entry ${fmtPdfPrice(report.longTermAnalysis.entryMin, report.currency)}-${fmtPdfPrice(report.longTermAnalysis.entryMax, report.currency)} | Positional SL ${fmtPdfPrice(report.longTermAnalysis.stopLoss, report.currency)} | T1 (30%) ${fmtPdfPrice(report.longTermAnalysis.target1, report.currency)} | T2 (Core 70%) ${fmtPdfPrice(report.longTermAnalysis.target2, report.currency)} | R:R ${report.longTermAnalysis.riskReward}`,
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

export interface OwnerAuditPdfPayload {
  generatedAt: string;
  healthScore: number;
  summary: {
    total: number;
    passed: number;
    warnings: number;
    failed: number;
    newsActiveCount: number;
    newsTotalCount: number;
    lockedSwingCount: number;
    lockedLongCount: number;
    runtimeErrorCount: number;
    liveFeedLatencyMs: number | null;
  };
  authSnapshot: {
    ownerConfigured: boolean;
    normalConfigured: boolean;
    normalActive: boolean;
    lockEnabled: boolean;
    loginSummary: {
      ownerSuccess24h: number;
      normalSuccess24h: number;
      failed24h: number;
      activeRateLimitBlocks: number;
    };
  };
  checks: Array<{
    category: string;
    name: string;
    status: 'PASS' | 'WARN' | 'FAIL';
    module: string;
    detail: string;
    fixHint?: string;
  }>;
  runtimeErrors: Array<{
    at: string;
    method: string;
    path: string;
    statusCode: number;
    message: string;
  }>;
  aiStudioPrompt: string;
}

export function downloadOwnerAuditPdf(
  report: OwnerAuditPdfPayload,
  finalPromptText?: string
): void {
  const pdf = new PdfBuilder();
  const tsLabel = fmtPdfDateTime(report.generatedAt);

  pdf.addBanner(
    'Owner Full-App Self-Audit & Fix Prompt',
    'Complete Logic, Login Security, Data Integrity & Runtime Error Audit',
    `Audit Time: ${tsLabel}`
  );

  pdf.addHighlights([
    { label: 'App Health Score', value: `${report.healthScore} / 100` },
    {
      label: 'Checks Result',
      value: `${report.summary.passed} Pass | ${report.summary.warnings} Warn | ${report.summary.failed} Fail`,
    },
    {
      label: '24h Logins',
      value: `${report.authSnapshot.loginSummary.ownerSuccess24h} Owner | ${report.authSnapshot.loginSummary.normalSuccess24h} Normal`,
    },
    {
      label: 'Errors / Failed',
      value: `${report.summary.runtimeErrorCount} Err | ${report.authSnapshot.loginSummary.failed24h} Bad Login`,
    },
  ]);

  pdf.addSectionTitle('App & Auth Overview');
  pdf.addKeyValues([
    [
      'Dual Password',
      `Owner (P2): ${report.authSnapshot.ownerConfigured ? 'Active' : 'Missing'} | Normal App (P1): ${report.authSnapshot.normalConfigured ? (report.authSnapshot.normalActive ? 'Active (24h Daily)' : 'Paused') : 'Not Set'}`,
    ],
    [
      'App Lock & Feed',
      `Password Gate: ${report.authSnapshot.lockEnabled ? 'ON' : 'OFF'} | Live NSE Probe: ${report.summary.liveFeedLatencyMs !== null ? `${report.summary.liveFeedLatencyMs} ms` : 'N/A'}`,
    ],
    [
      'Saved Data',
      `News Calls: ${report.summary.newsTotalCount} (${report.summary.newsActiveCount} Active) | Swing: ${report.summary.lockedSwingCount} | Long Term: ${report.summary.lockedLongCount}`,
    ],
  ]);

  pdf.addSectionTitle(`Complete Automated Audit Checklist (${report.checks.length} Checks)`);
  pdf.addParametersAudit(
    report.checks.map((c) => ({
      category: c.category,
      name: `${c.name} [${c.module}]`,
      value: c.detail,
      status: c.status === 'PASS' ? 'pass' : c.status === 'FAIL' ? 'fail' : 'caution',
      note: c.fixHint || 'No action needed',
    }))
  );

  if (report.runtimeErrors.length > 0) {
    pdf.addSectionTitle(`Recent Server Runtime Errors (${report.runtimeErrors.length})`);
    pdf.addBulletList(
      report.runtimeErrors.slice(0, 10).map(
        (e) => `${fmtPdfDateTime(e.at)} | ${e.method} ${e.path} (${e.statusCode}) - ${e.message}`
      )
    );
  }

  const promptBody = (finalPromptText || report.aiStudioPrompt || '').trim();
  if (promptBody) {
    pdf.addSectionTitle('Ready-To-Paste AI Studio Fix Prompt');
    pdf.addParagraph('Copy this prompt into AI Studio to fix detected issues cleanly', promptBody);
  }

  const datePart = (report.generatedAt || new Date().toISOString()).slice(0, 10);
  pdf.finalizeAndSave(
    `HD-Owner-Audit-Prompt-${datePart}.pdf`,
    'Owner Self-Audit Report - Safe diagnostics only (zero passwords, tokens, or secrets included).'
  );
}

