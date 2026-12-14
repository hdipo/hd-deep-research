import type { LockedCallSection, LockedSystemCall } from '../src/types.ts';
import { getLockedCallsConfig, type LockedCallsConfig } from './lockedCallsConfig.ts';

/**
 * PART 4: LONG + SWING STICKY CALLS (flag STICKY_LIVE_CALLS_ENABLED, default OFF)
 *
 * Guarantees when flag is ON:
 * 1. Every active call is persisted as OPEN (symbol, entry, SL, target, createdAt).
 * 2. Scans ONLY add brand-new calls; an existing OPEN symbol is NEVER replaced or removed,
 *    even if it fails current scan filters on later runs.
 * 3. A call closes ONLY when:
 *    - low <= SL -> SL_HIT (if BOTH high >= target AND low <= SL on same candle -> SL_HIT!)
 *    - high >= target -> TARGET_HIT (stored cleanly as isClosed: true, status: 'TARGET_2_HIT', stickyState: 'TARGET_HIT')
 *    - Swing expiry window passes -> EXPIRED (Long Term has NO expiry; Swing expiry rule unchanged).
 * 4. Missing/unavailable price data -> call STAYS OPEN (never dropped or force-closed).
 * 5. Live count ALWAYS comes from one single source: count of OPEN calls.
 * 6. Max OPEN limit comes from central config (default 12). Zero duplicates across & within sections.
 */

export type StickyCallLifecycleState = 'OPEN' | 'TARGET_HIT' | 'SL_HIT' | 'EXPIRED';

export interface StickyDailyCandle {
  dateIso: string; // YYYY-MM-DD (IST)
  tsMs?: number;
  open?: number;
  high: number;
  low: number;
  close: number;
}

export interface StickyPriceFeed {
  candles: StickyDailyCandle[];
  currentPrice: number;
  dayChangePct: number;
}

export interface StickyFirestoreRecordProjection {
  id: string;
  section: LockedCallSection;
  symbol: string;
  entry: number;
  sl: number;
  target: number;
  createdAt: string;
  stickyState: StickyCallLifecycleState;
  isClosed: boolean;
}

export interface StickyCloseEvaluationResult {
  updatedCall: LockedSystemCall;
  stickyState: StickyCallLifecycleState;
  closedNow: boolean;
  dataUnavailable: boolean;
}

export interface StickyScanMergeResult {
  openCalls: LockedSystemCall[];
  closedCalls: LockedSystemCall[];
  addedCalls: LockedSystemCall[];
  skippedDuplicates: string[];
  skippedByLimit: string[];
  liveCount: number;
  maxOpenCalls: number;
}

/**
 * Feature flag for PART 4: STICKY_LIVE_CALLS_ENABLED.
 * Defaults to OFF so legacy behavior remains 100% unchanged until explicitly enabled.
 */
export function isStickyLiveCallsEnabled(
  override?: boolean,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  if (typeof override === 'boolean') return override;
  return env.STICKY_LIVE_CALLS_ENABLED === 'true';
}

export function normalizeStickySymbolV2(symbol: string): string {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
}

function round2Local(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatShortDateIst(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  return d
    .toLocaleDateString('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
    .toUpperCase();
}

function formatInr(val: number): string {
  if (!Number.isFinite(val)) return '₹0';
  return `₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

/**
 * Single source of truth: is this call OPEN?
 */
export function isStickyCallOpenV2(call: Pick<LockedSystemCall, 'isClosed'>): boolean {
  return !call.isClosed;
}

/**
 * Canonical PART 4 lifecycle state derived deterministically from a LockedSystemCall.
 */
export function getStickyCallStateV2(call: Pick<LockedSystemCall, 'isClosed' | 'status' | 'stickyState'>): StickyCallLifecycleState {
  if (!call.isClosed) return 'OPEN';
  if (call.stickyState && call.stickyState !== 'OPEN') return call.stickyState;
  if (call.status === 'SL_HIT') return 'SL_HIT';
  if (call.status === 'EXPIRED') return 'EXPIRED';
  return 'TARGET_HIT';
}

/**
 * Single source of truth for Live count: strictly the count of OPEN calls.
 */
export function computeStickyLiveCountV2(calls: ReadonlyArray<Pick<LockedSystemCall, 'isClosed'>>): number {
  let count = 0;
  for (const c of calls) {
    if (isStickyCallOpenV2(c)) count += 1;
  }
  return count;
}

/**
 * Canonical projection of the sticky OPEN call fields stored in Firestore `locked_system_calls`.
 */
export function toStickyFirestoreRecordV2(call: LockedSystemCall): StickyFirestoreRecordProjection {
  return {
    id: call.id,
    section: call.section,
    symbol: normalizeStickySymbolV2(call.symbol),
    entry: call.entryPriceRef,
    sl: call.stopLoss,
    target: call.target2 > 0 ? call.target2 : call.target1,
    createdAt: call.calledAt,
    stickyState: getStickyCallStateV2(call),
    isClosed: Boolean(call.isClosed),
  };
}

/**
 * Strict PART 4 close evaluator for an OPEN call:
 * - Missing/invalid market feed -> stays OPEN (dataUnavailable: true).
 * - Checks each chronological daily candle AFTER call date:
 *   1) low <= SL (including when BOTH low <= SL AND high >= target on same bar) -> SL_HIT (Closed).
 *   2) high >= target -> TARGET_HIT (Closed, status: 'TARGET_2_HIT', stickyState: 'TARGET_HIT').
 * - Checks live price if still OPEN:
 *   1) currentPrice <= SL -> SL_HIT (Closed).
 *   2) currentPrice >= target -> TARGET_HIT (Closed).
 *   3) Swing expiry rule unchanged: if section === 'swing' and nowMs > expiryMs -> EXPIRED (Closed).
 * - Never mutates entry, SL, target1, target2, or calledAt.
 */
export function evaluateStickyCloseOnCandlesV2(params: {
  call: LockedSystemCall;
  feed: StickyPriceFeed | null | undefined;
  nowMs?: number;
  config?: Partial<LockedCallsConfig>;
}): StickyCloseEvaluationResult {
  const { call, feed } = params;
  const cfg = getLockedCallsConfig(params.config);
  const nowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const calledMs = Date.parse(call.calledAt) || nowMs;
  const calledIst = new Date(calledMs + 5.5 * 60 * 60 * 1000);
  const nowIst = new Date(nowMs + 5.5 * 60 * 60 * 1000);
  const calledDayUtc = Date.UTC(
    calledIst.getUTCFullYear(),
    calledIst.getUTCMonth(),
    calledIst.getUTCDate()
  );
  const nowDayUtc = Date.UTC(
    nowIst.getUTCFullYear(),
    nowIst.getUTCMonth(),
    nowIst.getUTCDate()
  );
  const daysHeld = Math.max(0, Math.round((nowDayUtc - calledDayUtc) / (24 * 60 * 60 * 1000)));
  const minRetentionDays =
    call.section === 'long_term' ? cfg.RETENTION_DAYS_LONG_TERM : cfg.RETENTION_DAYS_SWING;
  const retentionUntil =
    call.retentionUntil ||
    new Date(calledMs + minRetentionDays * 24 * 60 * 60 * 1000).toISOString();

  if (call.isClosed) {
    return {
      updatedCall: {
        ...call,
        stickyState: getStickyCallStateV2(call),
      },
      stickyState: getStickyCallStateV2(call),
      closedNow: false,
      dataUnavailable: false,
    };
  }

  // Data na mile -> OPEN rahe (NEVER close or drop!)
  if (!feed || !Number.isFinite(feed.currentPrice) || feed.currentPrice <= 0) {
    return {
      updatedCall: {
        ...call,
        isClosed: false,
        stickyState: 'OPEN',
        daysHeld,
        lastCheckedAt: nowIso,
        retentionUntil,
      },
      stickyState: 'OPEN',
      closedNow: false,
      dataUnavailable: true,
    };
  }

  const targetPrice = call.target2 > 0 ? call.target2 : call.target1;
  const slPrice = call.stopLoss;
  const expiryMs =
    call.section === 'swing'
      ? Date.parse(call.expiryAt) ||
        (call.expiryDays > 0 ? calledMs + call.expiryDays * 24 * 60 * 60 * 1000 : NaN)
      : NaN;

  let status = call.status;
  let stickyState: StickyCallLifecycleState = 'OPEN';
  let isClosed = false;
  let outcome = call.outcome;
  let t1HitAt = call.t1HitAt;
  let t1HitDateLabel = call.t1HitDateLabel;
  let closedAt: string | undefined;
  let closedDateLabel: string | undefined;
  let closedPrice: number | undefined;
  let closedReason: string | undefined;
  let highest = Math.max(
    call.entryPriceRef,
    call.highestPriceSinceCall > 0 ? call.highestPriceSinceCall : call.entryPriceRef,
    feed.currentPrice
  );
  let lowest = Math.min(
    call.entryPriceRef,
    call.lowestPriceSinceCall > 0 ? call.lowestPriceSinceCall : call.entryPriceRef,
    feed.currentPrice
  );

  for (const bar of feed.candles || []) {
    if (!bar || !Number.isFinite(bar.high) || !Number.isFinite(bar.low)) continue;
    if (bar.high > highest) highest = bar.high;
    if (bar.low < lowest) lowest = bar.low;

    const hitSl = bar.low <= slPrice;
    const hitTarget = bar.high >= targetPrice;

    // Conservative tie-break rule: if BOTH high >= target AND low <= SL -> SL_HIT!
    if (hitSl) {
      status = 'SL_HIT';
      stickyState = 'SL_HIT';
      isClosed = true;
      outcome = 'LOSS';
      closedAt = `${bar.dateIso}T15:30:00.000Z`;
      closedDateLabel = formatShortDateIst(bar.dateIso);
      const realisticSlFill =
        typeof bar.open === 'number' && Number.isFinite(bar.open) && bar.open > 0
          ? round2Local(Math.min(bar.open, slPrice))
          : slPrice;
      closedPrice = realisticSlFill;
      closedReason = hitTarget
        ? `Same candle par SL (${formatInr(slPrice)}) aur Target dono touch hue — strict rule ke tahat SL_HIT @ ${formatInr(realisticSlFill)} (${closedDateLabel}).`
        : `Stoploss (${formatInr(slPrice)}) hit hua @ ${formatInr(realisticSlFill)} (${closedDateLabel}) — Closed me shift.`;
      break;
    }

    if (hitTarget) {
      status = 'TARGET_2_HIT';
      stickyState = 'TARGET_HIT';
      isClosed = true;
      outcome = 'WIN';
      if (!t1HitAt) {
        t1HitAt = `${bar.dateIso}T15:30:00.000Z`;
        t1HitDateLabel = formatShortDateIst(bar.dateIso);
      }
      closedAt = `${bar.dateIso}T15:30:00.000Z`;
      closedDateLabel = formatShortDateIst(bar.dateIso);
      closedPrice = targetPrice;
      closedReason = `Target (${formatInr(targetPrice)}) hit hua (${closedDateLabel}) — TARGET_HIT Closed!`;
      break;
    }

    if (!t1HitAt && call.target1 > 0 && bar.high >= call.target1) {
      status = 'TARGET_1_HIT';
      t1HitAt = `${bar.dateIso}T15:30:00.000Z`;
      t1HitDateLabel = formatShortDateIst(bar.dateIso);
    }
  }

  // Live quote check when still OPEN after historical daily bars
  if (!isClosed) {
    if (feed.currentPrice <= slPrice) {
      status = 'SL_HIT';
      stickyState = 'SL_HIT';
      isClosed = true;
      outcome = 'LOSS';
      closedAt = nowIso;
      closedDateLabel = formatShortDateIst(nowIso);
      closedPrice = round2Local(Math.min(feed.currentPrice, slPrice));
      closedReason = `Live price Stoploss (${formatInr(slPrice)}) par aaya @ ${formatInr(closedPrice)} — SL_HIT Closed.`;
    } else if (feed.currentPrice >= targetPrice) {
      status = 'TARGET_2_HIT';
      stickyState = 'TARGET_HIT';
      isClosed = true;
      outcome = 'WIN';
      if (!t1HitAt) {
        t1HitAt = nowIso;
        t1HitDateLabel = formatShortDateIst(nowIso);
      }
      closedAt = nowIso;
      closedDateLabel = formatShortDateIst(nowIso);
      closedPrice = targetPrice;
      closedReason = `Live price Target (${formatInr(targetPrice)}) par pahuncha — TARGET_HIT Closed!`;
    } else {
      if (!t1HitAt && call.target1 > 0 && feed.currentPrice >= call.target1) {
        status = 'TARGET_1_HIT';
        t1HitAt = nowIso;
        t1HitDateLabel = formatShortDateIst(nowIso);
      }
      // Swing expiry rule waisa hi; Long Term has no expiry
      if (call.section === 'swing' && Number.isFinite(expiryMs) && expiryMs > 0 && nowMs > expiryMs) {
        status = 'EXPIRED';
        stickyState = 'EXPIRED';
        isClosed = true;
        closedAt = nowIso;
        closedDateLabel = formatShortDateIst(nowIso);
        closedPrice = feed.currentPrice;
        const ret =
          call.entryPriceRef > 0
            ? ((feed.currentPrice - call.entryPriceRef) / call.entryPriceRef) * 100
            : 0;
        outcome = ret >= 2 ? 'WIN' : ret <= -1 ? 'LOSS' : 'NEUTRAL';
        closedReason = `Swing holding window (${call.expiryDays}d) poora hua — ${formatInr(feed.currentPrice)} par EXPIRED Closed.`;
      }
    }
  }

  const refExitPrice = isClosed && closedPrice ? closedPrice : feed.currentPrice;
  const grossReturnPct =
    call.entryPriceRef > 0
      ? round2Local(((refExitPrice - call.entryPriceRef) / call.entryPriceRef) * 100)
      : 0;
  const sectionCostPct =
    call.section === 'long_term'
      ? cfg.LONG_TERM_DELIVERY_COST_PCT
      : cfg.SWING_DELIVERY_COST_PCT;
  const deliveryCostPct = isClosed ? sectionCostPct : 0;
  const netReturnPct = isClosed ? round2Local(grossReturnPct - deliveryCostPct) : grossReturnPct;
  const riskPct =
    call.entryPriceRef > 0 && call.stopLoss > 0 && call.entryPriceRef > call.stopLoss
      ? ((call.entryPriceRef - call.stopLoss) / call.entryPriceRef) * 100
      : 0;
  const netR = isClosed && riskPct > 0 ? round2Local(netReturnPct / riskPct) : undefined;
  const liveReturnPct = isClosed ? netReturnPct : grossReturnPct;

  return {
    updatedCall: {
      ...call,
      status,
      stickyState,
      isClosed,
      outcome,
      currentPrice: round2Local(feed.currentPrice),
      dayChangePct: round2Local(feed.dayChangePct),
      liveReturnPct,
      ...(isClosed ? { grossReturnPct, deliveryCostPct, netReturnPct, netR } : {}),
      highestPriceSinceCall: round2Local(highest),
      lowestPriceSinceCall: round2Local(lowest),
      t1HitAt,
      t1HitDateLabel,
      closedAt,
      closedDateLabel,
      closedPrice,
      closedReason,
      daysHeld,
      lastCheckedAt: nowIso,
      retentionUntil,
    },
    stickyState,
    closedNow: isClosed,
    dataUnavailable: false,
  };
}

/**
 * Append-only Sticky Scan Merge:
 * - Existing OPEN calls are NEVER replaced or removed (even if they failed latest scan filters).
 * - Scan ONLY appends brand-new calls whose symbol is NOT already OPEN (in this or other section).
 * - Respects maxOpenCalls from central config (default 12).
 * - Returns single-source `liveCount === openCalls.length`.
 */
export function applyStickyScanMergeV2(params: {
  section: LockedCallSection;
  existingSectionCalls: LockedSystemCall[];
  otherSectionOpenSymbols?: Iterable<string>;
  proposedNewCalls: LockedSystemCall[];
  config?: Partial<LockedCallsConfig>;
}): StickyScanMergeResult {
  const cfg = getLockedCallsConfig(params.config);
  const maxOpenCalls = cfg.MAX_OPEN_CALLS;

  const openBySymbol = new Map<string, LockedSystemCall>();
  const closedCalls: LockedSystemCall[] = [];

  for (const call of params.existingSectionCalls) {
    if (!call || call.section !== params.section) continue;
    const sym = normalizeStickySymbolV2(call.symbol);
    if (!sym) continue;
    if (!call.isClosed) {
      if (!openBySymbol.has(sym)) {
        openBySymbol.set(sym, {
          ...call,
          symbol: sym,
          stickyState: 'OPEN',
        });
      }
    } else {
      closedCalls.push({
        ...call,
        symbol: sym,
        stickyState: getStickyCallStateV2(call),
      });
    }
  }

  const otherOpenSet = new Set<string>();
  if (params.otherSectionOpenSymbols) {
    for (const s of params.otherSectionOpenSymbols) {
      const sym = normalizeStickySymbolV2(s);
      if (sym) otherOpenSet.add(sym);
    }
  }

  const addedCalls: LockedSystemCall[] = [];
  const skippedDuplicates: string[] = [];
  const skippedByLimit: string[] = [];

  for (const candidate of params.proposedNewCalls) {
    if (!candidate || candidate.section !== params.section || candidate.isClosed) continue;
    const sym = normalizeStickySymbolV2(candidate.symbol);
    if (!sym) continue;

    // Zero duplicates: never add a symbol already OPEN in this section or the other section
    if (openBySymbol.has(sym) || otherOpenSet.has(sym)) {
      skippedDuplicates.push(sym);
      continue;
    }

    // Strict max OPEN limit from config (never evict existing OPEN calls!)
    if (openBySymbol.size >= maxOpenCalls) {
      skippedByLimit.push(sym);
      continue;
    }

    const normalizedCandidate: LockedSystemCall = {
      ...candidate,
      symbol: sym,
      isClosed: false,
      stickyState: 'OPEN',
    };
    openBySymbol.set(sym, normalizedCandidate);
    addedCalls.push(normalizedCandidate);
  }

  const openCalls = Array.from(openBySymbol.values());
  return {
    openCalls,
    closedCalls,
    addedCalls,
    skippedDuplicates,
    skippedByLimit,
    liveCount: computeStickyLiveCountV2(openCalls),
    maxOpenCalls,
  };
}
