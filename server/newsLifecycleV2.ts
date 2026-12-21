// ============================================================================
// PART 2 — NEWS DESK LIFECYCLE V2 (Flag-Gated, Default OFF)
// - Feature flags: WATCHLIST_VISIBLE_ENABLED, ENTRY_ONLY_LEDGER_ENABLED, WAIT_LIST_1DAY_ENABLED
// - news_wait_1d ({tradeDate}_{SYMBOL}) with IST 09:15 expiry & NSE holiday calendar fallback alert
// - Easy Hinglish reject reason config (numbers from NEWS_DESK_CONFIG, never hardcoded)
// - Entry-only 90-day ledger filter + Accuracy = TARGET_HIT / triggered
// - Lifecycle card guidance text (server IST clock, phone time ignored)
// - Anonymous debug counters (7-day TTL, zero stock names/symbols)
// ============================================================================

import {
  NEWS_DESK_CONFIG,
  addCalendarDaysIso,
  formatIstMinutes24h,
  getIstClock,
  isNseHolidayCalendarLoaded,
  isNseTradingDay,
  parseIstDateTimeToUtcMs,
  type NewsDeskQuantConfig,
} from './newsDeskConfig.ts';
import type {
  NewsDebugCounterRecord,
  NewsIntradayCall,
  NewsLedgerMetrics,
  NewsWaitItem,
  NewsWaitReasonCode,
  NewsWaitStage,
} from '../src/types.ts';

export const CALL_REMOVED_CANCEL_ORDER_MESSAGE =
  'Entry nahi hui, call hata di gayi. Order lagaya tha to cancel karo.';

// ----------------------------------------------------------------------------
// Feature Flags (STRICTLY DEFAULT OFF = false)
// ----------------------------------------------------------------------------
export function isWatchlistVisibleEnabled(
  envValue: string | undefined = process.env.WATCHLIST_VISIBLE_ENABLED
): boolean {
  return String(envValue || '').trim().toLowerCase() === 'true';
}

export function isEntryOnlyLedgerEnabled(
  envValue: string | undefined = process.env.ENTRY_ONLY_LEDGER_ENABLED
): boolean {
  return String(envValue || '').trim().toLowerCase() === 'true';
}

export function isWaitList1DayEnabled(
  envValue: string | undefined = process.env.WAIT_LIST_1DAY_ENABLED
): boolean {
  return String(envValue || '').trim().toLowerCase() === 'true';
}

// ----------------------------------------------------------------------------
// 2j) Central Hinglish Reject / Wait Reason Config (zero hardcoded thresholds)
// ----------------------------------------------------------------------------
export function buildRejectReasonHinglishMap(
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): Record<NewsWaitReasonCode, string> {
  const nightStart = formatIstMinutes24h(cfg.NIGHT_INGEST_START_MIN);
  const morningCut = formatIstMinutes24h(cfg.MORNING_NEWS_CUTOFF_MIN);
  const fallbackTime = formatIstMinutes24h(cfg.FALLBACK_LOCK_MIN);
  const entryEnd = formatIstMinutes24h(cfg.ENTRY_WINDOW_END_MIN);

  return {
    OUTSIDE_WINDOW: `News subah ke samay window (${nightStart}–${morningCut} IST) ke bahar aayi, isliye aaj call nahi bani.`,
    UNVERIFIED_OR_NOISE: 'News verified category ya clear impact me nahi aayi, isliye aaj entry nahi.',
    SELL_NON_FNO: 'Cash-only stock par SELL allowed nahi (SELL sirf F&O stocks par), isliye aaj entry nahi.',
    LOW_SCORE: `News score ${cfg.MIN_NEWS_SCORE}/10 se kam tha, isliye aaj entry nahi.`,
    DUPLICATE_STORY: 'Yehi news ya stock pehle hi process ho chuka hai, duplicate avoid kiya gaya.',
    STAGE1_CAP: `Subah ke top ${cfg.STAGE1_MAX_DRAFTS} shortlist ke bahar raha, isliye aaj entry nahi.`,
    MORNING_CAP: `Subah ke top ${cfg.MORNING_MAX_LOCKED} lock limit ke bahar raha, isliye aaj entry nahi.`,
    MARKET_REGIME_GUARD: `Market guard active tha (Nifty gap < ${cfg.MARKET_FILTER_MIN_NIFTY_GAP_PCT}% ya India VIX > ${cfg.MARKET_FILTER_MAX_INDIA_VIX}), isliye BUY roka gaya.`,
    SAFETY_SURVEILLANCE: 'Stock ASM/GSM, T2T ya circuit-lock me tha, safety ke liye aaj entry nahi.',
    LOW_LIQUIDITY: `Daily turnover ₹${cfg.MIN_TURNOVER_SKIP_CR} Cr minimum se kam tha, liquidity guard me ruk gaya.`,
    PRICED_IN: `Stock pehle hi news ki direction me chal chuka tha (${cfg.PRICED_IN_GAP_ATR_MULT}x ATR / ${cfg.TEN_DAY_LOOKBACK_DAYS}-din guard), chase nahi kiya.`,
    NEWS_IGNORED: `News ke baad price ulta chala (${Math.abs(cfg.NEWS_IGNORED_DROP_PCT)}%+ opposite move), isliye entry nahi.`,
    LEVELS_OR_RR_FAILED: `5m exhaustion, path-clear ya R:R (trigger >= 1:${cfg.MIN_REAL_RR}, limit >= 1:${cfg.MIN_LIMIT_REAL_RR}) pura nahi hua, isliye call lock nahi hui.`,
    DATA_MISSING: 'Zaroori 09:15–09:20 5m candle, ATR ya price data nahi mila, bina data ke call nahi banayi.',
    FALLBACK_NOT_LOCKED: `${fallbackTime} IST tak call lock nahi ho payi, isliye active list se hata di gayi.`,
    MISSED_MOVE: `Price SL-Limit buffer (±${cfg.SL_LIMIT_BUFFER_ATR_MULT}x ATR) ke bahar nikal gaya, chase nahi kiya.`,
    NOT_TRIGGERED: `Entry window (${formatIstMinutes24h(cfg.ENTRY_WINDOW_START_MIN)}–${entryEnd} IST) me SL-Limit trigger nahi hua (OUT_OF_RANGE / SKIPPED_CAP / KILL_SWITCH).`,
    CROSS_TAB_DUPLICATE: 'Stock aaj ki Morning list me pehle se tha, duplicate nahi banaya.',
    OTHER: 'Filter shart poori nahi hui, isliye aaj entry nahi.',
  };
}

export const NEWS_REJECT_HINGLISH_CONFIG: Readonly<Record<NewsWaitReasonCode, string>> =
  buildRejectReasonHinglishMap(NEWS_DESK_CONFIG);

function extractShortNumbersSuffix(rawReason: string): string {
  const cleaned = String(rawReason || '').trim();
  const matches = cleaned.match(/(?:₹\s*[\d,.]+(?:\s*Cr)?|[+-]?[\d.]+\s*%|[\d.]+\s*[×x]\s*ATR|score\s*[\d.]+|R:R\s*[\d.:]+)/gi);
  if (!matches || matches.length === 0) return '';
  const unique = Array.from(new Set(matches.map((m) => m.trim()))).slice(0, 3);
  return unique.length > 0 ? ` (${unique.join(', ')})` : '';
}

export function classifyRejectReasonToWaitInfo(
  rawReason: string,
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): { reasonCode: NewsWaitReasonCode; reasonText: string } {
  const r = String(rawReason || '').trim();
  const templates = buildRejectReasonHinglishMap(cfg);
  let code: NewsWaitReasonCode = 'OTHER';

  if (/Outside morning news window/i.test(r)) code = 'OUTSIDE_WINDOW';
  else if (/Cross-tab guard/i.test(r)) code = 'CROSS_TAB_DUPLICATE';
  else if (/Duplicate news story|Duplicate stock\/story/i.test(r)) code = 'DUPLICATE_STORY';
  else if (/SELL blocked on cash-only/i.test(r)) code = 'SELL_NON_FNO';
  else if (/Score\s+[\d.]+\s*<|Score\s*<|Live score\s*</i.test(r)) code = 'LOW_SCORE';
  else if (/Outside Stage 1|shortlist cap/i.test(r)) code = 'STAGE1_CAP';
  else if (/top-10|top-4|morning lock cap|Exceeded morning|Sector cap reached/i.test(r)) code = 'MORNING_CAP';
  else if (/Market Regime Guard/i.test(r)) code = 'MARKET_REGIME_GUARD';
  else if (/ASM\/GSM|T2T|circuit-locked/i.test(r)) code = 'SAFETY_SURVEILLANCE';
  else if (/Daily turnover/i.test(r)) code = 'LOW_LIQUIDITY';
  else if (/PRICED_IN|already moved|already dropped|partly priced/i.test(r)) code = 'PRICED_IN';
  else if (/NEWS_IGNORED/i.test(r)) code = 'NEWS_IGNORED';
  else if (/5m Exhaustion|path-clear|R:R|intraday levels|Live levels|Limit fill R:R/i.test(r)) code = 'LEVELS_OR_RR_FAILED';
  else if (/DATA_MISSING|Missing required|Missing completed/i.test(r)) code = 'DATA_MISSING';
  else if (/09:16 cleanup|09:23 cleanup|not locked in|lock window miss/i.test(r)) code = 'FALLBACK_NOT_LOCKED';
  else if (/Trigger chase guard|spike already covered|MISSED_MOVE|MISSED_GAP_PAST_LIMIT/i.test(r)) code = 'MISSED_MOVE';
  else if (/was not triggered|never triggered|NOT_TRIGGERED|OUT_OF_RANGE|SKIPPED_KILL_SWITCH|SKIPPED_CAP/i.test(r)) code = 'NOT_TRIGGERED';
  else if (/AI_UNVERIFIED|AI_FILTER|verified category|rumor|board meeting|filler|unverified|no clear/i.test(r)) {
    code = 'UNVERIFIED_OR_NOISE';
  }

  const suffix = extractShortNumbersSuffix(r);
  return {
    reasonCode: code,
    reasonText: `${templates[code]}${suffix}`,
  };
}

// ----------------------------------------------------------------------------
// 2g) IST expiresAt calculator with NSE holiday calendar + Mon-Fri fallback alert
// ----------------------------------------------------------------------------
export function getNextTradingDayWithAlertV2(
  dateIso: string,
  options?: {
    customHolidays?: ReadonlySet<string>;
    onCalendarAlert?: (message: string) => void;
  }
): { nextTradingDay: string; usedMonFriFallback: boolean; alertMessage?: string } {
  let cursor = addCalendarDaysIso(dateIso, 1);
  let alerted = false;
  let alertMessage: string | undefined;

  for (let i = 0; i < 20; i += 1) {
    const year = Number(cursor.slice(0, 4));
    const hasCalendar = Boolean(options?.customHolidays) || isNseHolidayCalendarLoaded(year);
    if (!hasCalendar && !alerted) {
      alerted = true;
      alertMessage = `[NEWS_CALENDAR_ALERT] NSE holiday calendar missing for year ${year}; falling back to next Mon–Fri weekday.`;
      if (options?.onCalendarAlert) {
        options.onCalendarAlert(alertMessage);
      } else {
        console.warn(alertMessage);
      }
    }

    if (hasCalendar) {
      if (isNseTradingDay(cursor, options?.customHolidays)) {
        return { nextTradingDay: cursor, usedMonFriFallback: alerted, alertMessage };
      }
    } else {
      const [y, m, d] = cursor.split('-').map(Number);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      if (dow !== 0 && dow !== 6) {
        return { nextTradingDay: cursor, usedMonFriFallback: true, alertMessage };
      }
    }
    cursor = addCalendarDaysIso(cursor, 1);
  }

  return { nextTradingDay: cursor, usedMonFriFallback: alerted, alertMessage };
}

/**
 * Computes exact IST `expiresAt` ISO string for `news_wait_1d`:
 * - Night filter reject (stage NIGHT / STAGE1 and removed before 09:16 IST on tradeDate)
 *   => tradeDate 09:15 IST
 * - Pre-open / entry-window / Live / removed at or after 09:16 IST
 *   => NEXT NSE trading day 09:15 IST (via holiday calendar, Mon-Fri + alert log if year missing)
 */
export function computeWaitExpiresAtIstV2(params: {
  tradeDate: string;
  stage: NewsWaitStage;
  removedAtMs: number;
  customHolidays?: ReadonlySet<string>;
  onCalendarAlert?: (message: string) => void;
  config?: NewsDeskQuantConfig;
}): { expiresAtIso: string; expiryDateIso: string; usedMonFriFallback: boolean; alertMessage?: string } {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const removedIst = getIstClock(params.removedAtMs);
  const isPost0916OnTradeDate =
    removedIst.dateIso === params.tradeDate &&
    removedIst.minutesOfDay >= cfg.FALLBACK_LOCK_MIN;

  const isNightFilterReject =
    (params.stage === 'NIGHT' || params.stage === 'STAGE1') && !isPost0916OnTradeDate;

  if (isNightFilterReject) {
    const expMs = parseIstDateTimeToUtcMs(
      params.tradeDate,
      cfg.WAIT_LIST_EXPIRY_IST_HOUR,
      cfg.WAIT_LIST_EXPIRY_IST_MIN,
      0
    );
    return {
      expiresAtIso: new Date(expMs).toISOString(),
      expiryDateIso: params.tradeDate,
      usedMonFriFallback: false,
    };
  }

  const nextRes = getNextTradingDayWithAlertV2(params.tradeDate, {
    customHolidays: params.customHolidays,
    onCalendarAlert: params.onCalendarAlert,
  });
  const expMs = parseIstDateTimeToUtcMs(
    nextRes.nextTradingDay,
    cfg.WAIT_LIST_EXPIRY_IST_HOUR,
    cfg.WAIT_LIST_EXPIRY_IST_MIN,
    0
  );
  return {
    expiresAtIso: new Date(expMs).toISOString(),
    expiryDateIso: nextRes.nextTradingDay,
    usedMonFriFallback: nextRes.usedMonFriFallback,
    alertMessage: nextRes.alertMessage,
  };
}

export function makeNewsWaitDocId(tradeDate: string, symbol: string): string {
  const cleanSym =
    String(symbol || 'UNKNOWN')
      .trim()
      .toUpperCase()
      .replace(/\.(NS|BO)$/i, '')
      .replace(/[^A-Z0-9&-]/g, '') || 'UNKNOWN';
  return `${tradeDate}_${cleanSym}`;
}

/**
 * Strictly filters `news_wait_1d` items using SERVER IST UTC time (`expiresAt > serverNowUtcMs`).
 * Phone/client clock is never trusted; even if Firestore TTL deletion lags, expired items never appear.
 */
export function filterActiveWaitItemsServerIstV2(
  items: ReadonlyArray<NewsWaitItem>,
  serverNowUtcMs: number
): NewsWaitItem[] {
  return items
    .filter((item) => {
      const expMs = Date.parse(item.expiresAt);
      return Number.isFinite(expMs) && expMs > serverNowUtcMs;
    })
    .sort((a, b) => Date.parse(b.removedAt) - Date.parse(a.removedAt));
}

// ----------------------------------------------------------------------------
// 2c) Lifecycle Card Status Text (Server IST clock)
// ----------------------------------------------------------------------------
export function getLifecycleCardGuidanceTextV2(params: {
  call: Pick<NewsIntradayCall, 'status' | 'triggeredAt' | 'source'>;
  serverMinutesIst: number;
  config?: NewsDeskQuantConfig;
}): string | null {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const { call, serverMinutesIst } = params;

  if (call.status === 'WATCHLIST') {
    return 'Pending 09:20 — 09:15–09:20 5m candle complete hote hi 09:20 IST par SL-Limit levels lock honge.';
  }

  if (call.status === 'TRIGGERED') {
    if (call.triggeredAt) {
      const ms = Date.parse(call.triggeredAt);
      if (Number.isFinite(ms)) {
        const ist = getIstClock(ms);
        const hh = String(ist.hour).padStart(2, '0');
        const mm = String(ist.minute).padStart(2, '0');
        return `STRONG ENTRY ✓ ${hh}:${mm}`;
      }
    }
    return 'STRONG ENTRY ✓';
  }

  if (call.status === 'PENDING') {
    if (serverMinutesIst < cfg.ENTRY_WINDOW_START_MIN) {
      return `09:20 IST par SL-Limit levels lock honge (${formatIstMinutes24h(cfg.ENTRY_WINDOW_START_MIN)}–${formatIstMinutes24h(cfg.ENTRY_WINDOW_END_MIN)} window).`;
    }
    if (
      serverMinutesIst >= cfg.ENTRY_WINDOW_START_MIN &&
      serverMinutesIst < cfg.ENTRY_WINDOW_END_MIN
    ) {
      return `SL-Limit Entry Window (${formatIstMinutes24h(cfg.ENTRY_WINDOW_START_MIN)}–${formatIstMinutes24h(cfg.ENTRY_WINDOW_END_MIN)} IST) active hai — Set & Forget order lagao.`;
    }
  }

  return null;
}

// ----------------------------------------------------------------------------
// 2e) Entry-Only 90-Day Ledger Filter & Accuracy = TARGET_HIT / triggered
// ----------------------------------------------------------------------------
const ENTRY_ONLY_FINAL_STATUSES = new Set<NewsIntradayCall['status']>([
  'TARGET_HIT',
  'SL_HIT',
  'CLOSED_1515',
]);

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function isEligibleEntryOnlyLedgerCallV2(call: NewsIntradayCall): boolean {
  if (!ENTRY_ONLY_FINAL_STATUSES.has(call.status)) return false;
  // If triggeredAt is explicitly empty string or null on a non-triggered item, guard against it
  if (call.triggeredAt === null) return false;
  return true;
}

export function filterEntryOnlyClosedLedgerV2(
  calls: ReadonlyArray<NewsIntradayCall>
): NewsIntradayCall[] {
  return calls
    .filter(isEligibleEntryOnlyLedgerCallV2)
    .sort((a, b) => {
      if (a.tradeDate !== b.tradeDate) return b.tradeDate.localeCompare(a.tradeDate);
      return Date.parse(b.exitTime || b.updatedAt) - Date.parse(a.exitTime || a.updatedAt);
    });
}

/**
 * Entry-only ledger metrics (Part 2e):
 * - Includes ONLY triggered calls with final status (TARGET_HIT, SL_HIT, CLOSED_1515).
 * - Accuracy = TARGET_HIT / triggered (reported in rawAccuracyPct and sample-gated winRate).
 */
export function computeEntryOnlyLedgerMetricsV2(
  calls: ReadonlyArray<NewsIntradayCall>,
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): NewsLedgerMetrics {
  const triggeredDecided = calls.filter(isEligibleEntryOnlyLedgerCallV2);
  const triggeredCount = triggeredDecided.length;
  const targetHitCount = triggeredDecided.filter((c) => c.status === 'TARGET_HIT').length;
  const slHitCount = triggeredDecided.filter((c) => c.status === 'SL_HIT').length;
  const closed1515Count = triggeredDecided.filter((c) => c.status === 'CLOSED_1515').length;

  const winsCount = targetHitCount;
  const lossesCount = triggeredCount - targetHitCount;

  const rrSamples = triggeredDecided
    .map((c) => c.rr)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const avgRR =
    rrSamples.length > 0
      ? r2(rrSamples.reduce((acc, v) => acc + v, 0) / rrSamples.length)
      : null;

  const resolveCostR = (c: NewsIntradayCall): number =>
    typeof c.costR === 'number' && Number.isFinite(c.costR) && c.costR > 0
      ? c.costR
      : c.tag === 'LOW LIQUIDITY'
        ? cfg.COST_R_LOW_LIQUIDITY
        : cfg.COST_R_LIQUID;

  const avgCostR =
    triggeredCount > 0
      ? r2(triggeredDecided.reduce((acc, c) => acc + resolveCostR(c), 0) / triggeredCount)
      : cfg.COST_R;

  const breakEvenWinRate =
    avgRR !== null ? r2(((1 + avgCostR) / (1 + avgRR)) * 100) : null;

  const netRValues = triggeredDecided.map((c) => {
    const cCost = resolveCostR(c);
    if (typeof c.netR === 'number' && Number.isFinite(c.netR)) return c.netR;
    if (typeof c.grossR === 'number' && Number.isFinite(c.grossR)) return r2(c.grossR - cCost);
    if (c.status === 'TARGET_HIT' && typeof c.rr === 'number') return r2(c.rr - cCost);
    if (c.status === 'SL_HIT') return r2(-1 - cCost);
    return r2(-cCost);
  });

  const netR = r2(netRValues.reduce((acc, v) => acc + v, 0));
  const avgR = triggeredCount > 0 ? r2(netR / triggeredCount) : null;

  const rawAccuracyPct = triggeredCount > 0 ? r2((targetHitCount / triggeredCount) * 100) : null;
  const hasEnoughSample = triggeredCount >= cfg.MIN_WINRATE_SAMPLE_SIZE;
  const winRate = hasEnoughSample ? rawAccuracyPct : null;
  const accuracyLabel = hasEnoughSample
    ? `Accuracy ${Math.round(winRate as number)}% (${targetHitCount}/${triggeredCount})`
    : 'Insufficient data';

  const skipCounts = {
    outOfRange: calls.filter((c) => c.status === 'OUT_OF_RANGE').length,
    skippedCap: calls.filter((c) => c.status === 'SKIPPED_CAP').length,
    skippedKillSwitch: calls.filter((c) => c.status === 'SKIPPED_KILL_SWITCH').length,
    slTouchedPreEntry: calls.filter((c) => c.status === 'SL_TOUCHED_PRE_ENTRY').length,
    targetTouchedPreEntry: calls.filter((c) => c.status === 'TARGET_TOUCHED_PRE_ENTRY').length,
    circuitAtEntry: calls.filter((c) => c.status === 'CIRCUIT_AT_ENTRY').length,
    rrFailedAtEntry: calls.filter((c) => c.status === 'RR_FAILED_AT_ENTRY').length,
    dataMissingAtEntry: calls.filter((c) => c.status === 'DATA_MISSING_AT_ENTRY').length,
    totalSkipped: 0,
  };
  skipCounts.totalSkipped =
    skipCounts.outOfRange +
    skipCounts.skippedCap +
    skipCounts.skippedKillSwitch +
    skipCounts.slTouchedPreEntry +
    skipCounts.targetTouchedPreEntry +
    skipCounts.circuitAtEntry +
    skipCounts.rrFailedAtEntry +
    skipCounts.dataMissingAtEntry;

  return {
    decidedCount: triggeredCount,
    triggeredCount,
    winsCount,
    lossesCount,
    targetHitCount,
    slHitCount,
    closed1515Count,
    accuracyLabel,
    winRate,
    rawAccuracyPct,
    avgRR,
    avgR,
    netR,
    breakEvenWinRate,
    costR: avgCostR,
    skipCounts,
  };
}

// ----------------------------------------------------------------------------
// 2i) Anonymous Debug Counter Helper (7-day TTL, ZERO stock names/symbols)
// ----------------------------------------------------------------------------
export function createEmptyDebugCounterRecordV2(
  tradeDate: string,
  nowUtcMs: number,
  cfg: NewsDeskQuantConfig = NEWS_DESK_CONFIG
): NewsDebugCounterRecord {
  const ttlMs = cfg.DEBUG_COUNTER_TTL_DAYS * 24 * 60 * 60 * 1000;
  return {
    tradeDate,
    newsAayi: 0,
    callBani: 0,
    entryHui: 0,
    kaaranWiseGinti: {},
    updatedAt: new Date(nowUtcMs).toISOString(),
    expiresAt: new Date(nowUtcMs + ttlMs).toISOString(),
  };
}
