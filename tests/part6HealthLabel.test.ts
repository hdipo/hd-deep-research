import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LockedSystemCall } from '../src/types.ts';
import { DEFAULT_LOCKED_CALLS_CONFIG, getLockedCallsConfig } from '../server/lockedCallsConfig.ts';
import {
  applyManualExitToCallV2,
  computeAccuracyExcludingManualExitV2,
  evaluateHealthLabelAfterCloseV2,
  evaluateRawHealthFlagsV2,
  isEntryBlockedByHealthLabelV2,
  isHealthLabelEnabled,
  shouldBlockNewCallByHealthLabelV2,
  type HealthFlagSignalsV2,
} from '../server/healthLabelV2.ts';
import { manualExitLockedCallInStore } from '../server/lockedCallsEngine.ts';
import { getHealthLabelVisualSpec, isHealthLabelUiEnabled } from '../src/components/HealthLabelBadge.tsx';

function makeSampleCall(overrides: Partial<LockedSystemCall> = {}): LockedSystemCall {
  return {
    id: 'lock_swing_NSE_RELIANCE_1700000000000',
    section: 'swing',
    market: 'NSE',
    symbol: 'RELIANCE',
    companyName: 'Reliance Industries Ltd',
    exchange: 'NSE',
    sector: 'Energy',
    currency: '₹',
    calledAt: '2026-11-10T04:00:00.000Z',
    callDateLabel: '10 NOV 2026',
    expiryAt: '2026-12-20T04:00:00.000Z',
    callExpiryLabel: '20 DEC 2026',
    expiryDays: 40,
    holdingWindow: '~40 Days (Swing 1W–2M)',
    entryPriceRef: 1000,
    entryMin: 990,
    entryMax: 1010,
    stopLoss: 920,
    target1: 1090,
    target2: 1180,
    riskReward: '1 : 2.25',
    slLogic: 'ATR Swing SL',
    targetLogic: 'Measured Move',
    expiryLogic: '40d swing',
    hdRating: 8.5,
    accuracyScore: 86,
    passCount: 8,
    totalChecks: 8,
    setupType: 'A+ High-Conviction Swing',
    entryRule: 'Buy in 990-1010',
    exitRule: 'SL 920 / T2 1180',
    rationale: 'Strong uptrend',
    parameters: [],
    sources: [],
    status: 'ACTIVE',
    isClosed: false,
    currentPrice: 1020,
    dayChangePct: 0.8,
    liveReturnPct: 2.0,
    highestPriceSinceCall: 1035,
    lowestPriceSinceCall: 995,
    daysHeld: 5,
    lastCheckedAt: '2026-11-15T10:30:00.000Z',
    retentionUntil: '2027-02-15T10:30:00.000Z',
    ...overrides,
  };
}

function makeHealthySignals(overrides: Partial<HealthFlagSignalsV2> = {}): HealthFlagSignalsV2 {
  // Entry 1000, SL 920 => initial risk = 80; 25% of risk = 20 => price <= 940 triggers NEAR_SL_RISK_GAP
  return {
    close: 1020,
    entryPriceRef: 1000,
    stopLoss: 920,
    ema20: 995,
    ema50: 970,
    rsi14: 58,
    macdHist: 1.4,
    hasVerifiedNegativeNews: false,
    niftyVixGuardBad: false,
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running PART 6 Health Label tests...');

test('1. Feature flags default ON (explicit false disables) & central config numbers exist', () => {
  assert.equal(isHealthLabelEnabled(undefined, {}), true);
  assert.equal(isHealthLabelEnabled(undefined, { HEALTH_LABEL_ENABLED: 'false' }), false);
  assert.equal(isHealthLabelEnabled(undefined, { HEALTH_LABEL_ENABLED: 'true' }), true);
  assert.equal(isHealthLabelUiEnabled(undefined), true);
  assert.equal(isHealthLabelUiEnabled(false), false);

  const cfg = getLockedCallsConfig();
  assert.equal(cfg.HEALTH_RSI_BEARISH_BELOW, DEFAULT_LOCKED_CALLS_CONFIG.HEALTH_RSI_BEARISH_BELOW);
  assert.equal(cfg.HEALTH_PRICE_SL_GAP_MIN_RISK_PCT, 25);
  assert.equal(cfg.HEALTH_CONSECUTIVE_DAYS_TO_CHANGE, 2);
  assert.equal(cfg.HEALTH_WATCH_MIN_FLAGS, 1);
  assert.equal(cfg.HEALTH_WARNING_MIN_FLAGS, 2);
  assert.equal(cfg.HEALTH_EXIT_MIN_FLAGS, 4);
});

test('2. All 6 post-close flags map accurately: 0=HOLD, 1=WATCH, 2-3=WARNING, 4+=EXIT, (50EMA+negNews)=EXIT', () => {
  const zero = evaluateRawHealthFlagsV2(makeHealthySignals());
  assert.equal(zero.flags.length, 0);
  assert.equal(zero.rawLabel, 'HOLD');

  // 1 flag -> WATCH
  const one = evaluateRawHealthFlagsV2(makeHealthySignals({ close: 990, ema20: 1000 }));
  assert.deepEqual(one.flags, ['BELOW_20EMA']);
  assert.equal(one.rawLabel, 'WATCH');

  // 2 flags -> WARNING (BELOW_20EMA + NIFTY_VIX_GUARD_BAD)
  const two = evaluateRawHealthFlagsV2(
    makeHealthySignals({ close: 990, ema20: 1000, niftyVixGuardBad: true })
  );
  assert.equal(two.flags.length, 2);
  assert.equal(two.rawLabel, 'WARNING');

  // 3 flags -> WARNING (BELOW_20EMA + RSI_MACD_BEARISH + NIFTY_VIX_GUARD_BAD)
  const three = evaluateRawHealthFlagsV2(
    makeHealthySignals({
      close: 990,
      ema20: 1000,
      rsi14: 40,
      macdHist: -0.5,
      niftyVixGuardBad: true,
    })
  );
  assert.equal(three.flags.length, 3);
  assert.equal(three.rawLabel, 'WARNING');

  // 4+ flags -> EXIT_SUGGESTED (includes NEAR_SL_RISK_GAP: close 935 => gap 15 < 25% of 80 = 20)
  const four = evaluateRawHealthFlagsV2(
    makeHealthySignals({
      close: 935,
      ema20: 1000,
      ema50: 980,
      rsi14: 38,
      macdHist: -1.2,
    })
  );
  assert.equal(four.flags.includes('NEAR_SL_RISK_GAP'), true);
  assert.equal(four.flags.length, 4);
  assert.equal(four.rawLabel, 'EXIT_SUGGESTED');

  // Special combo: ONLY BELOW_50EMA + VERIFIED_NEGATIVE_NEWS (2 flags total) => EXIT_SUGGESTED
  const specialCombo = evaluateRawHealthFlagsV2(
    makeHealthySignals({
      close: 960,
      ema20: 950, // above 20 EMA so only 50 EMA fails
      ema50: 980,
      hasVerifiedNegativeNews: true,
    })
  );
  assert.deepEqual(specialCombo.flags, ['BELOW_50EMA', 'VERIFIED_NEGATIVE_NEWS']);
  assert.equal(specialCombo.rawLabel, 'EXIT_SUGGESTED');
});

test('3. 2-consecutive-day persistence, post-close only, idempotent same-day, history stored, SL/Target untouched', () => {
  const warnSignals = makeHealthySignals({
    close: 990,
    ema20: 1000,
    niftyVixGuardBad: true,
  });

  // Mid-session (before market close): label must NOT change
  const midSession = evaluateHealthLabelAfterCloseV2({
    signals: warnSignals,
    sessionDateIso: '2026-12-01',
    isAfterMarketClose: false,
    prevLabel: 'HOLD',
  });
  assert.equal(midSession.label, 'HOLD');
  assert.equal(midSession.changedToday, false);
  assert.equal(midSession.history.length, 0);

  // Day 1 post-close: WARNING raw -> stays HOLD (pendingDays=1)
  const day1 = evaluateHealthLabelAfterCloseV2({
    signals: warnSignals,
    sessionDateIso: '2026-12-01',
    isAfterMarketClose: true,
    prevLabel: 'HOLD',
    nowIso: '2026-12-01T10:30:00.000Z',
  });
  assert.equal(day1.label, 'HOLD');
  assert.equal(day1.rawLabel, 'WARNING');
  assert.equal(day1.pendingLabel, 'WARNING');
  assert.equal(day1.pendingDays, 1);
  assert.equal(day1.changedToday, false);
  assert.equal(day1.history.length, 1);

  // Same-day re-evaluation: MUST stay idempotent (still HOLD, pendingDays=1, history length=1)
  const day1Repeat = evaluateHealthLabelAfterCloseV2({
    signals: warnSignals,
    sessionDateIso: '2026-12-01',
    isAfterMarketClose: true,
    prevLabel: day1.label,
    prevPendingLabel: day1.pendingLabel,
    prevPendingDays: day1.pendingDays,
    prevLastEvalDate: day1.lastEvalDate,
    prevHistory: day1.history,
    nowIso: '2026-12-01T11:15:00.000Z',
  });
  assert.equal(day1Repeat.label, 'HOLD');
  assert.equal(day1Repeat.pendingDays, 1);
  assert.equal(day1Repeat.changedToday, false);
  assert.equal(day1Repeat.history.length, 1);

  // Day 2 post-close: second consecutive day of WARNING -> promotes to WARNING!
  const day2 = evaluateHealthLabelAfterCloseV2({
    signals: warnSignals,
    sessionDateIso: '2026-12-02',
    isAfterMarketClose: true,
    prevLabel: day1Repeat.label,
    prevPendingLabel: day1Repeat.pendingLabel,
    prevPendingDays: day1Repeat.pendingDays,
    prevLastEvalDate: day1Repeat.lastEvalDate,
    prevHistory: day1Repeat.history,
    nowIso: '2026-12-02T10:30:00.000Z',
  });
  assert.equal(day2.label, 'WARNING');
  assert.equal(day2.changedToday, true);
  assert.equal(day2.pendingDays, 0);
  assert.equal(day2.history.length, 2);

  // Recovery to HOLD also requires 2 consecutive days
  const day3 = evaluateHealthLabelAfterCloseV2({
    signals: makeHealthySignals(),
    sessionDateIso: '2026-12-03',
    isAfterMarketClose: true,
    prevLabel: day2.label,
    prevPendingLabel: day2.pendingLabel,
    prevPendingDays: day2.pendingDays,
    prevLastEvalDate: day2.lastEvalDate,
    prevHistory: day2.history,
  });
  assert.equal(day3.label, 'WARNING');
  assert.equal(day3.pendingLabel, 'HOLD');
  assert.equal(day3.pendingDays, 1);

  const day4 = evaluateHealthLabelAfterCloseV2({
    signals: makeHealthySignals(),
    sessionDateIso: '2026-12-04',
    isAfterMarketClose: true,
    prevLabel: day3.label,
    prevPendingLabel: day3.pendingLabel,
    prevPendingDays: day3.pendingDays,
    prevLastEvalDate: day3.lastEvalDate,
    prevHistory: day3.history,
  });
  assert.equal(day4.label, 'HOLD');
  assert.equal(day4.changedToday, true);
  assert.equal(day4.history.length, 4);
});

test('4. New call (0d) creation guard blocks WARNING and EXIT_SUGGESTED, allows HOLD and WATCH', () => {
  const holdGate = shouldBlockNewCallByHealthLabelV2(makeHealthySignals());
  assert.equal(holdGate.blocked, false);
  assert.equal(holdGate.rawLabel, 'HOLD');

  const watchGate = shouldBlockNewCallByHealthLabelV2(
    makeHealthySignals({ close: 990, ema20: 1000 })
  );
  assert.equal(watchGate.blocked, false);
  assert.equal(watchGate.rawLabel, 'WATCH');

  const warnGate = shouldBlockNewCallByHealthLabelV2(
    makeHealthySignals({ close: 990, ema20: 1000, niftyVixGuardBad: true })
  );
  assert.equal(warnGate.blocked, true);
  assert.equal(warnGate.rawLabel, 'WARNING');

  const exitGate = shouldBlockNewCallByHealthLabelV2(
    makeHealthySignals({ close: 960, ema20: 950, ema50: 980, hasVerifiedNegativeNews: true })
  );
  assert.equal(exitGate.blocked, true);
  assert.equal(exitGate.rawLabel, 'EXIT_SUGGESTED');
});

test('5. UI visual spec maps colors & blocks entry on WARNING/EXIT_SUGGESTED only', () => {
  const hold = getHealthLabelVisualSpec('HOLD');
  const watch = getHealthLabelVisualSpec('WATCH');
  const warn = getHealthLabelVisualSpec('WARNING');
  const exit = getHealthLabelVisualSpec('EXIT_SUGGESTED');

  assert.equal(hold.colorName, 'green');
  assert.equal(hold.blockEntry, false);
  assert.equal(isEntryBlockedByHealthLabelV2('HOLD'), false);

  assert.equal(watch.colorName, 'yellow');
  assert.equal(watch.blockEntry, false);
  assert.equal(isEntryBlockedByHealthLabelV2('WATCH'), false);

  assert.equal(warn.colorName, 'orange');
  assert.equal(warn.blockEntry, true);
  assert.equal(isEntryBlockedByHealthLabelV2('WARNING'), true);

  assert.equal(exit.colorName, 'red');
  assert.equal(exit.blockEntry, true);
  assert.equal(isEntryBlockedByHealthLabelV2('EXIT_SUGGESTED'), true);
});

test('6. MANUAL_EXIT closes cleanly, preserves SL/Target, and is strictly excluded from accuracy', () => {
  const openCall = makeSampleCall();
  const exited = applyManualExitToCallV2({
    call: openCall,
    exitPrice: 1040,
    nowIso: '2026-12-05T09:00:00.000Z',
  });
  assert.equal(exited.status, 'MANUAL_EXIT');
  assert.equal(exited.isClosed, true);
  assert.equal(exited.outcome, 'NEUTRAL');
  assert.equal(exited.closedPrice, 1040);
  // SL & Targets NEVER mutated
  assert.equal(exited.entryPriceRef, openCall.entryPriceRef);
  assert.equal(exited.stopLoss, openCall.stopLoss);
  assert.equal(exited.target1, openCall.target1);
  assert.equal(exited.target2, openCall.target2);

  // Accuracy calculation strictly ignores MANUAL_EXIT
  const acc = computeAccuracyExcludingManualExitV2([
    { status: 'TARGET_2_HIT', outcome: 'WIN' },
    { status: 'T1_CLOSED_PROFIT', outcome: 'WIN' },
    { status: 'SL_HIT', outcome: 'LOSS' },
    { status: 'MANUAL_EXIT', outcome: 'NEUTRAL' },
    { status: 'MANUAL_EXIT', outcome: 'WIN' }, // Even if outcome were tampered, status === MANUAL_EXIT must be excluded!
  ]);
  assert.equal(acc.winsCount, 2);
  assert.equal(acc.lossesCount, 1);
  assert.equal(acc.manualExitCount, 2);
  assert.equal(acc.winRatePct, 66.67);

  // Store-level persistence test in isolated temp file
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'part6-health-'));
  const tmpFile = path.join(tmpDir, 'locked_calls.json');
  try {
    fs.writeFileSync(
      tmpFile,
      JSON.stringify({
        version: 2,
        updatedAt: '2026-12-05T08:00:00.000Z',
        calls: [openCall],
      }),
      'utf-8'
    );
    const res = manualExitLockedCallInStore({
      section: 'swing',
      callId: openCall.id,
      exitPrice: 1030,
      nowIso: '2026-12-05T09:30:00.000Z',
      filePath: tmpFile,
    });
    assert.ok(res.updated);
    assert.equal(res.alreadyClosed, false);
    assert.equal(res.updated?.status, 'MANUAL_EXIT');
    assert.equal(res.updated?.isClosed, true);
    assert.equal(res.updated?.closedPrice, 1030);

    // Calling again is idempotent (alreadyClosed=true)
    const repeat = manualExitLockedCallInStore({
      section: 'swing',
      callId: openCall.id,
      exitPrice: 900,
      filePath: tmpFile,
    });
    assert.equal(repeat.alreadyClosed, true);
    assert.equal(repeat.updated?.closedPrice, 1030);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`All ${passed}/6 PART 6 Health Label tests PASSED!`);
