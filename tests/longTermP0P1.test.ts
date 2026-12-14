import assert from 'node:assert/strict';
import type { LockedSystemCall } from '../src/types.ts';
import type { ChartMetrics, LiveFundamentals } from '../server/marketEngine.ts';
import { computeFundamentalFairValue } from '../server/marketEngine.ts';
import { DEFAULT_LOCKED_CALLS_CONFIG } from '../server/lockedCallsConfig.ts';
import {
  computeLongTermTrailingSlAfterT1,
  computeProRiskLevels,
  computeTrailingSlAfterT1,
  roundDownToNseTick,
  roundUpToNseTick,
} from '../server/proAnalysisRules.ts';
import {
  canAcceptSectorUnderPortfolioCapV2,
  computeLongTermClosedNetMetricsV2,
  evaluateLongTerm90DayFundamentalAuditV2,
  evaluateLongTermStage1FilterV2,
  evaluateLongTermStrictFundamentalsV2,
  evaluateLongTermSurveillanceV2,
  evaluateMarketRegime,
} from '../server/lockedCallsEngine.ts';
import { evaluateStickyCloseOnCandlesV2 } from '../server/stickyCallsV2.ts';
import { isHealthLabelEnabled } from '../server/healthLabelV2.ts';
import { isHealthLabelUiEnabled } from '../src/components/HealthLabelBadge.tsx';
import {
  isReportV2ServerEnabled,
  isReportV2UiEnabled,
  REPORT_V2_DISCLAIMER,
} from '../src/utils/longReportV2.ts';

function makeChartMetrics(overrides: Partial<ChartMetrics> = {}): ChartMetrics {
  return {
    currentPrice: 3600,
    prevClose: 3610,
    dayChangePct: -0.28,
    currency: '₹',
    exchangeName: 'NSI',
    shortName: 'Tata Consultancy Services Ltd',
    ema20: 3560,
    ema50: 3480,
    ema200: 3320,
    ema200SlopePct: 1.9,
    rsi14: 48,
    atr14: 75,
    atrPct: 2.08,
    macdHist: -4.2, // Intentionally negative to prove Long Term does NOT hard-reject MACD <= 0
    avgVol20: 1800000,
    latestVol: 1900000,
    volumeRatio: 1.05,
    avgTurnoverCr: 648,
    fiftyTwoWeekHigh: 4100,
    fiftyTwoWeekLow: 3100,
    low10: 3490,
    pivotLows: [3440, 3360],
    drawdownFromHighPct: -12.2,
    ret5D: 0.4,
    ret1M: 3.1,
    ret3M: 8.5,
    ret6M: 14.0,
    ret1Y: 22.0,
    ret3Y: 42.0,
    isMultiYearWeak: false,
    dayHigh: 3630,
    dayLow: 3570,
    ...overrides,
  } as ChartMetrics;
}

function makeFundamentals(overrides: Partial<LiveFundamentals> = {}): LiveFundamentals {
  return {
    trailingPe: 24,
    forwardPe: 21,
    priceToBook: 8.5,
    marketCapCr: 1300000,
    roePct: 28.5,
    returnOnAssetsPct: 18.2,
    debtToEquityRatio: 0.08,
    revenueGrowthPct: 11.5,
    earningsGrowthPct: 12.2,
    profitMarginPct: 19.4,
    operatingMarginPct: 24.5,
    dividendYieldPct: 1.6,
    trailingEps: 150,
    forwardEps: 165,
    bookValue: 420,
    operatingCashflowCr: 42000,
    netIncomeToCommonCr: 48000,
    cfoToPatRatio: 0.875,
    freeCashflowCr: 38000,
    targetMeanPrice: 4200,
    beta: 0.82,
    analystCount: 18,
    ...overrides,
  } as LiveFundamentals;
}

function makeLongTermCall(overrides: Partial<LockedSystemCall> = {}): LockedSystemCall {
  return {
    id: 'lock_long_term_NSE_TCS_1700000000000',
    section: 'long_term',
    market: 'NSE',
    symbol: 'TCS',
    companyName: 'Tata Consultancy Services Ltd',
    exchange: 'NSE',
    sector: 'IT Services',
    currency: '₹',
    calledAt: '2026-08-01T04:00:00.000Z',
    callDateLabel: '01 AUG 2026',
    expiryAt: '',
    callExpiryLabel: '',
    expiryDays: 0,
    holdingWindow: 'Long Term (1Y+)',
    entryPriceRef: 3600,
    entryMin: 3560,
    entryMax: 3640,
    stopLoss: 3250,
    target1: 4125,
    target2: 4650,
    riskReward: '1 : 3.0',
    slLogic: 'Below 200 DMA',
    targetLogic: 'Measured resistance',
    expiryLogic: '',
    hdRating: 8.7,
    accuracyScore: 88,
    passCount: 8,
    totalChecks: 8,
    setupType: 'A+ Compounder',
    entryRule: 'Buy in zone',
    exitRule: 'SL / T1 / T2',
    rationale: 'Strong compounder',
    parameters: [],
    sources: [],
    status: 'ACTIVE',
    isClosed: false,
    currentPrice: 3700,
    dayChangePct: 0.5,
    liveReturnPct: 2.78,
    highestPriceSinceCall: 3780,
    lowestPriceSinceCall: 3550,
    daysHeld: 120,
    lastCheckedAt: '2026-12-12T10:30:00.000Z',
    retentionUntil: '2027-08-01T04:00:00.000Z',
    ...overrides,
  };
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function runAll() {
  console.log('Running Long Term P0/P1 & Backward-Compatibility tests...');

  await test('1. P0-1: Surveillance blocks ASM/GSM, T2T (BE/BZ/T/Z), and circuit-locked stocks unconditionally', () => {
    const asmSet = new Set<string>(['SUZLON', 'PAYTM']);

    const asmCheck = evaluateLongTermSurveillanceV2({
      symbol: 'SUZLON',
      dayChangePct: 1.2,
      asmGsmSymbols: asmSet,
    });
    assert.equal(asmCheck.passed, false);
    assert.equal(asmCheck.reason, 'ASM_GSM');

    const t2tCheck = evaluateLongTermSurveillanceV2({
      symbol: 'TESTT2T',
      dayChangePct: 0.5,
      asmGsmSymbols: asmSet,
      t2tSeriesInfo: { series: 'BE', isT2t: true },
    });
    assert.equal(t2tCheck.passed, false);
    assert.equal(t2tCheck.reason, 'T2T_SURVEILLANCE');

    const circuitCheck = evaluateLongTermSurveillanceV2({
      symbol: 'CIRCUIT',
      dayChangePct: 19.95,
      dayHigh: 120,
      dayLow: 120,
      asmGsmSymbols: asmSet,
    });
    assert.equal(circuitCheck.passed, false);
    assert.equal(circuitCheck.reason, 'CIRCUIT_LOCKED');

    const cleanCheck = evaluateLongTermSurveillanceV2({
      symbol: 'TCS',
      dayChangePct: -0.5,
      dayHigh: 3630,
      dayLow: 3570,
      asmGsmSymbols: asmSet,
      t2tSeriesInfo: { series: 'EQ', isT2t: false, isSurveillance: false },
    });
    assert.equal(cleanCheck.passed, true);
  });

  await test('2. P0-1: Fail-closed Market Regime returns REGIME_UNKNOWN when benchmark fetch fails', async () => {
    const res = await evaluateMarketRegime('NSE', null);
    assert.equal(res.regime, 'REGIME_UNKNOWN');
    assert.equal(res.hasBenchData, false);
  });

  await test('3. P0-2: Fail-closed Missing Fundamentals (Non-Banking & Banking) + No Synthetic Technical Fair Value', () => {
    const validVal = {
      fairValue: 4100,
      upsidePct: 13.89,
      basisLabel: 'PE/Analyst',
      hasFundamentalBasis: true,
    };

    // Non-banking null ROE -> hard reject
    const nullRoe = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({ roePct: null }),
      valuation: validVal,
      hdRating: 8.6,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(nullRoe.passed, false);
    assert.equal(nullRoe.reason, 'SKIP: MISSING_FUNDAMENTALS');

    // Non-banking null D/E -> hard reject
    const nullDe = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({ debtToEquityRatio: null }),
      valuation: validVal,
      hdRating: 8.6,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(nullDe.passed, false);
    assert.equal(nullDe.reason, 'SKIP: MISSING_FUNDAMENTALS');

    // Non-banking trailingEps <= 0 -> hard reject
    const zeroEps = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({ trailingEps: 0 }),
      valuation: validVal,
      hdRating: 8.6,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(zeroEps.passed, false);
    assert.equal(zeroEps.reason, 'SKIP: MISSING_FUNDAMENTALS');

    // Banking/NBFC requires roePct != null && bookValue > 0 && (returnOnAssetsPct != null || profitMarginPct != null)
    const bankMissingBv = evaluateLongTermStrictFundamentalsV2({
      isFinancial: true,
      fund: makeFundamentals({
        bookValue: null,
        roePct: 16.5,
        returnOnAssetsPct: 1.9,
        debtToEquityRatio: null,
        operatingCashflowCr: null,
        cfoToPatRatio: null,
      }),
      valuation: { fairValue: 1950, upsidePct: 21.8, basisLabel: 'P/B + Analyst', hasFundamentalBasis: true },
      hdRating: 8.5,
      passCount: 8,
      failCount: 0,
      entryMid: 1600,
      stopLoss: 1450,
      target1: 1825,
      target2: 2050,
    });
    assert.equal(bankMissingBv.passed, false);
    assert.equal(bankMissingBv.reason, 'SKIP: MISSING_FUNDAMENTALS');

    const bankValid = evaluateLongTermStrictFundamentalsV2({
      isFinancial: true,
      fund: makeFundamentals({
        bookValue: 620,
        roePct: 16.5,
        returnOnAssetsPct: 1.9,
        debtToEquityRatio: null,
        operatingCashflowCr: null,
        cfoToPatRatio: null,
      }),
      valuation: { fairValue: 1950, upsidePct: 21.8, basisLabel: 'P/B + Analyst', hasFundamentalBasis: true },
      hdRating: 8.5,
      passCount: 8,
      failCount: 0,
      entryMid: 1600,
      stopLoss: 1450,
      target1: 1825,
      target2: 2050,
    });
    assert.equal(bankValid.passed, true);

    // Synthetic technical Fair Value (neither EPS nor Analyst Target) => hasFundamentalBasis === false => rejected
    const fvNoBasis = computeFundamentalFairValue(
      makeChartMetrics(),
      makeFundamentals({ trailingEps: null, forwardEps: null, targetMeanPrice: null, bookValue: null }),
      'IT Services'
    );
    assert.equal(fvNoBasis.hasFundamentalBasis, false);

    const syntheticReject = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals(),
      valuation: { ...fvNoBasis, upsidePct: 15 },
      hdRating: 8.6,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(syntheticReject.passed, false);
    assert.equal(syntheticReject.reason, 'SKIP: MISSING_FUNDAMENTALS');
  });

  await test('4. P0-3: Trailed SL After T1 = roundUpToNseTick(Entry * 1.005), never lowers, Swing helper preserved', () => {
    // Swing legacy helper MUST stay intact for Swing & Owner Audit
    assert.equal(computeTrailingSlAfterT1(100, 90), 95);

    // Long Term breakeven + charges: 3600 * 1.005 = 3618.00 (tick 0.10)
    assert.equal(computeLongTermTrailingSlAfterT1(3600, 3250), 3618);
    // Entry 200 => 200 * 1.005 = 201.00 (tick 0.01)
    assert.equal(computeLongTermTrailingSlAfterT1(200, 180), 201);
    // Never lowers if already higher than Entry * 1.005
    assert.equal(computeLongTermTrailingSlAfterT1(3600, 3250, 3750), 3750);
    assert.equal(roundUpToNseTick(1000.01), 1000.1);
    assert.equal(roundDownToNseTick(1000.09), 1000);
  });

  await test('5. P0-3: Gap-down SL fill realism + 0.45% round-trip delivery cost on Net Return & Net R', () => {
    const netMetrics = computeLongTermClosedNetMetricsV2({
      entryPriceRef: 1000,
      stopLoss: 900,
      exitPrice: 1150,
    });
    assert.equal(netMetrics.grossReturnPct, 15);
    assert.equal(netMetrics.deliveryCostPct, DEFAULT_LOCKED_CALLS_CONFIG.LONG_TERM_DELIVERY_COST_PCT);
    assert.equal(netMetrics.netReturnPct, 14.55);
    // Gross return 15% - 0.45% = 14.55%; riskPct = 10% => netR = 1.46
    assert.equal(netMetrics.netR, 1.46);

    // Sticky lifecycle gap-down SL hit: SL=900, bar opens at 870 -> closedPrice MUST be 870 (not 900)
    const call = makeLongTermCall({
      entryPriceRef: 1000,
      entryMin: 990,
      entryMax: 1010,
      stopLoss: 900,
      target1: 1150,
      target2: 1300,
    });
    const stickyRes = evaluateStickyCloseOnCandlesV2({
      call,
      feed: {
        candles: [
          { dateIso: '2026-08-02', open: 1005, high: 1020, low: 995, close: 1010 },
          { dateIso: '2026-08-03', open: 870, high: 895, low: 860, close: 880 },
        ],
        currentPrice: 880,
        dayChangePct: -12.87,
      },
      nowMs: Date.parse('2026-08-03T10:30:00.000Z'),
    });
    assert.equal(stickyRes.updatedCall.isClosed, true);
    assert.equal(stickyRes.updatedCall.status, 'SL_HIT');
    assert.equal(stickyRes.updatedCall.closedPrice, 870);
    assert.equal(stickyRes.updatedCall.deliveryCostPct, 0.45);
    assert.equal(stickyRes.updatedCall.grossReturnPct, -13);
    assert.equal(stickyRes.updatedCall.netReturnPct, -13.45);
  });

  await test('6. P0-4: BSE Liquidity Floor >= ₹10 Cr, Market Cap >= ₹1,500 Cr, Portfolio Sector Cap (max 2 LT / 3 combined)', () => {
    const bseLowLiq = evaluateLongTermStage1FilterV2({
      market: 'BSE',
      m: makeChartMetrics({ avgTurnoverCr: 6.5 }),
    });
    assert.equal(bseLowLiq.passed, false);
    assert.equal(bseLowLiq.reason, 'LOW_LIQUIDITY');

    const bseOkLiq = evaluateLongTermStage1FilterV2({
      market: 'BSE',
      m: makeChartMetrics({ avgTurnoverCr: 12.0 }),
    });
    assert.equal(bseOkLiq.passed, true);

    // Market Cap < ₹1,500 Cr hard reject
    const microCap = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({ marketCapCr: 1200 }),
      valuation: { fairValue: 4100, upsidePct: 13.8, basisLabel: 'PE', hasFundamentalBasis: true },
      hdRating: 8.5,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(microCap.passed, false);
    assert.equal(microCap.reason, 'LOW_OR_MISSING_MARKET_CAP');

    // Portfolio sector cap: max 2 LT, max 3 combined (Swing + LT)
    const ltIt1 = makeLongTermCall({ id: 'lt1', symbol: 'TCS', sector: 'IT Services' });
    const ltIt2 = makeLongTermCall({ id: 'lt2', symbol: 'INFY', sector: 'IT Services' });
    const swIt1 = makeLongTermCall({
      id: 'sw1',
      section: 'swing',
      symbol: 'WIPRO',
      sector: 'IT Services',
    });
    const swIt2 = makeLongTermCall({
      id: 'sw2',
      section: 'swing',
      symbol: 'HCLTECH',
      sector: 'IT Services',
    });

    // Already 2 open LT in IT -> block 3rd LT
    assert.equal(
      canAcceptSectorUnderPortfolioCapV2({
        sector: 'IT Services',
        openLongTermCalls: [ltIt1, ltIt2],
        openSwingCalls: [],
      }).allowed,
      false
    );
    // 1 LT + 2 Swing = 3 combined in IT -> block new LT
    assert.equal(
      canAcceptSectorUnderPortfolioCapV2({
        sector: 'IT Services',
        openLongTermCalls: [ltIt1],
        openSwingCalls: [swIt1, swIt2],
      }).allowed,
      false
    );
    // 1 LT + 1 Swing = 2 combined in IT -> allow
    assert.equal(
      canAcceptSectorUnderPortfolioCapV2({
        sector: 'IT Services',
        openLongTermCalls: [ltIt1],
        openSwingCalls: [swIt1],
      }).allowed,
      true
    );
  });

  await test('7. P1-1: Relaxed Long Term Accumulation Entry (50-20 EMA pullback, RSI 40-66, MACD<=0 & red day allowed)', () => {
    const pullbackMetrics = makeChartMetrics({
      currentPrice: 3550, // -0.28% from 20 EMA (within [-1%, +4%]) and +2.01% from 50 EMA (<= +8%)
      ema20: 3560,
      ema50: 3480,
      ema200: 3300,
      rsi14: 43,
      macdHist: -8.5,
      dayChangePct: -1.6,
    });
    const stage1 = evaluateLongTermStage1FilterV2({
      market: 'NSE',
      m: pullbackMetrics,
    });
    assert.equal(stage1.passed, true);

    const levels = computeProRiskLevels(pullbackMetrics, 'long_term');
    assert.equal(levels.buySignalAllowed, true);
    assert.equal(
      levels.trailedSlAfterT1,
      computeLongTermTrailingSlAfterT1(levels.entryMid ?? pullbackMetrics.currentPrice, levels.stopLoss)
    );

    // Overbought RSI > 66 rejected
    const hotRsi = evaluateLongTermStage1FilterV2({
      market: 'NSE',
      m: makeChartMetrics({ rsi14: 71 }),
    });
    assert.equal(hotRsi.passed, false);
    assert.equal(hotRsi.reason, 'RSI_OUT_OF_RANGE');
  });

  await test('8. P1-2 & P1-3: Valuation >= +5% (or >= 0% if ROE >= 22%), T2 Fair Value Cap & CFO/PAT >= 0.70', () => {
    // Low ROE (18%) with +2% upside -> reject
    const lowRoeLowUpside = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({ roePct: 18 }),
      valuation: { fairValue: 3672, upsidePct: 2.0, basisLabel: 'PE', hasFundamentalBasis: true },
      hdRating: 8.6,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(lowRoeLowUpside.passed, false);
    assert.equal(lowRoeLowUpside.reason, 'INSUFFICIENT_MARGIN_OF_SAFETY');

    // High ROE compounder (26%) with +1.1% upside -> allowed; technical T2 (4800 > 1.25 * 3640) capped or flagged
    const highRoeCompounder = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({ roePct: 26 }),
      valuation: { fairValue: 3640, upsidePct: 1.1, basisLabel: 'PE', hasFundamentalBasis: true },
      hdRating: 8.7,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3300,
      target1: 4050,
      target2: 4700, // 4700 > 3640 * 1.25 (4550) => cap = 4368 => blended = 0.3*4050 + 0.7*4368 = 4272.6 => R:R = 2.24 >= 2.0!
    });
    assert.equal(highRoeCompounder.passed, true);
    assert.equal(highRoeCompounder.adjustedTarget2, roundDownToNseTick(3640 * 1.2));
    assert.ok(highRoeCompounder.adjustedRrValue >= 2.0);
    assert.equal(highRoeCompounder.valuationStretchedFlag, false);

    // Non-financial CFO/PAT < 0.70 -> hard reject
    const weakCash = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({
        operatingCashflowCr: 15000,
        netIncomeToCommonCr: 48000,
        cfoToPatRatio: 0.3125,
      }),
      valuation: { fairValue: 4100, upsidePct: 13.8, basisLabel: 'PE', hasFundamentalBasis: true },
      hdRating: 8.6,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(weakCash.passed, false);
    assert.equal(weakCash.reason, 'LOW_CFO_TO_PAT');

    // Missing CFO -> pass with cfoMissingFlag = true
    const missingCfo = evaluateLongTermStrictFundamentalsV2({
      isFinancial: false,
      fund: makeFundamentals({
        operatingCashflowCr: null,
        cfoToPatRatio: null,
      }),
      valuation: { fairValue: 4100, upsidePct: 13.8, basisLabel: 'PE', hasFundamentalBasis: true },
      hdRating: 8.6,
      passCount: 8,
      failCount: 0,
      entryMid: 3600,
      stopLoss: 3250,
      target1: 4125,
      target2: 4650,
    });
    assert.equal(missingCfo.passed, true);
    assert.equal(missingCfo.cfoMissingFlag, true);
  });

  await test('9. P1-4 & Backward-Compatibility: 90-day Re-Audit warns pre-update OPEN calls without SL change, tightens activeTrailingSl ONLY on v2 calls', () => {
    const brokenFund = makeFundamentals({
      roePct: 7.5, // < 10%
      earningsGrowthPct: -18.0, // < -10%
      debtToEquityRatio: 1.45, // > 1.2
    });

    // Pre-update legacy OPEN call (no longTermPolicyVersion)
    const legacyOpen = makeLongTermCall({
      calledAt: '2026-08-01T04:00:00.000Z',
      stopLoss: 3250,
    });
    const legacyAudit = evaluateLongTerm90DayFundamentalAuditV2({
      call: legacyOpen,
      fundamentals: brokenFund,
      ema50: 3500,
      currentActiveSl: 3250,
      nowIso: '2026-12-13T09:00:00.000Z',
    });
    assert.equal(legacyAudit.thesisStatus, 'FUNDAMENTAL_BREAK');
    assert.ok(legacyAudit.reasons.length >= 2);
    // CRITICAL backward-compatibility: NO auto-close, NO SL mutation on pre-update call!
    assert.equal(legacyAudit.nextActiveTrailingSl, undefined);

    // New v2 call -> tightens activeTrailingSl = max(floor, roundDownToNseTick(ema50 * 0.98)) = 3430
    const newV2Call = makeLongTermCall({
      calledAt: '2026-08-01T04:00:00.000Z',
      stopLoss: 3250,
      longTermPolicyVersion: 'v2',
    });
    const v2Audit = evaluateLongTerm90DayFundamentalAuditV2({
      call: newV2Call,
      fundamentals: brokenFund,
      ema50: 3500,
      currentActiveSl: 3250,
      nowIso: '2026-12-13T09:00:00.000Z',
    });
    assert.equal(v2Audit.thesisStatus, 'FUNDAMENTAL_BREAK');
    assert.equal(v2Audit.nextActiveTrailingSl, roundDownToNseTick(3500 * 0.98));
  });

  await test('10. P1-5: HEALTH_LABEL_ENABLED & REPORT_V2_ENABLED default ON + SEBI Educational Disclaimer present', () => {
    assert.equal(isHealthLabelEnabled(undefined, {}), true);
    assert.equal(isHealthLabelUiEnabled(undefined), true);
    assert.equal(isReportV2ServerEnabled(undefined, {}), true);
    assert.equal(isReportV2UiEnabled(undefined), true);
    assert.equal(
      DEFAULT_LOCKED_CALLS_CONFIG.LONG_TERM_COMPLIANCE_DISCLAIMER,
      'Rule-Based Quantitative Model / Educational Research Output — Not SEBI-Registered Investment Advice'
    );
    assert.ok(
      REPORT_V2_DISCLAIMER.includes(
        DEFAULT_LOCKED_CALLS_CONFIG.LONG_TERM_COMPLIANCE_DISCLAIMER
      )
    );
  });

  console.log(`ALL LONG TERM P0/P1 TESTS PASSED (${passed}/10 test groups)!`);
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
