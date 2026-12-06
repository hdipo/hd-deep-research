/**
 * Central configuration for Locked Calls (Swing 1W–2M & Long Term 1Y+).
 * Rule 8: All limits, intervals, retention days, and cooldowns live here — zero hardcoded magic numbers.
 */

export interface LockedCallsConfig {
  /** Default max OPEN calls allowed per section when STICKY_LIVE_CALLS_ENABLED is ON (default 12). */
  MAX_OPEN_CALLS: number;
  /** Background auto-scan interval in minutes. */
  AUTO_SCAN_INTERVAL_MINUTES: number;
  /** Minimum cooldown between background auto-discovery scans in hours. */
  AUTO_SCAN_NEW_CALL_COOLDOWN_HOURS: number;
  /** Maximum calls accepted in one client->server reconcile batch. */
  RECONCILE_MAX_BATCH: number;
  /** Cooldown days before a recently closed symbol can be re-issued in the same section. */
  RECENT_CLOSED_COOLDOWN_DAYS: number;
  /** Minimum ledger retention days for closed Swing calls. */
  RETENTION_DAYS_SWING: number;
  /** Minimum ledger retention days for closed Long Term calls. */
  RETENTION_DAYS_LONG_TERM: number;
  /** Legacy (flag OFF) base/max live slots kept untouched for backward compatibility. */
  LEGACY_BASE_LIVE_SLOTS_SWING: number;
  LEGACY_MAX_LIVE_SLOTS_SWING: number;
  LEGACY_BASE_LIVE_SLOTS_LONG_TERM: number;
  LEGACY_MAX_LIVE_SLOTS_LONG_TERM: number;
  // PART 5: STRICT PICKS (flag STRICT_PICKS_ENABLED)
  /** Minimum daily turnover in INR Crores for Strict Picks liquidity gate (default 20 Cr). */
  STRICT_MIN_TURNOVER_CR: number;
  /** Flat intraday high-low tolerance (%) for circuit lock detection. */
  STRICT_CIRCUIT_FLAT_RANGE_PCT: number;
  /** Minimum move (%) combined with flat high-low to treat stock as circuit-locked. */
  STRICT_CIRCUIT_MIN_MOVE_PCT: number;
  /** Extreme single-day absolute move (%) treated as circuit-locked. */
  STRICT_CIRCUIT_EXTREME_MOVE_PCT: number;
  /** Quality gate: minimum RSI(14) (default 45). */
  STRICT_RSI_MIN: number;
  /** Quality gate: maximum RSI(14) (default 65). */
  STRICT_RSI_MAX: number;
  /** Quality gate: max distance from 20 EMA in % (default 3%). */
  STRICT_MAX_DIST_20EMA_PCT: number;
  /** Quality gate: minimum Risk:Reward ratio (default 2.0 => 1:2). */
  STRICT_MIN_RR: number;
  /** Daily cap on TOP new calls per day (default 3). */
  STRICT_DAILY_TOP_NEW_CALLS: number;
  /** Divisor applied to daily new calls cap when Nifty is below 50 EMA (default 2 => halved). */
  STRICT_BELOW_NIFTY_50EMA_DIVISOR: number;
  /** Total combined OPEN calls cap across Long Term + Swing (default 10). */
  STRICT_MAX_TOTAL_OPEN_COMBINED: number;
  /** Max OPEN calls allowed in any single sector (default 2). */
  STRICT_MAX_OPEN_PER_SECTOR: number;
  // PART 6: HEALTH LABEL (flag HEALTH_LABEL_ENABLED)
  /** RSI threshold below which RSI is considered bearish (paired with MACD < 0). */
  HEALTH_RSI_BEARISH_BELOW: number;
  /** Price-SL gap threshold as % of initial risk (entry - SL); below 25% triggers risk-gap flag. */
  HEALTH_PRICE_SL_GAP_MIN_RISK_PCT: number;
  /** Number of consecutive trading days a new raw label must persist before label changes (default 2). */
  HEALTH_CONSECUTIVE_DAYS_TO_CHANGE: number;
  /** Minimum flags for WATCH label (default 1). */
  HEALTH_WATCH_MIN_FLAGS: number;
  /** Minimum flags for WARNING label (default 2). */
  HEALTH_WARNING_MIN_FLAGS: number;
  /** Minimum flags for EXIT SUGGESTED label (default 4). */
  HEALTH_EXIT_MIN_FLAGS: number;
  /** Max daily label history records stored per call. */
  HEALTH_HISTORY_MAX_ENTRIES: number;
  // PART 7: LONG REPORT/CARD DISPLAY (flag REPORT_V2_ENABLED, display only)
  /** Percent above entryMax treated as chase limit (above this => ENTRY MISSED). */
  REPORT_V2_CHASE_LIMIT_PCT_ABOVE_MAX: number;
  /** Default capital (INR) for interactive Qty Guide display. */
  REPORT_V2_QTY_DEFAULT_CAPITAL_INR: number;
  /** Default risk (%) per trade for interactive Qty Guide display. */
  REPORT_V2_QTY_DEFAULT_RISK_PCT: number;
  /** Next review interval in days for Long Term calls. */
  REPORT_V2_REVIEW_INTERVAL_DAYS_LONG: number;
  /** Next review interval in days for Swing calls. */
  REPORT_V2_REVIEW_INTERVAL_DAYS_SWING: number;
}

function parsePositiveIntEnv(envVal: string | undefined, fallback: number, min = 1, max = 100): number {
  if (!envVal) return fallback;
  const n = Number(envVal.trim());
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    return fallback;
  }
  return n;
}

export const DEFAULT_LOCKED_CALLS_CONFIG: Readonly<LockedCallsConfig> = Object.freeze({
  MAX_OPEN_CALLS: 12,
  AUTO_SCAN_INTERVAL_MINUTES: 60,
  AUTO_SCAN_NEW_CALL_COOLDOWN_HOURS: 6,
  RECONCILE_MAX_BATCH: 20,
  RECENT_CLOSED_COOLDOWN_DAYS: 14,
  RETENTION_DAYS_SWING: 90,
  RETENTION_DAYS_LONG_TERM: 365,
  LEGACY_BASE_LIVE_SLOTS_SWING: 4,
  LEGACY_MAX_LIVE_SLOTS_SWING: 8,
  LEGACY_BASE_LIVE_SLOTS_LONG_TERM: 8,
  LEGACY_MAX_LIVE_SLOTS_LONG_TERM: 12,
  STRICT_MIN_TURNOVER_CR: 20,
  STRICT_CIRCUIT_FLAT_RANGE_PCT: 0.1,
  STRICT_CIRCUIT_MIN_MOVE_PCT: 4.8,
  STRICT_CIRCUIT_EXTREME_MOVE_PCT: 19.5,
  STRICT_RSI_MIN: 45,
  STRICT_RSI_MAX: 65,
  STRICT_MAX_DIST_20EMA_PCT: 3.0,
  STRICT_MIN_RR: 2.0,
  STRICT_DAILY_TOP_NEW_CALLS: 3,
  STRICT_BELOW_NIFTY_50EMA_DIVISOR: 2,
  STRICT_MAX_TOTAL_OPEN_COMBINED: 10,
  STRICT_MAX_OPEN_PER_SECTOR: 2,
  HEALTH_RSI_BEARISH_BELOW: 45,
  HEALTH_PRICE_SL_GAP_MIN_RISK_PCT: 25,
  HEALTH_CONSECUTIVE_DAYS_TO_CHANGE: 2,
  HEALTH_WATCH_MIN_FLAGS: 1,
  HEALTH_WARNING_MIN_FLAGS: 2,
  HEALTH_EXIT_MIN_FLAGS: 4,
  HEALTH_HISTORY_MAX_ENTRIES: 30,
  REPORT_V2_CHASE_LIMIT_PCT_ABOVE_MAX: 2.0,
  REPORT_V2_QTY_DEFAULT_CAPITAL_INR: 100000,
  REPORT_V2_QTY_DEFAULT_RISK_PCT: 1.0,
  REPORT_V2_REVIEW_INTERVAL_DAYS_LONG: 30,
  REPORT_V2_REVIEW_INTERVAL_DAYS_SWING: 7,
});

export function getLockedCallsConfig(
  overrides?: Partial<LockedCallsConfig>,
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): LockedCallsConfig {
  const maxOpenFromEnv = parsePositiveIntEnv(
    env.LOCKED_MAX_OPEN_CALLS,
    DEFAULT_LOCKED_CALLS_CONFIG.MAX_OPEN_CALLS,
    1,
    50
  );
  const strictMaxTotalOpenFromEnv = parsePositiveIntEnv(
    env.STRICT_PICKS_MAX_TOTAL_OPEN,
    DEFAULT_LOCKED_CALLS_CONFIG.STRICT_MAX_TOTAL_OPEN_COMBINED,
    1,
    50
  );
  return {
    ...DEFAULT_LOCKED_CALLS_CONFIG,
    MAX_OPEN_CALLS: maxOpenFromEnv,
    STRICT_MAX_TOTAL_OPEN_COMBINED: strictMaxTotalOpenFromEnv,
    ...(overrides || {}),
  };
}
