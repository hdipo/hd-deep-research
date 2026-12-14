import type {
  HealthFlagCodeV2,
  HealthLabelHistoryEntryV2,
  HealthLabelV2,
  LockedSystemCall,
} from '../src/types.ts';
import { getLockedCallsConfig, type LockedCallsConfig } from './lockedCallsConfig.ts';

/**
 * PART 6: HEALTH LABEL (flag HEALTH_LABEL_ENABLED, default OFF)
 *
 * Warning-only system:
 * - Call STAYS OPEN until SL/Target hits (or Swing expiry); SL/Target NEVER change.
 * - Labels: HOLD (green), WATCH (yellow), WARNING (orange), EXIT_SUGGESTED (red).
 * - Post-close daily flags (6):
 *   1) close < 20 EMA
 *   2) close < 50 EMA
 *   3) RSI + MACD both bearish
 *   4) new verified negative news
 *   5) price-SL gap < 25% of risk (entry - SL)
 *   6) Nifty/VIX guard deteriorated
 * - Mapping: 0=HOLD, 1=WATCH, 2-3=WARNING, 4+ or (50 EMA + negative news)=EXIT_SUGGESTED.
 * - Persistence: label changes ONLY when the condition holds for 2 consecutive trading days.
 * - New call (0d): if raw label is WARNING or EXIT_SUGGESTED, DO NOT create the call.
 * - Manual exit: status = MANUAL_EXIT (excluded from accuracy win-rate!).
 */

export interface HealthFlagSignalsV2 {
  close: number;
  entryPriceRef: number;
  stopLoss: number;
  ema20: number | null;
  ema50: number | null;
  rsi14: number | null;
  macdHist: number | null;
  hasVerifiedNegativeNews?: boolean;
  niftyVixGuardBad?: boolean;
}

export interface RawHealthEvaluationV2 {
  rawLabel: HealthLabelV2;
  flags: HealthFlagCodeV2[];
  reason: string;
}

export interface PersistentHealthLabelResultV2 {
  label: HealthLabelV2;
  rawLabel: HealthLabelV2;
  flags: HealthFlagCodeV2[];
  reason: string;
  pendingLabel?: HealthLabelV2;
  pendingDays: number;
  lastEvalDate: string;
  history: HealthLabelHistoryEntryV2[];
  changedToday: boolean;
}

export function isHealthLabelEnabled(
  override?: boolean,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  if (typeof override === 'boolean') return override;
  return env.HEALTH_LABEL_ENABLED !== 'false';
}

const FLAG_HINGLISH_SHORT: Record<HealthFlagCodeV2, string> = {
  BELOW_20EMA: 'Close 20 EMA ke neeche',
  BELOW_50EMA: 'Close 50 EMA ke neeche',
  RSI_MACD_BEARISH: 'RSI + MACD dono bearish',
  VERIFIED_NEGATIVE_NEWS: 'Verified negative news aayi',
  NEAR_SL_RISK_GAP: 'Price SL ke bahut kareeb (<25% risk gap)',
  NIFTY_VIX_GUARD_BAD: 'Nifty/VIX market guard weak',
};

export function formatHealthReasonV2(
  label: HealthLabelV2,
  flags: HealthFlagCodeV2[]
): string {
  if (flags.length === 0) {
    return 'Sabhi trend aur risk checks theek hain — HOLD rakhein.';
  }
  const summary = flags
    .slice(0, 3)
    .map((f) => FLAG_HINGLISH_SHORT[f])
    .join(' · ');
  if (label === 'EXIT_SUGGESTED') {
    return `Chetavni: ${summary} — fresh entry mat lein, exit review karein.`;
  }
  if (label === 'WARNING') {
    return `Savdhaani: ${summary} — fresh entry mat lein, SL dhyan me rakhein.`;
  }
  if (label === 'WATCH') {
    return `Nazar rakhein: ${summary}.`;
  }
  return `HOLD active (1-din signal monitor ho raha hai: ${summary}).`;
}

/**
 * Evaluates the 6 post-close health flags and maps them to a raw HealthLabelV2.
 */
export function evaluateRawHealthFlagsV2(
  signals: HealthFlagSignalsV2,
  config?: Partial<LockedCallsConfig>
): RawHealthEvaluationV2 {
  const cfg = getLockedCallsConfig(config);
  const flags: HealthFlagCodeV2[] = [];

  if (
    Number.isFinite(signals.close) &&
    signals.close > 0 &&
    typeof signals.ema20 === 'number' &&
    Number.isFinite(signals.ema20) &&
    signals.ema20 > 0 &&
    signals.close < signals.ema20
  ) {
    flags.push('BELOW_20EMA');
  }

  if (
    Number.isFinite(signals.close) &&
    signals.close > 0 &&
    typeof signals.ema50 === 'number' &&
    Number.isFinite(signals.ema50) &&
    signals.ema50 > 0 &&
    signals.close < signals.ema50
  ) {
    flags.push('BELOW_50EMA');
  }

  if (
    typeof signals.rsi14 === 'number' &&
    Number.isFinite(signals.rsi14) &&
    typeof signals.macdHist === 'number' &&
    Number.isFinite(signals.macdHist) &&
    signals.rsi14 < cfg.HEALTH_RSI_BEARISH_BELOW &&
    signals.macdHist < 0
  ) {
    flags.push('RSI_MACD_BEARISH');
  }

  if (signals.hasVerifiedNegativeNews === true) {
    flags.push('VERIFIED_NEGATIVE_NEWS');
  }

  const risk = signals.entryPriceRef - signals.stopLoss;
  if (
    Number.isFinite(signals.close) &&
    signals.close > 0 &&
    Number.isFinite(risk) &&
    risk > 0
  ) {
    const gapToSl = signals.close - signals.stopLoss;
    const minGap = (cfg.HEALTH_PRICE_SL_GAP_MIN_RISK_PCT / 100) * risk;
    if (gapToSl < minGap) {
      flags.push('NEAR_SL_RISK_GAP');
    }
  }

  if (signals.niftyVixGuardBad === true) {
    flags.push('NIFTY_VIX_GUARD_BAD');
  }

  const has50EmaAndNegNews =
    flags.includes('BELOW_50EMA') && flags.includes('VERIFIED_NEGATIVE_NEWS');

  let rawLabel: HealthLabelV2 = 'HOLD';
  if (flags.length >= cfg.HEALTH_EXIT_MIN_FLAGS || has50EmaAndNegNews) {
    rawLabel = 'EXIT_SUGGESTED';
  } else if (flags.length >= cfg.HEALTH_WARNING_MIN_FLAGS) {
    rawLabel = 'WARNING';
  } else if (flags.length >= cfg.HEALTH_WATCH_MIN_FLAGS) {
    rawLabel = 'WATCH';
  }

  return {
    rawLabel,
    flags,
    reason: formatHealthReasonV2(rawLabel, flags),
  };
}

/**
 * New-call (0d) creation gate: if raw health label is WARNING or EXIT_SUGGESTED,
 * DO NOT create the call at all!
 */
export function shouldBlockNewCallByHealthLabelV2(
  signals: HealthFlagSignalsV2,
  config?: Partial<LockedCallsConfig>
): { blocked: boolean; rawLabel: HealthLabelV2; flags: HealthFlagCodeV2[]; reason: string } {
  const raw = evaluateRawHealthFlagsV2(signals, config);
  const blocked = raw.rawLabel === 'WARNING' || raw.rawLabel === 'EXIT_SUGGESTED';
  return {
    blocked,
    rawLabel: raw.rawLabel,
    flags: raw.flags,
    reason: raw.reason,
  };
}

/**
 * Post-close persistent label evaluator:
 * - Label changes ONLY when the new rawLabel holds for 2 consecutive trading days (config).
 * - Idempotent within the same trading date (sessionDateIso).
 * - Stores bounded label history per call.
 * - Warning-only: never closes the call and never mutates SL/Target.
 */
export function evaluateHealthLabelAfterCloseV2(params: {
  signals: HealthFlagSignalsV2;
  sessionDateIso: string; // YYYY-MM-DD (IST)
  isAfterMarketClose: boolean;
  prevLabel?: HealthLabelV2;
  prevPendingLabel?: HealthLabelV2;
  prevPendingDays?: number;
  prevLastEvalDate?: string;
  prevHistory?: HealthLabelHistoryEntryV2[];
  nowIso?: string;
  config?: Partial<LockedCallsConfig>;
}): PersistentHealthLabelResultV2 {
  const cfg = getLockedCallsConfig(params.config);
  const currentLabel: HealthLabelV2 = params.prevLabel || 'HOLD';
  const prevHistory = Array.isArray(params.prevHistory) ? [...params.prevHistory] : [];
  const nowIso = params.nowIso || new Date().toISOString();

  // Only evaluate daily label transitions after market close!
  if (!params.isAfterMarketClose) {
    const existingEntry = prevHistory[prevHistory.length - 1];
    return {
      label: currentLabel,
      rawLabel: existingEntry?.rawLabel || currentLabel,
      flags: existingEntry?.flags || [],
      reason: existingEntry?.reason || formatHealthReasonV2(currentLabel, []),
      pendingLabel: params.prevPendingLabel,
      pendingDays: params.prevPendingDays || 0,
      lastEvalDate: params.prevLastEvalDate || '',
      history: prevHistory,
      changedToday: false,
    };
  }

  const rawEval = evaluateRawHealthFlagsV2(params.signals, cfg);

  // Same trading day re-evaluation: keep day-level counter idempotent!
  if (params.prevLastEvalDate === params.sessionDateIso) {
    const existingEntry = prevHistory[prevHistory.length - 1];
    return {
      label: currentLabel,
      rawLabel: rawEval.rawLabel,
      flags: rawEval.flags,
      reason: formatHealthReasonV2(currentLabel, rawEval.flags),
      pendingLabel: params.prevPendingLabel,
      pendingDays: params.prevPendingDays || 0,
      lastEvalDate: params.sessionDateIso,
      history: existingEntry
        ? [
            ...prevHistory.slice(0, -1),
            {
              dateIso: params.sessionDateIso,
              label: currentLabel,
              rawLabel: rawEval.rawLabel,
              flags: rawEval.flags,
              reason: formatHealthReasonV2(currentLabel, rawEval.flags),
              recordedAt: nowIso,
            },
          ]
        : prevHistory,
      changedToday: false,
    };
  }

  let nextLabel: HealthLabelV2 = currentLabel;
  let nextPendingLabel: HealthLabelV2 | undefined = params.prevPendingLabel;
  let nextPendingDays = params.prevPendingDays || 0;
  let changedToday = false;

  if (rawEval.rawLabel === currentLabel) {
    // Condition matches current label -> clear any pending transition
    nextPendingLabel = undefined;
    nextPendingDays = 0;
  } else if (rawEval.rawLabel === params.prevPendingLabel) {
    nextPendingDays = (params.prevPendingDays || 0) + 1;
    if (nextPendingDays >= cfg.HEALTH_CONSECUTIVE_DAYS_TO_CHANGE) {
      nextLabel = rawEval.rawLabel;
      nextPendingLabel = undefined;
      nextPendingDays = 0;
      changedToday = true;
    }
  } else {
    // First consecutive day of a different rawLabel -> hold current label until day 2
    nextPendingLabel = rawEval.rawLabel;
    nextPendingDays = 1;
  }

  const finalReason = formatHealthReasonV2(nextLabel, rawEval.flags);
  const newHistoryEntry: HealthLabelHistoryEntryV2 = {
    dateIso: params.sessionDateIso,
    label: nextLabel,
    rawLabel: rawEval.rawLabel,
    flags: rawEval.flags,
    reason: finalReason,
    recordedAt: nowIso,
  };

  const nextHistory = [...prevHistory, newHistoryEntry].slice(-cfg.HEALTH_HISTORY_MAX_ENTRIES);

  return {
    label: nextLabel,
    rawLabel: rawEval.rawLabel,
    flags: rawEval.flags,
    reason: finalReason,
    pendingLabel: nextPendingLabel,
    pendingDays: nextPendingDays,
    lastEvalDate: params.sessionDateIso,
    history: nextHistory,
    changedToday,
  };
}

/**
 * Checks if a card should dim "Bought · Add Portfolio" and show "Entry mat lein".
 */
export function isEntryBlockedByHealthLabelV2(label?: HealthLabelV2): boolean {
  return label === 'WARNING' || label === 'EXIT_SUGGESTED';
}

function formatShortDateIst(iso: string): string {
  const d = new Date(iso);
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

/**
 * Marks an OPEN call as MANUAL_EXIT:
 * - Closed cleanly with status 'MANUAL_EXIT' and outcome 'NEUTRAL' (NEVER counted in accuracy!).
 * - Preserves entry, SL, and targets untouched.
 */
export function applyManualExitToCallV2(params: {
  call: LockedSystemCall;
  exitPrice?: number;
  nowIso?: string;
}): LockedSystemCall {
  const { call } = params;
  if (call.isClosed) return call;
  const nowIso = params.nowIso || new Date().toISOString();
  const exitPrice =
    typeof params.exitPrice === 'number' && Number.isFinite(params.exitPrice) && params.exitPrice > 0
      ? Math.round(params.exitPrice * 100) / 100
      : call.currentPrice > 0
        ? call.currentPrice
        : call.entryPriceRef;
  const liveReturnPct =
    call.entryPriceRef > 0
      ? Math.round(((exitPrice - call.entryPriceRef) / call.entryPriceRef) * 10000) / 100
      : 0;

  return {
    ...call,
    status: 'MANUAL_EXIT',
    isClosed: true,
    outcome: 'NEUTRAL',
    closedAt: nowIso,
    closedDateLabel: formatShortDateIst(nowIso),
    closedPrice: exitPrice,
    closedReason: `Aapne manually close kiya (₹${exitPrice.toLocaleString('en-IN', { maximumFractionDigits: 2 })}) — jab tak original SL / Target ya Expiry complete nahi hoti, yeh stock dobara list me nahi aayega (accuracy me count nahi hoga).`,
    liveReturnPct,
    lastCheckedAt: nowIso,
    manualCloseRuleLockActive: true,
  };
}

/**
 * Computes honest accuracy win-rate strictly EXCLUDING MANUAL_EXIT calls.
 */
export function computeAccuracyExcludingManualExitV2(
  closedCalls: ReadonlyArray<Pick<LockedSystemCall, 'status' | 'outcome'>>
): { winsCount: number; lossesCount: number; manualExitCount: number; winRatePct: number | null } {
  let winsCount = 0;
  let lossesCount = 0;
  let manualExitCount = 0;
  for (const c of closedCalls) {
    if (c.status === 'MANUAL_EXIT') {
      manualExitCount += 1;
      continue;
    }
    if (c.outcome === 'WIN') winsCount += 1;
    else if (c.outcome === 'LOSS') lossesCount += 1;
  }
  const decided = winsCount + lossesCount;
  const winRatePct = decided > 0 ? Math.round((winsCount / decided) * 10000) / 100 : null;
  return { winsCount, lossesCount, manualExitCount, winRatePct };
}
