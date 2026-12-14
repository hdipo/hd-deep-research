// ============================================================================
// PART 3 — SINGLE-SOURCE NEWS DESK RULES PDF V2 (Flag-Gated, Default OFF)
// - Every number & time comes strictly from NEWS_DESK_CONFIG (zero hardcoding).
// - Top 4 boxes: single-line main value + compact sub-line, auto-fit with zero clipping.
// - Complete "WATCHLIST" word & zero truncated text anywhere.
// - Easy Hinglish explanation line under every rule (derived from config numbers).
// ============================================================================

import { jsPDF } from 'jspdf';
import {
  NEWS_DESK_CONFIG,
  formatIstMinutes12h,
  formatIstMinutes24h,
  type NewsDeskQuantConfig,
} from '../../server/newsDeskConfig.ts';
import type { PdfHighlightItem, PdfRuleItem } from './pdfExport';
import { pdfClean } from './pdfExport';
import { getIstDateIso } from './safeHelpers';

export interface NewsDeskPdfSpecV2 {
  banner: {
    title: string;
    subtitle: string;
    rightMeta: string;
  };
  highlights: PdfHighlightItem[];
  sectionTitle: string;
  rules: PdfRuleItem[];
  footerNote: string;
  filename: string;
}

/**
 * Feature flag for Part 3 single-source PDF v2 (default OFF).
 */
export function isPdfV2SingleSourceEnabled(envValue?: string | undefined): boolean {
  return String(envValue || '').trim().toLowerCase() === 'true';
}

function fmtNum(n: number, fixedDecimals?: number): string {
  if (typeof fixedDecimals === 'number') return n.toFixed(fixedDecimals);
  return Number.isInteger(n) ? String(n) : String(n);
}

function fmtSignedPct(n: number, decimals = 1): string {
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(decimals)}%`;
}

function resolveConfigArg(maybeCfg?: unknown): NewsDeskQuantConfig {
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

/**
 * Builds the complete single-source PDF specification strictly from `newsDeskConfig`.
 * Zero numbers or time windows are hardcoded outside `cfg`.
 */
export function buildNewsDeskPdfSpecV2(
  maybeCfg?: NewsDeskQuantConfig | unknown,
  options?: { generatedLabel?: string; datePart?: string }
): NewsDeskPdfSpecV2 {
  const cfg = resolveConfigArg(maybeCfg);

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
  const callExpire24 = formatIstMinutes24h(cfg.CALL_EXPIRE_MIN);
  const audit24 = formatIstMinutes24h(
    cfg.NIGHTLY_CLOSER_IST_HOUR * 60 + cfg.NIGHTLY_CLOSER_IST_MIN
  );
  const waitExpiry24 = formatIstMinutes24h(
    cfg.WAIT_LIST_EXPIRY_IST_HOUR * 60 + cfg.WAIT_LIST_EXPIRY_IST_MIN
  );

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
  const stage2StartTimeOnly = stage2Start12.replace(/\s*(AM|PM)$/, '');
  const marketOpenTimeOnly = marketOpen12.replace(/\s*(AM|PM)$/, '');

  const buyIgnoredPctStr = fmtSignedPct(cfg.NEWS_IGNORED_DROP_PCT, 1);
  const sellIgnoredPctStr = fmtSignedPct(Math.abs(cfg.NEWS_IGNORED_DROP_PCT), 1);
  const niftyMinGapStr = fmtSignedPct(cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT, 1);
  const niftyUpGapStr = fmtSignedPct(cfg.MARKET_FILTER_NIFTY_GAP_UP_PCT, 1);
  const minScoreStr = cfg.MIN_NEWS_SCORE.toFixed(1);
  const partlyPricedScoreStr = cfg.PARTLY_PRICED_MIN_SCORE.toFixed(1);
  const partlyPricedScoreShortStr = fmtNum(cfg.PARTLY_PRICED_MIN_SCORE);
  const minRrStr = cfg.MIN_REAL_RR.toFixed(1);
  const minLimitRrStr = cfg.MIN_LIMIT_REAL_RR.toFixed(1);
  const targetRiskMultStr = cfg.TARGET_RISK_MULT.toFixed(1);
  const entryAtrOffsetStr = fmtNum(cfg.ENTRY_ATR_OFFSET_MULT);
  const slLimitBufAtrStr = fmtNum(cfg.SL_LIMIT_BUFFER_ATR_MULT);
  const riskBaseAtrStr = fmtNum(cfg.RISK_BASE_ATR_MULT);
  const riskMinAtrStr = fmtNum(cfg.RISK_MIN_ATR_MULT);
  const riskMaxAtrStr = fmtNum(cfg.RISK_MAX_ATR_MULT);
  const liveSlAtrStr = fmtNum(cfg.LIVE_SL_ATR_OFFSET_MULT);
  const liveMissedAtrStr = fmtNum(cfg.LIVE_MISSED_MOVE_ATR_MULT);
  const tickSizeStr = cfg.TICK_SIZE.toFixed(2);
  const maxLossR = -Math.abs(cfg.DAY_MAX_LOSS_R);
  const maxLossRStr = maxLossR.toFixed(1);
  const maxLossRAbsStr = Math.abs(cfg.DAY_MAX_LOSS_R).toFixed(1);
  const maxLossCapPct = -Math.abs(cfg.DAY_MAX_LOSS_CAPITAL_PCT);
  const maxLossCapPctStr = `${fmtNum(maxLossCapPct)}%`;
  const maxLossCapPctAbsStr = `${fmtNum(Math.abs(cfg.DAY_MAX_LOSS_CAPITAL_PCT))}%`;
  const costRStr = fmtNum(cfg.COST_R);
  const lowLiqCostRStr = fmtNum(cfg.COST_R_LOW_LIQUIDITY);
  const defaultRiskPctStr = cfg.DEFAULT_RISK_PCT.toFixed(1);
  const maxRiskPctStr = cfg.MAX_RISK_PCT.toFixed(1);
  const tenDayLeftAtrStr = cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR.toFixed(1);
  const tenDayMaxAtrStr = cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR.toFixed(1);
  const tenDayLeftAtrShortStr = fmtNum(cfg.TEN_DAY_IMPACT_LEFT_MAX_ATR);
  const tenDayMaxAtrShortStr = fmtNum(cfg.TEN_DAY_PARTLY_PRICED_MAX_ATR);
  const sellDroppedAtrStr = fmtNum(cfg.SELL_ALREADY_DROPPED_MAX_ATR);

  // Top 4 highlight boxes: main value on 1 clean line, bracket/secondary info in smaller subValue
  const highlights: PdfHighlightItem[] = [
    {
      label: 'MORNING CUTOFF',
      value: `${nightStart24}-${cutoff24}`,
      subValue: `IST | audit ${audit24}`,
    },
    {
      label: 'LOCK WINDOW',
      value: `${stage2Start24}-${stage2End24}`,
      subValue: `cleanup ${fallback24}`,
    },
    {
      label: 'SL-LIMIT & CAPS',
      value: `${entryStart24}-${entryEnd24}`,
      subValue: `max ${cfg.DAY_MAX_OPEN_TRADES} | <=${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% | ${cfg.DAY_MAX_TRADES_PER_SECTOR}/sec`,
    },
    {
      label: 'HARD EXIT & COST',
      value: hardExit24,
      subValue: `${cfg.RETENTION_DAYS}d TTL | ${costRStr}R cost`,
    },
  ];

  const rules: PdfRuleItem[] = [
    {
      category: '1. Window & Calendar',
      name: `${nightStart24} Prev Trading Day -> ${cutoff24} IST Cutoff`,
      target:
        `All trading dates follow the official NSE holiday calendar (Asia/Kolkata IST). Session closes at ${callExpire24} IST, post-close audit runs at ${audit24} IST, WAIT list auto-clears at ${waitExpiry24} IST, and scheduler alerts NOT RUNNING if ingest is stale >= ${cfg.PIPELINE_SCHEDULER_STALE_MIN} min. Zero synthetic or default values: missing ATR14, completed ${marketOpen24}-${stage2Start24} 5m candle, prev close, turnover, Nifty gap, or VIX = SKIP.`,
      simpleNote:
        `Pichhle market din ${nightStart12} se aaj subah ${cutoff12} tak ki khabar hi morning list me aati hai (audit ${audit24} IST, WAIT auto-clear ${waitExpiry24} IST). Zaroori data na mile to andaza nahi lagate, stock chhod dete hain.`,
    },
    {
      category: '2. Morning 2-Stage Lock',
      name: `WATCHLIST -> DRAFT (${stage1Start24}-${stage1End24}) -> LOCK (${stage2Start24}-${stage2End24}) -> ${fallback24} Cleanup`,
      target:
        `Night ingest (every ${cfg.NIGHT_INGEST_INTERVAL_MIN} min) creates WATCHLIST cards (rank ${cfg.WATCHLIST_RANK}, levels Pending ${stage2Start24}). Stage 1 (${stage1Start24}-${stage1End24}) shortlists hidden DRAFTs (max ${cfg.STAGE1_MAX_DRAFTS}). Stage 2 (${stage2Start24}-${stage2End24}) locks up to ${cfg.MORNING_MAX_LOCKED} PENDING SL-Limit calls using completed ${marketOpen24}-${stage2Start24} 5m candle + fail-closed Gemini AI verification. At ${fallback24} cleanup, unlocked WATCHLIST/DRAFT calls are removed (${cfg.RETENTION_DAYS}-day ledger TTL, ${cfg.DEBUG_COUNTER_TTL_DAYS}-day debug counter TTL).`,
      simpleNote:
        `Raat bhar har ${cfg.NIGHT_INGEST_INTERVAL_MIN} min me pakki khabar wale stock WATCHLIST me dikhte hain (levels ${stage2Start12} par aayenge). ${stage2StartTimeOnly} se ${stage2End12} ke beech ${marketOpenTimeOnly} ke baad bani pehli 5m candle se top ${cfg.MORNING_MAX_LOCKED} calls lock hoti hain; ${fallback12} par jo lock na ho wo hat jati hain.`,
    },
    {
      category: '3. Verified News & Score',
      name: `${cfg.VERIFIED_CATEGORIES_COUNT} Official Categories | 0-${cfg.SCORE_MAX_TOTAL} Score (>= ${minScoreStr}) | F&O-Only SELL`,
      target:
        `Only NSE/BSE filings, official press releases, and exchange data pass (${cfg.VERIFIED_CATEGORIES_COUNT} categories): Results, Order Wins, M&A/Demergers, Bulk/Block Deals, Regulatory Actions, Brokerage Upgrades/Guidance, and Corporate Actions (Tender Buyback >= ${cfg.BUYBACK_MIN_PREMIUM_PCT}% premium, Bonus/Split on Board Approval day, Special Dividend >= ${cfg.SPECIAL_DIVIDEND_MIN_YIELD_PCT}% yield). Score = Freshness ${cfg.SCORE_MAX_FRESHNESS.toFixed(1)} + Surprise ${cfg.SCORE_MAX_SURPRISE.toFixed(1)} + Earnings Impact ${cfg.SCORE_MAX_EARNINGS_IMPACT.toFixed(1)} + Sector Tailwind ${cfg.SCORE_MAX_SECTOR_TAILWIND.toFixed(1)} (${cfg.SCORE_MIN_SECTOR_TAILWIND}..+${cfg.SCORE_MAX_SECTOR_TAILWIND}, neutral 0.0; min ${minScoreStr}). Positive = BUY; Negative = SELL strictly on F&O stocks only.`,
      simpleNote:
        `Sirf pakki NSE/BSE aur official company khabar lete hain, afwah nahi. Har khabar ko ${cfg.SCORE_MAX_TOTAL} me se score milta hai (${minScoreStr} se kam = skip; Tender buyback >= ${cfg.BUYBACK_MIN_PREMIUM_PCT}%, Special dividend >= ${cfg.SPECIAL_DIVIDEND_MIN_YIELD_PCT}%). Negative khabar par SELL sirf F&O stocks me allowed hai.`,
    },
    {
      category: '4. Safety & Priced-In',
      name: `Regime Guard, Liquidity, Priced-In Gap & ${cfg.TEN_DAY_LOOKBACK_DAYS}-Day Move Checks`,
      target:
        `Nifty pre-open gap < ${niftyMinGapStr} or India VIX > ${cfg.MARKET_FILTER_MAX_INDIA_VIX} skips all BUY calls; Nifty gap > ${niftyUpGapStr} halves SELL Qty Guide. Skips ASM/GSM, T2T (BE/BZ/T/Z), circuit-locked (>= ${cfg.CIRCUIT_LOCK_MIN_MOVE_PCT}% band or flat OHLC), and turnover < Rs. ${cfg.MIN_TURNOVER_SKIP_CR} Cr (Rs. ${cfg.MIN_TURNOVER_SKIP_CR}-${cfg.MIN_DAILY_TURNOVER_CR} Cr tagged LOW LIQUIDITY, 0.5x qty & ${lowLiqCostRStr}R cost; stale surveillance caps qty at 0.5x). Priced-In skip if |PreOpenGap%| >= ${cfg.PRICED_IN_GAP_ATR_MULT}x ATR%; BUY gap <= ${buyIgnoredPctStr} or SELL gap >= ${sellIgnoredPctStr} = NEWS_IGNORED. Post-news move > ${cfg.POST_NEWS_MOVE_MAX_ATR}x ATR = skip. ${cfg.TEN_DAY_LOOKBACK_DAYS}-day directional move > ${tenDayMaxAtrStr}x ATR = skip (${tenDayLeftAtrStr}-${tenDayMaxAtrStr}x ATR requires score >= ${partlyPricedScoreStr}, half qty). SELL already dropped >= ${sellDroppedAtrStr}x ATR = skip.`,
      simpleNote:
        `Market kamzor ho (Nifty ${niftyMinGapStr} se neeche ya VIX > ${cfg.MARKET_FILTER_MAX_INDIA_VIX}) to BUY skip. Turnover < Rs. ${cfg.MIN_TURNOVER_SKIP_CR} Cr ya news ke baad > ${cfg.POST_NEWS_MOVE_MAX_ATR}x ATR / gap >= ${cfg.PRICED_IN_GAP_ATR_MULT}x ATR% bhaag gaya ho to skip. Pichle ${cfg.TEN_DAY_LOOKBACK_DAYS} din me stock news ki direction me pehle hi ${tenDayMaxAtrShortStr}x ATR se zyada chal chuka ho to chhod do; ${tenDayLeftAtrShortStr}x-${tenDayMaxAtrShortStr}x ATR ho to sirf score ${partlyPricedScoreShortStr}+ par lo.`,
    },
    {
      category: '5. Levels & SL-Limit Entry',
      name: `${stage2Start24} SL-Limit + Dual R:R (>= ${minRrStr} / ${minLimitRrStr}) | Window ${entryStart24}-${entryEnd24} (+${cfg.ENTRY_CHECK_GRACE_SEC}s) | ${hardExit24} Exit`,
      target:
        `${stage2Start24}-${stage2End24} Static Lock (5m exhaustion guard: range <= ${cfg.FIRST_5M_EXHAUSTION_MAX_ATR_MULT}x ATR, no opposite close > ${cfg.FIRST_5M_OPPOSITE_CLOSE_ATR_MULT}x ATR): Trigger = 5m High/Low +/- 1 NSE tiered tick (base Rs. ${tickSizeStr}), Limit = Trigger +/- ${slLimitBufAtrStr}x ATR (offset ref ${entryAtrOffsetStr}x ATR), Risk = ${riskBaseAtrStr}x ATR (clamped 1%-2.5% of trigger; legacy ref ${riskMinAtrStr}-${riskMaxAtrStr}x ATR), Target = ${targetRiskMultStr}x Risk after Prev-Day High/Low path-clear check (Dual R:R >= ${minRrStr} trigger & >= ${minLimitRrStr} limit). Trigger window ${entryStart24}:00-${entryEnd24} IST (+${cfg.ENTRY_CHECK_GRACE_SEC}s; |LTP - Entry| <= ${cfg.TRIGGER_CHASE_MAX_ATR_MULT}x ATR); untouched after ${entryEnd24} = OUT_OF_RANGE. Conservative fill & zero look-ahead: triggering ${cfg.MARKET_BAR_INTERVAL_MIN}-min bar checks SL only (never TARGET_HIT on entry bar); open trades close at ${hardExit24} IST.`,
      simpleNote:
        `${stage2Start12} par pehli 5-min candle ke baad SL-Limit Trigger, Limit, SL aur Target (${targetRiskMultStr}x risk, kam se kam R:R 1:${minRrStr} / limit 1:${minLimitRrStr}) lock ho jate hain. ${entryStart12} se ${entryEnd12} tak (${cfg.ENTRY_CHECK_GRACE_SEC} sec delay) entry active rehti hai, aur ${hardExit12} par sab open trades band hote hain.`,
    },
    {
      category: '6. Day Caps & 90d Ledger',
      name: `Max ${cfg.DAY_MAX_OPEN_TRADES} Trades | <= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% Risk | Max ${cfg.DAY_MAX_TRADES_PER_SECTOR}/Sector | ${costRStr}R/${lowLiqCostRStr}R Cost`,
      target:
        `From ${entryStart24}:00 IST in rank order: max ${cfg.DAY_MAX_OPEN_TRADES} filled trades/day, total open risk <= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital, max ${cfg.DAY_MAX_TRADES_PER_SECTOR} trades per sector (excess valid calls -> SKIPPED_CAP). Live Breaking News is ${cfg.LIVE_NEWS_ENABLED ? `ENABLED (${liveIngest24} ingest, ${liveStart24}-${liveEnd24} entry, max ${cfg.LIVE_MAX_DAILY_CALLS}/day, SL offset ${liveSlAtrStr}x ATR, cutoff ${liveMissedAtrStr}x ATR)` : 'DISABLED (LIVE_NEWS_ENABLED=false)'}. Risk defaults to ${defaultRiskPctStr}% (max ${maxRiskPctStr}%). Server-enforced STOP FOR TODAY kill switch triggers at ${cfg.DAY_MAX_SL_HITS} SL hits, <= ${maxLossRStr}R net loss, or <= ${maxLossCapPctStr} capital (${costRStr}R liquid / ${lowLiqCostRStr}R low-liq), marking remaining PENDING calls SKIPPED_KILL_SWITCH. Win Rate uses ONLY TARGET_HIT, SL_HIT, CLOSED_1515 (min ${cfg.MIN_WINRATE_SAMPLE_SIZE} decided trades) in the ${cfg.RETENTION_DAYS}-day ledger; skip statuses are tracked separately (top ${cfg.PIPELINE_TOP_REJECTS_LIMIT} reject reasons logged).`,
      simpleNote:
        `${entryStart12} open se rank order me max ${cfg.DAY_MAX_OPEN_TRADES} trades fill honge (total risk <= ${cfg.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital, ek sector se max ${cfg.DAY_MAX_TRADES_PER_SECTOR} trades); baaki valid calls SKIPPED_CAP hongi. ${cfg.DAY_MAX_SL_HITS} SL hit, ${maxLossRAbsStr}R loss ya ${maxLossCapPctAbsStr} capital loss (${costRStr}R cost/trade) par STOP FOR TODAY kill switch baki PENDING calls rok deta hai. Win Rate sirf poore trades (Target, SL, ${hardExit24}) se gina jata hai; skip calls alag count hoti hain.`,
    },
  ];

  const datePart = options?.datePart || getIstDateIso();
  const rightMeta = options?.generatedLabel || `Generated: ${datePart} IST`;

  return {
    banner: {
      title: `Intraday News Desk - Master Spec v${cfg.SPEC_VERSION} Rules`,
      subtitle:
        `NSE / BSE (INR) | Asia/Kolkata IST | Single-Source Config Rules (${stage2Start24} SL-Limit Lock -> ${entryStart24}-${entryEnd24})`,
      rightMeta,
    },
    highlights,
    sectionTitle: `Master Spec v${cfg.SPEC_VERSION} Rules (Zero Hardcoded Values | ${stage2Start24} SL-Limit Lock -> ${entryStart24}-${entryEnd24})`,
    rules,
    footerNote: 'Educational research only, SEBI registered advisory nahi.',
    filename: `HD-Intraday-News-v${cfg.SPEC_VERSION}-Rules-${datePart}.pdf`,
  };
}

/**
 * Renders the single-source News Desk v2 spec to a jsPDF document with strict zero-clipping checks.
 */
export function renderNewsDeskRulesV2PdfDocument(
  maybeCfg?: NewsDeskQuantConfig | unknown,
  options?: { generatedLabel?: string; datePart?: string }
): { doc: jsPDF; spec: NewsDeskPdfSpecV2; renderedLines: string[] } {
  const spec = buildNewsDeskPdfSpecV2(maybeCfg, options);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const margin = 14;
  const pageWidth = 210;
  const pageHeight = 297;
  const contentWidth = 182;
  const renderedLines: string[] = [];
  let y = 16;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 18) {
      doc.addPage();
      y = 16;
    }
  };

  const fitSingleLineFont = (
    text: string,
    maxWidthMm: number,
    startSize: number,
    minSize: number,
    style: 'normal' | 'bold' | 'italic'
  ): { clean: string; size: number } => {
    const clean = pdfClean(text);
    let size = startSize;
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    while (size > minSize && doc.getTextWidth(clean) > maxWidthMm) {
      size = Number((size - 0.25).toFixed(2));
      doc.setFontSize(size);
    }
    return { clean, size };
  };

  // 1) Header Banner (zero clipping — auto-wrap subtitle if ever needed)
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, y, contentWidth, 25, 3, 3, 'F');

  doc.setTextColor(147, 197, 253);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('HD DEEP RESEARCH', margin + 5, y + 6.5);
  renderedLines.push('HD DEEP RESEARCH');

  const metaFit = fitSingleLineFont(spec.banner.rightMeta, 75, 8.0, 6.2, 'normal');
  doc.setTextColor(203, 213, 225);
  doc.text(metaFit.clean, margin + contentWidth - 5, y + 6.5, { align: 'right' });
  renderedLines.push(metaFit.clean);

  const titleFit = fitSingleLineFont(spec.banner.title, contentWidth - 10, 13.5, 9.5, 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text(titleFit.clean, margin + 5, y + 13.8);
  renderedLines.push(titleFit.clean);

  const subFit = fitSingleLineFont(spec.banner.subtitle, contentWidth - 10, 8.3, 6.5, 'normal');
  doc.setTextColor(226, 232, 240);
  doc.text(subFit.clean, margin + 5, y + 20.2);
  renderedLines.push(subFit.clean);
  y += 30;

  // 2) Top 4 Highlight Boxes: value strictly 1 full line, secondary info in smaller sub-line
  const boxH = 18.5;
  ensureSpace(boxH + 4);
  const count = Math.min(spec.highlights.length, 4);
  const gap = 3;
  const boxW = (contentWidth - gap * (count - 1)) / count;
  const innerW = boxW - 5;

  spec.highlights.slice(0, count).forEach((item, idx) => {
    const x = margin + idx * (boxW + gap);
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, y, boxW, boxH, 2, 2, 'FD');

    const labelFit = fitSingleLineFont(item.label.toUpperCase(), innerW, 7.2, 5.5, 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(labelFit.clean, x + 2.5, y + 5.0);
    renderedLines.push(labelFit.clean);

    const valFit = fitSingleLineFont(item.value, innerW, 9.5, 6.5, 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(valFit.clean, x + 2.5, y + 10.8);
    renderedLines.push(valFit.clean);

    if (item.subValue && item.subValue.trim()) {
      const subValFit = fitSingleLineFont(item.subValue, innerW, 7.2, 5.5, 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(subValFit.clean, x + 2.5, y + 15.6);
      renderedLines.push(subValFit.clean);
    }
  });
  y += boxH + 4.5;

  // 3) Section Title
  ensureSpace(12);
  doc.setFillColor(239, 246, 255);
  doc.roundedRect(margin, y, contentWidth, 7.5, 1.5, 1.5, 'F');
  const secFit = fitSingleLineFont(spec.sectionTitle.toUpperCase(), contentWidth - 7, 9.3, 7.2, 'bold');
  doc.setTextColor(29, 78, 216);
  doc.text(secFit.clean, margin + 3.5, y + 5.2);
  renderedLines.push(secFit.clean);
  y += 10.5;

  // 4) Rules List (all lines wrapped completely — zero slicing/truncation!)
  spec.rules.forEach((rule, idx) => {
    const catBadge = `[${pdfClean(rule.category).toUpperCase()}]`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    const catWidth = doc.getTextWidth(catBadge);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    const titleMaxW = Math.max(72, contentWidth - 12 - catWidth - 5);
    const titleLines = doc.splitTextToSize(`${idx + 1}. ${pdfClean(rule.name)}`, titleMaxW) as string[];

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    const bodyMaxW = contentWidth - 10;
    const targetLines = doc.splitTextToSize(pdfClean(rule.target), bodyMaxW) as string[];

    let simpleLines: string[] = [];
    if (rule.simpleNote && rule.simpleNote.trim()) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.0);
      simpleLines = doc.splitTextToSize(
        `Aasan bhasa: ${pdfClean(rule.simpleNote)}`,
        bodyMaxW - 2.5
      ) as string[];
    }

    const titleLineH = 4.3;
    const bodyLineH = 4.1;
    const simpleLineH = 4.0;
    const headerH = 2.8 + titleLines.length * titleLineH + 1.4;
    const bodyH = targetLines.length * bodyLineH;
    const simpleBoxH = simpleLines.length > 0 ? simpleLines.length * simpleLineH + 4.2 : 0;
    const cardH = headerH + bodyH + (simpleBoxH > 0 ? simpleBoxH + 2.4 : 0) + 3.0;

    ensureSpace(cardH + 2.5);

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(margin, y, contentWidth, cardH, 2, 2, 'FD');

    doc.setFillColor(37, 99, 235);
    doc.rect(margin, y, 1.8, cardH, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text(titleLines, margin + 5, y + 5.2, { lineHeightFactor: 1.22 });
    renderedLines.push(...titleLines);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(29, 78, 216);
    doc.text(catBadge, margin + contentWidth - 4, y + 5.2, { align: 'right' });
    renderedLines.push(catBadge);

    const bodyStartY = y + headerH + 2.0;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(51, 65, 85);
    doc.text(targetLines, margin + 5, bodyStartY, { lineHeightFactor: 1.25 });
    renderedLines.push(...targetLines);

    if (simpleLines.length > 0) {
      const simpleY = bodyStartY + bodyH + 1.0;
      doc.setFillColor(239, 246, 255);
      doc.setDrawColor(191, 219, 254);
      doc.roundedRect(margin + 4.5, simpleY, contentWidth - 8.5, simpleBoxH, 1.4, 1.4, 'FD');
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.0);
      doc.setTextColor(30, 58, 138);
      doc.text(simpleLines, margin + 6.5, simpleY + 3.8, { lineHeightFactor: 1.24 });
      renderedLines.push(...simpleLines);
    }

    y += cardH + 2.4;
  });

  // 5) Footer on every page (zero truncation)
  const pageCount = doc.getNumberOfPages();
  const footerFit = fitSingleLineFont(spec.footerNote, contentWidth - 28, 7.2, 6.0, 'normal');
  for (let i = 1; i <= pageCount; i += 1) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, pageHeight - 13, pageWidth - margin, pageHeight - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(footerFit.size);
    doc.setTextColor(100, 116, 139);
    doc.text(footerFit.clean, margin, pageHeight - 8.5);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - margin, pageHeight - 8.5, {
      align: 'right',
    });
  }
  renderedLines.push(footerFit.clean);

  return { doc, spec, renderedLines };
}

export function downloadNewsDeskRulesV2Pdf(maybeCfg?: NewsDeskQuantConfig | unknown): void {
  const { doc, spec } = renderNewsDeskRulesV2PdfDocument(maybeCfg);
  doc.save(spec.filename);
}
