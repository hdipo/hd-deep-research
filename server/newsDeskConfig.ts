// ============================================================================
// HD DEEP RESEARCH — CENTRAL NEWS DESK CONFIG & NSE HOLIDAY CALENDAR (v3.3)
// All thresholds, IST windows, NSE trading calendar, tiered ticks & F&O live here.
// ============================================================================

export interface NewsDeskQuantConfig {
  // === MASTER SPEC v3.3: IST TIME WINDOWS (minutes from 00:00 IST) ===
  SPEC_VERSION: string; // '3.3'
  LIVE_NEWS_ENABLED: boolean; // false in v3.3 (Live tab & Live 09:30-14:30 entries disabled)
  NIGHT_INGEST_START_MIN: number; // 15:30 IST (930)
  MORNING_NEWS_CUTOFF_MIN: number; // 08:45 IST (525)
  STAGE1_DRAFT_START_MIN: number; // 08:45 IST (525)
  STAGE1_DRAFT_END_MIN: number; // 09:10 IST (550)
  STAGE2_LOCK_START_MIN: number; // 09:20 IST (560) — completed 09:15-09:20 5m candle lock
  STAGE2_LOCK_END_MIN: number; // 09:23 IST (563) — 1m retry grace until 09:23, cleanup after 09:23
  FALLBACK_LOCK_MIN: number; // 09:23 IST (563) — grace cutoff & unlocked cleanup
  ENTRY_WINDOW_START_MIN: number; // 09:20 IST (560) — SL-Limit entry window start
  ENTRY_CHECK_GRACE_SEC: number; // 5 (09:20:05 precision lock after 09:15-09:20 candle closes)
  ENTRY_WINDOW_END_MIN: number; // 11:30 IST (690) — no stale afternoon entries on morning news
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
  WATCHLIST_RANK: number; // 999 (overwritten to 1..4 at 09:20 Stage 2 final lock)
  STAGE1_MAX_DRAFTS: number; // Top 15 drafts
  MORNING_MAX_LOCKED: number; // Top 4 final ranked static calls locked at 09:20 IST
  LIVE_MAX_DAILY_CALLS: number; // Disabled when LIVE_NEWS_ENABLED=false
  DAY_MAX_OPEN_TRADES: number; // Max 4 filled trades/day (rank order)
  DAY_MAX_OPEN_RISK_PCT: number; // Total open risk <= 2.0% capital
  DAY_MAX_TRADES_PER_SECTOR: number; // Max 2 trades from the same sector
  SUGGESTED_MAX_DAILY_TRADES: number; // Max 4 trades/day
  VERIFIED_CATEGORIES_COUNT: number; // 7 official verified categories
  SCORE_MAX_FRESHNESS: number; // 2.5 max freshness weight
  SCORE_MAX_SURPRISE: number; // 2.5 max surprise weight
  SCORE_MAX_EARNINGS_IMPACT: number; // 3.0 max earnings impact weight
  SCORE_MAX_SECTOR_TAILWIND: number; // 1.5 max live NSE sector tailwind weight (-0.5..+1.5, default 0.0)
  SCORE_MIN_SECTOR_TAILWIND: number; // -0.5 floor for negative sector drag
  SCORE_MAX_TOTAL: number; // 10 total max score
  MIN_NEWS_SCORE: number; // < 6.5 = skip (v3.3)
  PARTLY_PRICED_MIN_SCORE: number; // 1-2x ATR 10-day move requires score >= 7.8 (v3.3)
  TEN_DAY_LOOKBACK_DAYS: number; // 10-day prior move lookback

  // === CORPORATE ACTION THRESHOLDS (Section 4) ===
  BUYBACK_MIN_PREMIUM_PCT: number; // >= 15% premium over CMP (Tender Offer only)
  SPECIAL_DIVIDEND_MIN_YIELD_PCT: number; // >= 3% yield

  // === MARKET REGIME, LIQUIDITY & SAFETY GUARDS (Section 6) ===
  MARKET_FILTER_ENABLED: boolean;
  MARKET_FILTER_MIN_NIFTY_GAP_PCT: number; // < -0.8% => skip all BUY
  MARKET_FILTER_NIFTY_GAP_UP_PCT: number; // > +0.8% => SELL qtyGuide half
  MARKET_FILTER_MAX_INDIA_VIX: number; // > 20 => skip all BUY
  MIN_TURNOVER_SKIP_CR: number; // < Rs 25 Cr => SKIP (v3.3)
  MIN_DAILY_TURNOVER_CR: number; // Rs 25-75 Cr => LOW LIQUIDITY (0.5x qty, 0.20R cost); >= 75 Cr => LIQUID (1.0x qty, 0.12R cost)
  CIRCUIT_LOCK_MIN_MOVE_PCT: number; // Flat OHLC / 5% band >= 4.9% => SKIP
  CIRCUIT_LOCK_10PCT_BAND_MIN_MOVE_PCT: number; // 10% band >= 9.9% => SKIP

  // === PRICED-IN & 10-DAY IMPACT GUARDS (Section 6) ===
  PRICED_IN_GAP_ATR_MULT: number; // abs(PreOpenGap%) >= 1.2 x ATR% => PRICED_IN skip
  NEWS_IGNORED_DROP_PCT: number; // BUY gap <= -1.0% or SELL gap >= +1.0% => NEWS_IGNORED skip
  TEN_DAY_IMPACT_LEFT_MAX_ATR: number; // < 1.0x ATR => IMPACT_LEFT
  TEN_DAY_PARTLY_PRICED_MAX_ATR: number; // 1.0..2.0x ATR => PARTLY_PRICED (score >= 7.8, half qty)
  POST_NEWS_MOVE_MAX_ATR: number; // > 0.6x ATR post-news move => PRICED_IN skip
  SELL_ALREADY_DROPPED_MAX_ATR: number; // >= 2.0x ATR prior drop on SELL => skip (bounce risk)

  // === LEVELS & MATH (v3.3 — 09:20 SL-Limit Entry + Static SL + Static Target) ===
  TICK_SIZE: number; // Legacy fallback 0.05 INR (v3.3 uses getNseTickSize(price))
  FIRST_5M_EXHAUSTION_MAX_ATR_MULT: number; // (5mH - 5mL) > 0.8 * ATR14 => reject
  FIRST_5M_OPPOSITE_CLOSE_ATR_MULT: number; // BUY: 5mC < 5mO - 0.3*ATR14; SELL: 5mC > 5mO + 0.3*ATR14 => reject
  SL_LIMIT_BUFFER_ATR_MULT: number; // Limit = Trigger +/- 0.08 * ATR14
  ENTRY_ATR_OFFSET_MULT: number; // Legacy compatibility field
  RISK_BASE_ATR_MULT: number; // 0.5 x ATR14 (v3.3)
  RISK_MIN_PRICE_PCT: number; // 1.0% of triggerPrice floor (v3.3)
  RISK_MAX_PRICE_PCT: number; // 2.5% of triggerPrice cap (v3.3)
  RISK_MIN_ATR_MULT: number; // Legacy Live-levels compat 0.25 x ATR14
  RISK_MAX_ATR_MULT: number; // Legacy Live-levels compat 0.6 x ATR14
  TARGET_RISK_MULT: number; // 1.6 x Risk (100% exit)
  MIN_REAL_RR: number; // R:R < 1.50 from triggerPrice => skip
  MIN_LIMIT_REAL_RR: number; // Worst-case R:R < 1.40 from limitPrice => skip (v3.3)
  LIVE_SL_ATR_OFFSET_MULT: number; // Opposite 5m extreme -/+ 0.1 x ATR
  LIVE_MISSED_MOVE_ATR_MULT: number; // Legacy live field
  FIRST_5M_VOLUME_SHARE_RATIO: number; // 0.05 (typical 5% of 20D avg vol in opening 5m candle)

  // === EXECUTION & TRIGGER GUARDS (v3.3: 09:20–11:30 SL-Limit entry window) ===
  TRIGGER_CHASE_MAX_ATR_MULT: number; // 0.08 x ATR14 (matches SL-Limit buffer)
  PRE_0920_SPIKE_MAX_TARGET_PCT: number; // Legacy field

  // === DAY RISK, COSTS & LEDGER (Sections 10 & 12) ===
  DEFAULT_RISK_PCT: number; // 0.5%
  MAX_RISK_PCT: number; // 1.0%
  DAY_MAX_SL_HITS: number; // 3 SL_HIT => STOP FOR TODAY
  DAY_MAX_LOSS_R: number; // <= -2.0R => STOP FOR TODAY
  DAY_MAX_LOSS_CAPITAL_PCT: number; // <= -2.0% => STOP FOR TODAY
  COST_R: number; // Default fallback 0.12R (LIQUID >= 75 Cr)
  COST_R_LIQUID: number; // 0.12R (>= Rs 75 Cr turnover)
  COST_R_LOW_LIQUIDITY: number; // 0.20R (Rs 25-75 Cr turnover)
  MIN_WINRATE_SAMPLE_SIZE: number; // < 20 decided calls => "Insufficient data"
  RETENTION_DAYS: number; // 90-day Firestore TTL ledger
  PIPELINE_SCHEDULER_STALE_MIN: number; // >= 30 min since last ingest => NOT RUNNING
  PIPELINE_TOP_REJECTS_LIMIT: number; // Top N reject reasons shown in Pipeline Status panel
  WAIT_LIST_EXPIRY_IST_HOUR: number; // 09:15 IST expiry hour for news_wait_1d
  WAIT_LIST_EXPIRY_IST_MIN: number; // 09:15 IST expiry minute for news_wait_1d
  DEBUG_COUNTER_TTL_DAYS: number; // 7-day TTL for anonymous news_debug_counters

  // === COMPATIBILITY FIELDS FOR STANDALONE MODULES ===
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
  // v3.3 IST windows & flags
  SPEC_VERSION: '3.3',
  LIVE_NEWS_ENABLED: false,
  NIGHT_INGEST_START_MIN: 15 * 60 + 30,
  MORNING_NEWS_CUTOFF_MIN: 8 * 60 + 45,
  STAGE1_DRAFT_START_MIN: 8 * 60 + 45,
  STAGE1_DRAFT_END_MIN: 9 * 60 + 10,
  STAGE2_LOCK_START_MIN: 9 * 60 + 20, // 09:20 IST (completed 09:15-09:20 5m candle)
  STAGE2_LOCK_END_MIN: 9 * 60 + 23, // 09:23 IST grace window
  FALLBACK_LOCK_MIN: 9 * 60 + 23, // 09:23 IST grace cutoff & unlocked cleanup
  ENTRY_WINDOW_START_MIN: 9 * 60 + 20, // 09:20 IST
  ENTRY_CHECK_GRACE_SEC: 5, // 09:20:05 IST
  ENTRY_WINDOW_END_MIN: 11 * 60 + 30, // 11:30 IST cutoff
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
  SCORE_MAX_SECTOR_TAILWIND: 1.5,
  SCORE_MIN_SECTOR_TAILWIND: -0.5,
  SCORE_MAX_TOTAL: 10,
  MIN_NEWS_SCORE: 6.5,
  PARTLY_PRICED_MIN_SCORE: 7.8,
  TEN_DAY_LOOKBACK_DAYS: 10,

  // Corporate action gates
  BUYBACK_MIN_PREMIUM_PCT: 15,
  SPECIAL_DIVIDEND_MIN_YIELD_PCT: 3,

  // Market regime & liquidity
  MARKET_FILTER_ENABLED: true,
  MARKET_FILTER_MIN_NIFTY_GAP_PCT: -0.8,
  MARKET_FILTER_NIFTY_GAP_UP_PCT: 0.8,
  MARKET_FILTER_MAX_INDIA_VIX: 20,
  MIN_TURNOVER_SKIP_CR: 25,
  MIN_DAILY_TURNOVER_CR: 75,
  CIRCUIT_LOCK_MIN_MOVE_PCT: 4.9,
  CIRCUIT_LOCK_10PCT_BAND_MIN_MOVE_PCT: 9.9,

  // Priced-in & 10-day impact guards
  PRICED_IN_GAP_ATR_MULT: 1.2,
  NEWS_IGNORED_DROP_PCT: -1.0,
  TEN_DAY_IMPACT_LEFT_MAX_ATR: 1.0,
  TEN_DAY_PARTLY_PRICED_MAX_ATR: 2.0,
  POST_NEWS_MOVE_MAX_ATR: 0.6,
  SELL_ALREADY_DROPPED_MAX_ATR: 2.0,

  // Levels & math (v3.3 09:20 SL-Limit)
  TICK_SIZE: 0.05,
  FIRST_5M_EXHAUSTION_MAX_ATR_MULT: 0.8,
  FIRST_5M_OPPOSITE_CLOSE_ATR_MULT: 0.3,
  SL_LIMIT_BUFFER_ATR_MULT: 0.08,
  ENTRY_ATR_OFFSET_MULT: 0.1,
  RISK_BASE_ATR_MULT: 0.5,
  RISK_MIN_PRICE_PCT: 0.01,
  RISK_MAX_PRICE_PCT: 0.025,
  RISK_MIN_ATR_MULT: 0.25,
  RISK_MAX_ATR_MULT: 0.6,
  TARGET_RISK_MULT: 1.6,
  MIN_REAL_RR: 1.5,
  MIN_LIMIT_REAL_RR: 1.4,
  LIVE_SL_ATR_OFFSET_MULT: 0.1,
  LIVE_MISSED_MOVE_ATR_MULT: 0.6,
  FIRST_5M_VOLUME_SHARE_RATIO: 0.05,

  // Execution guards (v3.3 09:20–11:30 SL-Limit entry)
  TRIGGER_CHASE_MAX_ATR_MULT: 0.08,
  PRE_0920_SPIKE_MAX_TARGET_PCT: 70,

  // Day risk, costs & ledger
  DEFAULT_RISK_PCT: 0.5,
  MAX_RISK_PCT: 1.0,
  DAY_MAX_SL_HITS: 3,
  DAY_MAX_LOSS_R: -2.0,
  DAY_MAX_LOSS_CAPITAL_PCT: -2.0,
  COST_R: 0.12,
  COST_R_LIQUID: 0.12,
  COST_R_LOW_LIQUIDITY: 0.2,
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

/**
 * Official NSE Cash Segment Tiered Tick Size (v3.3):
 * - < ₹250          => ₹0.01
 * - ₹250 .. ₹1,000  => ₹0.05
 * - > ₹1,000 .. ₹5,000  => ₹0.10
 * - > ₹5,000 .. ₹10,000 => ₹0.50
 * - > ₹10,000 .. ₹20,000 => ₹1.00
 * - > ₹20,000       => ₹5.00
 */
export function getNseTickSize(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0.05;
  if (price < 250) return 0.01;
  if (price <= 1000) return 0.05;
  if (price <= 5000) return 0.1;
  if (price <= 10000) return 0.5;
  if (price <= 20000) return 1.0;
  return 5.0;
}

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
  'TATASTEEL', 'TATATECH', 'TCS', 'TECHM', 'TIINDIA', 'TITAGARH', 'TITAN', 'TMPV',
  'TORNTPHARM', 'TORNTPOWER', 'TRENT', 'TVSMOTOR', 'UBL', 'ULTRACEMCO', 'UNIONBANK',
  'UNITDSPR', 'UPL', 'VBL', 'VEDL', 'VOLTAS', 'WIPRO', 'YESBANK', 'ZYDUSLIFE',
]);

// Optional weekly live NSE F&O master refresh (7-day TTL) with safe fallback to bundled set
let dynamicNseFnoSymbols: Set<string> | null = null;
let dynamicNseFnoFetchedAtMs = 0;
let dynamicNseFnoInFlight: Promise<Set<string> | null> | null = null;
const NSE_FNO_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function maybeRefreshNseFnoSymbolsInBackground(): void {
  const now = Date.now();
  if (dynamicNseFnoSymbols && now - dynamicNseFnoFetchedAtMs < NSE_FNO_REFRESH_TTL_MS) {
    return;
  }
  if (dynamicNseFnoInFlight) return;
  dynamicNseFnoInFlight = (async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(
          'https://www.nseindia.com/api/equity-stockIndices?index=SECURITIES%20IN%20F%26O',
          {
            signal: controller.signal,
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              Accept: 'application/json',
              Referer: 'https://www.nseindia.com/',
            },
          }
        );
        if (!res.ok) return null;
        const json = (await res.json()) as { data?: Array<{ symbol?: string }> };
        const rows = Array.isArray(json?.data) ? json.data : [];
        const parsed = new Set<string>();
        for (const r of rows) {
          const sym = String(r?.symbol || '').trim().toUpperCase();
          if (sym && !sym.includes(' ') && sym.length <= 24) {
            parsed.add(sym);
          }
        }
        if (parsed.size >= 120) {
          dynamicNseFnoSymbols = parsed;
          dynamicNseFnoFetchedAtMs = Date.now();
          return parsed;
        }
        return null;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return null;
    } finally {
      dynamicNseFnoInFlight = null;
    }
  })();
}

export function isFnoEligibleSymbol(symbol: string): boolean {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
  if (dynamicNseFnoSymbols && dynamicNseFnoSymbols.size >= 120) {
    return dynamicNseFnoSymbols.has(clean);
  }
  return NSE_FNO_SYMBOLS.has(clean);
}
