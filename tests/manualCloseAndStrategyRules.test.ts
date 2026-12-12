import test from 'node:test';
import assert from 'node:assert/strict';
import { applyManualExitToCallV2 } from '../server/healthLabelV2.ts';
import {
  evaluateManualExitRuleCooldown,
  isManualCloseReentryLocked,
} from '../server/lockedCallsEngine.ts';
import { computeProRiskLevels } from '../server/proAnalysisRules.ts';
import type { LockedSystemCall } from '../src/types.ts';

function makeActiveCall(overrides: Partial<LockedSystemCall> = {}): LockedSystemCall {
  return {
    id: 'swing_TESTSTOCK_20261205',
    section: 'swing',
    market: 'NSE',
    symbol: 'TESTSTOCK',
    companyName: 'Test Stock Ltd',
    exchange: 'NSE',
    sector: 'Capital Goods',
    currency: '₹',
    calledAt: '2026-12-05T04:00:00.000Z',
    callDateLabel: '05 DEC 2026',
    expiryAt: '2026-12-25T15:30:00.000Z',
    callExpiryLabel: '25 DEC 2026',
    expiryDays: 20,
    holdingWindow: '~20 Days',
    entryPriceRef: 1000,
    entryMin: 995,
    entryMax: 1005,
    stopLoss: 930,
    target1: 1105,
    target2: 1210,
    riskReward: '1 : 2.6',
    slLogic: 'test',
    targetLogic: 'test',
    hdRating: 8.4,
    passCount: 7,
    totalChecks: 8,
    setupType: 'A+ Swing',
    entryRule: 'Buy near entry',
    exitRule: 'Book 30% at T1',
    rationale: 'Strong uptrend',
    parameters: [],
    sources: [],
    status: 'ACTIVE',
    isClosed: false,
    currentPrice: 985,
    dayChangePct: -1.2,
    liveReturnPct: -1.5,
    highestPriceSinceCall: 1010,
    lowestPriceSinceCall: 980,
    daysHeld: 3,
    lastCheckedAt: '2026-12-08T09:00:00.000Z',
    ...overrides,
  };
}

test('Manual close locks symbol from re-entry until original SL, Target, or Expiry completes', () => {
  const active = makeActiveCall();
  const manuallyClosed = applyManualExitToCallV2({
    call: active,
    exitPrice: 985,
    nowIso: '2026-12-08T09:30:00.000Z',
  });

  assert.equal(manuallyClosed.status, 'MANUAL_EXIT');
  assert.equal(manuallyClosed.isClosed, true);
  assert.equal(manuallyClosed.outcome, 'NEUTRAL');
  assert.equal(isManualCloseReentryLocked(manuallyClosed), true);

  // While price stays between SL (930) and T1 (1105) and before expiry -> MUST stay locked!
  const stillLocked = evaluateManualExitRuleCooldown({
    call: manuallyClosed,
    candles: [
      { dateIso: '2026-12-09', high: 1030, low: 960, close: 995 },
      { dateIso: '2026-12-10', high: 1050, low: 970, close: 1015 },
    ],
    currentPrice: 1015,
    nowMs: Date.parse('2026-12-10T10:00:00.000Z'),
  });
  assert.equal(isManualCloseReentryLocked(stillLocked), true);
  assert.equal(stillLocked.manualCloseRuleResolvedAt, undefined);

  // When original SL (930) hits -> lock MUST unlock cleanly!
  const unlockedBySl = evaluateManualExitRuleCooldown({
    call: stillLocked,
    candles: [
      { dateIso: '2026-12-11', high: 975, low: 925, close: 932 },
    ],
    currentPrice: 932,
    nowMs: Date.parse('2026-12-11T10:00:00.000Z'),
  });
  assert.equal(isManualCloseReentryLocked(unlockedBySl), false);
  assert.equal(unlockedBySl.manualCloseRuleOutcome, 'SL_HIT');
  assert.ok(unlockedBySl.manualCloseRuleResolvedAt);

  // When original Target 1 (1105) hits -> lock MUST unlock cleanly!
  const unlockedByT1 = evaluateManualExitRuleCooldown({
    call: manuallyClosed,
    candles: [
      { dateIso: '2026-12-12', high: 1112, low: 1010, close: 1108 },
    ],
    currentPrice: 1108,
    nowMs: Date.parse('2026-12-12T10:00:00.000Z'),
  });
  assert.equal(isManualCloseReentryLocked(unlockedByT1), false);
  assert.equal(unlockedByT1.manualCloseRuleOutcome, 'TARGET_1_HIT');

  // When original Expiry passes without SL/Target -> lock MUST unlock cleanly!
  const unlockedByExpiry = evaluateManualExitRuleCooldown({
    call: manuallyClosed,
    candles: [
      { dateIso: '2026-12-24', high: 1020, low: 965, close: 990 },
    ],
    currentPrice: 990,
    nowMs: Date.parse('2026-12-26T04:00:00.000Z'),
  });
  assert.equal(isManualCloseReentryLocked(unlockedByExpiry), false);
  assert.equal(unlockedByExpiry.manualCloseRuleOutcome, 'EXPIRED');
});

test('Long Term computeProRiskLevels enforces structural >= 8% compounder SL cushion while Swing keeps tight tactical SL', () => {
  const tightLowVolStock = {
    currency: '₹' as const,
    currentPrice: 2000,
    ema20: 1980,
    ema50: 1950,
    ema200: 1850,
    rsi14: 54,
    macdHist: 3.2,
    atr14: 26,
    atrPct: 1.3,
    avgWeeklyMovePct: 2.5,
    volumeRatio: 1.2,
    low10: 1960,
    pivotLows: [1970],
    fiftyTwoWeekHigh: 2080,
    ret1Y: 22,
    ema200SlopePct: 1.4,
  };

  const lt = computeProRiskLevels(tightLowVolStock, 'long_term');
  const swing = computeProRiskLevels(tightLowVolStock, 'swing');

  assert.ok(typeof lt.entryMid === 'number' && lt.entryMid > 0);
  assert.ok(typeof swing.entryMid === 'number' && swing.entryMid > 0);
  const ltRiskPct = ((lt.entryMid - lt.stopLoss) / lt.entryMid) * 100;
  const swingRiskPct = ((swing.entryMid - swing.stopLoss) / swing.entryMid) * 100;

  assert.equal(lt.levelsValid, true);
  assert.equal(swing.levelsValid, true);
  // Long term MUST have at least 8% structural cushion (never 3.9% intraday-style SL!)
  assert.ok(ltRiskPct >= 7.99, `Expected LT risk >= 8%, got ${ltRiskPct.toFixed(2)}%`);
  // Swing stays tight tactical (~3.5%-6%)
  assert.ok(swingRiskPct < ltRiskPct, `Expected Swing risk (${swingRiskPct.toFixed(2)}%) < LT risk (${ltRiskPct.toFixed(2)}%)`);
});
