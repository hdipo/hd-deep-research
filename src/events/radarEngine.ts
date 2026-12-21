import type { CorporateEventRecord, CorporateEventType, StrategyConfig } from './types';
import {
  addBusinessDaysIso,
  BROKERAGE_SLIPPAGE_RATE,
  buildEventV2DecisionJson,
  BUYBACK_DEFAULT_ACCEPTANCE_PCT,
  computeBuybackDualExitVerdict,
  diffCalendarDays,
  evaluateCorporateEvent,
  formatPrice,
  isIndianMarketHolidayIso,
  parseBonusRatioValue,
  parseSplitRatioFactor,
  STCG_TAX_RATE,
  UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT,
  UNIVERSAL_MAX_GAP_UP_PCT,
} from './engine';
import { DEFAULT_STRATEGY_CONFIG, EVENT_STORAGE_KEY_V2 } from './dataset';
import type {
  ClosedSavedEventLedgerEntry,
  EvaluatedRadarItem,
  FutureRadarItem,
  ParsedBulkImportResult,
  PersistedFutureRadarStateV3,
  RadarBucket,
} from './radarTypes';

export const EVENT_FUTURE_RADAR_STORAGE_KEY_V3 = 'event_future_radar_v3';
export const EVENT_RADAR_SAVED_LEDGER_STORAGE_KEY = 'event_radar_closed_saved_ledger_v1';
export const EVENT_CLOSED_RETENTION_DAYS = 90;

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

/** Current Indian Market (IST / Asia/Kolkata) calendar date YYYY-MM-DD */
export function getTodayIso(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
  } catch {
    // fallback below
  }
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Snap a YYYY-MM-DD date forward (or backward) off Saturday/Sunday & Indian NSE/BSE holidays */
export function snapToBusinessDayIso(dateIso: string, direction: 'next' | 'prev' = 'next'): string {
  const match = String(dateIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateIso;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const step = direction === 'next' ? 1 : -1;
  let guard = 0;
  while (guard < 30) {
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    const iso = `${y}-${m}-${d}`;
    if (dt.getUTCDay() !== 0 && dt.getUTCDay() !== 6 && !isIndianMarketHolidayIso(iso)) {
      return iso;
    }
    dt.setUTCDate(dt.getUTCDate() + step);
    guard += 1;
  }
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Add calendar days to YYYY-MM-DD and snap to business day */
export function addCalendarDaysSnapBusiness(
  dateIso: string,
  calendarDays: number,
  direction: 'next' | 'prev' = 'next'
): string {
  const match = String(dateIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateIso;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  dt.setUTCDate(dt.getUTCDate() + calendarDays);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return snapToBusinessDayIso(`${y}-${m}-${d}`, direction);
}

/** Signed calendar difference: targetIso - baseIso */
export function signedCalendarDays(baseIso: string, targetIso: string): number {
  const a = Date.parse(`${baseIso}T00:00:00Z`);
  const b = Date.parse(`${targetIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

/** Signed NSE/BSE trading days between baseIso and targetIso (excluding weekends & public holidays) */
export function signedTradingDays(baseIso: string, targetIso: string): number {
  const m1 = String(baseIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m2 = String(targetIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m1 || !m2) return 0;
  const d1 = new Date(Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3])));
  const d2 = new Date(Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3])));
  if (d1.getTime() === d2.getTime()) return 0;

  const forward = d2.getTime() > d1.getTime();
  const step = forward ? 1 : -1;
  let count = 0;
  const cur = new Date(d1.getTime());
  let guard = 0;
  while (cur.getTime() !== d2.getTime() && guard < 1500) {
    cur.setUTCDate(cur.getUTCDate() + step);
    const day = cur.getUTCDay();
    const y = cur.getUTCFullYear();
    const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cur.getUTCDate()).padStart(2, '0');
    const iso = `${y}-${m}-${d}`;
    if (day !== 0 && day !== 6 && !isIndianMarketHolidayIso(iso)) count += step;
    guard += 1;
  }
  return count;
}

/** Auto-compute Buy Date (T+1 business day) & T-1 Exit Date (Ex-Date - 1 business day) */
export function deriveFutureEventDates(params: {
  announceDate?: string | null;
  declaredRecordOrExDate?: string;
}): {
  buyDate: string;
  recordOrExDate: string;
  tMinus1ExitDate: string;
  recordDateConfirmed: boolean;
} {
  const todayIso = getTodayIso();
  const rawAnnounce = (params.announceDate || '').trim();
  const hasAnnounce = /^\d{4}-\d{2}-\d{2}$/.test(rawAnnounce);
  const declared = (params.declaredRecordOrExDate || '').trim();
  const hasDeclared = /^\d{4}-\d{2}-\d{2}$/.test(declared);

  const recordOrExDate = hasDeclared
    ? snapToBusinessDayIso(declared, 'next')
    : addCalendarDaysSnapBusiness(hasAnnounce ? rawAnnounce : todayIso, 25, 'next');
  const tMinus1ExitDate = addBusinessDaysIso(recordOrExDate, -1);
  const buyDate = hasAnnounce
    ? addBusinessDaysIso(rawAnnounce, 1)
    : todayIso <= tMinus1ExitDate
      ? todayIso
      : tMinus1ExitDate;

  return {
    buyDate,
    recordOrExDate,
    tMinus1ExitDate,
    recordDateConfirmed: hasDeclared,
  };
}

/** Calculate exact realized net profit after 0.45% FY 2026-27 statutory cost + slippage & 20.8% STCG tax */
export function computeRealizedExitOutcome(params: {
  buyPrice: number;
  sellPrice: number;
  quantity: number;
}): {
  invested: number;
  grossProceeds: number;
  grossPnl: number;
  cost: number;
  stcgTax: number;
  netPnl: number;
  netRoiPct: number;
} {
  const qty = Math.max(0, Math.floor(params.quantity));
  const invested = round2(qty * Math.max(0, params.buyPrice));
  const grossProceeds = round2(qty * Math.max(0, params.sellPrice));
  const grossPnl = round2(grossProceeds - invested);
  const cost = round2(invested * BROKERAGE_SLIPPAGE_RATE);
  const profitAfterCost = round2(grossPnl - cost);
  const stcgTax = profitAfterCost > 0 ? round2(profitAfterCost * STCG_TAX_RATE) : 0;
  const netPnl = round2(profitAfterCost - stcgTax);
  const netRoiPct = invested > 0 ? round2((netPnl / invested) * 100) : 0;
  return { invested, grossProceeds, grossPnl, cost, stcgTax, netPnl, netRoiPct };
}

/** Evaluate a FutureRadarItem dynamically against current system date & capital config */
export function evaluateRadarItem(
  item: FutureRadarItem,
  config: StrategyConfig,
  todayIso: string = getTodayIso()
): EvaluatedRadarItem {
  const effectiveEntryPrice =
    item.lifecycle === 'BOUGHT' || item.lifecycle === 'EXITED'
      ? Math.max(0.05, Number(item.actualBuyPrice ?? item.record.entryPrice))
      : Math.max(0.05, Number(item.record.entryPrice));

  const effectiveBuyDate =
    (item.lifecycle === 'BOUGHT' || item.lifecycle === 'EXITED') && item.actualBuyDate
      ? item.actualBuyDate
      : item.record.buyDate ||
        (item.record.announceDate ? addBusinessDaysIso(item.record.announceDate, 1) : todayIso);

  const effectiveSellDate =
    item.record.tMinus1ExitDate || addBusinessDaysIso(item.record.recordOrExDate, -1);

  // Run the exact FY 2026-27 Universal Safety Gate + Strategy Rules Engine on the live record
  const recordForEval: CorporateEventRecord = {
    ...item.record,
    entryPrice: effectiveEntryPrice,
    buyDate: effectiveBuyDate,
    tMinus1ExitDate: effectiveSellDate,
  };
  const evaluated = evaluateCorporateEvent(recordForEval, config);

  const effectiveQuantity =
    (item.lifecycle === 'BOUGHT' || item.lifecycle === 'EXITED') &&
    typeof item.actualQuantity === 'number' &&
    item.actualQuantity > 0
      ? item.actualQuantity
      : evaluated.quantity;

  // Live Dual-Action Buyback Verdict evaluated up to T-1 using live CMP vs Offer Price + Est. Acceptance Ratio
  if (
    item.record.eventType === 'BUYBACK' &&
    item.record.buybackPrice &&
    item.record.buybackPrice > 0
  ) {
    const liveEvalPrice =
      typeof item.liveCmp === 'number' && item.liveCmp > 0 ? item.liveCmp : effectiveEntryPrice;
    const liveValueAtOffer = round2(effectiveQuantity * item.record.buybackPrice);
    const estAccRatio =
      typeof item.record.estAcceptanceRatio === 'number' &&
      Number.isFinite(item.record.estAcceptanceRatio)
        ? item.record.estAcceptanceRatio
        : typeof item.record.acceptanceRatioPct === 'number' &&
            Number.isFinite(item.record.acceptanceRatioPct)
          ? item.record.acceptanceRatioPct
          : BUYBACK_DEFAULT_ACCEPTANCE_PCT;
    const liveDualExit = computeBuybackDualExitVerdict({
      buybackPrice: item.record.buybackPrice,
      currentPrice: liveEvalPrice,
      sebiRetailQuotaApplicable: item.record.sebiRetailQuotaApplicable !== false,
      sebiBuybackValueAtOfferPrice: liveValueAtOffer,
      estAcceptanceRatio: estAccRatio,
    });
    evaluated.buybackDualExitMode = liveDualExit.mode;
    evaluated.buybackDualExitBadge = liveDualExit.badge;
    evaluated.buybackRemainingPremiumPct = liveDualExit.remainingPremiumPct;
    evaluated.buybackEstAcceptanceRatioPct = liveDualExit.estAcceptanceRatio;
    evaluated.buybackDualExitAdvice = liveDualExit.advice;
  }

  const effectiveInvestedAmount = round2(effectiveQuantity * effectiveEntryPrice);

  // Ideal Buy Price Zone: CMP to +3% buffer; hard-block gap-up exhaustion (> +5% T+1 gap OR > +6% vs announce close)
  const idealBuyMinPrice = round2(effectiveEntryPrice);
  const idealBuyMaxPrice = round2(effectiveEntryPrice * 1.03);
  const gapUpPct = Number(item.record.entryDayGapUpPct ?? 0);
  const anchorClose =
    typeof item.record.finalApprovalPrice === 'number' && item.record.finalApprovalPrice > 0
      ? item.record.finalApprovalPrice
      : typeof item.record.boardMeetingPrice === 'number' && item.record.boardMeetingPrice > 0
        ? item.record.boardMeetingPrice
        : null;
  const cmpAboveAnnouncePct =
    anchorClose && anchorClose > 0
      ? round2(((effectiveEntryPrice - anchorClose) / anchorClose) * 100)
      : null;
  const gapUpWarning =
    gapUpPct > UNIVERSAL_MAX_GAP_UP_PCT
      ? `Gap-Up +${gapUpPct.toFixed(1)}% (> +${UNIVERSAL_MAX_GAP_UP_PCT}% Hard Block) — Exhaustion Trap!`
      : cmpAboveAnnouncePct != null && cmpAboveAnnouncePct > UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT
        ? `CMP +${cmpAboveAnnouncePct.toFixed(1)}% vs Notice Close (> +${UNIVERSAL_MAX_CMP_ABOVE_ANNOUNCE_PCT}% Hard Block)`
        : undefined;

  // Holding period math (Calendar & Trading Days)
  const totalHoldingCalendarDays = Math.max(1, diffCalendarDays(effectiveBuyDate, effectiveSellDate));
  const totalHoldingTradingDays = Math.max(1, Math.abs(signedTradingDays(effectiveBuyDate, effectiveSellDate)));

  const daysUntilBuy = signedCalendarDays(todayIso, effectiveBuyDate);
  const daysUntilSell = signedCalendarDays(todayIso, effectiveSellDate);
  const tradingDaysUntilSell = signedTradingDays(todayIso, effectiveSellDate);

  // Progress bar for Active Holding
  const elapsedCalendar = Math.max(0, signedCalendarDays(effectiveBuyDate, todayIso));
  const holdingProgressPct = Math.max(
    0,
    Math.min(100, Math.round((elapsedCalendar / totalHoldingCalendarDays) * 100))
  );

  // Fresh Entry Window Guard (F5): NEVER suggest buying a WATCHLIST stock on or after its T-1 Exit Day!
  // (You cannot buy on T-1 and exit at 3:15 PM the same day — only existing holders exit on T-1.)
  const isEntryWindowClosed =
    item.lifecycle === 'WATCHLIST' &&
    item.recordDateConfirmed &&
    (daysUntilSell <= 0 || tradingDaysUntilSell < 2 || effectiveBuyDate >= effectiveSellDate);

  if (isEntryWindowClosed) {
    const timingRule = {
      id: 'timing_entry_window_closed',
      factor: 'Event' as const,
      label: 'F5 · Fresh Entry Window Check',
      required: '>= 2 Trading Days before T-1 Exit',
      actual: `Too Late — T-1 Exit is ${effectiveSellDate} (Ex-Date ${item.record.recordOrExDate}) · Existing Holders Only`,
      passed: false,
      rejectionTag: 'Entry Window Closed (T-1 Reached)',
    };
    evaluated.rules = [timingRule, ...evaluated.rules];
    evaluated.status = 'SKIP';
    evaluated.exitType = 'SKIPPED';
    evaluated.exitLabel = 'ENTRY CLOSED — T-1 Reached (Do Not Buy Fresh)';
    evaluated.failedReasons = [`${timingRule.label}: ${timingRule.actual}`, ...evaluated.failedReasons];
    evaluated.rejectionTags = [timingRule.rejectionTag, ...evaluated.rejectionTags];
  }

  // Buy / Meeting Countdown Label
  const isIntimationOnly = item.record.eventStage === 'INTIMATION_ONLY';
  const meetingDateIso = item.record.boardMeetingDate || item.record.announceDate;
  const daysUntilMeeting = meetingDateIso ? signedCalendarDays(todayIso, meetingDateIso) : null;

  let buyCountdownLabel: string;
  let buyCountdownTone: EvaluatedRadarItem['buyCountdownTone'];
  if (item.lifecycle === 'BOUGHT') {
    buyCountdownLabel = `BOUGHT on ${effectiveBuyDate}`;
    buyCountdownTone = 'active';
  } else if (item.lifecycle === 'EXITED') {
    buyCountdownLabel = item.autoClosedPastEvent
      ? `EVENT CLOSED on ${item.actualExitDate || item.record.recordOrExDate}`
      : `EXITED on ${item.actualExitDate || effectiveSellDate}`;
    buyCountdownTone = 'past';
  } else if (isIntimationOnly) {
    if (daysUntilMeeting === 0) {
      buyCountdownLabel = 'Meeting Today — Wait Outcome';
      buyCountdownTone = 'today';
    } else if (daysUntilMeeting === 1) {
      buyCountdownLabel = 'Meeting Tomorrow';
      buyCountdownTone = 'soon';
    } else if (typeof daysUntilMeeting === 'number' && daysUntilMeeting > 1) {
      buyCountdownLabel = `Meeting in ${daysUntilMeeting}d`;
      buyCountdownTone = 'soon';
    } else if (typeof daysUntilMeeting === 'number' && daysUntilMeeting < 0) {
      buyCountdownLabel = `Outcome Awaited (+${Math.abs(daysUntilMeeting)}d)`;
      buyCountdownTone = 'wait';
    } else {
      buyCountdownLabel = 'Board Meeting Pending';
      buyCountdownTone = 'wait';
    }
  } else if (isEntryWindowClosed) {
    buyCountdownLabel = 'ENTRY CLOSED (Ex-Date Tomorrow / Too Late)';
    buyCountdownTone = 'past';
  } else if (!item.recordDateConfirmed) {
    buyCountdownLabel = 'Wait for Record Date Confirmation';
    buyCountdownTone = 'wait';
  } else if (daysUntilBuy === 0) {
    buyCountdownLabel = 'BUY TODAY (9:45 AM – 10:15 AM)';
    buyCountdownTone = 'today';
  } else if (daysUntilBuy === 1) {
    buyCountdownLabel = 'Buy Tomorrow (9:45 AM – 10:15 AM)';
    buyCountdownTone = 'today';
  } else if (daysUntilBuy > 1) {
    buyCountdownLabel = `Buy in ${daysUntilBuy} Days`;
    buyCountdownTone = 'soon';
  } else {
    buyCountdownLabel = `Entry Window Open (Started ${Math.abs(daysUntilBuy)}d ago)`;
    buyCountdownTone = 'today';
  }

  // Sell Countdown Label & Exit Alert flag
  let sellCountdownLabel: string;
  let sellCountdownTone: EvaluatedRadarItem['sellCountdownTone'];
  if (item.lifecycle === 'EXITED') {
    const closeDateIso = item.actualExitDate || item.record.recordOrExDate || item.createdAt;
    const daysClosed = Math.max(0, signedCalendarDays(closeDateIso, todayIso));
    const daysLeft = Math.max(0, EVENT_CLOSED_RETENTION_DAYS - daysClosed);
    sellCountdownLabel = item.autoClosedPastEvent
      ? `Closed · ${daysLeft}d left in 90d list`
      : `Closed @ ${formatPrice(item.actualExitPrice ?? evaluated.effectiveExitPrice)} · ${daysLeft}d left`;
    sellCountdownTone = 'normal';
  } else if (isEntryWindowClosed) {
    sellCountdownLabel = 'T-1 Reached (Only Existing Holders Exit @ 3:15 PM)';
    sellCountdownTone = 'normal';
  } else if (daysUntilSell < 0) {
    sellCountdownLabel = `EXIT OVERDUE (${Math.abs(daysUntilSell)}d past T-1)`;
    sellCountdownTone = 'overdue';
  } else if (daysUntilSell === 0) {
    sellCountdownLabel = 'EXIT TODAY @ 3:15 PM IST';
    sellCountdownTone = 'alert';
  } else if (tradingDaysUntilSell <= 1 || daysUntilSell === 1) {
    sellCountdownLabel = 'EXIT TOMORROW (T-1 @ 3:15 PM)';
    sellCountdownTone = 'alert';
  } else if (daysUntilSell <= 4) {
    sellCountdownLabel = `T-1 Exit in ${daysUntilSell} Days (${tradingDaysUntilSell}T)`;
    sellCountdownTone = 'soon';
  } else {
    sellCountdownLabel = `Exit in ${daysUntilSell} Days (${tradingDaysUntilSell} Trading Days)`;
    sellCountdownTone = 'normal';
  }

  // Exit Alert strictly applies ONLY to trades you actually BOUGHT (Active Holdings), never unbought watchlist events
  const isExitAlert =
    item.lifecycle === 'BOUGHT' && (daysUntilSell <= 1 || tradingDaysUntilSell <= 1);

  // Expected Net Profit (Target-based forward projection for valid PASS Watchlist / Active Holdings, or actual realized for Exited)
  let expectedNetPnl = evaluated.netPnl;
  let expectedNetRoiPct = evaluated.netRoiPct;
  let expectedCostInr = evaluated.brokerageAndSlippage;
  let expectedStcgTaxInr = evaluated.stcgTax;

  if (item.lifecycle === 'EXITED' && typeof item.realizedNetPnl === 'number') {
    expectedNetPnl = item.realizedNetPnl;
    expectedNetRoiPct = item.realizedNetRoiPct ?? 0;
    expectedCostInr = item.realizedCost ?? 0;
    expectedStcgTaxInr = item.realizedStcgTax ?? 0;
  } else if (
    effectiveQuantity > 0 &&
    evaluated.targetPrice > 0 &&
    (item.lifecycle === 'BOUGHT' || evaluated.status === 'PASS')
  ) {
    // Forward target projection at primary target price (95% Buyback / +12% Split / +14% Bonus)
    const proj = computeRealizedExitOutcome({
      buyPrice: effectiveEntryPrice,
      sellPrice: evaluated.targetPrice,
      quantity: effectiveQuantity,
    });
    expectedNetPnl = proj.netPnl;
    expectedNetRoiPct = proj.netRoiPct;
    expectedCostInr = proj.cost;
    expectedStcgTaxInr = proj.stcgTax;
  } else {
    expectedNetPnl = 0;
    expectedNetRoiPct = 0;
    expectedCostInr = 0;
    expectedStcgTaxInr = 0;
  }

  // Trailing SL note (V2 upgraded rules)
  const trailingSlNote =
    item.record.eventType === 'BUYBACK'
      ? `Hold till Record Date (${item.record.recordOrExDate}) or exit early at 95% Target (${formatPrice(evaluated.targetPrice)}).`
      : item.record.eventType === 'SPLIT'
        ? `Book 50% at +10%–12% (${formatPrice(evaluated.targetPrice)}), trail 50% via 10-EMA / Prev Day Low (Cost floor ${formatPrice(effectiveEntryPrice)}) until T-1 3:15 PM.`
        : `Book +14% (${formatPrice(evaluated.targetPrice)}) or compulsory T-1 Golden Exit @ 3:15 PM IST.`;

  // Primary bucket classification (V2 includes PRE_WATCHLIST & PENDING_VERIFICATION)
  let primaryBucket: RadarBucket;
  if (item.lifecycle === 'EXITED') {
    primaryBucket = 'EXITED';
  } else if (item.lifecycle === 'BOUGHT') {
    primaryBucket = isExitAlert ? 'EXIT_ALERT' : 'ACTIVE_HOLDING';
  } else if (evaluated.status === 'SKIP') {
    primaryBucket = 'SKIPPED_TRAP';
  } else if (evaluated.status === 'PRE_WATCHLIST') {
    primaryBucket = 'PRE_WATCHLIST';
  } else if (evaluated.status === 'PENDING_VERIFICATION') {
    primaryBucket = 'PENDING_VERIFICATION';
  } else {
    primaryBucket = isExitAlert ? 'EXIT_ALERT' : 'UPCOMING_BUY';
  }

  const v2DecisionJson =
    item.aiAuditResult ??
    buildEventV2DecisionJson(evaluated, {
      recordDateConfirmed: item.recordDateConfirmed,
      timingPass: !isEntryWindowClosed,
      projectedTargetNetPnl: expectedNetPnl,
    });

  return {
    item,
    evaluated,
    effectiveBuyDate,
    effectiveSellDate,
    effectiveEntryPrice,
    effectiveQuantity,
    effectiveInvestedAmount,
    idealBuyMinPrice,
    idealBuyMaxPrice,
    gapUpWarning,
    totalHoldingCalendarDays,
    totalHoldingTradingDays,
    daysUntilBuy,
    daysUntilSell,
    tradingDaysUntilSell,
    holdingProgressPct,
    buyCountdownLabel,
    buyCountdownTone,
    sellCountdownLabel,
    sellCountdownTone,
    isExitAlert,
    trailingSlNote,
    primaryBucket,
    expectedNetPnl,
    expectedNetRoiPct,
    expectedCostInr,
    expectedStcgTaxInr,
    v2DecisionJson,
  };
}

/**
 * 6 Pre-loaded Realistic Editable Upcoming Watchlist Templates
 * Dynamically anchored to the user's current date so countdowns (Buy Today, Buy in 2 Days,
 * Active Holding T-1 Tomorrow, Waiting for Record Date, Trap Blocked) are always live.
 */
export function createSampleUpcomingRadarItems(todayIso: string = getTodayIso()): FutureRadarItem[] {
  const todayBiz = snapToBusinessDayIso(todayIso, 'next');

  // 1. BUYBACK — PASS — BUY TODAY (TCS Tender Offer with SEBI ₹2L auto-trim demo)
  const tcsAnnounce = addBusinessDaysIso(todayBiz, -1);
  const tcsBuy = todayBiz;
  const tcsRecord = addBusinessDaysIso(todayBiz, 20);
  const tcsTMinus1 = addBusinessDaysIso(tcsRecord, -1);

  // 2. SPLIT — ACTIVE HOLDING — EXIT ALERT TOMORROW (Polycab 1:5 Split)
  const polyAnnounce = addBusinessDaysIso(todayBiz, -14);
  const polyBuy = addBusinessDaysIso(todayBiz, -13);
  const polyEx = addBusinessDaysIso(todayBiz, 2); // T-1 is tomorrow (+1 business day)!
  const polyTMinus1 = addBusinessDaysIso(polyEx, -1);

  // 3. BONUS — PASS — BUY IN 2 DAYS (CDSL 1:1 Bonus)
  const cdslAnnounce = addBusinessDaysIso(todayBiz, 1);
  const cdslBuy = addBusinessDaysIso(todayBiz, 2);
  const cdslEx = addBusinessDaysIso(todayBiz, 18);
  const cdslTMinus1 = addBusinessDaysIso(cdslEx, -1);

  // 4. SPLIT — PASS — WAIT FOR RECORD DATE CONFIRMATION (Trent 1:5 Split)
  const trentAnnounce = todayBiz;
  const trentDerived = deriveFutureEventDates({ announceDate: trentAnnounce });

  // 5. BUYBACK — SKIP — TRAP BLOCKED (Infosys Open Market Buyback)
  const infyAnnounce = addBusinessDaysIso(todayBiz, -1);
  const infyBuy = todayBiz;
  const infyRecord = addBusinessDaysIso(todayBiz, 18);
  const infyTMinus1 = addBusinessDaysIso(infyRecord, -1);

  // 6. BONUS — SKIP — TRAP BLOCKED (Operator Upper Circuit + Low ROE + High Pledge)
  const trapAnnounce = todayBiz;
  const trapBuy = addBusinessDaysIso(todayBiz, 1);
  const trapEx = addBusinessDaysIso(todayBiz, 16);
  const trapTMinus1 = addBusinessDaysIso(trapEx, -1);

  return [
    {
      id: 'radar_sample_tcs_bb',
      lifecycle: 'WATCHLIST',
      recordDateConfirmed: true,
      isSample: true,
      createdAt: todayIso,
      record: {
        id: 'radar_sample_tcs_bb',
        stockName: 'Tata Consultancy Services',
        symbol: 'TCS',
        exchange: 'NSE',
        eventType: 'BUYBACK',
        announceDate: tcsAnnounce,
        buyDate: tcsBuy,
        recordOrExDate: tcsRecord,
        tMinus1ExitDate: tcsTMinus1,
        entryPrice: 2667.1,
        upperCircuitLocked: false,
        entryDayGapUpPct: 1.6,
        avgDailyValueCr: 940,
        aboveEma50: true,
        aboveEma200: true,
        rsi14: 64.2,
        promoterPledgePct: 0.4,
        netProfitPositive: true,
        offerType: 'TENDER',
        buybackPrice: 3320,
        promoterParticipating: false,
        sebiRetailQuotaApplicable: true,
        acceptanceRatioPct: 55,
        preRecordPeakPrice: 3160,
        lowestPreRecordPrice: 2610,
        postRecordExitPrice: 2740,
        notes: 'Sample Upcoming Buyback (Live NSE CMP synced): 24.5% Tender Spread, Promoters Opted Out, SEBI ₹2L cap auto-trimmed.',
      },
    },
    {
      id: 'radar_sample_polycab_sp',
      lifecycle: 'BOUGHT',
      recordDateConfirmed: true,
      actualBuyPrice: 7120,
      actualBuyDate: polyBuy,
      liveCmp: 7648,
      isSample: true,
      createdAt: polyBuy,
      record: {
        id: 'radar_sample_polycab_sp',
        stockName: 'Polycab India Ltd',
        symbol: 'POLYCAB',
        exchange: 'NSE',
        eventType: 'SPLIT',
        announceDate: polyAnnounce,
        buyDate: polyBuy,
        recordOrExDate: polyEx,
        tMinus1ExitDate: polyTMinus1,
        entryPrice: 7120,
        upperCircuitLocked: false,
        entryDayGapUpPct: 2.3,
        avgDailyValueCr: 430,
        aboveEma50: true,
        aboveEma200: true,
        rsi14: 67.5,
        promoterPledgePct: 0,
        netProfitPositive: true,
        splitRatioLabel: '1:5',
        splitFactor: 5,
        announcementVolumeMultiple: 2.6,
        closeInTop30PctRange: true,
        yoyGrowthPositive: true,
        peakPriceBeforeExit: 7980,
        lowestPriceBeforeExit: 6990,
        tMinus1ExitPrice: 7648,
        notes: 'Sample Active Holding (Live NSE CMP synced): T-1 Compulsory Golden Exit is TOMORROW @ 3:15 PM IST.',
      },
    },
    {
      id: 'radar_sample_cdsl_bn',
      lifecycle: 'WATCHLIST',
      recordDateConfirmed: true,
      isSample: true,
      createdAt: todayIso,
      record: {
        id: 'radar_sample_cdsl_bn',
        stockName: 'CDSL India',
        symbol: 'CDSL',
        exchange: 'NSE',
        eventType: 'BONUS',
        announceDate: cdslAnnounce,
        buyDate: cdslBuy,
        recordOrExDate: cdslEx,
        tMinus1ExitDate: cdslTMinus1,
        entryPrice: 1406.2,
        upperCircuitLocked: false,
        entryDayGapUpPct: 2.5,
        avgDailyValueCr: 415,
        aboveEma50: true,
        aboveEma200: true,
        rsi14: 68.8,
        promoterPledgePct: 0,
        netProfitPositive: true,
        bonusRatioLabel: '1:1',
        bonusRatioValue: 1,
        roePct: 29.5,
        healthyFreeReserves: true,
        high52W: 1465,
        distanceFrom52WHighPct: 4.0,
        aboveEma20: true,
        peakPriceBeforeExit: 1610,
        lowestPriceBeforeExit: 1375,
        tMinus1ExitPrice: 1585,
        notes: 'Sample Upcoming Bonus (Live NSE CMP synced): ROE 29.5%, trading 4% below 52W High — Buy window opens in 2 trading days.',
      },
    },
    {
      id: 'radar_sample_trent_sp',
      lifecycle: 'WATCHLIST',
      recordDateConfirmed: false,
      isSample: true,
      createdAt: todayIso,
      record: {
        id: 'radar_sample_trent_sp',
        stockName: 'Trent Ltd',
        symbol: 'TRENT',
        exchange: 'NSE',
        eventType: 'SPLIT',
        announceDate: trentAnnounce,
        buyDate: trentDerived.buyDate,
        recordOrExDate: trentDerived.recordOrExDate,
        tMinus1ExitDate: trentDerived.tMinus1ExitDate,
        entryPrice: 3302,
        upperCircuitLocked: false,
        entryDayGapUpPct: 2.7,
        avgDailyValueCr: 510,
        aboveEma50: true,
        aboveEma200: true,
        rsi14: 69.2,
        promoterPledgePct: 0,
        netProfitPositive: true,
        splitRatioLabel: '1:5',
        splitFactor: 5,
        announcementVolumeMultiple: 2.4,
        closeInTop30PctRange: true,
        yoyGrowthPositive: true,
        peakPriceBeforeExit: 3720,
        lowestPriceBeforeExit: 3220,
        tMinus1ExitPrice: 3680,
        notes: 'Board Approved 1:5 Split (Live NSE CMP synced) — Ex-Date not yet declared; +25 days estimate shown until confirmed.',
      },
    },
    {
      id: 'radar_sample_infy_skip',
      lifecycle: 'WATCHLIST',
      recordDateConfirmed: true,
      isSample: true,
      createdAt: todayIso,
      record: {
        id: 'radar_sample_infy_skip',
        stockName: 'Infosys Ltd (Open Market)',
        symbol: 'INFY',
        exchange: 'NSE',
        eventType: 'BUYBACK',
        announceDate: infyAnnounce,
        buyDate: infyBuy,
        recordOrExDate: infyRecord,
        tMinus1ExitDate: infyTMinus1,
        entryPrice: 1228.9,
        upperCircuitLocked: false,
        entryDayGapUpPct: 1.2,
        avgDailyValueCr: 1180,
        aboveEma50: true,
        aboveEma200: true,
        rsi14: 61.5,
        promoterPledgePct: 0,
        netProfitPositive: true,
        offerType: 'OPEN_MARKET',
        buybackPrice: 1410,
        promoterParticipating: false,
        sebiRetailQuotaApplicable: false,
        acceptanceRatioPct: 0,
        preRecordPeakPrice: 1295,
        lowestPreRecordPrice: 1190,
        postRecordExitPrice: 1245,
        notes: 'Sample Blocked Trap (Live NSE CMP synced): Open Market route & spread < 20% — strictly SKIPPED.',
      },
    },
    {
      id: 'radar_sample_optrap_skip',
      lifecycle: 'WATCHLIST',
      recordDateConfirmed: true,
      isSample: true,
      createdAt: todayIso,
      record: {
        id: 'radar_sample_optrap_skip',
        stockName: 'Micro-Cap Operator Bonus (Trap)',
        symbol: 'OPTRAP',
        exchange: 'BSE',
        eventType: 'BONUS',
        announceDate: trapAnnounce,
        buyDate: trapBuy,
        recordOrExDate: trapEx,
        tMinus1ExitDate: trapTMinus1,
        entryPrice: 315,
        upperCircuitLocked: true,
        entryDayGapUpPct: 10.0,
        avgDailyValueCr: 2.2,
        aboveEma50: true,
        aboveEma200: false,
        rsi14: 83.5,
        promoterPledgePct: 19.5,
        netProfitPositive: false,
        bonusRatioLabel: '1:1',
        bonusRatioValue: 1,
        roePct: 8.4,
        healthyFreeReserves: false,
        high52W: 410,
        distanceFrom52WHighPct: 23.2,
        aboveEma20: false,
        peakPriceBeforeExit: 330,
        lowestPriceBeforeExit: 265,
        tMinus1ExitPrice: 270,
        notes: 'Sample Operator Trap: Upper Circuit Lock, >8% Gap, Illiquid (<₹5 Cr), High Pledge & Low ROE.',
      },
    },
  ];
}

/** Parse date strings from NSE/BSE formats like 28-Dec-2026, 28/12/2026, 2026-12-28 */
function parseFlexibleDateIso(raw: string): string | null {
  const s = String(raw || '').trim().replace(/^["']|["']$/g, '');
  if (!s || s === '-' || /^n\/a$/i.test(s) || /^tbd$/i.test(s)) return null;

  // YYYY-MM-DD
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }

  // DD-MMM-YYYY (NSE standard e.g. 24-Dec-2026)
  const months: Record<string, string> = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
  };
  const dmyText = s.match(/^(\d{1,2})[-\s/]([a-zA-Z]{3,9})[-\s/](\d{2,4})$/);
  if (dmyText) {
    const mon = months[dmyText[2].slice(0, 3).toLowerCase()];
    if (mon) {
      const yr = dmyText[3].length === 2 ? `20${dmyText[3]}` : dmyText[3];
      return `${yr}-${mon}-${dmyText[1].padStart(2, '0')}`;
    }
  }

  // DD-MM-YYYY or DD/MM/YYYY
  const dmyNum = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyNum) {
    return `${dmyNum[3]}-${dmyNum[2].padStart(2, '0')}-${dmyNum[1].padStart(2, '0')}`;
  }

  return null;
}

/** Split a CSV or TSV line respecting quoted commas */
function splitDelimitedLine(line: string): string[] {
  if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
  if (line.includes('|')) return line.split('|').map((c) => c.trim());
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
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

/** Extract split ratio like "1:5" or "Rs 10 to Rs 2" */
function extractSplitRatio(text: string): string {
  const colon = text.match(/(\d+)\s*:\s*(\d+)/);
  if (colon) {
    const a = Number(colon[1]);
    const b = Number(colon[2]);
    if (a > 0 && b > 0) return a < b ? `${a}:${b}` : `${b}:${a}`;
  }
  const fv = text.match(/(?:rs\.?|₹)?\s*(\d+)\s*(?:\/-)?\s*(?:to|into)\s*(?:rs\.?|₹)?\s*(\d+)/i);
  if (fv) {
    const oldFv = Number(fv[1]);
    const newFv = Number(fv[2]);
    if (oldFv > 0 && newFv > 0 && oldFv > newFv) {
      const factor = Math.round((oldFv / newFv) * 10) / 10;
      return Number.isInteger(factor) ? `1:${factor}` : `${newFv}:${oldFv}`;
    }
  }
  return '1:2';
}

/** Extract bonus ratio like "1:1", "2:1" */
function extractBonusRatio(text: string): string {
  const match = text.match(/(\d+)\s*:\s*(\d+)/);
  if (match) return `${match[1]}:${match[2]}`;
  return '1:1';
}

/** Extract buyback offer price like "@ 4500" or "Rs 2400" */
function extractOfferPrice(text: string, fallbackCmp: number): number {
  const m = text.match(/(?:@|rs\.?|₹|price|offer)\s*[:=]?\s*₹?\s*([0-9][0-9,]*(?:\.\d+)?)/i);
  if (m) {
    const v = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(v) && v > 0) return v;
  }
  return round2(fallbackCmp * 1.24);
}

export const SAMPLE_NSE_BSE_CSV = `SYMBOL,COMPANY NAME,PURPOSE,EX-DATE,CMP
BAJAJ-AUTO,Bajaj Auto Ltd,Buyback Tender @ 10200,28-Dec-2026,8150
HAL,Hindustan Aeronautics Ltd,Face Value Split Rs 10 to Rs 2 (1:5),30-Dec-2026,4420
MCX,Multi Commodity Exchange,Bonus 1:1,29-Dec-2026,6250
ITC,ITC Ltd,Interim Dividend Rs 6.50,26-Dec-2026,480
WIPRO,Wipro Ltd,Buyback Open Market @ 560,24-Dec-2026,515`;

/**
 * Free Client-Side NSE / BSE Corporate Actions CSV/Text Bulk Parser
 * Automatically extracts Buyback, Stock Split, and Bonus Issue rows and ignores Dividends/AGMs.
 */
export function parseNseBseCorporateActionsText(
  rawText: string,
  todayIso: string = getTodayIso()
): ParsedBulkImportResult {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { items: [], skippedLines: 0, totalLines: 0 };
  }

  // Detect optional header row
  const firstCols = splitDelimitedLine(lines[0]).map((c) => c.toLowerCase());
  const hasHeader = firstCols.some((c) =>
    ['symbol', 'company', 'purpose', 'subject', 'ex-date', 'ex date', 'record date'].some((k) =>
      c.includes(k)
    )
  );

  const colIdx = {
    symbol: hasHeader ? firstCols.findIndex((c) => c.includes('symbol') || c.includes('scrip')) : 0,
    company: hasHeader ? firstCols.findIndex((c) => c.includes('company') || c.includes('name')) : 1,
    purpose: hasHeader
      ? firstCols.findIndex((c) => c.includes('purpose') || c.includes('subject') || c.includes('event'))
      : 2,
    exDate: hasHeader
      ? firstCols.findIndex((c) => c.includes('ex-date') || c.includes('ex date') || c.includes('record'))
      : 3,
    cmp: hasHeader ? firstCols.findIndex((c) => c.includes('cmp') || c.includes('price') || c.includes('ltp')) : 4,
  };

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const items: FutureRadarItem[] = [];
  let skippedLines = 0;

  dataLines.forEach((line, idx) => {
    const cols = splitDelimitedLine(line);
    if (cols.length < 2) {
      skippedLines += 1;
      return;
    }

    const joined = cols.join(' ');
    const lower = joined.toLowerCase();

    let eventType: CorporateEventType | null = null;
    if (lower.includes('buyback') || lower.includes('buy back')) {
      eventType = 'BUYBACK';
    } else if (lower.includes('split') || lower.includes('sub-division') || lower.includes('sub division')) {
      eventType = 'SPLIT';
    } else if (lower.includes('bonus')) {
      eventType = 'BONUS';
    }

    if (!eventType) {
      skippedLines += 1;
      return;
    }

    const combinedDilutionRedFlag =
      (eventType === 'SPLIT' || eventType === 'BONUS') &&
      /\b(qip|qualified institutional|rights\s+issue|preferential|warrants?)\b/i.test(lower);
    const isIntimationOnly =
      /\b(board\s+meeting|intimation|prior\s+intimation|consider\s+and\s+approve)\b/i.test(lower) &&
      !/\b(approved|outcome|record\s+date|ex[-\s]?date)\b/i.test(lower);

    const rawSym = (cols[colIdx.symbol >= 0 ? colIdx.symbol : 0] || '')
      .replace(/[^A-Za-z0-9&-]/g, '')
      .toUpperCase();
    const symbol = rawSym || `STK${idx + 1}`;
    const stockName =
      (colIdx.company >= 0 && cols[colIdx.company]) ||
      (cols.length >= 2 && cols[1]) ||
      symbol;
    const purposeText =
      (colIdx.purpose >= 0 && cols[colIdx.purpose]) || joined;

    // Find date column or scan all columns for a valid date
    let parsedExDate: string | null =
      colIdx.exDate >= 0 && cols[colIdx.exDate]
        ? parseFlexibleDateIso(cols[colIdx.exDate])
        : null;
    if (!parsedExDate) {
      for (const c of cols) {
        const d = parseFlexibleDateIso(c);
        if (d) {
          parsedExDate = d;
          break;
        }
      }
    }

    // Find CMP column or trailing numeric token
    let cmp = 0;
    if (colIdx.cmp >= 0 && cols[colIdx.cmp]) {
      const cleaned = Number(cols[colIdx.cmp].replace(/[₹,\s]/g, ''));
      if (Number.isFinite(cleaned) && cleaned > 0) cmp = cleaned;
    }
    if (cmp <= 0) {
      for (let i = cols.length - 1; i >= 0; i -= 1) {
        const cleaned = Number(cols[i].replace(/[₹,\s]/g, ''));
        if (Number.isFinite(cleaned) && cleaned > 10 && cleaned < 500_000) {
          cmp = cleaned;
          break;
        }
      }
    }
    if (cmp <= 0) cmp = 1200;

    const dates = deriveFutureEventDates({
      announceDate: todayIso,
      declaredRecordOrExDate: parsedExDate || undefined,
    });

    const isOpenMarket = /\b(open\s*market|stock\s+exchange\s+mechanism)\b/i.test(purposeText);
    const isExplicitTender = /\b(tender|letter\s+of\s+offer)\b/i.test(purposeText);
    const parsedOfferType: 'TENDER' | 'OPEN_MARKET' | 'UNKNOWN' = isOpenMarket
      ? 'OPEN_MARKET'
      : isExplicitTender
        ? 'TENDER'
        : 'UNKNOWN';
    const buybackPrice = eventType === 'BUYBACK' ? extractOfferPrice(purposeText, cmp) : undefined;
    const splitRatioLabel = eventType === 'SPLIT' ? extractSplitRatio(purposeText) : undefined;
    const bonusRatioLabel = eventType === 'BONUS' ? extractBonusRatio(purposeText) : undefined;

    const id = `radar_csv_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;

    const record: CorporateEventRecord = {
      id,
      stockName,
      symbol,
      exchange: 'NSE',
      eventType,
      eventStage: isIntimationOnly
        ? 'INTIMATION_ONLY'
        : dates.recordDateConfirmed
          ? 'RECORD_DATE_DECLARED'
          : 'BOARD_APPROVED',
      combinedDilutionRedFlag,
      strictAllIndiaV2: true,
      announceDate: todayIso,
      buyDate: dates.buyDate,
      recordOrExDate: dates.recordOrExDate,
      tMinus1ExitDate: dates.tMinus1ExitDate,
      entryPrice: cmp,
      isCustom: true,
      notes: `Imported via NSE/BSE Bulk Parser: ${purposeText}`,

      upperCircuitLocked: false,
      entryDayGapUpPct: 1.8,
      avgDailyValueCr: 120,
      aboveEma50: true,
      aboveEma200: true,
      rsi14: 64,
      promoterPledgePct: 0,
      netProfitPositive: true,

      offerType: parsedOfferType,
      buybackPrice,
      promoterParticipating: false,
      sebiRetailQuotaApplicable: parsedOfferType === 'TENDER',
      acceptanceRatioPct: 30,
      estAcceptanceRatio: 30,
      preRecordPeakPrice: buybackPrice ? round2(buybackPrice * 0.95) : round2(cmp * 1.12),
      lowestPreRecordPrice: round2(cmp * 0.97),
      postRecordExitPrice: round2(cmp * 1.03),

      splitRatioLabel,
      splitFactor: splitRatioLabel ? parseSplitRatioFactor(splitRatioLabel) : undefined,
      announcementVolumeMultiple: 2.1,
      closeInTop30PctRange: true,
      yoyGrowthPositive: true,

      bonusRatioLabel,
      bonusRatioValue: bonusRatioLabel ? parseBonusRatioValue(bonusRatioLabel) : undefined,
      roePct: 22,
      healthyFreeReserves: true,
      high52W: round2(cmp * 1.05),
      distanceFrom52WHighPct: 4.8,
      aboveEma20: true,

      peakPriceBeforeExit: round2(cmp * (eventType === 'BONUS' ? 1.14 : 1.12)),
      lowestPriceBeforeExit: round2(cmp * 0.97),
      tMinus1ExitPrice: round2(cmp * 1.1),
    };

    items.push({
      id,
      record,
      lifecycle: 'WATCHLIST',
      recordDateConfirmed: dates.recordDateConfirmed,
      createdAt: todayIso,
    });
  });

  return {
    items,
    skippedLines,
    totalLines: dataLines.length,
  };
}

export interface LiveTechnicalPatch {
  exchange?: 'NSE' | 'BSE';
  scripCode?: string | null;
  isin?: string | null;
  gapPct?: number;
  aboveEma20?: boolean;
  aboveEma50?: boolean;
  aboveEma200?: boolean;
  rsi14?: number;
  avgDailyValueCr?: number;
  high52W?: number;
  distanceFrom52WHighPct?: number;
  volumeMultiple?: number;
  closeInTop30PctRange?: boolean;
  upperCircuitLocked?: boolean;
  prevClose?: number;
  dayChangePct?: number;
  priceBandPct?: number | null;
  marketCapCr?: number | null;
  avgDelivery5dPct?: number | null;
  preAnnounce15dReturnPct?: number | null;
  asmGsmFlag?: boolean | null;
  asmGsmDetail?: string | null;
  asmStageLabel?: string | null;
  gsmStageLabel?: string | null;
  irpFlag?: boolean | null;
  bseGroup?: string | null;
  tradingSeries?: string | null;
  isTradeToTrade?: boolean | null;
  roePct?: number | null;
  netProfitPositive?: boolean | null;
  operatingCashflowCr?: number | null;
  operatingCashflowPositive?: boolean | null;
  yoyGrowthPositive?: boolean | null;
  healthyFreeReserves?: boolean | null;
  combinedDilutionRedFlag?: boolean | null;
  combinedDilutionDetail?: string | null;
  boardMeetingDate?: string | null;
  finalApprovalDate?: string | null;
  boardMeetingPrice?: number | null;
  finalApprovalPrice?: number | null;
  announceToFinalPct?: number | null;
  finalToTodayPct?: number | null;
  announceToTodayPct?: number | null;
  buybackOfferPrice?: number | null;
  buybackOfferType?: 'TENDER' | 'OPEN_MARKET' | 'UNKNOWN' | null;
}

/** Apply a freshly fetched live NSE/BSE exchange price & optional real technicals to a radar item */
export function applyLiveQuoteToRadarItem(
  item: FutureRadarItem,
  livePrice: number,
  checkedAt?: string,
  technicals?: LiveTechnicalPatch
): FutureRadarItem {
  if (!Number.isFinite(livePrice) || livePrice <= 0) return item;
  const price = round2(livePrice);
  const ts = checkedAt || new Date().toISOString();
  const nextPrevClose =
    technicals && typeof technicals.prevClose === 'number' && Number.isFinite(technicals.prevClose) && technicals.prevClose > 0
      ? round2(technicals.prevClose)
      : item.livePrevClose;
  const nextDayChangePct =
    technicals && typeof technicals.dayChangePct === 'number' && Number.isFinite(technicals.dayChangePct)
      ? round2(technicals.dayChangePct)
      : nextPrevClose && nextPrevClose > 0
        ? round2(((price - nextPrevClose) / nextPrevClose) * 100)
        : technicals && typeof technicals.gapPct === 'number' && Number.isFinite(technicals.gapPct)
          ? round2(technicals.gapPct)
          : item.liveDayChangePct;

  // Helper to apply fresh milestone timeline fields (including explicit null resets to clear stale corrupted cache)
  const applyMilestoneFields = (
    targetRec: CorporateEventRecord,
    tech: LiveTechnicalPatch,
    cmpForPct: number
  ) => {
    if (typeof tech.boardMeetingDate === 'string' && tech.boardMeetingDate.trim()) {
      targetRec.boardMeetingDate = tech.boardMeetingDate.trim();
    }
    if (typeof tech.finalApprovalDate === 'string' && tech.finalApprovalDate.trim()) {
      targetRec.finalApprovalDate = tech.finalApprovalDate.trim();
    }
    // Resolve missing announceDate strictly from real BSE Board Meeting / Final Approval date (never fake todayIso)
    if (!targetRec.announceDate) {
      const resolvedMilestone = targetRec.boardMeetingDate || targetRec.finalApprovalDate || null;
      if (resolvedMilestone && /^\d{4}-\d{2}-\d{2}$/.test(resolvedMilestone)) {
        targetRec.announceDate = resolvedMilestone;
      }
    }
    if ('boardMeetingPrice' in tech) {
      if (typeof tech.boardMeetingPrice === 'number' && tech.boardMeetingPrice > 0) {
        targetRec.boardMeetingPrice = round2(tech.boardMeetingPrice);
      } else if (tech.boardMeetingPrice === null) {
        targetRec.boardMeetingPrice = null;
      }
    }
    if ('finalApprovalPrice' in tech) {
      if (typeof tech.finalApprovalPrice === 'number' && tech.finalApprovalPrice > 0) {
        targetRec.finalApprovalPrice = round2(tech.finalApprovalPrice);
      } else if (tech.finalApprovalPrice === null) {
        targetRec.finalApprovalPrice = null;
      }
    }
    if ('preAnnounce15dReturnPct' in tech) {
      if (
        typeof tech.preAnnounce15dReturnPct === 'number' &&
        Number.isFinite(tech.preAnnounce15dReturnPct)
      ) {
        targetRec.preAnnounce15dReturnPct = round2(tech.preAnnounce15dReturnPct);
      } else if (tech.preAnnounce15dReturnPct === null) {
        targetRec.preAnnounce15dReturnPct = null;
      }
    }
    if ('announceToFinalPct' in tech) {
      if (typeof tech.announceToFinalPct === 'number' && Number.isFinite(tech.announceToFinalPct)) {
        targetRec.announceToFinalPct = Math.round(tech.announceToFinalPct * 10) / 10;
      } else if (tech.announceToFinalPct === null) {
        targetRec.announceToFinalPct = null;
      }
    }
    if ('finalToTodayPct' in tech) {
      if (typeof tech.finalToTodayPct === 'number' && Number.isFinite(tech.finalToTodayPct)) {
        targetRec.finalToTodayPct = Math.round(tech.finalToTodayPct * 10) / 10;
      } else if (tech.finalToTodayPct === null) {
        targetRec.finalToTodayPct = null;
      }
    }
    if ('announceToTodayPct' in tech) {
      if (typeof tech.announceToTodayPct === 'number' && Number.isFinite(tech.announceToTodayPct)) {
        targetRec.announceToTodayPct = Math.round(tech.announceToTodayPct * 10) / 10;
      } else if (tech.announceToTodayPct === null) {
        targetRec.announceToTodayPct = null;
      }
    }

    // Recompute milestone percentages consistently with cmpForPct and clear percentages when anchor price is null
    if (typeof targetRec.finalApprovalPrice === 'number' && targetRec.finalApprovalPrice > 0) {
      targetRec.finalToTodayPct =
        Math.round(((cmpForPct - targetRec.finalApprovalPrice) / targetRec.finalApprovalPrice) * 1000) /
        10;
    } else {
      targetRec.finalToTodayPct = null;
    }
    if (typeof targetRec.boardMeetingPrice === 'number' && targetRec.boardMeetingPrice > 0) {
      targetRec.announceToTodayPct =
        Math.round(((cmpForPct - targetRec.boardMeetingPrice) / targetRec.boardMeetingPrice) * 1000) /
        10;
    } else {
      targetRec.announceToTodayPct = null;
    }
    if (
      typeof targetRec.boardMeetingPrice === 'number' &&
      targetRec.boardMeetingPrice > 0 &&
      typeof targetRec.finalApprovalPrice === 'number' &&
      targetRec.finalApprovalPrice > 0
    ) {
      targetRec.announceToFinalPct =
        Math.round(
          ((targetRec.finalApprovalPrice - targetRec.boardMeetingPrice) /
            targetRec.boardMeetingPrice) *
            1000
        ) / 10;
    } else {
      targetRec.announceToFinalPct = null;
    }
  };

  // For BOUGHT or EXITED trades, preserve user's actual entry/exit prices and store liveCmp for MTM tracking,
  // while still refreshing historical milestone prices/percentages so corporate-action scale adjustments stay accurate
  if (item.lifecycle === 'BOUGHT' || item.lifecycle === 'EXITED') {
    let targetHitAt = item.targetHitAt;
    let slHitAt = item.slHitAt;
    if (item.lifecycle === 'BOUGHT') {
      const entryBase = Math.max(0.05, Number(item.actualBuyPrice ?? item.record.entryPrice));
      const slPct =
        item.record.eventType === 'BUYBACK' ? 7 : item.record.eventType === 'SPLIT' ? 5 : 6;
      const slPrice = round2(entryBase * (1 - slPct / 100));
      const tgtPrice =
        item.record.eventType === 'BUYBACK'
          ? round2(Math.max(0, Number(item.record.buybackPrice) || 0) * 0.95)
          : item.record.eventType === 'SPLIT'
            ? round2(entryBase * 1.12)
            : round2(entryBase * 1.14);

      if (!slHitAt && price <= slPrice) {
        slHitAt = ts;
      } else if (!slHitAt && !targetHitAt && tgtPrice > 0 && price >= tgtPrice) {
        targetHitAt = ts;
      }
    }

    let nextRecord = item.record;
    if (technicals && !item.isSample) {
      nextRecord = { ...item.record };
      if (typeof technicals.high52W === 'number' && technicals.high52W > 0) {
        nextRecord.high52W = round2(technicals.high52W);
      }
      if (
        typeof technicals.distanceFrom52WHighPct === 'number' &&
        Number.isFinite(technicals.distanceFrom52WHighPct)
      ) {
        nextRecord.distanceFrom52WHighPct = technicals.distanceFrom52WHighPct;
      }
      if (typeof technicals.rsi14 === 'number' && Number.isFinite(technicals.rsi14)) {
        nextRecord.rsi14 = technicals.rsi14;
      }
      applyMilestoneFields(nextRecord, technicals, price);
    }

    return {
      ...item,
      liveCmp: price,
      livePrevClose: nextPrevClose,
      liveDayChangePct: nextDayChangePct,
      liveCmpUpdatedAt: ts,
      targetHitAt,
      slHitAt,
      record: nextRecord,
    };
  }

  // For WATCHLIST items, update CMP (entryPrice) directly to real live market price
  const nextRecord: CorporateEventRecord = {
    ...item.record,
    entryPrice: price,
  };

  // For editable sample demos ONLY, rescale sample offer price / 52W high proportionally if far off
  if (item.isSample) {
    if (nextRecord.eventType === 'BUYBACK' && nextRecord.offerType === 'TENDER') {
      nextRecord.buybackPrice = Math.round(price * 1.245);
      nextRecord.preRecordPeakPrice = round2(nextRecord.buybackPrice * 0.95);
    } else if (nextRecord.eventType === 'BUYBACK' && nextRecord.offerType === 'OPEN_MARKET') {
      nextRecord.buybackPrice = Math.round(price * 1.14);
    }
    if (nextRecord.eventType === 'BONUS' && item.id === 'radar_sample_cdsl_bn') {
      nextRecord.high52W = round2(price * 1.042);
      nextRecord.distanceFrom52WHighPct = 4.0;
    }
  } else {
    // Apply REAL calculated NSE/BSE technicals onto live/custom WATCHLIST stocks (preserving user fundamental inputs)
    if (technicals) {
      if (technicals.exchange === 'NSE' || technicals.exchange === 'BSE') {
        nextRecord.exchange = technicals.exchange;
      }
      if (typeof technicals.scripCode === 'string' && technicals.scripCode.trim()) {
        nextRecord.bseScripCode = technicals.scripCode.trim();
      }
      if (typeof technicals.isin === 'string' && technicals.isin.trim()) {
        nextRecord.isin = technicals.isin.trim();
      }
      if (typeof technicals.gapPct === 'number' && Number.isFinite(technicals.gapPct)) {
        nextRecord.entryDayGapUpPct = technicals.gapPct;
      }
      if (typeof technicals.aboveEma20 === 'boolean') {
        nextRecord.aboveEma20 = technicals.aboveEma20;
      }
      if (typeof technicals.aboveEma50 === 'boolean') {
        nextRecord.aboveEma50 = technicals.aboveEma50;
      }
      if (typeof technicals.aboveEma200 === 'boolean') {
        nextRecord.aboveEma200 = technicals.aboveEma200;
      }
      if (typeof technicals.rsi14 === 'number' && Number.isFinite(technicals.rsi14)) {
        nextRecord.rsi14 = technicals.rsi14;
      }
      if (
        typeof technicals.avgDailyValueCr === 'number' &&
        Number.isFinite(technicals.avgDailyValueCr)
      ) {
        nextRecord.avgDailyValueCr = technicals.avgDailyValueCr;
      }
      if (typeof technicals.high52W === 'number' && technicals.high52W > 0) {
        nextRecord.high52W = round2(technicals.high52W);
      }
      if (
        typeof technicals.distanceFrom52WHighPct === 'number' &&
        Number.isFinite(technicals.distanceFrom52WHighPct)
      ) {
        nextRecord.distanceFrom52WHighPct = technicals.distanceFrom52WHighPct;
      }
      if (
        typeof technicals.volumeMultiple === 'number' &&
        Number.isFinite(technicals.volumeMultiple)
      ) {
        nextRecord.announcementVolumeMultiple = technicals.volumeMultiple;
      }
      if (typeof technicals.closeInTop30PctRange === 'boolean') {
        nextRecord.closeInTop30PctRange = technicals.closeInTop30PctRange;
      }
      if (typeof technicals.upperCircuitLocked === 'boolean') {
        nextRecord.upperCircuitLocked = technicals.upperCircuitLocked;
      }
      if (typeof technicals.priceBandPct === 'number' && Number.isFinite(technicals.priceBandPct)) {
        nextRecord.priceBandPct = technicals.priceBandPct;
      }
      if (typeof technicals.marketCapCr === 'number' && technicals.marketCapCr > 0) {
        nextRecord.marketCapCr = round2(technicals.marketCapCr);
      }
      if (typeof technicals.avgDelivery5dPct === 'number' && Number.isFinite(technicals.avgDelivery5dPct)) {
        nextRecord.avgDelivery5dPct = round2(technicals.avgDelivery5dPct);
      }
      if (typeof technicals.asmGsmFlag === 'boolean') {
        nextRecord.asmGsmFlag = technicals.asmGsmFlag;
      }
      if (typeof technicals.asmGsmDetail === 'string' && technicals.asmGsmDetail.trim()) {
        nextRecord.asmGsmDetail = technicals.asmGsmDetail.trim();
      } else if (technicals.asmGsmFlag === false) {
        nextRecord.asmGsmDetail = null;
      }
      if (typeof technicals.asmStageLabel === 'string' && technicals.asmStageLabel.trim()) {
        nextRecord.asmStageLabel = technicals.asmStageLabel.trim();
      } else if (technicals.asmGsmFlag === false) {
        nextRecord.asmStageLabel = null;
      }
      if (typeof technicals.gsmStageLabel === 'string' && technicals.gsmStageLabel.trim()) {
        nextRecord.gsmStageLabel = technicals.gsmStageLabel.trim();
      } else if (technicals.asmGsmFlag === false) {
        nextRecord.gsmStageLabel = null;
      }
      if (typeof technicals.irpFlag === 'boolean') {
        nextRecord.irpFlag = technicals.irpFlag;
      }
      if (typeof technicals.bseGroup === 'string' && technicals.bseGroup.trim()) {
        nextRecord.bseGroup = technicals.bseGroup.trim();
      }
      if (typeof technicals.tradingSeries === 'string' && technicals.tradingSeries.trim()) {
        nextRecord.tradingSeries = technicals.tradingSeries.trim();
      }
      if (typeof technicals.isTradeToTrade === 'boolean') {
        nextRecord.isTradeToTrade = technicals.isTradeToTrade;
      }
      if (typeof technicals.roePct === 'number' && Number.isFinite(technicals.roePct)) {
        nextRecord.roePct = round2(technicals.roePct);
      }
      if (typeof technicals.netProfitPositive === 'boolean') {
        nextRecord.netProfitPositive = technicals.netProfitPositive;
      }
      if (
        typeof technicals.operatingCashflowCr === 'number' &&
        Number.isFinite(technicals.operatingCashflowCr)
      ) {
        nextRecord.operatingCashflowCr = round2(technicals.operatingCashflowCr);
      }
      if (typeof technicals.operatingCashflowPositive === 'boolean') {
        nextRecord.operatingCashflowPositive = technicals.operatingCashflowPositive;
      }
      if (typeof technicals.yoyGrowthPositive === 'boolean') {
        nextRecord.yoyGrowthPositive = technicals.yoyGrowthPositive;
      }
      if (typeof technicals.healthyFreeReserves === 'boolean') {
        nextRecord.healthyFreeReserves = technicals.healthyFreeReserves;
      }
      if (technicals.combinedDilutionRedFlag === true) {
        nextRecord.combinedDilutionRedFlag = true;
        if (typeof technicals.combinedDilutionDetail === 'string' && technicals.combinedDilutionDetail.trim()) {
          nextRecord.combinedDilutionDetail = technicals.combinedDilutionDetail.trim();
        }
      }
      applyMilestoneFields(nextRecord, technicals, price);
      if (nextRecord.eventType === 'BUYBACK') {
        if (
          typeof technicals.buybackOfferPrice === 'number' &&
          Number.isFinite(technicals.buybackOfferPrice) &&
          technicals.buybackOfferPrice > 0 &&
          (!nextRecord.buybackPrice || nextRecord.buybackPrice <= 0)
        ) {
          nextRecord.buybackPrice = round2(technicals.buybackOfferPrice);
          nextRecord.preRecordPeakPrice = round2(nextRecord.buybackPrice * 0.95);
        }
        if (technicals.buybackOfferType === 'OPEN_MARKET' || technicals.buybackOfferType === 'TENDER') {
          nextRecord.offerType = technicals.buybackOfferType;
          nextRecord.sebiRetailQuotaApplicable = technicals.buybackOfferType === 'TENDER';
        }
      }
    } else {
      if (nextRecord.eventType === 'BONUS' && nextRecord.high52W && nextRecord.high52W > 0) {
        nextRecord.distanceFrom52WHighPct = round2(
          Math.max(0, ((nextRecord.high52W - price) / nextRecord.high52W) * 100)
        );
      }
      // Keep Final -> Today % and Announcement -> Today % fresh when quote-only refresh runs without technicals
      if (typeof nextRecord.finalApprovalPrice === 'number' && nextRecord.finalApprovalPrice > 0) {
        nextRecord.finalToTodayPct =
          Math.round(((price - nextRecord.finalApprovalPrice) / nextRecord.finalApprovalPrice) * 1000) /
          10;
      }
      if (typeof nextRecord.boardMeetingPrice === 'number' && nextRecord.boardMeetingPrice > 0) {
        nextRecord.announceToTodayPct =
          Math.round(((price - nextRecord.boardMeetingPrice) / nextRecord.boardMeetingPrice) * 1000) /
          10;
      }
      if (
        typeof nextRecord.boardMeetingPrice === 'number' &&
        nextRecord.boardMeetingPrice > 0 &&
        typeof nextRecord.finalApprovalPrice === 'number' &&
        nextRecord.finalApprovalPrice > 0
      ) {
        nextRecord.announceToFinalPct =
          Math.round(
            ((nextRecord.finalApprovalPrice - nextRecord.boardMeetingPrice) /
              nextRecord.boardMeetingPrice) *
              1000
          ) / 10;
      }
    }
  }

  return {
    ...item,
    liveCmp: price,
    livePrevClose: nextPrevClose,
    liveDayChangePct: nextDayChangePct,
    liveCmpUpdatedAt: ts,
    record: nextRecord,
  };
}

/**
 * Auto-deduplicates WATCHLIST radar items for the same stock (symbol or BSE scripCode) + eventType:
 * - Never touches BOUGHT or EXITED trades.
 * - Whenever a confirmed official Ex-Date card exists for a stock+eventType, any unconfirmed auto-synced
 *   filing card (e.g. +25d fallback estimate) is collapsed into it, preserving any user-entered Buyback Offer Price or Filing PDF URL.
 * - If multiple unconfirmed auto-synced WATCHLIST cards exist for the same stock+eventType, keeps only the latest one.
 */
export function dedupeWatchlistRadarItems(items: FutureRadarItem[]): FutureRadarItem[] {
  const confirmedBySymType = new Map<string, FutureRadarItem>();
  const confirmedByScripType = new Map<string, FutureRadarItem>();
  const approvedBySymType = new Map<string, FutureRadarItem>();
  const approvedByScripType = new Map<string, FutureRadarItem>();

  for (const it of items) {
    if (it.lifecycle !== 'WATCHLIST') continue;
    const symKey = `${it.record.symbol.toUpperCase()}::${it.record.eventType}`;
    const scrip = it.record.bseScripCode?.trim();
    const scKey = scrip ? `${scrip}::${it.record.eventType}` : '';
    if (it.recordDateConfirmed) {
      if (!confirmedBySymType.has(symKey)) confirmedBySymType.set(symKey, it);
      if (scKey && !confirmedByScripType.has(scKey)) confirmedByScripType.set(scKey, it);
    }
    if (it.record.eventStage && it.record.eventStage !== 'INTIMATION_ONLY') {
      if (!approvedBySymType.has(symKey)) approvedBySymType.set(symKey, it);
      if (scKey && !approvedByScripType.has(scKey)) approvedByScripType.set(scKey, it);
    }
  }

  // Carry over any user-entered Buyback Offer Price or Filing PDF URL from dropped unconfirmed duplicates onto the confirmed card
  const extraOfferByTargetId = new Map<string, number>();
  const extraPdfByTargetId = new Map<string, string>();
  const seenUnconfirmedAuto = new Set<string>();
  const kept: FutureRadarItem[] = [];

  for (const it of items) {
    if (it.lifecycle !== 'WATCHLIST') {
      kept.push(it);
      continue;
    }

    const symKey = `${it.record.symbol.toUpperCase()}::${it.record.eventType}`;
    const scrip = it.record.bseScripCode?.trim();
    const scKey = scrip ? `${scrip}::${it.record.eventType}` : '';
    const isAutoSyncedBse = it.id.startsWith('radar_bse_');

    // Auto-promote: if an INTIMATION_ONLY item now has a BOARD_APPROVED or RECORD_DATE_DECLARED item, drop the old intimation!
    if (it.record.eventStage === 'INTIMATION_ONLY' && isAutoSyncedBse) {
      const promotedMatch =
        (scKey ? approvedByScripType.get(scKey) : undefined) || approvedBySymType.get(symKey);
      if (promotedMatch && promotedMatch.id !== it.id) {
        if (it.record.sourceFilingUrl && !promotedMatch.record.sourceFilingUrl) {
          extraPdfByTargetId.set(promotedMatch.id, it.record.sourceFilingUrl);
        }
        continue;
      }
    }

    if (!it.recordDateConfirmed && isAutoSyncedBse) {
      const confirmedMatch =
        (scKey ? confirmedByScripType.get(scKey) : undefined) || confirmedBySymType.get(symKey);
      if (confirmedMatch && confirmedMatch.id !== it.id) {
        if (
          it.record.eventType === 'BUYBACK' &&
          typeof it.record.buybackPrice === 'number' &&
          it.record.buybackPrice > 0 &&
          (!confirmedMatch.record.buybackPrice || confirmedMatch.record.buybackPrice <= 0)
        ) {
          extraOfferByTargetId.set(confirmedMatch.id, it.record.buybackPrice);
        }
        if (it.record.sourceFilingUrl && !confirmedMatch.record.sourceFilingUrl) {
          extraPdfByTargetId.set(confirmedMatch.id, it.record.sourceFilingUrl);
        }
        continue;
      }

      if (seenUnconfirmedAuto.has(symKey) || (scKey && seenUnconfirmedAuto.has(scKey))) {
        continue;
      }
      seenUnconfirmedAuto.add(symKey);
      if (scKey) seenUnconfirmedAuto.add(scKey);
    }

    kept.push(it);
  }

  if (extraOfferByTargetId.size === 0 && extraPdfByTargetId.size === 0) {
    return kept;
  }

  return kept.map((it) => {
    const offer = extraOfferByTargetId.get(it.id);
    const pdf = extraPdfByTargetId.get(it.id);
    if (!offer && !pdf) return it;
    return {
      ...it,
      record: {
        ...it.record,
        ...(offer ? { buybackPrice: offer, preRecordPeakPrice: Math.round(offer * 0.95) } : {}),
        ...(pdf ? { sourceFilingUrl: pdf } : {}),
      },
    };
  });
}

/**
 * Auto-archives past WATCHLIST events (confirmed Ex/Record Date < today) into EXITED (Done list)
 * and retains all closed/EXITED items for 90 calendar days before pruning.
 * Never removes active BOUGHT trades.
 */
export function archiveAndPruneClosedRadarItems(
  items: FutureRadarItem[],
  todayIso: string = getTodayIso()
): FutureRadarItem[] {
  const out: FutureRadarItem[] = [];
  for (const item of items) {
    if (!item || !item.id || !item.record) continue;
    // Permanently strip legacy fake Demo Sample cards
    if (item.isSample || item.id.startsWith('radar_sample_')) continue;

    let nextItem = item;

    // Auto-remove stale unapproved Board Meeting Intimations (> 3 calendar days past scheduled meeting date without approval)
    if (
      nextItem.lifecycle === 'WATCHLIST' &&
      nextItem.record.eventStage === 'INTIMATION_ONLY' &&
      !nextItem.recordDateConfirmed
    ) {
      const meetingRefIso = nextItem.record.boardMeetingDate || nextItem.record.announceDate;
      if (meetingRefIso && /^\d{4}-\d{2}-\d{2}$/.test(meetingRefIso)) {
        const daysPastMeeting = signedCalendarDays(meetingRefIso, todayIso);
        if (daysPastMeeting > 3) {
          continue;
        }
      }
    }

    // Move expired WATCHLIST events into EXITED (Closed/Done list) instead of deleting immediately
    if (
      nextItem.lifecycle === 'WATCHLIST' &&
      nextItem.recordDateConfirmed &&
      nextItem.record.recordOrExDate &&
      nextItem.record.recordOrExDate < todayIso
    ) {
      const closedPrice =
        typeof nextItem.liveCmp === 'number' && nextItem.liveCmp > 0
          ? nextItem.liveCmp
          : nextItem.record.entryPrice;
      nextItem = {
        ...nextItem,
        lifecycle: 'EXITED',
        autoClosedPastEvent: true,
        actualExitDate: nextItem.actualExitDate || nextItem.record.recordOrExDate,
        actualExitPrice: nextItem.actualExitPrice ?? closedPrice,
      };
    }

    // Keep all EXITED (Closed) items for 90 calendar days from close date, UNLESS savedToHistory is locked (permanent)
    if (nextItem.lifecycle === 'EXITED' && !nextItem.savedToHistory) {
      const closeDateIso =
        nextItem.actualExitDate || nextItem.record.recordOrExDate || nextItem.createdAt;
      if (closeDateIso && /^\d{4}-\d{2}-\d{2}$/.test(closeDateIso)) {
        const ageDays = signedCalendarDays(closeDateIso, todayIso);
        if (ageDays > EVENT_CLOSED_RETENTION_DAYS) {
          continue;
        }
      }
    }

    out.push(nextItem);
  }
  return out;
}

/** Load V3 isolated localStorage state (real live/user trades only — keeps closed events for 90 days) */
export function loadPersistedFutureRadarState(): PersistedFutureRadarStateV3 {
  const today = getTodayIso();
  try {
    const raw = localStorage.getItem(EVENT_FUTURE_RADAR_STORAGE_KEY_V3);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedFutureRadarStateV3>;
      const rawCap = Number(parsed.config?.tradingCapital);
      const rawAlloc = Number(parsed.config?.splitBonusAllocationPct);
      const rawMaxInvest = Number(parsed.config?.maxInvestPerTrade);
      const config: StrategyConfig = {
        tradingCapital:
          Number.isFinite(rawCap) && rawCap >= 50_000 && rawCap <= 10_000_000
            ? rawCap
            : DEFAULT_STRATEGY_CONFIG.tradingCapital,
        splitBonusAllocationPct:
          Number.isFinite(rawAlloc) && rawAlloc >= 20 && rawAlloc <= 25
            ? rawAlloc
            : DEFAULT_STRATEGY_CONFIG.splitBonusAllocationPct,
        maxInvestPerTrade:
          Number.isFinite(rawMaxInvest) && rawMaxInvest >= 5_000 && rawMaxInvest <= 2_500_000
            ? rawMaxInvest
            : DEFAULT_STRATEGY_CONFIG.maxInvestPerTrade,
      };
      const filteredItems = Array.isArray(parsed.radarItems)
        ? archiveAndPruneClosedRadarItems(parsed.radarItems, today).map((item) => {
              // Auto-heal ONLY legacy pre-V2 cached BSE buybacks (never touch strictAllIndiaV2 or user-entered Offer Prices!)
              if (
                !item.record.strictAllIndiaV2 &&
                item.id.startsWith('radar_bse_') &&
                item.lifecycle === 'WATCHLIST' &&
                item.record.eventType === 'BUYBACK' &&
                typeof item.record.buybackPrice === 'number' &&
                item.record.buybackPrice > 0 &&
                Math.abs(item.record.buybackPrice - Math.round((item.record.entryPrice || 0) * 1.22)) <= 30
              ) {
                return {
                  ...item,
                  record: {
                    ...item.record,
                    buybackPrice: 0,
                    preRecordPeakPrice: undefined,
                    notes:
                      'Live BSE Buyback — Official Offer Price not in feed; click Edit or AI V2 Audit to verify Offer Price & Promoter status.',
                  },
                };
              }
              return item;
            })
        : [];
      const radarItems = dedupeWatchlistRadarItems(filteredItems);
      const customBacktestRecords = Array.isArray(parsed.customBacktestRecords)
        ? parsed.customBacktestRecords.filter((r) => r && typeof r.id === 'string')
        : [];
      return {
        config,
        radarItems,
        customBacktestRecords,
        initializedDefaults: true,
      };
    }

    // First-time V3 init: carry over any V2 config smoothly, start with clean [] so live BSE/NSE feed populates immediately
    let carryConfig = DEFAULT_STRATEGY_CONFIG;
    let carryCustom: CorporateEventRecord[] = [];
    const v2Raw = localStorage.getItem(EVENT_STORAGE_KEY_V2);
    if (v2Raw) {
      const v2 = JSON.parse(v2Raw) as {
        config?: StrategyConfig;
        customRecords?: CorporateEventRecord[];
      };
      if (v2.config) {
        const cap = Number(v2.config.tradingCapital);
        const alloc = Number(v2.config.splitBonusAllocationPct);
        const maxInv = Number(v2.config.maxInvestPerTrade);
        carryConfig = {
          tradingCapital:
            Number.isFinite(cap) && cap >= 50_000 && cap <= 10_000_000
              ? cap
              : DEFAULT_STRATEGY_CONFIG.tradingCapital,
          splitBonusAllocationPct:
            Number.isFinite(alloc) && alloc >= 20 && alloc <= 25
              ? alloc
              : DEFAULT_STRATEGY_CONFIG.splitBonusAllocationPct,
          maxInvestPerTrade:
            Number.isFinite(maxInv) && maxInv >= 5_000 && maxInv <= 2_500_000
              ? maxInv
              : DEFAULT_STRATEGY_CONFIG.maxInvestPerTrade,
        };
      }
      if (Array.isArray(v2.customRecords)) {
        carryCustom = v2.customRecords.filter((r) => r && typeof r.id === 'string');
      }
    }

    return {
      config: carryConfig,
      radarItems: [],
      customBacktestRecords: carryCustom,
      initializedDefaults: true,
    };
  } catch {
    return {
      config: DEFAULT_STRATEGY_CONFIG,
      radarItems: [],
      customBacktestRecords: [],
      initializedDefaults: true,
    };
  }
}

export function savePersistedFutureRadarState(state: PersistedFutureRadarStateV3): void {
  try {
    localStorage.setItem(EVENT_FUTURE_RADAR_STORAGE_KEY_V3, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

/** True ONLY for genuinely actionable BUY / READY setups (all rules pass + within valid entry window) */
export function isActionableBuySetup(entry: EvaluatedRadarItem): boolean {
  return entry.item.lifecycle === 'WATCHLIST' && entry.evaluated.status === 'PASS';
}

/** True for filtered-out / skipped / pending-verify / entry-closed WATCHLIST events */
export function isFilteredOrSkippedSetup(entry: EvaluatedRadarItem): boolean {
  return (
    entry.item.lifecycle === 'WATCHLIST' &&
    (entry.evaluated.status === 'SKIP' || entry.evaluated.status === 'PENDING_VERIFICATION')
  );
}

/** Main Live view filter: hides ALL AVOID, SKIP, PENDING_VERIFICATION, ENTRY CLOSED, PRE_WATCHLIST, and EXITED */
export function filterActionableMainViewItems(entries: EvaluatedRadarItem[]): EvaluatedRadarItem[] {
  return entries.filter((e) => e.item.lifecycle === 'BOUGHT' || isActionableBuySetup(e));
}

/** Build or refresh a persistent Closed / Saved ledger entry from an EvaluatedRadarItem */
export function buildClosedSavedLedgerEntry(
  entry: EvaluatedRadarItem,
  prev?: ClosedSavedEventLedgerEntry | null,
  nowIso: string = new Date().toISOString()
): ClosedSavedEventLedgerEntry {
  const { item, evaluated } = entry;
  const { record } = item;
  const isExited = item.lifecycle === 'EXITED';

  const entryPrice = round2(
    (isExited || item.lifecycle === 'BOUGHT') &&
      typeof item.actualBuyPrice === 'number' &&
      item.actualBuyPrice > 0
      ? item.actualBuyPrice
      : typeof item.savedEntryPrice === 'number' && item.savedEntryPrice > 0
        ? item.savedEntryPrice
        : prev && prev.entryPrice > 0
          ? prev.entryPrice
          : entry.effectiveEntryPrice
  );

  const entryDate =
    (isExited || item.lifecycle === 'BOUGHT') && item.actualBuyDate
      ? item.actualBuyDate
      : item.savedDate ||
        prev?.entryDate ||
        item.passedDate ||
        entry.effectiveBuyDate ||
        getTodayIso();

  const quantity = Math.max(
    1,
    Math.floor(
      (isExited || item.lifecycle === 'BOUGHT') &&
        typeof item.actualQuantity === 'number' &&
        item.actualQuantity > 0
        ? item.actualQuantity
        : typeof item.savedQuantity === 'number' && item.savedQuantity > 0
          ? item.savedQuantity
          : prev && prev.quantity > 0
            ? prev.quantity
            : entry.effectiveQuantity || 1
    )
  );

  const targetPrice = round2(
    item.savedTargetPrice && item.savedTargetPrice > 0
      ? item.savedTargetPrice
      : evaluated.targetPrice > 0
        ? evaluated.targetPrice
        : prev?.targetPrice ?? 0
  );
  const stopLossPrice = round2(
    item.savedStopLossPrice && item.savedStopLossPrice > 0
      ? item.savedStopLossPrice
      : evaluated.stopLossPrice > 0
        ? evaluated.stopLossPrice
        : prev?.stopLossPrice ?? round2(entryPrice * 0.94)
  );

  const liveCmp =
    typeof item.liveCmp === 'number' && item.liveCmp > 0
      ? round2(item.liveCmp)
      : round2(record.entryPrice);

  const exitPrice = isExited
    ? round2(
        typeof item.actualExitPrice === 'number' && item.actualExitPrice > 0
          ? item.actualExitPrice
          : liveCmp > 0
            ? liveCmp
            : entryPrice
      )
    : liveCmp > 0
      ? liveCmp
      : prev?.exitPrice ?? entryPrice;

  const exitDate = isExited
    ? item.actualExitDate || record.recordOrExDate || entry.effectiveSellDate
    : prev?.exitDate ?? null;

  const slBreached = stopLossPrice > 0 && exitPrice <= stopLossPrice;
  const targetReached = !slBreached && targetPrice > 0 && exitPrice >= targetPrice;

  let exitReason: string;
  if (isExited) {
    if (item.exitReason) {
      exitReason = item.exitReason;
    } else if (item.autoClosedPastEvent) {
      exitReason = `Auto-Closed on Ex-Date (${record.recordOrExDate})`;
    } else if (slBreached || item.slHitAt) {
      exitReason = `SL Exit @ ${formatPrice(exitPrice)}`;
    } else if (targetReached || item.targetHitAt) {
      exitReason = `Target Exit @ ${formatPrice(exitPrice)}`;
    } else {
      exitReason = `Exited Trade @ ${formatPrice(exitPrice)}`;
    }
  } else if (item.slHitAt || slBreached) {
    exitReason = `SL Hit (${formatPrice(stopLossPrice)}) — Tracking`;
  } else if (item.targetHitAt || targetReached) {
    exitReason = `Target Hit (${formatPrice(targetPrice)}) — Tracking`;
  } else if (evaluated.status === 'SKIP') {
    exitReason = evaluated.rejectionTags[0]
      ? `Closed / Filtered (${evaluated.rejectionTags[0]})`
      : `Entry Window Closed · T-1 ${entry.effectiveSellDate}`;
  } else {
    exitReason = `Saved BUY · T-1 Exit ${entry.effectiveSellDate}`;
  }

  let netPnlInr: number;
  let netPnlPct: number;
  if (
    isExited &&
    typeof item.realizedNetPnl === 'number' &&
    typeof item.realizedNetRoiPct === 'number'
  ) {
    netPnlInr = round2(item.realizedNetPnl);
    netPnlPct = round2(item.realizedNetRoiPct);
  } else {
    const realized = computeRealizedExitOutcome({
      buyPrice: entryPrice,
      sellPrice: exitPrice,
      quantity,
    });
    netPnlInr = realized.netPnl;
    netPnlPct = realized.netRoiPct;
  }

  const snapshot: FutureRadarItem = {
    ...item,
    savedToHistory: item.savedToHistory || Boolean(prev),
    savedAt: item.savedAt || prev?.savedAt || (item.savedToHistory ? nowIso : undefined),
    savedDate: item.savedDate || prev?.entryDate || entryDate,
    savedEntryPrice: item.savedEntryPrice ?? prev?.entryPrice ?? entryPrice,
    savedTargetPrice: targetPrice,
    savedStopLossPrice: stopLossPrice,
    savedQuantity: quantity,
    exitReason,
  };

  return {
    id: item.id,
    symbol: record.symbol,
    stockName: record.stockName,
    exchange: record.exchange,
    eventType: record.eventType,
    recordOrExDate: record.recordOrExDate,
    tMinus1ExitDate: entry.effectiveSellDate,
    status: isExited ? 'EXITED' : 'SAVED_ACTIVE',
    entryPrice,
    entryDate,
    quantity,
    targetPrice,
    stopLossPrice,
    exitPrice,
    exitDate,
    exitReason,
    netPnlInr,
    netPnlPct,
    latestCmp: liveCmp,
    latestCmpUpdatedAt: item.liveCmpUpdatedAt || prev?.latestCmpUpdatedAt,
    savedAt: prev?.savedAt || item.savedAt || nowIso,
    updatedAt: nowIso,
    itemSnapshot: snapshot,
  };
}

export function mergeClosedSavedLedgerEntries(
  localEntries: ClosedSavedEventLedgerEntry[],
  remoteEntries: ClosedSavedEventLedgerEntry[]
): ClosedSavedEventLedgerEntry[] {
  const byId = new Map<string, ClosedSavedEventLedgerEntry>();
  const apply = (entry: ClosedSavedEventLedgerEntry) => {
    if (!entry || !entry.id || !entry.itemSnapshot?.record) return;
    const prev = byId.get(entry.id);
    if (!prev) {
      byId.set(entry.id, entry);
      return;
    }
    // Prefer EXITED over SAVED_ACTIVE; otherwise prefer newest updatedAt
    if (entry.status === 'EXITED' && prev.status !== 'EXITED') {
      byId.set(entry.id, {
        ...entry,
        savedAt: prev.savedAt || entry.savedAt,
      });
      return;
    }
    if (prev.status === 'EXITED' && entry.status !== 'EXITED') {
      return;
    }
    const prevMs = Date.parse(prev.updatedAt || prev.savedAt || '') || 0;
    const nextMs = Date.parse(entry.updatedAt || entry.savedAt || '') || 0;
    if (nextMs >= prevMs) {
      byId.set(entry.id, {
        ...entry,
        savedAt: prev.savedAt || entry.savedAt,
      });
    }
  };

  for (const e of remoteEntries) apply(e);
  for (const e of localEntries) apply(e);

  return Array.from(byId.values()).sort((a, b) => {
    const aKey = a.exitDate || a.updatedAt || a.savedAt || '';
    const bKey = b.exitDate || b.updatedAt || b.savedAt || '';
    return bKey.localeCompare(aKey);
  });
}

export function loadPersistedClosedSavedLedger(): ClosedSavedEventLedgerEntry[] {
  try {
    const raw = localStorage.getItem(EVENT_RADAR_SAVED_LEDGER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is ClosedSavedEventLedgerEntry =>
        Boolean(x && typeof x === 'object' && typeof (x as ClosedSavedEventLedgerEntry).id === 'string' && (x as ClosedSavedEventLedgerEntry).itemSnapshot?.record)
    );
  } catch {
    return [];
  }
}

export function savePersistedClosedSavedLedger(entries: ClosedSavedEventLedgerEntry[]): void {
  try {
    localStorage.setItem(EVENT_RADAR_SAVED_LEDGER_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota errors
  }
}
