import assert from 'node:assert/strict';
import { DEFAULT_LOCKED_CALLS_CONFIG, getLockedCallsConfig } from '../server/lockedCallsConfig.ts';
import {
  computeProRiskLevels,
  computeSwingTrailingSlAfterT1,
  computeTrailingSlAfterT1,
  KAB_EXIT_RULE_EXACT,
  roundDownToNseTick,
  roundUpToNseTick,
  SWING_EXIT_RULE_EXACT,
} from '../server/proAnalysisRules.ts';
import {
  canAcceptSwingSectorUnderPortfolioCapV2,
  computeSwingClosedNetMetricsV2,
  evaluateLongTermSurveillanceV2,
  evaluateMarketRegime,
  evaluateSwingEarningsBlackoutV2,
  evaluateSwingStrictFundamentalsAndEarningsV2,
} from '../server/lockedCallsEngine.ts';
import { evaluateStickyCloseOnCandlesV2 } from '../server/stickyCallsV2.ts';
import type { LiveFundamentals } from '../server/marketEngine.ts';
import type { LockedSystemCall } from '../src/types.ts';

function makeFund(overrides: Partial<LiveFundamentals> = {}): LiveFundamentals {
  return {
    roePct: 18.5,
    rocePct: 21,
    revenueGrowthPct: 16,
    earningsGrowthPct: 20,
    debtToEquityRatio: 0.35,
    profitMarginPct: 14,
    operatingMarginPct: 19,
    operatingCashflowCr: 500,
    freeCashflowCr: 320,
    netIncomeToCommonCr: 420,
    cfoToPatRatio: 1.19,
    returnOnAssetsPct: 11,
    grossNpaPct: null,
    netNpaPct: null,
    capitalAdequacyPct: null,
    trailingPe: 24,
    forwardPe: 21,
    trailingEps: 42,
    forwardEps: 49,
    priceToBook: 4.1,
    bookValue: 240,
    sharesOutstanding: 1e8,
    marketCapCr: 8500,
    apiCurrency: 'INR',
    dividendYieldPct: 0.9,
    beta: 0.95,
    targetMeanPrice: 1200,
    analystCount: 12,
    nextEarningsDateIso: '2027-02-15',
    ...overrides,
  };
}

function makeSwingCall(overrides: Partial<LockedSystemCall> = {}): LockedSystemCall {
  return {
    id: 'lock_swing_NSE_TESTSWING_1796460000000',
    section: 'swing',
    market: 'NSE',
    symbol: 'TESTSWING',
    companyName: 'Test Swing Ltd',
    exchange: 'NSE',
    sector: 'Capital Goods',
    currency: '₹',
    calledAt: '2026-12-01T04:00:00.000Z',
    callDateLabel: '01 DEC 2026',
    expiryAt: '2026-12-31T15:30:00.000Z',
    callExpiryLabel: '31 DEC 2026',
    expiryDays: 30,
    holdingWindow: '~30 Days (~4.5W)',
    entryPriceRef: 1000,
    entryMin: 995,
    entryMax: 1005,
    stopLoss: 940,
    target1: 1090,
    target2: 1180,
    riskReward: '1 : 2.6',
    slLogic: 'Structure SL',
    targetLogic: 'Technical Target',
    expiryLogic: 'Balanced Swing',
    hdRating: 8.5,
    accuracyScore: 87,
    passCount: 7,
    totalChecks: 8,
    setupType: 'A+ High-Conviction Swing (~30d)',
    entryRule: 'Buy near 20 EMA',
    exitRule: SWING_EXIT_RULE_EXACT,
    rationale: 'Strong uptrend',
    parameters: [],
    sources: [],
    status: 'ACTIVE',
    isClosed: false,
    currentPrice: 1010,
    dayChangePct: 1.0,
    liveReturnPct: 1.0,
    highestPriceSinceCall: 1015,
    lowestPriceSinceCall: 995,
    daysHeld: 3,
    lastCheckedAt: '2026-12-04T09:30:00.000Z',
    retentionUntil: '2027-03-01T04:00:00.000Z',
    healthStatus: 'INTACT',
    swingPolicyVersion: 'v2',
    ...overrides,
  };
}

async function run() {
  console.log('=== SWING P0/P1 PRODUCTION UPGRADE TESTS ===');

  const cfg = getLockedCallsConfig();
  assert.equal(cfg.SWING_NSE_MIN_TURNOVER_CR, 20);
  assert.equal(cfg.SWING_BSE_MIN_TURNOVER_CR, 10);
  assert.equal(cfg.SWING_MIN_MARKET_CAP_CR, 1000);
  assert.equal(cfg.SWING_MAX_OPEN_PER_SECTOR, 2);
  assert.equal(cfg.SWING_COMBINED_MAX_OPEN_PER_SECTOR, 3);
  assert.equal(cfg.SWING_DELIVERY_COST_PCT, 0.45);
  assert.equal(cfg.SWING_TRAILED_SL_BREAKEVEN_MULT, 1.005);
  assert.equal(cfg.SWING_MIN_SL_PCT, 3.5);
  assert.equal(cfg.SWING_MAX_SL_PCT, 9.0);
  assert.equal(cfg.SWING_EARNINGS_BLACKOUT_DAYS, 5);
  assert.ok(
    DEFAULT_LOCKED_CALLS_CONFIG.SWING_COMPLIANCE_DISCLAIMER.includes('Not SEBI-Registered')
  );
  console.log('  PASS: 1. Swing P0/P1 config constants & SEBI disclaimer verified');

  // 2. Surveillance safety: ASM/GSM, T2T (BE/BZ/T/Z), circuit-lock rejected unconditionally
  assert.equal(
    evaluateLongTermSurveillanceV2({
      symbol: 'BADASM',
      dayChangePct: 1.2,
      asmGsmSymbols: new Set(['BADASM']),
    }).reason,
    'ASM_GSM'
  );
  assert.equal(
    evaluateLongTermSurveillanceV2({
      symbol: 'T2TSTK',
      dayChangePct: 1.0,
      t2tSeriesInfo: { series: 'BE', isT2t: true },
    }).reason,
    'T2T_SURVEILLANCE'
  );
  assert.equal(
    evaluateLongTermSurveillanceV2({
      symbol: 'CIRC',
      dayChangePct: 5.0,
      dayHigh: 100,
      dayLow: 100,
      currentPrice: 100,
    }).reason,
    'CIRCUIT_LOCKED'
  );
  assert.equal(
    evaluateLongTermSurveillanceV2({
      symbol: 'CLEAN',
      dayChangePct: 1.5,
      dayHigh: 102,
      dayLow: 98,
      currentPrice: 101,
      asmGsmSymbols: new Set(['OTHER']),
      t2tSeriesInfo: { series: 'EQ', isT2t: false, isSurveillance: false },
    }).passed,
    true
  );
  console.log('  PASS: 2. Unified Surveillance (ASM/GSM + T2T + Circuit-Lock) verified');

  // 3. Fail-closed REGIME_UNKNOWN when benchmark feed fails
  const unknownRegime = await evaluateMarketRegime('NSE', null);
  assert.equal(unknownRegime.regime, 'REGIME_UNKNOWN');
  assert.equal(unknownRegime.hasBenchData, false);
  assert.ok(unknownRegime.note.includes('Swing'));
  console.log('  PASS: 3. Fail-closed REGIME_UNKNOWN benchmark handling verified');

  // 4. Trailing SL after T1 (Breakeven + Charges = Entry * 1.005, monotonic) + Legacy ownerAuditEngine compatibility
  assert.equal(computeTrailingSlAfterT1(100, 90), 95, 'Legacy computeTrailingSlAfterT1 MUST stay untouched for ownerAuditEngine');
  assert.ok(KAB_EXIT_RULE_EXACT.includes('30%') && KAB_EXIT_RULE_EXACT.includes('50%'));
  assert.equal(computeSwingTrailingSlAfterT1(1000, 940), roundUpToNseTick(1005));
  assert.equal(
    computeSwingTrailingSlAfterT1(1000, 940, 1020),
    1020,
    'Existing higher trailed SL must NEVER be lowered'
  );
  console.log('  PASS: 4. Swing Breakeven+Charges trailing SL + legacy ownerAuditEngine invariants verified');

  // 5. Gap-down SL fill realism + 0.45% delivery cost deduction (lockedCallsEngine + stickyCallsV2)
  const netWin = computeSwingClosedNetMetricsV2({
    entryPriceRef: 1000,
    stopLoss: 950,
    exitPrice: 1100,
  });
  assert.equal(netWin.grossReturnPct, 10);
  assert.equal(netWin.deliveryCostPct, 0.45);
  assert.equal(netWin.netReturnPct, 9.55);
  assert.equal(netWin.netR, 1.91);

  const swingCall = makeSwingCall({ entryPriceRef: 1000, stopLoss: 940, target1: 1090, target2: 1180 });
  const gapDownSl = evaluateStickyCloseOnCandlesV2({
    call: swingCall,
    feed: {
      currentPrice: 915,
      dayChangePct: -8.5,
      candles: [{ dateIso: '2026-12-05', open: 910, high: 930, low: 905, close: 915 }],
    },
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  });
  assert.equal(gapDownSl.closedNow, true);
  assert.equal(gapDownSl.stickyState, 'SL_HIT');
  assert.equal(gapDownSl.updatedCall.closedPrice, 910, 'Gap-down open (910) below SL (940) must fill at 910');
  assert.equal(gapDownSl.updatedCall.grossReturnPct, -9);
  assert.equal(gapDownSl.updatedCall.deliveryCostPct, 0.45);
  assert.equal(gapDownSl.updatedCall.netReturnPct, -9.45);
  assert.equal(gapDownSl.updatedCall.liveReturnPct, -9.45);
  assert.equal(gapDownSl.updatedCall.netR, -1.57);
  console.log('  PASS: 5. Swing gap-down SL fill + flat 0.45% delivery cost & Net R verified');

  // 6. Portfolio-wide Sector Cap (max 2 OPEN Swing/sector AND max 3 combined Swing+LT/sector)
  const cap1 = canAcceptSwingSectorUnderPortfolioCapV2({
    sector: 'Banking',
    openSwingCalls: [
      { sector: 'Banking', isClosed: false },
      { sector: 'Banking', isClosed: false },
    ],
    openLongTermCalls: [],
  });
  assert.equal(cap1.allowed, false, 'Max 2 OPEN Swing per sector must block 3rd Swing');

  const cap2 = canAcceptSwingSectorUnderPortfolioCapV2({
    sector: 'Banking',
    openSwingCalls: [{ sector: 'Banking', isClosed: false }],
    openLongTermCalls: [
      { sector: 'Banking', isClosed: false },
      { sector: 'Banking', isClosed: false },
    ],
  });
  assert.equal(cap2.allowed, false, 'Max 3 combined OPEN (1 Swing + 2 LT) must block 4th');

  const cap3 = canAcceptSwingSectorUnderPortfolioCapV2({
    sector: 'Banking',
    openSwingCalls: [{ sector: 'Banking', isClosed: false }],
    openLongTermCalls: [{ sector: 'Banking', isClosed: false }],
  });
  assert.equal(cap3.allowed, true, '1 Swing + 1 LT = 2 combined -> allowed');
  console.log('  PASS: 6. Portfolio-wide Swing Sector Cap (2 Swing / 3 combined) verified');

  // 7. Swing SL Clamp [3.5%, 9.0%] + NSE Tiered Tick Rounding
  const tightSwing = computeProRiskLevels(
    {
      currency: '₹',
      currentPrice: 1000,
      ema20: 995,
      ema50: 970,
      ema200: 900,
      rsi14: 55,
      macdHist: 2.5,
      atr14: 10,
      atrPct: 1.0,
      avgWeeklyMovePct: 2.0,
      volumeRatio: 1.2,
      low10: 990,
      pivotLows: [992],
      fiftyTwoWeekHigh: 1040,
      ret1Y: 22,
      ema200SlopePct: 1.2,
    },
    'swing'
  );
  assert.equal(tightSwing.levelsValid, true);
  const tightRiskPct = ((tightSwing.entryMid! - tightSwing.stopLoss) / tightSwing.entryMid!) * 100;
  assert.ok(tightRiskPct >= 3.5 && tightRiskPct <= 9.0, `Expected tight Swing SL >= 3.5%, got ${tightRiskPct.toFixed(2)}%`);
  assert.equal(tightSwing.stopLoss, roundDownToNseTick(tightSwing.stopLoss), 'SL must be NSE tick-rounded');
  assert.equal(tightSwing.target1, roundDownToNseTick(tightSwing.target1), 'T1 must be NSE tick-rounded');
  assert.equal(tightSwing.target2, roundDownToNseTick(tightSwing.target2), 'T2 must be NSE tick-rounded');
  assert.equal(tightSwing.trailedSlAfterT1, computeSwingTrailingSlAfterT1(tightSwing.entryMid!, tightSwing.stopLoss));

  const wideSwing = computeProRiskLevels(
    {
      currency: '₹',
      currentPrice: 1000,
      ema20: 990,
      ema50: 940,
      ema200: 850,
      rsi14: 55,
      macdHist: 2.5,
      atr14: 45,
      atrPct: 4.5,
      avgWeeklyMovePct: 8.0,
      volumeRatio: 1.3,
      low10: 890, // 890 * 0.985 = 876.65 => ~12.3% SL risk (> 9.0% cap!)
      pivotLows: [895],
      fiftyTwoWeekHigh: 1120,
      ret1Y: 30,
      ema200SlopePct: 1.8,
    },
    'swing'
  );
  assert.equal(wideSwing.levelsValid, false, 'Swing SL > 9.0% MUST set levelsValid = false');
  assert.equal(wideSwing.buySignalAllowed, false);
  assert.equal(wideSwing.rsiEntryStatus, 'INVALID_LEVELS');
  console.log('  PASS: 7. Swing SL clamp [3.5%, 9.0%] + NSE tiered tick rounding verified');

  // 8. Fail-Closed Null Fundamentals + MCap >= ₹1,000 Cr + 5-Day Pre-Earnings Blackout
  const nowMs = Date.parse('2026-12-10T06:00:00.000Z'); // IST 2026-12-10

  // Low MCap (< 1000 Cr) rejected
  assert.equal(
    evaluateSwingStrictFundamentalsAndEarningsV2({
      isFinancial: false,
      fund: makeFund({ marketCapCr: 850 }),
      hdRating: 8.5,
      passCount: 7,
      failCount: 0,
      rrValue: 2.5,
      nowMs,
    }).reason,
    'LOW_OR_MISSING_MARKET_CAP'
  );

  // Non-Banking null ROE & D/E rejected
  assert.equal(
    evaluateSwingStrictFundamentalsAndEarningsV2({
      isFinancial: false,
      fund: makeFund({ roePct: null, debtToEquityRatio: null }),
      hdRating: 8.5,
      passCount: 7,
      failCount: 0,
      rrValue: 2.5,
      nowMs,
    }).reason,
    'SKIP: MISSING_FUNDAMENTALS'
  );

  // Non-Banking null trailingEps rejected
  assert.equal(
    evaluateSwingStrictFundamentalsAndEarningsV2({
      isFinancial: false,
      fund: makeFund({ trailingEps: null }),
      hdRating: 8.5,
      passCount: 7,
      failCount: 0,
      rrValue: 2.5,
      nowMs,
    }).reason,
    'SKIP: MISSING_FUNDAMENTALS'
  );

  // Banking null ROE rejected; Banking null D/E allowed
  assert.equal(
    evaluateSwingStrictFundamentalsAndEarningsV2({
      isFinancial: true,
      fund: makeFund({ roePct: null, debtToEquityRatio: null }),
      hdRating: 8.5,
      passCount: 7,
      failCount: 0,
      rrValue: 2.5,
      nowMs,
    }).reason,
    'SKIP: MISSING_FUNDAMENTALS'
  );
  assert.equal(
    evaluateSwingStrictFundamentalsAndEarningsV2({
      isFinancial: true,
      fund: makeFund({ roePct: 15, debtToEquityRatio: null, nextEarningsDateIso: '2026-12-25' }),
      hdRating: 8.5,
      passCount: 7,
      failCount: 0,
      rrValue: 2.5,
      nowMs,
    }).passed,
    true
  );

  // 5-Day Pre-Earnings Blackout: 3 days away -> BLOCKED
  const earningsBlocked = evaluateSwingStrictFundamentalsAndEarningsV2({
    isFinancial: false,
    fund: makeFund({ nextEarningsDateIso: '2026-12-13' }),
    hdRating: 8.5,
    passCount: 7,
    failCount: 0,
    rrValue: 2.5,
    nowMs,
  });
  assert.equal(earningsBlocked.passed, false);
  assert.equal(earningsBlocked.reason, 'SKIP: UPCOMING_EARNINGS_BLACKOUT');

  // Earnings 6 days away -> ALLOWED, earningsDateMissingFlag = false
  const earningsClear = evaluateSwingStrictFundamentalsAndEarningsV2({
    isFinancial: false,
    fund: makeFund({ nextEarningsDateIso: '2026-12-16' }),
    hdRating: 8.5,
    passCount: 7,
    failCount: 0,
    rrValue: 2.5,
    nowMs,
  });
  assert.equal(earningsClear.passed, true);
  assert.equal(earningsClear.earningsDateMissingFlag, false);

  // Earnings date missing -> ALLOWED with earningsDateMissingFlag = true
  const earningsMissing = evaluateSwingEarningsBlackoutV2({
    nextEarningsDateIso: null,
    nowMs,
  });
  assert.equal(earningsMissing.blocked, false);
  assert.equal(earningsMissing.earningsDateMissingFlag, true);
  console.log('  PASS: 8. Fail-closed fundamentals, MCap >= ₹1,000 Cr & 5-day pre-earnings blackout verified');

  console.log('ALL SWING P0/P1 TESTS PASSED (8 test groups).');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
