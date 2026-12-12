/**
 * App-Wide Historical Price, Corporate-Action (Split/Bonus) & IRP/Relisting Consistency Guard.
 * Single source of truth used by Deep Research, Long Term, Swing, Portfolio, News, and Event engines
 * so mixed adjusted/unadjusted scales, pre-IRP synthetic flat candles, or ex-date jumps never corrupt
 * returns, 52W highs, EMAs, RSI, gap %, or locked call SL/Target tracking.
 */

export interface PriceSplitEvent {
  dateIso: string; // YYYY-MM-DD (IST)
  numerator: number;
  denominator: number;
  factor: number; // numerator / denominator (e.g. 7 for 6:1 bonus, 5 for 1:5 split)
}

export interface RawOhlcvBar {
  dateIso?: string;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close: number;
  volume?: number | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function unixSecToIstIso(unixSec: number): string {
  const d = new Date(unixSec * 1000 + 330 * 60 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Extracts verified corporate split/bonus events from Yahoo Finance v8/finance/chart `events.splits`.
 */
export function extractYahooSplitEvents(rawSplits: unknown): PriceSplitEvent[] {
  if (!rawSplits || typeof rawSplits !== 'object') return [];
  const out: PriceSplitEvent[] = [];
  for (const val of Object.values(rawSplits as Record<string, Record<string, unknown>>)) {
    const ts = Number(val?.date);
    const num = Number(val?.numerator);
    const den = Number(val?.denominator);
    if (
      Number.isFinite(ts) &&
      ts > 0 &&
      Number.isFinite(num) &&
      num > 0 &&
      Number.isFinite(den) &&
      den > 0
    ) {
      out.push({
        dateIso: unixSecToIstIso(ts),
        numerator: num,
        denominator: den,
        factor: num / den,
      });
    }
  }
  return out.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
}

/**
 * Walks backwards through an already split-adjusted chronological OHLCV series (Yahoo Finance)
 * to strip pre-IRP / capital-reduction / relisting structural cliffs and synthetic zero-volume flat bars.
 */
export function findStructuralRegimeStartIndex(bars: RawOhlcvBar[]): {
  startIdx: number;
  cliffTruncated: boolean;
} {
  if (bars.length < 2) return { startIdx: 0, cliffTruncated: false };

  const isFlatZeroVol = (b: RawOhlcvBar): boolean => {
    const noVol = b.volume === null || b.volume === undefined || b.volume === 0;
    if (!noVol) return false;
    const o = typeof b.open === 'number' && b.open > 0 ? b.open : b.close;
    const h = typeof b.high === 'number' && b.high > 0 ? b.high : b.close;
    const l = typeof b.low === 'number' && b.low > 0 ? b.low : b.close;
    return (
      Math.abs(o - b.close) <= 0.01 &&
      Math.abs(h - b.close) <= 0.01 &&
      Math.abs(l - b.close) <= 0.01
    );
  };

  let startIdx = 0;
  let cliffTruncated = false;

  for (let i = bars.length - 1; i >= 1; i -= 1) {
    const curr = bars[i];
    const prev = bars[i - 1];
    if (!prev || prev.close <= 0 || !curr || curr.close <= 0) continue;
    const ratio = curr.close / prev.close;

    // Extreme single-session discontinuity (>75% drop or >300% jump) in a split-adjusted chart
    if (ratio < 0.25 || ratio > 4.0) {
      startIdx = i;
      cliffTruncated = true;
      break;
    }

    // Moderate-to-large cliff (>50% drop or >100% jump) immediately after >=3 flat zero-volume bars
    if (ratio < 0.5 || ratio > 2.0) {
      let flatRun = 0;
      for (let k = i - 1; k >= Math.max(0, i - 6); k -= 1) {
        if (isFlatZeroVol(bars[k]) && Math.abs(bars[k].close - prev.close) <= 0.02) {
          flatRun += 1;
        } else {
          break;
        }
      }
      if (flatRun >= 3) {
        startIdx = i;
        cliffTruncated = true;
        break;
      }
    }
  }

  // Trim leading synthetic flat zero-volume carry-forward bars before actual trading starts
  while (
    startIdx < bars.length - 1 &&
    isFlatZeroVol(bars[startIdx]) &&
    Math.abs(bars[startIdx].close - bars[startIdx + 1].close) <= 0.01
  ) {
    startIdx += 1;
  }

  return { startIdx, cliffTruncated };
}

/**
 * Normalizes an UNADJUSTED exchange daily OHLC series (such as official BSE CSV) backwards
 * whenever an Ex-Split or Ex-Bonus single-session cliff occurs (e.g. ₹107.55 -> ₹15.36 on 6:1 bonus).
 * Since Indian exchange circuit limits cap normal single-day drops at 20%, any single-day drop >35%
 * (prev/curr >= 1.54) is normalized retroactively onto the latest post-corporate-action price scale.
 */
export function normalizeUnadjustedExchangeBars<
  T extends { close: number; high?: number; low?: number; open?: number }
>(bars: T[]): T[] {
  if (bars.length < 2) return bars;
  const out = bars.map((b) => ({ ...b }));
  let cumulativeFactor = 1;

  for (let i = out.length - 1; i >= 1; i -= 1) {
    const currClose = bars[i].close;
    const prevClose = bars[i - 1].close;
    if (currClose <= 0 || prevClose <= 0) continue;

    // Compare original unadjusted closes so earlier bars never trigger duplicate factors
    const rawRatio = prevClose / currClose;
    if (rawRatio >= 1.54) {
      // Snap to clean corporate-action ratio (integer or half-integer like 1.5 for 1:2 bonus, 2 for 1:1, 5 for 1:5 split, 7 for 6:1 bonus)
      const nearestHalf = Math.round(rawRatio * 2) / 2;
      const stepFactor =
        nearestHalf >= 1.5 && Math.abs(rawRatio - nearestHalf) / nearestHalf <= 0.22
          ? nearestHalf
          : rawRatio;
      cumulativeFactor *= stepFactor;
    }

    if (cumulativeFactor > 1.01) {
      const target = out[i - 1];
      target.close = round2(target.close / cumulativeFactor);
      if (typeof target.high === 'number' && Number.isFinite(target.high)) {
        target.high = round2(target.high / cumulativeFactor);
      }
      if (typeof target.low === 'number' && Number.isFinite(target.low)) {
        target.low = round2(target.low / cumulativeFactor);
      }
      if (typeof target.open === 'number' && Number.isFinite(target.open)) {
        target.open = round2(target.open / cumulativeFactor);
      }
    }
  }

  return out;
}

/**
 * Reconciles previous close and daily % change against corporate-action splits and stale Yahoo meta fields.
 * Never uses multi-month chartPreviousClose, adjusts unadjusted meta.previousClose on ex-split/ex-bonus days,
 * and rejects absurd >-35% / >+35% fake single-day jumps caused by split-scale mismatches.
 */
export function reconcilePrevCloseAndDayChange(params: {
  currentPrice: number;
  todayIst: string;
  metaPreviousClose?: number | null;
  metaRegularMarketChangePercent?: number | null;
  validBars: Array<{ dateIso: string; close: number }>;
  splits?: PriceSplitEvent[];
}): { prevClose: number; dayChangePct: number } {
  const {
    currentPrice,
    todayIst,
    metaPreviousClose,
    metaRegularMarketChangePercent,
    validBars,
    splits = [],
  } = params;

  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { prevClose: 0, dayChangePct: 0 };
  }

  let lastBeforeTodayClose = 0;
  let lastBarClose = 0;
  let prevBarClose = 0;
  for (const bar of validBars) {
    if (!Number.isFinite(bar.close) || bar.close <= 0) continue;
    prevBarClose = lastBarClose || bar.close;
    lastBarClose = bar.close;
    if (bar.dateIso < todayIst) {
      lastBeforeTodayClose = bar.close;
    }
  }

  const isReasonableDailyScale = (candidate: number): boolean => {
    if (!Number.isFinite(candidate) || candidate <= 0) return false;
    const ratio = currentPrice / candidate;
    return ratio >= 0.65 && ratio <= 1.55;
  };

  // Try adjusting an unadjusted metaPreviousClose if a recent split explains the exact ratio
  const trySplitAdjustPrev = (rawPrev: number): number | null => {
    if (!Number.isFinite(rawPrev) || rawPrev <= 0) return null;
    if (isReasonableDailyScale(rawPrev)) return round2(rawPrev);
    for (const sp of splits) {
      if (sp.factor > 1.05) {
        const divided = rawPrev / sp.factor;
        if (isReasonableDailyScale(divided)) return round2(divided);
        const multiplied = rawPrev * sp.factor;
        if (isReasonableDailyScale(multiplied)) return round2(multiplied);
      }
    }
    return null;
  };

  let prevClose = currentPrice;
  const metaAdj =
    typeof metaPreviousClose === 'number' && metaPreviousClose > 0
      ? trySplitAdjustPrev(metaPreviousClose)
      : null;

  if (metaAdj !== null) {
    prevClose = metaAdj;
  } else if (lastBeforeTodayClose > 0 && isReasonableDailyScale(lastBeforeTodayClose)) {
    prevClose = round2(lastBeforeTodayClose);
  } else if (prevBarClose > 0 && isReasonableDailyScale(prevBarClose)) {
    prevClose = round2(prevBarClose);
  }

  const computedPct =
    prevClose > 0 ? round2(((currentPrice - prevClose) / prevClose) * 100) : 0;

  let dayChangePct = computedPct;
  if (
    typeof metaRegularMarketChangePercent === 'number' &&
    Number.isFinite(metaRegularMarketChangePercent) &&
    Math.abs(metaRegularMarketChangePercent) <= 30
  ) {
    // Trust Yahoo's live % when consistent with our clean prevClose (within ±3% or same direction);
    // otherwise prefer computedPct when Yahoo reports stale 0% or split-distorted jumps.
    if (
      Math.abs(metaRegularMarketChangePercent - computedPct) <= 3.0 ||
      (metaRegularMarketChangePercent !== 0 && prevClose === currentPrice)
    ) {
      dayChangePct = round2(metaRegularMarketChangePercent);
    }
  }

  return { prevClose, dayChangePct };
}

/**
 * Adjusts locked call levels (Entry, SL, Targets, High/Low watermarks) when a stock undergoes
 * a verified Split or Bonus strictly AFTER the call was issued, so Yahoo's retroactively
 * split-adjusted candles & live CMP never trigger a false SL_HIT (-80% fake loss).
 */
export function adjustLockedCallLevelsForSplits<
  T extends {
    calledAt: string;
    entryMin: number;
    entryMax: number;
    entryPriceRef: number;
    stopLoss: number;
    target1: number;
    target2: number;
    highestPriceSinceCall: number;
    lowestPriceSinceCall: number;
  }
>(
  call: T,
  currentPrice: number,
  splits: PriceSplitEvent[]
): { call: T; adjusted: boolean; appliedFactor: number } {
  if (!splits.length || !Number.isFinite(currentPrice) || currentPrice <= 0 || call.entryPriceRef <= 0) {
    return { call, adjusted: false, appliedFactor: 1 };
  }

  const calledMs = Date.parse(call.calledAt);
  if (Number.isNaN(calledMs)) return { call, adjusted: false, appliedFactor: 1 };
  const calledDateIso = unixSecToIstIso(Math.floor(calledMs / 1000));

  const postCallSplits = splits.filter((s) => s.dateIso > calledDateIso && s.factor > 1.05);
  if (postCallSplits.length === 0) {
    return { call, adjusted: false, appliedFactor: 1 };
  }

  const totalFactor = postCallSplits.reduce((acc, s) => acc * s.factor, 1);
  if (!Number.isFinite(totalFactor) || totalFactor <= 1.05) {
    return { call, adjusted: false, appliedFactor: 1 };
  }

  // Only adjust if stored entryPriceRef is STILL on the pre-split scale (prevents double-dividing!)
  // Example: pre-split entry ₹1000, 1:5 split (factor=5), post-split CMP ₹210:
  //   unadjustedRatio = 1000 / 210 = 4.76 -> ratioVsFactor = 4.76 / 5 = 0.952 (clearly pre-split!)
  //   already-adjusted entry ₹200 -> unadjustedRatio = 200 / 210 = 0.95 -> ratioVsFactor = 0.19 (already adjusted!)
  const unadjustedRatio = call.entryPriceRef / currentPrice;
  const ratioVsFactor = unadjustedRatio / totalFactor;
  if (ratioVsFactor < 0.45 || ratioVsFactor > 2.2) {
    return { call, adjusted: false, appliedFactor: 1 };
  }

  const scale = (v: number) => (Number.isFinite(v) && v > 0 ? round2(v / totalFactor) : v);

  return {
    call: {
      ...call,
      entryMin: scale(call.entryMin),
      entryMax: scale(call.entryMax),
      entryPriceRef: scale(call.entryPriceRef),
      stopLoss: scale(call.stopLoss),
      target1: scale(call.target1),
      target2: scale(call.target2),
      highestPriceSinceCall: scale(call.highestPriceSinceCall),
      lowestPriceSinceCall: scale(call.lowestPriceSinceCall),
    },
    adjusted: true,
    appliedFactor: round2(totalFactor),
  };
}
