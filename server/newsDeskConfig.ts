// ============================================================================
// HD DEEP RESEARCH — CENTRAL NEWS DESK CONFIG & NSE HOLIDAY CALENDAR (v3.2)
// All thresholds, IST windows, NSE trading calendar, and F&O eligibility live here.
// ============================================================================

export interface NewsDeskQuantConfig {
  // === MASTER SPEC v3.2: IST TIME WINDOWS (minutes from 00:00 IST) ===
  SPEC_VERSION: string; // '3.2'
  LIVE_NEWS_ENABLED: boolean; // false in v3.2 (Live tab & Live 09:30-14:30 entries disabled)
  NIGHT_INGEST_START_MIN: number; // 15:30 IST (930)
  MORNING_NEWS_CUTOFF_MIN: number; // 08:45 IST (525)
  STAGE1_DRAFT_START_MIN: number; // 08:45 IST (525)
  STAGE1_DRAFT_END_MIN: number; // 09:10 IST (550)
  STAGE2_LOCK_START_MIN: number; // 09:12 IST (552) — after NSE 09:10-09:12 matching
  STAGE2_LOCK_END_MIN: number; // 09:14 IST (554)
  FALLBACK_LOCK_MIN: number; // 09:15 IST (555) — market open fallback if 09:12–09:14 missed
  ENTRY_WINDOW_START_MIN: number; // 09:15 IST (555) — immediate at market open (no 09:20 wait)
  ENTRY_CHECK_GRACE_SEC: number; // 0 (no 09:20 single-shot grace; Static Entry Range active 09:15–15:15)
  ENTRY_WINDOW_END_MIN: number; // 15:15 IST (915) — Static Entry Range active until hard exit
  LIVE_INGEST_START_MIN: number; // 08:45 IST (525)
  LIVE_ENTRY_START_MIN: number; // 09:30 IST (570)
  LIVE_ENTRY_END_MIN: number; // 14:30 IST (870)
  HARD_EXIT_MIN: number; // 15:15 IST (915) — open TRIGGERED becomes CLOSED_1515
  CALL_EXPIRE_MIN: number; // 15:30 IST (930)
  NIGHTLY_CLOSER_IST_HOUR: number; // 16:05 IST post-close audit
  NIGHTLY_CLOSER_IST_MIN: number;
  NIGHT_INGEST_INTERVAL_MIN: number; // Every 15 min night ingest
  MARKET_BAR_INTERVAL_MIN: number; // 5-min execution bars

  // === CAPS, CATEGORIES & SCORING ===
  WATCHLIST_RANK: number; // 999 (overwritten to 1..4 at 09:14 Stage 2 final lock)
  STAGE1_MAX_DRAFTS: number; // Top 15 drafts
  MORNING_MAX_LOCKED: number; // Top 4 final ranked static calls locked by 09:14 IST (1->1, 2->2, max 4)
  LIVE_MAX_DAILY_CALLS: number; // Disabled when LIVE_NEWS_ENABLED=false
  DAY_MAX_OPEN_TRADES: number; // v3.2: Max 4 filled trades/day at 09:20 (rank order)
  DAY_MAX_OPEN_RISK_PCT: number; // v3.2: Total open risk <= 2.0% capital
  DAY_MAX_TRADES_PER_SECTOR: number; // v3.2: Max 2 trades from the same sector
  SUGGESTED_MAX_DAILY_TRADES: number; // Max 4 trades/day
  VERIFIED_CATEGORIES_COUNT: number; // 7 official verified categories
  SCORE_MAX_FRESHNESS: number; // 2.5 max freshness weight
  SCORE_MAX_SURPRISE: number; // 2.5 max surprise weight
  SCORE_MAX_EARNINGS_IMPACT: number; // 3.0 max earnings impact weight
  SCORE_MAX_SECTOR_TAILWIND: number; // 2.0 max sector tailwind weight
  SCORE_MAX_TOTAL: number; // 10 total max score
  MIN_NEWS_SCORE: number; // < 6.0 = skip
  PARTLY_PRICED_MIN_SCORE: number; // 1-2x ATR 10-day move requires score >= 8.0
  TEN_DAY_LOOKBACK_DAYS: number; // 10-day prior move lookback

  // === CORPORATE ACTION THRESHOLDS (Section 4) ===
  BUYBACK_MIN_PREMIUM_PCT: number; // >= 15% premium over CMP (Tender Offer only)
  SPECIAL_DIVIDEND_MIN_YIELD_PCT: number; // >= 3% yield

  // === MARKET REGIME, LIQUIDITY & SAFETY GUARDS (Section 6) ===
  MARKET_FILTER_ENABLED: boolean;
  MARKET_FILTER_MIN_NIFTY_GAP_PCT: number; // < -0.8% => skip all BUY
  MARKET_FILTER_NIFTY_GAP_UP_PCT: number; // > +0.8% => SELL qtyGuide half
  MARKET_FILTER_MAX_INDIA_VIX: number; // > 20 => skip all BUY
  MIN_TURNOVER_SKIP_CR: number; // < Rs 10 Cr => SKIP
  MIN_DAILY_TURNOVER_CR: number; // Rs 10-50 Cr => LOW LIQUIDITY tag; >= 50 Cr => LIQUID
  CIRCUIT_LOCK_MIN_MOVE_PCT: number; // Flat OHLC >= 4.9% => SKIP

  // === PRICED-IN & 10-DAY IMPACT GUARDS (Section 6) ===
  PRICED_IN_GAP_ATR_MULT: number; // abs(PreOpenGap%) >= 1.2 x ATR% => PRICED_IN skip
  NEWS_IGNORED_DROP_PCT: number; // BUY gap <= -1.0% or SELL gap >= +1.0% => NEWS_IGNORED skip
  TEN_DAY_IMPACT_LEFT_MAX_ATR: number; // < 1.0x ATR => IMPACT_LEFT
  TEN_DAY_PARTLY_PRICED_MAX_ATR: number; // 1.0..2.0x ATR => PARTLY_PRICED (score >= 8.0, half qty)
  POST_NEWS_MOVE_MAX_ATR: number; // > 0.6x ATR post-news move => PRICED_IN skip
  SELL_ALREADY_DROPPED_MAX_ATR: number; // >= 2.0x ATR prior drop on SELL => skip (bounce risk)

  // === LEVELS & MATH (Section 7 — 1 Entry + 1 SL + 1 Target) ===
  TICK_SIZE: number; // 0.05 INR
  ENTRY_ATR_OFFSET_MULT: number; // Entry = PreOpen +/- 0.1 x ATR14
  RISK_BASE_ATR_MULT: number; // 0.4 x ATR14
  RISK_MIN_ATR_MULT: number; // 0.25 x ATR14
  RISK_MAX_ATR_MULT: number; // 0.6 x ATR14
  TARGET_RISK_MULT: number; // 1.6 x Risk (100% exit)
  MIN_REAL_RR: number; // R:R < 1.5 after path-clear => skip
  LIVE_SL_ATR_OFFSET_MULT: number; // Opposite 5m extreme -/+ 0.1 x ATR
  LIVE_MISSED_MOVE_ATR_MULT: number; // Legacy live field

  // === EXECUTION & TRIGGER GUARDS (v3.2: 09:20:00 single-shot check) ===
  TRIGGER_CHASE_MAX_ATR_MULT: number; // |live price - Entry| <= 0.1 x ATR14
  PRE_0920_SPIKE_MAX_TARGET_PCT: number; // Legacy field (removed in v3.2)

  // === DAY RISK, COSTS & LEDGER (Sections 10 & 12) ===
  DEFAULT_RISK_PCT: number; // 0.5%
  MAX_RISK_PCT: number; // 1.0%
  DAY_MAX_SL_HITS: number; // 3 SL_HIT => STOP FOR TODAY
  DAY_MAX_LOSS_R: number; // <= -2.0R => STOP FOR TODAY
  DAY_MAX_LOSS_CAPITAL_PCT: number; // <= -2.0% => STOP FOR TODAY
  COST_R: number; // v3.2: 0.15R (brokerage + STT + slippage)
  MIN_WINRATE_SAMPLE_SIZE: number; // < 20 decided calls => "Insufficient data"
  RETENTION_DAYS: number; // 90-day Firestore TTL ledger
  PIPELINE_SCHEDULER_STALE_MIN: number; // >= 30 min since last ingest => NOT RUNNING
  PIPELINE_TOP_REJECTS_LIMIT: number; // Top N reject reasons shown in Pipeline Status panel
  WAIT_LIST_EXPIRY_IST_HOUR: number; // 09:15 IST expiry hour for news_wait_1d
  WAIT_LIST_EXPIRY_IST_MIN: number; // 09:15 IST expiry minute for news_wait_1d
  DEBUG_COUNTER_TTL_DAYS: number; // 7-day TTL for anonymous news_debug_counters

  // === COMPATIBILITY FIELDS FOR STANDALONE MODULES (removed/cleaned in Part 2) ===
  PRICED_IN_INTRADAY_ATR_MULT: number;
  PRICED_IN_PARTIAL_ATR_MULT: number;
  PRE_OPEN_WINDOW_START_MIN: number;
  PRE_OPEN_WINDOW_END_MIN: number;
  MARKET_OPEN_MIN: number;
  FIRST_15M_CONFIRM_END_MIN: number;
  MARKET_CLOSE_MIN: number;
  CONFIRM_ENTRY: boolean;
  INTRADAY_MAX_T1_ATR_MULT: number;
  INTRADAY_MAX_SL_ATR_MULT: number;
  INTRADAY_TIGHT_SL_ATR_MULT: number;
  INTRADAY_MAX_T2_ATR_MULT: number;
  INTRADAY_MIN_RR_AFTER_CAPS: number;
  RANKING_PRIOR_STRENGTH: number;
  RANKING_PRIOR_WINRATE: number;
  LIVE_ENTRY_OPEN_MAX_T1_PROGRESS_PCT: number;
  LIVE_ENTRY_MISSED_T1_PROGRESS_PCT: number;
  LIVE_ENTRY_MAX_CHASE_ABOVE_MAX_PCT: number;
  INTRADAY_LATE_ENTRY_CUTOFF_MIN: number;
  BTST_WINDOW_START_MIN: number;
  BTST_WINDOW_END_MIN: number;
  BTST_MIN_CLOSE_RANGE_PCT: number;
  BTST_NEXT_DAY_EXIT_MIN: number;
  SHORT_MOMENTUM_SL_ATR_MULT: number;
  SHORT_MOMENTUM_MAX_SL_ATR_MULT: number;
  SHORT_MOMENTUM_MAX_T1_ATR_MULT: number;
  SHORT_MOMENTUM_MAX_T2_ATR_MULT: number;
  SHORT_MOMENTUM_MIN_RR: number;
  SWING_MAX_EXPIRY_DAYS: number;
}

export const NEWS_DESK_CONFIG: NewsDeskQuantConfig = {
  // v3.2 IST windows & flags
  SPEC_VERSION: '3.2',
  LIVE_NEWS_ENABLED: false,
  NIGHT_INGEST_START_MIN: 15 * 60 + 30,
  MORNING_NEWS_CUTOFF_MIN: 8 * 60 + 45,
  STAGE1_DRAFT_START_MIN: 8 * 60 + 45,
  STAGE1_DRAFT_END_MIN: 9 * 60 + 10,
  STAGE2_LOCK_START_MIN: 9 * 60 + 12,
  STAGE2_LOCK_END_MIN: 9 * 60 + 14,
  FALLBACK_LOCK_MIN: 9 * 60 + 15,
  ENTRY_WINDOW_START_MIN: 9 * 60 + 15,
  ENTRY_CHECK_GRACE_SEC: 0,
  ENTRY_WINDOW_END_MIN: 15 * 60 + 15,
  LIVE_INGEST_START_MIN: 8 * 60 + 45,
  LIVE_ENTRY_START_MIN: 9 * 60 + 30,
  LIVE_ENTRY_END_MIN: 14 * 60 + 30,
  HARD_EXIT_MIN: 15 * 60 + 15,
  CALL_EXPIRE_MIN: 15 * 60 + 30,
  NIGHTLY_CLOSER_IST_HOUR: 16,
  NIGHTLY_CLOSER_IST_MIN: 5,
  NIGHT_INGEST_INTERVAL_MIN: 15,
  MARKET_BAR_INTERVAL_MIN: 5,

  // Caps, categories & scoring
  WATCHLIST_RANK: 999,
  STAGE1_MAX_DRAFTS: 15,
  MORNING_MAX_LOCKED: 4,
  LIVE_MAX_DAILY_CALLS: 2,
  DAY_MAX_OPEN_TRADES: 4,
  DAY_MAX_OPEN_RISK_PCT: 2.0,
  DAY_MAX_TRADES_PER_SECTOR: 2,
  SUGGESTED_MAX_DAILY_TRADES: 4,
  VERIFIED_CATEGORIES_COUNT: 7,
  SCORE_MAX_FRESHNESS: 2.5,
  SCORE_MAX_SURPRISE: 2.5,
  SCORE_MAX_EARNINGS_IMPACT: 3.0,
  SCORE_MAX_SECTOR_TAILWIND: 2.0,
  SCORE_MAX_TOTAL: 10,
  MIN_NEWS_SCORE: 6.0,
  PARTLY_PRICED_MIN_SCORE: 8.0,
  TEN_DAY_LOOKBACK_DAYS: 10,

  // Corporate action gates
  BUYBACK_MIN_PREMIUM_PCT: 15,
  SPECIAL_DIVIDEND_MIN_YIELD_PCT: 3,

  // Market regime & liquidity
  MARKET_FILTER_ENABLED: true,
  MARKET_FILTER_MIN_NIFTY_GAP_PCT: -0.8,
  MARKET_FILTER_NIFTY_GAP_UP_PCT: 0.8,
  MARKET_FILTER_MAX_INDIA_VIX: 20,
  MIN_TURNOVER_SKIP_CR: 10,
  MIN_DAILY_TURNOVER_CR: 50,
  CIRCUIT_LOCK_MIN_MOVE_PCT: 4.9,

  // Priced-in & 10-day impact guards
  PRICED_IN_GAP_ATR_MULT: 1.2,
  NEWS_IGNORED_DROP_PCT: -1.0,
  TEN_DAY_IMPACT_LEFT_MAX_ATR: 1.0,
  TEN_DAY_PARTLY_PRICED_MAX_ATR: 2.0,
  POST_NEWS_MOVE_MAX_ATR: 0.6,
  SELL_ALREADY_DROPPED_MAX_ATR: 2.0,

  // Levels & math
  TICK_SIZE: 0.05,
  ENTRY_ATR_OFFSET_MULT: 0.1,
  RISK_BASE_ATR_MULT: 0.4,
  RISK_MIN_ATR_MULT: 0.25,
  RISK_MAX_ATR_MULT: 0.6,
  TARGET_RISK_MULT: 1.6,
  MIN_REAL_RR: 1.5,
  LIVE_SL_ATR_OFFSET_MULT: 0.1,
  LIVE_MISSED_MOVE_ATR_MULT: 0.6,

  // Execution guards (v3.2 single-shot 09:20 check)
  TRIGGER_CHASE_MAX_ATR_MULT: 0.1,
  PRE_0920_SPIKE_MAX_TARGET_PCT: 70,

  // Day risk, costs & ledger
  DEFAULT_RISK_PCT: 0.5,
  MAX_RISK_PCT: 1.0,
  DAY_MAX_SL_HITS: 3,
  DAY_MAX_LOSS_R: -2.0,
  DAY_MAX_LOSS_CAPITAL_PCT: -2.0,
  COST_R: 0.15,
  MIN_WINRATE_SAMPLE_SIZE: 20,
  RETENTION_DAYS: 90,
  PIPELINE_SCHEDULER_STALE_MIN: 30,
  PIPELINE_TOP_REJECTS_LIMIT: 5,
  WAIT_LIST_EXPIRY_IST_HOUR: 9,
  WAIT_LIST_EXPIRY_IST_MIN: 15,
  DEBUG_COUNTER_TTL_DAYS: 7,

  // Compatibility fields
  PRICED_IN_INTRADAY_ATR_MULT: 0.6,
  PRICED_IN_PARTIAL_ATR_MULT: 0.3,
  PRE_OPEN_WINDOW_START_MIN: 9 * 60,
  PRE_OPEN_WINDOW_END_MIN: 9 * 60 + 8,
  MARKET_OPEN_MIN: 9 * 60 + 15,
  FIRST_15M_CONFIRM_END_MIN: 9 * 60 + 30,
  MARKET_CLOSE_MIN: 15 * 60 + 30,
  CONFIRM_ENTRY: true,
  INTRADAY_MAX_T1_ATR_MULT: 1.0,
  INTRADAY_MAX_SL_ATR_MULT: 1.2,
  INTRADAY_TIGHT_SL_ATR_MULT: 1.0,
  INTRADAY_MAX_T2_ATR_MULT: 1.5,
  INTRADAY_MIN_RR_AFTER_CAPS: 1.5,
  RANKING_PRIOR_STRENGTH: 20,
  RANKING_PRIOR_WINRATE: 0.5,
  LIVE_ENTRY_OPEN_MAX_T1_PROGRESS_PCT: 35,
  LIVE_ENTRY_MISSED_T1_PROGRESS_PCT: 50,
  LIVE_ENTRY_MAX_CHASE_ABOVE_MAX_PCT: 0.3,
  INTRADAY_LATE_ENTRY_CUTOFF_MIN: 14 * 60 + 30,
  BTST_WINDOW_START_MIN: 14 * 60,
  BTST_WINDOW_END_MIN: 15 * 60 + 20,
  BTST_MIN_CLOSE_RANGE_PCT: 75,
  BTST_NEXT_DAY_EXIT_MIN: 10 * 60 + 30,
  SHORT_MOMENTUM_SL_ATR_MULT: 1.5,
  SHORT_MOMENTUM_MAX_SL_ATR_MULT: 1.8,
  SHORT_MOMENTUM_MAX_T1_ATR_MULT: 2.6,
  SHORT_MOMENTUM_MAX_T2_ATR_MULT: 3.8,
  SHORT_MOMENTUM_MIN_RR: 1.8,
  SWING_MAX_EXPIRY_DAYS: 60,
};

// ============================================================================
// OFFICIAL NSE TRADING HOLIDAY CALENDAR (2025–2027) — Asia/Kolkata IST
// Every trading-day calculation, scheduler check & tradeDate uses this list.
// ============================================================================
export const NSE_HOLIDAYS_BY_YEAR: Record<number, readonly string[]> = {
  2025: [
    '2025-02-26', // Mahashivratri
    '2025-03-14', // Holi
    '2025-03-31', // Id-Ul-Fitr
    '2025-04-10', // Mahavir Jayanti
    '2025-04-14', // Dr. Baba Saheb Ambedkar Jayanti
    '2025-04-18', // Good Friday
    '2025-05-01', // Maharashtra Day
    '2025-08-15', // Independence Day
    '2025-08-27', // Ganesh Chaturthi
    '2025-10-02', // Mahatma Gandhi Jayanti / Dussehra
    '2025-10-21', // Diwali Laxmi Pujan
    '2025-10-22', // Diwali Balipratipada
    '2025-11-05', // Prakash Gurpurb Sri Guru Nanak Dev
    '2025-12-25', // Christmas
  ],
  2026: [
    '2026-01-26', // Republic Day
    '2026-03-03', // Holi
    '2026-03-26', // Shri Ram Navami
    '2026-03-31', // Shri Mahavir Jayanti
    '2026-04-03', // Good Friday
    '2026-04-14', // Dr. Baba Saheb Ambedkar Jayanti
    '2026-05-01', // Maharashtra Day
    '2026-05-28', // Bakri Id
    '2026-06-26', // Muharram
    '2026-09-14', // Ganesh Chaturthi
    '2026-10-02', // Mahatma Gandhi Jayanti
    '2026-10-20', // Dussehra
    '2026-11-10', // Diwali Balipratipada
    '2026-11-24', // Prakash Gurpurb Sri Guru Nanak Dev
    '2026-12-25', // Christmas
  ],
  2027: [
    '2027-01-26', // Republic Day
    '2027-03-06', // Mahashivratri
    '2027-03-22', // Holi
    '2027-03-26', // Good Friday
    '2027-04-14', // Dr. Baba Saheb Ambedkar Jayanti
    '2027-04-15', // Shri Ram Navami
    '2027-04-19', // Mahavir Jayanti
    '2027-08-15', // Independence Day
    '2027-10-02', // Mahatma Gandhi Jayanti
    '2027-10-09', // Dussehra
    '2027-10-29', // Diwali Balipratipada
    '2027-11-14', // Guru Nanak Jayanti
    '2027-12-25', // Christmas
  ],
};

export const NSE_HOLIDAY_SET: ReadonlySet<string> = new Set(
  Object.values(NSE_HOLIDAYS_BY_YEAR).flat()
);

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export interface IstClockParts {
  year: number;
  month: number;
  day: number;
  dow: number; // 0 = Sun ... 6 = Sat
  hour: number;
  minute: number;
  second: number;
  minutesOfDay: number;
  dateIso: string; // YYYY-MM-DD (IST)
  timeLabel: string; // HH:MM IST
}

export function getIstClock(utcMs: number = Date.now()): IstClockParts {
  const shifted = new Date(utcMs + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dow = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();
  return {
    year,
    month,
    day,
    dow,
    hour,
    minute,
    second,
    minutesOfDay: hour * 60 + minute,
    dateIso: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    timeLabel: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} IST`,
  };
}

export function parseIstDateTimeToUtcMs(dateIso: string, hour: number, minute: number, second = 0): number {
  const [y, m, d] = dateIso.split('-').map(Number);
  return Date.UTC(y, m - 1, d, hour, minute, second, 0) - IST_OFFSET_MS;
}

export function formatIstMinutes24h(totalMinutes: number): string {
  const safe = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hh = Math.floor(safe / 60);
  const mm = safe % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatIstMinutes12h(totalMinutes: number): string {
  const safe = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hh24 = Math.floor(safe / 60);
  const mm = safe % 60;
  const meridiem = hh24 >= 12 ? 'PM' : 'AM';
  const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
  return `${hh12}:${String(mm).padStart(2, '0')} ${meridiem}`;
}

export function addCalendarDaysIso(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function isNseHolidayCalendarLoaded(year: number): boolean {
  return Array.isArray(NSE_HOLIDAYS_BY_YEAR[year]);
}

export function isNseTradingDay(dateIso: string, customHolidays?: ReadonlySet<string>): boolean {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (!y || !m || !d) return false;
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const holidays = customHolidays ?? NSE_HOLIDAY_SET;
  return !holidays.has(dateIso);
}

export function getPreviousTradingDay(dateIso: string, customHolidays?: ReadonlySet<string>): string {
  let cursor = addCalendarDaysIso(dateIso, -1);
  for (let i = 0; i < 15; i++) {
    if (isNseTradingDay(cursor, customHolidays)) return cursor;
    cursor = addCalendarDaysIso(cursor, -1);
  }
  return cursor;
}

export function getNextTradingDay(dateIso: string, customHolidays?: ReadonlySet<string>): string {
  let cursor = addCalendarDaysIso(dateIso, 1);
  for (let i = 0; i < 15; i++) {
    if (isNseTradingDay(cursor, customHolidays)) return cursor;
    cursor = addCalendarDaysIso(cursor, 1);
  }
  return cursor;
}

/**
 * Resolves the target `tradeDate` (YYYY-MM-DD IST) for a morning-pipeline news item or tick:
 * - On a trading day BEFORE 15:30 IST -> today (`dateIso`)
 * - On a trading day AT/AFTER 15:30 IST -> next trading day (e.g., Friday 19:00 IST -> Monday, or Tuesday if Monday is a holiday)
 * - On a weekend or NSE holiday (any time) -> next trading day
 */
export function resolveNewsTradeDate(
  utcMs: number = Date.now(),
  customHolidays?: ReadonlySet<string>
): string {
  const ist = getIstClock(utcMs);
  if (isNseTradingDay(ist.dateIso, customHolidays)) {
    if (ist.minutesOfDay < NEWS_DESK_CONFIG.NIGHT_INGEST_START_MIN) {
      return ist.dateIso;
    }
    return getNextTradingDay(ist.dateIso, customHolidays);
  }
  return getNextTradingDay(ist.dateIso, customHolidays);
}

/**
 * Returns the exact UTC millisecond bounds of the Morning News window for a given `tradeDate`:
 * [previousTradingDay 15:30:00 IST, tradeDate 08:45:00 IST]
 */
export function getMorningNewsWindowUtc(
  tradeDate: string,
  customHolidays?: ReadonlySet<string>
): { startUtcMs: number; endUtcMs: number; prevTradingDay: string } {
  const prevTradingDay = getPreviousTradingDay(tradeDate, customHolidays);
  return {
    prevTradingDay,
    startUtcMs: parseIstDateTimeToUtcMs(prevTradingDay, 15, 30, 0),
    endUtcMs: parseIstDateTimeToUtcMs(tradeDate, 8, 45, 0),
  };
}

// ============================================================================
// NSE F&O ELIGIBLE STOCK UNIVERSE (Section 5: SELL strictly F&O only!)
// Cash-only stocks are ALWAYS blocked from SELL calls.
// ============================================================================
export const NSE_FNO_SYMBOLS: ReadonlySet<string> = new Set([
  'AARTIIND', 'ABB', 'ABBOTINDIA', 'ABCAPITAL', 'ABFRL', 'ACC', 'ADANIENSOL',
  'ADANIENT', 'ADANIGREEN', 'ADANIPORTS', 'ALKEM', 'AMBUJACEM', 'ANGELONE',
  'APLAPOLLO', 'APOLLOHOSP', 'APOLLOTYRE', 'ASHOKLEY', 'ASIANPAINT', 'ASTRAL',
  'ATGL', 'AUBANK', 'AUROPHARMA', 'AXISBANK', 'BAJAJ-AUTO', 'BAJAJFINSV',
  'BAJFINANCE', 'BALKRISIND', 'BANDHANBNK', 'BANKBARODA', 'BANKINDIA', 'BDL',
  'BEL', 'BERGEPAINT', 'BHARATFORG', 'BHARTIARTL', 'BHEL', 'BIOCON', 'BOSCHLTD',
  'BPCL', 'BRITANNIA', 'BSE', 'BSOFT', 'CAMS', 'CANBK', 'CDSL', 'CESC', 'CGPOWER',
  'CHAMBLFERT', 'CHOLAFIN', 'CIPLA', 'COALINDIA', 'COFORGE', 'COLPAL', 'CONCOR',
  'CROMPTON', 'CUMMINSIND', 'CYIENT', 'DABUR', 'DALBHARAT', 'DEEPAKNTR', 'DELHIVERY',
  'DIVISLAB', 'DIXON', 'DLF', 'DMART', 'DRREDDY', 'EICHERMOT', 'ESCORTS', 'ETERNAL', 'EXIDEIND',
  'FEDERALBNK', 'GAIL', 'GLENMARK', 'GMRAIRPORT', 'GNFC', 'GODREJCP', 'GODREJPROP',
  'GRANULES', 'GRASIM', 'GUJGASLTD', 'HAL', 'HAVELLS', 'HCLTECH', 'HDFCAMC',
  'HDFCBANK', 'HDFCLIFE', 'HEROMOTOCO', 'HFCL', 'HINDALCO', 'HINDCOPPER', 'HINDPETRO',
  'HINDUNILVR', 'HUDCO', 'ICICIBANK', 'ICICIGI', 'ICICIPRULI', 'IDEA', 'IDFCFIRSTB',
  'IEX', 'IGL', 'IIFL', 'INDHOTEL', 'INDIAMART', 'INDIANB', 'INDIGO', 'INDUSINDBK',
  'INDUSTOWER', 'INFY', 'IOC', 'IPCALAB', 'IRB', 'IRCTC', 'IREDA', 'IRFC', 'ITC', 'JINDALSTEL',
  'JIOFIN', 'JKCEMENT', 'JSL', 'JSWENERGY', 'JSWSTEEL', 'JUBLFOOD', 'KALYANKJIL', 'KAYNES',
  'KEI', 'KOTAKBANK', 'KPITTECH', 'LAURUSLABS', 'LICHSGFIN', 'LICI', 'LODHA', 'LT',
  'LTF', 'LTIM', 'LTTS', 'LUPIN', 'M&M', 'M&MFIN', 'MANAPPURAM', 'MARICO', 'MARUTI',
  'MAXHEALTH', 'MAZDOCK', 'MCX', 'METROPOLIS', 'MFSL', 'MGL', 'MOTHERSON', 'MPHASIS', 'MRF',
  'MUTHOOTFIN', 'NATIONALUM', 'NAUKRI', 'NAVINFLUOR', 'NBCC', 'NCC', 'NESTLEIND',
  'NHPC', 'NMDC', 'NTPC', 'NYKAA', 'OBEROIRLTY', 'OFSS', 'OIL', 'ONGC', 'PAGEIND',
  'PATANJALI', 'PAYTM', 'PEL', 'PERSISTENT', 'PETRONET', 'PFC', 'PHOENIXLTD',
  'PIDILITIND', 'PIIND', 'PNB', 'POLICYBZR', 'POLYCAB', 'POONAWALLA', 'POWERGRID',
  'PRESTIGE', 'PVRINOX', 'RAMCOCEM', 'RBLBANK', 'RECLTD', 'RELIANCE', 'RVNL', 'SAIL',
  'SBICARD', 'SBILIFE', 'SBIN', 'SHREECEM', 'SHRIRAMFIN', 'SIEMENS', 'SJVN',
  'SOLARINDS', 'SONACOMS', 'SRF', 'SUNPHARMA', 'SUNTV', 'SUPREMEIND', 'SUZLON', 'SYNGENE',
  'TATACHEM', 'TATACOMM', 'TATACONSUM', 'TATAELXSI', 'TATAMOTORS', 'TATAPOWER',
  'TATASTEEL', 'TATATECH', 'TCS', 'TECHM', 'TIINDIA', 'TITAGARH', 'TITAN',
  'TORNTPHARM', 'TORNTPOWER', 'TRENT', 'TVSMOTOR', 'UBL', 'ULTRACEMCO', 'UNIONBANK',
  'UNITDSPR', 'UPL', 'VBL', 'VEDL', 'VOLTAS', 'WIPRO', 'YESBANK', 'ZOMATO', 'ZYDUSLIFE',
]);

export function isFnoEligibleSymbol(symbol: string): boolean {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
  return NSE_FNO_SYMBOLS.has(clean);
}
