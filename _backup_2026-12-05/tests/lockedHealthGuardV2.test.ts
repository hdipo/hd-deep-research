import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCallParameterHealth,
  evaluatePersistentCallHealthV2,
  getIndianMarketSessionState,
  shouldBlockNewCallByHealthV2,
} from '../server/newsQuantEngine.ts';
import { parseIstDateTimeToUtcMs } from '../server/newsDeskConfig.ts';
import {
  formatSessionCopy,
  getLockedCallCardGuardState,
  resolveClientMarketSession,
} from '../src/utils/lockedCallUiGuard.ts';

// ---------------------------------------------------------------------------
// 1. New call (age 0d) health & unified entry-flag gate
// ---------------------------------------------------------------------------

test('Req 1: blocks brand-new (0d) call when health is WARNING/EXIT or MACD/EMA/RSI flags fail', () => {
  // Healthy bullish candidate passes
  const passRes = shouldBlockNewCallByHealthV2({
    scope: 'long_term',
    currentPrice: 1050,
    entryPriceRef: 1045,
    stopLoss: 960,
    ema20: 1035,
    ema50: 1010,
    ema200: 950,
    rsi14: 56,
    macdHist: 3.4,
    dayChangePct: 0.8,
    isMarketOpen: true,
    flagEnabled: true,
  });
  assert.equal(passRes.blocked, false);
  assert.equal(passRes.rawHealthStatus, 'INTACT');

  // Sharp drop triggering DETERIORATED_WARN is blocked from entering the list at 0d
  const warnBlocked = shouldBlockNewCallByHealthV2({
    scope: 'swing',
    currentPrice: 1050,
    entryPriceRef: 1045,
    stopLoss: 960,
    ema20: 1035,
    ema50: 1010,
    ema200: 950,
    rsi14: 52,
    macdHist: 1.1,
    dayChangePct: -3.4,
    isMarketOpen: true,
    flagEnabled: true,
  });
  assert.equal(warnBlocked.blocked, true);
  assert.equal(warnBlocked.rawHealthStatus, 'DETERIORATED_WARN');

  // Negative MACD or below 20/50 EMA or RSI outside 45-65 is also blocked by unified flags
  const macdFail = shouldBlockNewCallByHealthV2({
    scope: 'long_term',
    currentPrice: 1050,
    entryPriceRef: 1045,
    stopLoss: 960,
    ema20: 1035,
    ema50: 1010,
    ema200: 950,
    rsi14: 55,
    macdHist: -0.5,
    dayChangePct: 0.4,
    flagEnabled: true,
  });
  assert.equal(macdFail.blocked, true);

  const ema50Fail = shouldBlockNewCallByHealthV2({
    scope: 'long_term',
    currentPrice: 1000,
    entryPriceRef: 1005,
    stopLoss: 940,
    ema20: 995,
    ema50: 1020,
    ema200: 950,
    rsi14: 52,
    macdHist: 1.2,
    dayChangePct: 0.2,
    flagEnabled: true,
  });
  assert.equal(ema50Fail.blocked, true);

  // Flag OFF preserves legacy non-blocking path
  const legacyBypass = shouldBlockNewCallByHealthV2({
    scope: 'long_term',
    currentPrice: 1000,
    entryPriceRef: 1005,
    stopLoss: 940,
    ema20: 995,
    ema50: 1020,
    ema200: 950,
    rsi14: 38,
    macdHist: -2.0,
    dayChangePct: -4.0,
    flagEnabled: false,
  });
  assert.equal(legacyBypass.blocked, false);
});

test('Req 1: age 0d call never displays WARNING/EXIT label; only OPEN older calls (>=1d) show warning', () => {
  const weakInput = {
    scope: 'swing' as const,
    currentPrice: 970,
    entryPriceRef: 1020,
    stopLoss: 962,
    ema20: 1005,
    ema50: 995,
    ema200: 920,
    rsi14: 36,
    macdHist: -2.2,
    dayChangePct: -3.5,
    isMarketOpen: true,
  };

  const day0 = evaluatePersistentCallHealthV2({
    input: weakInput,
    sessionDateIso: '2026-12-04',
    prevWeakStreakDays: 1,
    prevWeakLastDate: '2026-12-03',
    daysHeld: 0,
    flagEnabled: true,
  });
  assert.equal(day0.healthStatus, 'INTACT');
  assert.equal(day0.warningMessage, undefined);
});

// ---------------------------------------------------------------------------
// 2. 2-consecutive-trading-day persistence rule
// ---------------------------------------------------------------------------

test('Req 2: 1-day move caps at CAUTION_WATCH (even on repeated same-day refreshes); 2nd consecutive day escalates to DETERIORATED_WARN', () => {
  const weakInput = {
    scope: 'swing' as const,
    currentPrice: 972,
    entryPriceRef: 1020,
    stopLoss: 962,
    ema20: 1005,
    ema50: 995,
    ema200: 920,
    rsi14: 37,
    macdHist: -2.1,
    dayChangePct: -3.6,
    isMarketOpen: true,
  };

  // Day 1 (Thursday 2026-12-03) -> capped at CAUTION_WATCH, streak = 1
  const day1First = evaluatePersistentCallHealthV2({
    input: weakInput,
    sessionDateIso: '2026-12-03',
    daysHeld: 5,
    flagEnabled: true,
  });
  assert.equal(day1First.healthStatus, 'CAUTION_WATCH');
  assert.equal(day1First.healthWeakStreakDays, 1);
  assert.equal(day1First.healthWeakLastDate, '2026-12-03');
  assert.equal(day1First.rawHealthStatus, 'DETERIORATED_WARN');

  // Same trading day second refresh -> MUST NOT increment to 2!
  const day1Second = evaluatePersistentCallHealthV2({
    input: weakInput,
    sessionDateIso: '2026-12-03',
    prevWeakStreakDays: day1First.healthWeakStreakDays,
    prevWeakLastDate: day1First.healthWeakLastDate,
    daysHeld: 5,
    flagEnabled: true,
  });
  assert.equal(day1Second.healthStatus, 'CAUTION_WATCH');
  assert.equal(day1Second.healthWeakStreakDays, 1);

  // Day 2 (Friday 2026-12-04) -> 2 consecutive trading days -> escalates to DETERIORATED_WARN
  const day2 = evaluatePersistentCallHealthV2({
    input: weakInput,
    sessionDateIso: '2026-12-04',
    prevWeakStreakDays: day1Second.healthWeakStreakDays,
    prevWeakLastDate: day1Second.healthWeakLastDate,
    daysHeld: 6,
    flagEnabled: true,
  });
  assert.equal(day2.healthStatus, 'DETERIORATED_WARN');
  assert.equal(day2.healthWeakStreakDays, 2);
  assert.equal(day2.healthWeakLastDate, '2026-12-04');

  // Recovery to INTACT resets streak to 0
  const recovered = evaluatePersistentCallHealthV2({
    input: {
      scope: 'swing',
      currentPrice: 1030,
      entryPriceRef: 1020,
      stopLoss: 962,
      ema20: 1015,
      ema50: 998,
      ema200: 925,
      rsi14: 55,
      macdHist: 1.5,
      dayChangePct: 1.8,
      isMarketOpen: true,
    },
    sessionDateIso: '2026-12-07',
    prevWeakStreakDays: day2.healthWeakStreakDays,
    prevWeakLastDate: day2.healthWeakLastDate,
    daysHeld: 9,
    flagEnabled: true,
  });
  assert.equal(recovered.healthStatus, 'INTACT');
  assert.equal(recovered.healthWeakStreakDays, 0);
  assert.equal(recovered.healthWeakLastDate, undefined);

  // Legacy flag OFF still returns immediate DETERIORATED_WARN on day 1
  const legacy = evaluatePersistentCallHealthV2({
    input: weakInput,
    sessionDateIso: '2026-12-03',
    daysHeld: 5,
    flagEnabled: false,
  });
  assert.equal(legacy.healthStatus, 'DETERIORATED_WARN');
});

// ---------------------------------------------------------------------------
// 3. WARNING/EXIT UI guard (disabled Bought button + Entry mat lein tag)
// ---------------------------------------------------------------------------

test('Req 3: WARNING/EXIT disables Bought button and shows Entry mat lein tag on OPEN older calls only', () => {
  const openSession = {
    isOpen: true,
    statusLabel: 'LIVE',
    sessionWord: 'Aaj' as const,
    lastTradingDate: '2026-12-04',
  };

  // Older OPEN call with DETERIORATED_WARN -> button disabled + Entry mat lein tag visible
  const warnGuard = getLockedCallCardGuardState(
    {
      isClosed: false,
      daysHeld: 4,
      healthStatus: 'DETERIORATED_WARN',
      parameterWarning: 'WARNING — setup weak',
    },
    openSession,
    true
  );
  assert.equal(warnGuard.showHealthBanner, true);
  assert.equal(warnGuard.isWarningExit, true);
  assert.equal(warnGuard.disableBoughtButton, true);
  assert.equal(warnGuard.showEntryMatLeinTag, true);

  // Older OPEN call with CAUTION_WATCH -> banner visible, but button NOT disabled & no Entry mat lein block
  const watchGuard = getLockedCallCardGuardState(
    {
      isClosed: false,
      daysHeld: 2,
      healthStatus: 'CAUTION_WATCH',
      parameterWarning: 'WATCH — 1 din weak',
    },
    openSession,
    true
  );
  assert.equal(watchGuard.showHealthBanner, true);
  assert.equal(watchGuard.disableBoughtButton, false);
  assert.equal(watchGuard.showEntryMatLeinTag, false);

  // Age 0d call -> banner hidden and not marked WARNING/EXIT
  const day0Guard = getLockedCallCardGuardState(
    {
      isClosed: false,
      daysHeld: 0,
      healthStatus: 'DETERIORATED_WARN',
      parameterWarning: 'should stay hidden on 0d',
    },
    openSession,
    true
  );
  assert.equal(day0Guard.showHealthBanner, false);
  assert.equal(day0Guard.disableBoughtButton, false);
  assert.equal(day0Guard.showEntryMatLeinTag, false);

  // Flag OFF preserves legacy unlocked button behavior
  const legacyGuard = getLockedCallCardGuardState(
    {
      isClosed: false,
      daysHeld: 4,
      healthStatus: 'DETERIORATED_WARN',
      parameterWarning: 'WARNING',
    },
    openSession,
    false
  );
  assert.equal(legacyGuard.disableBoughtButton, false);
  assert.equal(legacyGuard.showEntryMatLeinTag, false);
});

// ---------------------------------------------------------------------------
// 4. Closed market labels ("Friday close" & "Last session")
// ---------------------------------------------------------------------------

test('Req 4: closed market shows Friday close instead of LIVE and Last session instead of Aaj', () => {
  // Saturday 2026-12-05 13:30 IST -> market closed, last trading session was Friday 2026-12-04
  const satUtc = parseIstDateTimeToUtcMs('2026-12-05', 13, 30, 0);
  const satSession = getIndianMarketSessionState(satUtc);
  assert.equal(satSession.isOpen, false);
  assert.equal(satSession.statusLabel, 'Friday close');
  assert.equal(satSession.sessionWord, 'Last session');
  assert.equal(satSession.lastTradingDate, '2026-12-04');

  // Friday after close (2026-12-04 17:00 IST) -> Friday close
  const friEveUtc = parseIstDateTimeToUtcMs('2026-12-04', 17, 0, 0);
  const friEveSession = getIndianMarketSessionState(friEveUtc);
  assert.equal(friEveSession.isOpen, false);
  assert.equal(friEveSession.statusLabel, 'Friday close');
  assert.equal(friEveSession.sessionWord, 'Last session');

  // Client fallback resolver matches server on Saturday
  const clientSat = resolveClientMarketSession(null, satUtc);
  assert.equal(clientSat.isOpen, false);
  assert.equal(clientSat.statusLabel, 'Friday close');
  assert.equal(clientSat.sessionWord, 'Last session');

  // Card labels on closed market replace LIVE -> Friday close
  const cardClosed = getLockedCallCardGuardState(
    { isClosed: false, daysHeld: 3, healthStatus: 'INTACT' },
    satSession,
    true
  );
  assert.equal(cardClosed.activeStatusBadgeLabel, 'Friday close');
  assert.equal(cardClosed.livePriceHeading, 'Friday close');
  assert.equal(cardClosed.modalPriceHeading, 'Friday close Price');

  // Warning text generated while market closed uses "Last session" instead of "Aaj"
  const closedHealth = evaluateCallParameterHealth({
    scope: 'swing',
    currentPrice: 1000,
    entryPriceRef: 1030,
    stopLoss: 960,
    ema20: 1010,
    ema50: 1005,
    rsi14: 48,
    macdHist: -1.1,
    dayChangePct: -3.2,
    isMarketOpen: false,
  });
  assert.equal(closedHealth.warningReasons.some((r) => r.includes('Last session')), true);
  assert.equal(closedHealth.warningReasons.some((r) => /\bAaj\b/.test(r)), false);

  // Cached copy sanitizer also converts "Aaj" -> "Last session" when market is closed
  assert.equal(
    formatSessionCopy('Aaj -3.2% tez girawat — pressure me', false, true),
    'Last session -3.2% tez girawat — pressure me'
  );
  assert.equal(
    formatSessionCopy('Aaj -3.2% tez girawat — pressure me', true, true),
    'Aaj -3.2% tez girawat — pressure me'
  );

  // Market open (Monday 2026-12-07 11:00 IST) -> LIVE & Aaj
  const monOpenUtc = parseIstDateTimeToUtcMs('2026-12-07', 11, 0, 0);
  const monSession = getIndianMarketSessionState(monOpenUtc);
  assert.equal(monSession.isOpen, true);
  assert.equal(monSession.statusLabel, 'LIVE');
  assert.equal(monSession.sessionWord, 'Aaj');
});
