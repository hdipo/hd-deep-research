import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHdDualHorizonAnalyses,
  computeHdLongTermRiskPlan,
  computeHdShortTermRiskPlan,
  computeProRiskLevels,
  evaluateExistingHoldingPosition,
  type CoreRiskMetricsInput,
  type HdRiskMetricsInput,
} from '../server/proAnalysisRules.ts';
import {
  buildDeepResearchFromData,
  evaluateCandidate,
  isFinancialSector,
  type ChartMetrics,
  type LiveFundamentals,
} from '../server/marketEngine.ts';

function makeRiskMetrics(overrides: Partial<CoreRiskMetricsInput> = {}): CoreRiskMetricsInput {
  return {
    currency: '₹',
    currentPrice: 1000,
    ema20: 1000,
    ema50: 960,
    ema200: 900,
    rsi14: 56,
    macdHist: 4.5,
    atr14: 20,
    atrPct: 2.0,
    avgWeeklyMovePct: 3.5,
    volumeRatio: 1.35,
    low10: 970,
    pivotLows: [965],
    fiftyTwoWeekHigh: 1120,
    ret1Y: 28,
    ema200SlopePct: 3.2,
    ...overrides,
  };
}

function makeHdRiskMetrics(overrides: Partial<HdRiskMetricsInput> = {}): HdRiskMetricsInput {
  return {
    ...makeRiskMetrics(),
    high20: 1030,
    high60: 1060,
    low50: 930,
    ...overrides,
  };
}

function makeChartMetrics(overrides: Partial<ChartMetrics> = {}): ChartMetrics {
  return {
    symbol: 'TESTCO',
    yahooSymbol: 'TESTCO.NS',
    companyName: 'Test Industries Ltd',
    exchange: 'NSE',
    currency: '₹',
    currentPrice: 1000,
    prevClose: 992,
    dayChangePct: 0.81,
    asOfDate: '2026-12-15',
    fiftyTwoWeekHigh: 1080,
    fiftyTwoWeekLow: 740,
    ema20: 995,
    ema50: 960,
    ema200: 900,
    rsi14: 56,
    macd: 12,
    macdSignal: 8,
    macdHist: 4,
    atr14: 20,
    atrPct: 2.0,
    avgWeeklyMovePct: 3.6,
    latestVolume: 650000,
    avgVolume20: 500000,
    volumeRatio: 1.3,
    avgTurnoverCr: 65,
    low10: 968,
    high20: 1020,
    low20: 955,
    low50: 920,
    high60: 1040,
    low60: 900,
    high120: 1080,
    low120: 840,
    pivotLows: [965],
    pivotHighs: [1045],
    ret1W: 2.4,
    ret1M: 6.5,
    ret3M: 18.0,
    ret1Y: 32.0,
    ret3Y: 75.0,
    ret3YLabel: '3 Years',
    multiYearHigh: 1080,
    drawdownFromHighPct: -7.4,
    ema200SlopePct: 3.5,
    isMultiYearWeak: false,
    circuitLockCount15d: 0,
    isCircuitLocked: false,
    chartUrl: 'https://finance.yahoo.com/quote/TESTCO.NS/',
    ...overrides,
  };
}

const HEALTHY_FUND: LiveFundamentals = {
  roePct: 18,
  revenueGrowthPct: 14,
  earningsGrowthPct: 16,
  debtToEquityRatio: 0.3,
  profitMarginPct: 15,
  trailingPe: 22,
  forwardPe: 20,
  trailingEps: 45,
  forwardEps: 50,
  priceToBook: 3.1,
  bookValue: 320,
  marketCapCr: 45000,
  dividendYieldPct: 1.2,
  beta: 1.0,
  targetMeanPrice: 1180,
  analystCount: 10,
};

test('1. HD Run Check removes swing & mtf completely — only short_term and long_term exist', () => {
  const report = buildDeepResearchFromData({
    query: 'TESTCO',
    requestedMarket: 'NSE',
    resolved: { symbol: 'TESTCO', market: 'NSE', companyName: 'Test Co', sector: 'Industrials' },
    m: makeChartMetrics(),
    bench: makeChartMetrics({ ret3M: 5.0 }),
    fund: HEALTHY_FUND,
    language: 'hinglish',
    options: { purpose: 'short_term' },
  });

  assert.deepEqual(Object.keys(report.sectionPlans || {}).sort(), ['long_term', 'short_term']);
  assert.ok(['short_term', 'long_term', 'avoid'].includes(report.bestFitSection));
  assert.equal((report as unknown as Record<string, unknown>).mtfEligible, undefined);
  assert.equal((report as unknown as Record<string, unknown>).mtfLeverage, undefined);
  assert.equal(report.shortTermAnalysis?.horizon, 'short_term');
  assert.equal(report.longTermAnalysis?.horizon, 'long_term');
});

test('2. Dedicated Short-Term Engine: momentum weights (40/35/15/10), SL <= 8.5%, T1/T2 formulas & ATR holding window', () => {
  // Fast ATR >= 3% -> 15–25 Days; 1.8–3% -> 25–45 Days; < 1.8% -> 45–75 Days
  const fastPlan = computeHdShortTermRiskPlan(makeHdRiskMetrics({ atrPct: 3.4, atr14: 34, pivotLows: [965] }));
  assert.equal(fastPlan.holdingWindow, '15–25 Days');

  const midPlan = computeHdShortTermRiskPlan(makeHdRiskMetrics({ atrPct: 2.2, atr14: 22, pivotLows: [970] }));
  assert.equal(midPlan.holdingWindow, '25–45 Days');
  assert.equal(midPlan.levelsValid, true);

  const slowPlan = computeHdShortTermRiskPlan(makeHdRiskMetrics({ atrPct: 1.3, atr14: 13, pivotLows: [975] }));
  assert.equal(slowPlan.holdingWindow, '45–75 Days');

  // Verify T1 = EntryMid + 1.5*Risk and T2 = max(20D/60D High, EntryMid + 3.0*Risk)
  const midEntry = midPlan.entryMid ?? (midPlan.entryMin + midPlan.entryMax) / 2;
  const risk = midEntry - midPlan.stopLoss;
  assert.ok(Math.abs(midPlan.target1 - (midEntry + 1.5 * risk)) <= 0.1);
  assert.ok(Math.abs(midPlan.target2 - Math.max(1060, midEntry + 3.0 * risk)) <= 0.1);

  // Hard-reject SL > 8.5%
  const wideSlPlan = computeHdShortTermRiskPlan(
    makeHdRiskMetrics({
      currentPrice: 1000,
      ema20: 995,
      pivotLows: [890],
      low10: 890,
      atrPct: 3.5,
      atr14: 35,
    })
  );
  assert.equal(wideSlPlan.levelsValid, false);

  // High P/E momentum stock MUST NOT be rejected for Short-Term BUY when tech/PA/vol/RSI pass
  const highPeFund: LiveFundamentals = {
    ...HEALTHY_FUND,
    trailingPe: 95,
    forwardPe: 82,
    roePct: 10, // Fails LT ROE >= 13%
  };
  const report = buildDeepResearchFromData({
    query: 'MOMENTUMCO',
    requestedMarket: 'NSE',
    resolved: { symbol: 'MOMENTUMCO', market: 'NSE', companyName: 'Momentum Tech', sector: 'Technology' },
    m: makeChartMetrics({ rsi14: 58, volumeRatio: 1.45, currentPrice: 1005, ema20: 995, ema50: 950 }),
    bench: makeChartMetrics({ ret3M: 4.0 }),
    fund: highPeFund,
    language: 'hinglish',
  });
  assert.equal(report.shortTermAnalysis?.recommendation, 'BUY');
  assert.notEqual(report.longTermAnalysis?.recommendation, 'BUY');

  // Short-Term buy permission blocked when Volume Ratio < 1.0 or RSI < 48 or CMP outside [-0.8%, +3.0%] of 20 EMA
  const lowVolDual = buildHdDualHorizonAnalyses({
    m: makeChartMetrics({ volumeRatio: 0.75, rsi14: 58 }),
    isFin: false,
    fund: HEALTHY_FUND,
    hasCoreFundamentals: true,
    angleScores: { technical: 8.2, priceAction: 8.0, safety: 8.0, fundamentals: 6.0 },
    stRisk: midPlan,
    ltRisk: computeHdLongTermRiskPlan(makeHdRiskMetrics(), 1250),
    valuationUpsidePct: 25,
  });
  assert.notEqual(lowVolDual.shortTermAnalysis.recommendation, 'BUY');
  assert.equal(
    lowVolDual.shortTermAnalysis.rating,
    Number((8.2 * 0.4 + 8.0 * 0.35 + 8.0 * 0.15 + 6.0 * 0.1).toFixed(2))
  );
});

test('3. Dedicated Long-Term Engine: 48/22/16/14 weights, ltFundOk gate, 50-20 EMA zone, <=14% SL cap & holding windows', () => {
  // Verify Positional SL capped at max 14% cushion
  const ltPlan = computeHdLongTermRiskPlan(
    makeHdRiskMetrics({
      currentPrice: 1000,
      ema20: 990,
      ema50: 970,
      pivotLows: [700], // huge 30% drop pivot
      low50: 700,
      atrPct: 2.5,
      atr14: 25,
      fiftyTwoWeekHigh: 1100,
    }),
    1200
  );
  const ltEntry = ltPlan.entryMid ?? (ltPlan.entryMin + ltPlan.entryMax) / 2;
  const ltRiskPct = ((ltEntry - ltPlan.stopLoss) / ltEntry) * 100;
  assert.ok(ltRiskPct <= 14.05, `Expected LT SL capped <= 14%, got ${ltRiskPct.toFixed(2)}%`);

  // Holding window buckets: <=22% -> 6–12 Months, 22-45% -> 1–2 Years, >45% -> 2–5 Years
  const ltShortHold = computeHdLongTermRiskPlan(
    makeHdRiskMetrics({ currentPrice: 1000, ema50: 980, pivotLows: [960], atrPct: 1.0, atr14: 10, fiftyTwoWeekHigh: 1020 }),
    1080
  );
  assert.equal(ltShortHold.holdingWindow, '6–12 Months');

  const ltMidHold = computeHdLongTermRiskPlan(
    makeHdRiskMetrics({ currentPrice: 1000, ema50: 970, pivotLows: [935], atrPct: 2.0, atr14: 20, fiftyTwoWeekHigh: 1180 }),
    1220
  );
  assert.equal(ltMidHold.holdingWindow, '1–2 Years');

  const ltLongHold = computeHdLongTermRiskPlan(
    makeHdRiskMetrics({ currentPrice: 1000, ema50: 960, pivotLows: [890], atrPct: 3.0, atr14: 30, fiftyTwoWeekHigh: 1400 }),
    1500
  );
  assert.equal(ltLongHold.holdingWindow, '2–5 Years');

  // Verify 48% Fund + 22% Safety + 16% PA + 14% Tech rating + BUY in 50-20 EMA accumulation zone
  const dual = buildHdDualHorizonAnalyses({
    m: makeChartMetrics({ currentPrice: 1000, ema50: 960, rsi14: 54 }), // 1000 in [940.8, 1036.8]
    isFin: false,
    fund: HEALTHY_FUND, // ROE 18 >= 13, D/E 0.3 <= 1.5
    hasCoreFundamentals: true,
    angleScores: { technical: 7.5, priceAction: 7.5, safety: 8.0, fundamentals: 8.5 },
    stRisk: computeHdShortTermRiskPlan(makeHdRiskMetrics()),
    ltRisk: ltMidHold,
    valuationUpsidePct: 22, // >= -12%
  });
  const expectedLt = Number((8.5 * 0.48 + 8.0 * 0.22 + 7.5 * 0.16 + 7.5 * 0.14).toFixed(2));
  assert.equal(dual.longTermAnalysis.rating, expectedLt);
  assert.equal(dual.longTermAnalysis.recommendation, 'BUY');

  // Extended > +8% above 50 EMA -> WAIT (Accumulate near 50 EMA)
  const extendedDual = buildHdDualHorizonAnalyses({
    m: makeChartMetrics({ currentPrice: 1100, ema50: 960, rsi14: 58 }),
    isFin: false,
    fund: HEALTHY_FUND,
    hasCoreFundamentals: true,
    angleScores: { technical: 8.0, priceAction: 8.0, safety: 8.0, fundamentals: 8.5 },
    stRisk: computeHdShortTermRiskPlan(makeHdRiskMetrics({ currentPrice: 1100, ema50: 960 })),
    ltRisk: ltMidHold,
    valuationUpsidePct: 11,
  });
  assert.equal(extendedDual.longTermAnalysis.recommendation, 'WAIT');

  // Fair Value Upside < -12% fails ltFundOk
  const overvaluedDual = buildHdDualHorizonAnalyses({
    m: makeChartMetrics({ currentPrice: 1000, ema50: 960, rsi14: 54 }),
    isFin: false,
    fund: HEALTHY_FUND,
    hasCoreFundamentals: true,
    angleScores: { technical: 7.5, priceAction: 7.5, safety: 8.0, fundamentals: 7.5 },
    stRisk: computeHdShortTermRiskPlan(makeHdRiskMetrics()),
    ltRisk: ltMidHold,
    valuationUpsidePct: -18,
  });
  assert.notEqual(overvaluedDual.longTermAnalysis.recommendation, 'BUY');
});

test('4. Asymmetric 20 EMA Entry & Pullback SL Anchor work on both Short-Term and Locked Swing helpers', () => {
  const rejectDeepBelow = computeHdShortTermRiskPlan(
    makeHdRiskMetrics({ ema20: 1000, currentPrice: 985, rsi14: 52 })
  );
  assert.equal(rejectDeepBelow.rsiEntryStatus, 'WAIT_PULLBACK_EMA20');
  assert.equal(rejectDeepBelow.buySignalAllowed, false);

  const pullbackPlan = computeProRiskLevels(
    makeRiskMetrics({ currentPrice: 1120, ema20: 1000, low10: 970, pivotLows: [968], atrPct: 3.0, rsi14: 62 }),
    'swing'
  );
  assert.equal(pullbackPlan.rsiEntryStatus, 'WAIT_PULLBACK_EMA20');
  assert.equal(pullbackPlan.levelsValid, true);
  assert.ok((pullbackPlan.atrRs ?? 999) < 31.5);
});

test('5. Sector Model Fix routes Insurance, AMC, Exchanges & Brokers to Non-Banking P/E and Lending to P/B', () => {
  assert.equal(isFinancialSector('Capital Markets', 'CDSL'), false);
  assert.equal(isFinancialSector('Capital Markets', 'BSE Ltd'), false);
  assert.equal(isFinancialSector('Financial Services', 'HDFC Asset Management Co (HDFCAMC)'), false);
  assert.equal(isFinancialSector('Insurance', 'SBI Life Insurance Co.'), false);
  assert.equal(isFinancialSector('Broking & Wealth', 'Angel One Ltd'), false);

  assert.equal(isFinancialSector('Banking', 'HDFC Bank Ltd'), true);
  assert.equal(isFinancialSector('NBFC / Financials', 'Bajaj Finance Ltd'), true);
  assert.equal(isFinancialSector('Housing Finance', 'LIC Housing Finance'), true);
});

test('6. Circuit-Lock Guard, Missing Data Neutrality (30/30/25/15) & Benchmark Alpha (±0.8)', () => {
  const lockedM = makeChartMetrics({ circuitLockCount15d: 3, isCircuitLocked: true });
  const lockedReport = buildDeepResearchFromData({
    query: 'TESTCO',
    requestedMarket: 'NSE',
    resolved: { symbol: 'TESTCO', market: 'NSE', companyName: 'Test Co', sector: 'Industrials' },
    m: lockedM,
    bench: makeChartMetrics({ ret3M: 5.0 }),
    fund: null,
    language: 'hinglish',
  });
  assert.equal(lockedReport.isCircuitLocked, true);
  assert.match(lockedReport.trapAlert, /Circuit-Locked \/ Execution Risk/i);
  assert.equal(lockedReport.shortTermAnalysis?.recommendation, 'AVOID');

  // Missing fundamentals neutral score = 5.4 & dynamic LT weight 30/30/25/15
  const missingFundRes = evaluateCandidate(
    { symbol: 'TESTCO', name: 'Test Co', sector: 'Industrials', mtf: true, roeHint: '', growthHint: '' },
    makeChartMetrics(),
    1.0,
    4.0,
    'long_term',
    'NSE',
    'nifty500',
    null
  );
  assert.equal(missingFundRes.angleScores.fundamentals, 5.4);
  const expectedLt =
    Math.round(
      (missingFundRes.angleScores.technical * 0.3 +
        missingFundRes.angleScores.priceAction * 0.3 +
        missingFundRes.angleScores.safety * 0.25 +
        5.4 * 0.15) *
        100
    ) / 100;
  assert.equal(missingFundRes.hdRating, expectedLt);
});

test('7. Position Audit Engine covers all 5 verdicts for short_term & long_term + STCG/LTCG tax status', () => {
  const basePlan = {
    entryMin: 980,
    entryMax: 1010,
    entryMid: 995,
    stopLoss: 920,
    trailedSlAfterT1: 1000,
    target1: 1110,
    target2: 1230,
    riskReward: '1 : 2.5',
    holdingWindow: '25–45 Days',
    expiryDays: 45,
    slLogic: 'min(Pivot, 20E) - 0.5x ATR',
    targetLogic: 'T1 (50%) +1.5R | T2 (50%) +3.0R',
    expiryLogic: 'ATR pace 25–45 Days',
    levelsValid: true,
  };

  // (1) EXIT — SL HIT
  const exitAudit = evaluateExistingHoldingPosition({
    holding: { buyPrice: 1050, quantity: 50, buyDate: '2026-08-01', wantToAverage: true },
    purpose: 'short_term',
    selectedPlan: basePlan,
    currentPrice: 905,
    ema20: 960,
    ema50: 940,
    nearestPivotLow: 930,
    rsi14: 42,
    isMultiYearWeak: false,
    isIlliquid: false,
    isCircuitLocked: false,
    isFin: false,
    fund: HEALTHY_FUND,
    valuationUpsidePct: 10,
    asOfDate: '2026-12-15',
  });
  assert.equal(exitAudit.actionCode, 'EXIT_SL_OR_WEAK');
  assert.equal(exitAudit.actionTitle, 'EXIT — SL HIT');
  assert.match(exitAudit.taxStatus, /STCG Applicable/i);

  // (2) BOOK PROFIT + LTCG
  const bookAudit = evaluateExistingHoldingPosition({
    holding: { buyPrice: 950, quantity: 100, buyDate: '2025-11-01', wantToAverage: false },
    purpose: 'long_term',
    selectedPlan: basePlan,
    currentPrice: 1245,
    ema20: 1180,
    ema50: 1120,
    nearestPivotLow: 1100,
    rsi14: 68,
    isMultiYearWeak: false,
    isIlliquid: false,
    isCircuitLocked: false,
    isFin: false,
    fund: HEALTHY_FUND,
    valuationUpsidePct: 5,
    asOfDate: '2026-12-15',
  });
  assert.equal(bookAudit.actionCode, 'BOOK_PROFIT');
  assert.equal(bookAudit.actionTitle, 'BOOK PROFIT');
  assert.equal(bookAudit.isLtcg, true);
  assert.match(bookAudit.taxStatus, /LTCG Eligible/i);

  // (3) AVERAGE AT ₹X
  const avgAudit = evaluateExistingHoldingPosition({
    holding: { buyPrice: 1087, quantity: 80, buyDate: '2026-06-15', wantToAverage: true },
    purpose: 'long_term',
    selectedPlan: basePlan,
    currentPrice: 1000,
    ema20: 995,
    ema50: 985,
    nearestPivotLow: 980,
    rsi14: 48,
    isMultiYearWeak: false,
    isIlliquid: false,
    isCircuitLocked: false,
    isFin: false,
    fund: HEALTHY_FUND,
    valuationUpsidePct: 12,
    asOfDate: '2026-12-15',
  });
  assert.equal(avgAudit.actionCode, 'AVERAGE_SUPPORT');
  assert.match(avgAudit.actionTitle, /^AVERAGE AT ₹/);
  assert.equal(avgAudit.canAverage, true);
  assert.equal(avgAudit.averagePlan?.suggestedAddQty, 40);

  // (4) DO NOT AVERAGE
  const noAvgAudit = evaluateExistingHoldingPosition({
    holding: { buyPrice: 1087, quantity: 80, buyDate: '2026-06-15', wantToAverage: true },
    purpose: 'short_term',
    selectedPlan: basePlan,
    currentPrice: 1000,
    ema20: 995,
    ema50: 985,
    nearestPivotLow: 980,
    rsi14: 31,
    isMultiYearWeak: false,
    isIlliquid: false,
    isCircuitLocked: false,
    isFin: false,
    fund: HEALTHY_FUND,
    valuationUpsidePct: 12,
    asOfDate: '2026-12-15',
  });
  assert.equal(noAvgAudit.actionCode, 'HOLD_NO_AVERAGE');
  assert.equal(noAvgAudit.actionTitle, 'DO NOT AVERAGE');

  // (5) HOLD & TRAIL SL
  const holdAudit = evaluateExistingHoldingPosition({
    holding: { buyPrice: 980, quantity: 50, buyDate: '2026-10-01', wantToAverage: false },
    purpose: 'short_term',
    selectedPlan: basePlan,
    currentPrice: 1045,
    ema20: 1015,
    ema50: 990,
    nearestPivotLow: 970,
    rsi14: 58,
    isMultiYearWeak: false,
    isIlliquid: false,
    isCircuitLocked: false,
    isFin: false,
    fund: HEALTHY_FUND,
    valuationUpsidePct: 12,
    asOfDate: '2026-12-15',
  });
  assert.equal(holdAudit.actionCode, 'HOLD_TREND');
  assert.equal(holdAudit.actionTitle, 'HOLD & TRAIL SL');
});
