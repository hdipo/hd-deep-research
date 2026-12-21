import test from 'node:test';
import assert from 'node:assert/strict';
import type { NewsIntradayCall } from '../src/types.ts';
import {
  getNextTradingDay,
  getNseTickSize,
  getPreviousTradingDay,
  isFnoEligibleSymbol,
  isNseTradingDay,
  parseIstDateTimeToUtcMs,
  resolveNewsTradeDate,
} from '../server/newsDeskConfig.ts';
import {
  classifyVerifiedNewsV3,
  computeDayRiskStateV3,
  computeLedgerMetricsV3,
  computeLiveNewsLevelsV3,
  computeMorningIntradayLevelsV3,
  computeQtyGuideV3,
  computeRankScoreV3,
  evaluateIntradayExecutionStepV3,
  evaluateSafetyAndPricedInGuardsV3,
  evaluateSingleShotEntry0920V32,
  getPipelineStageAtUtcMs,
  isBlockedByMorningCrossTabGuard,
  scoreVerifiedNewsV3,
  validateSideEligibilityV3,
} from '../server/newsIntradayEngine.ts';
import {
  getNewsDiscoveryUniverseCount,
  resolveCompletedPrevDayIndex,
} from '../server/newsScheduler.ts';
import {
  getOfficialNifty500Stocks,
  matchNifty500StocksInHeadline,
} from '../server/nifty500Universe.ts';
import { NIFTY_500_UNIVERSE } from '../server/marketEngine.ts';
import {
  getIstDateIso,
  normalizeExchangeSymbol,
  toSafeHttpUrl,
} from '../src/utils/safeHelpers.ts';

function makeLockedCall(overrides: Partial<NewsIntradayCall> = {}): NewsIntradayCall {
  return {
    id: '2026-12-07_RELIANCE',
    tradeDate: '2026-12-07',
    symbol: 'RELIANCE',
    companyName: 'Reliance Industries Ltd',
    exchange: 'NSE',
    side: 'BUY',
    category: 'ORDER_WIN',
    newsTitle: 'Reliance wins Rs 4,500 crore EPC contract',
    newsSource: 'NSE Exchange Filing',
    newsTime: '2026-12-06T14:00:00.000Z',
    filterTime: '2026-12-06T14:05:00.000Z',
    score: 8.4,
    scoreBreakdown: { freshness: 2.2, surprise: 2.0, earningsImpact: 2.6, sectorTailwind: 1.6, total: 8.4 },
    impactTag: 'IMPACT_LEFT',
    entry: 1502.0,
    sl: 1494.0,
    target: 1514.8,
    risk: 8.0,
    rr: 1.6,
    tag: 'LIQUID',
    qtyMultiplier: 1,
    status: 'PENDING',
    rank: 1,
    rankScore: 12.0,
    source: 'MORNING',
    atr14: 20,
    prevClose: 1495,
    preOpenPrice: 1500,
    createdAt: '2026-12-07T03:42:00.000Z',
    expiresAt: '2027-03-07T03:42:00.000Z',
    updatedAt: '2026-12-07T03:42:00.000Z',
    ...overrides,
  };
}

test('Section 2 & 14: Friday night news maps to Monday tradeDate; Holiday maps to next trading day & never locks', () => {
  // Friday 2026-12-04 20:00 IST -> Monday 2026-12-07
  const friNightUtc = parseIstDateTimeToUtcMs('2026-12-04', 20, 0);
  assert.equal(resolveNewsTradeDate(friNightUtc), '2026-12-07');
  assert.equal(getPreviousTradingDay('2026-12-07'), '2026-12-04');
  assert.equal(getNextTradingDay('2026-12-04'), '2026-12-07');

  // NSE Holiday 2026-12-25 (Christmas Friday) -> isNseTradingDay false, stage stays NIGHT even at 09:13 IST, tradeDate = Monday 2026-12-28
  assert.equal(isNseTradingDay('2026-12-25'), false);
  const holiday0913 = parseIstDateTimeToUtcMs('2026-12-25', 9, 13);
  const st = getPipelineStageAtUtcMs(holiday0913);
  assert.equal(st.isTradingDay, false);
  assert.equal(st.stage, 'NIGHT');
  assert.equal(st.tradeDate, '2026-12-28');

  // Trading day stage windows (v3.3): strictly 09:20-09:23 = STAGE2_LOCK (NOT 09:19 or 09:24), MARKET_LIVE at 09:24+
  assert.notEqual(getPipelineStageAtUtcMs(parseIstDateTimeToUtcMs('2026-12-07', 9, 19)).stage, 'STAGE2_LOCK');
  assert.equal(getPipelineStageAtUtcMs(parseIstDateTimeToUtcMs('2026-12-07', 9, 20)).stage, 'STAGE2_LOCK');
  assert.equal(getPipelineStageAtUtcMs(parseIstDateTimeToUtcMs('2026-12-07', 9, 23)).stage, 'STAGE2_LOCK');
  assert.equal(getPipelineStageAtUtcMs(parseIstDateTimeToUtcMs('2026-12-07', 9, 24)).stage, 'MARKET_LIVE');
  assert.equal(getPipelineStageAtUtcMs(parseIstDateTimeToUtcMs('2026-12-07', 9, 25)).stage, 'MARKET_LIVE');
});

test('Section 4 & 5: Verified categories, corporate action gates, auto-rejects, 0-10 score, and F&O-only SELL', () => {
  const validOrder = classifyVerifiedNewsV3({
    symbol: 'LT',
    headline: 'L&T bags Rs 5,000 crore metro infrastructure order',
    newsSource: 'NSE Exchange Filing',
    newsTime: '2026-12-06T13:00:00.000Z',
  });
  assert.equal(validOrder.passed, true);
  assert.equal(validOrder.category, 'ORDER_WIN');
  assert.equal(validOrder.side, 'BUY');

  // Corporate action gates: Buyback tender >= 15% passes, < 15% fails
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'TCS',
      headline: 'TCS Board approves Rs 17,000 Cr tender offer buyback at 18% premium',
      newsSource: 'BSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    true
  );
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'TCS',
      headline: 'TCS Board approves tender offer buyback at 10% premium',
      newsSource: 'BSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    false
  );

  // Bonus/split record-date reminder rejected; board approval day passes
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'BEL',
      headline: 'BEL bonus issue record date reminder for shareholders',
      newsSource: 'NSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    false
  );
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'BEL',
      headline: 'BEL Board approves 1:1 bonus shares issue',
      newsSource: 'NSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
      isBoardApprovalDay: true,
    }).passed,
    true
  );

  // Special dividend >= 3% yield passes; routine dividend fails
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'COALINDIA',
      headline: 'Coal India declares special dividend with 4.2% yield',
      newsSource: 'NSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    true
  );
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'ITC',
      headline: 'ITC declares interim dividend of Rs 6 per share',
      newsSource: 'NSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    false
  );

  // Auto-rejects: board meeting intimation, WhatsApp rumor, mixed bulk deal
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'ULTRACEMCO',
      headline: 'Board meeting to consider quarterly results on Dec 15',
      newsSource: 'NSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    false
  );
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'RELIANCE',
      headline: 'WhatsApp rumor says Reliance to acquire tech firm',
      newsSource: 'Telegram Channel',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    false
  );
  assert.equal(
    classifyVerifiedNewsV3({
      symbol: 'INFY',
      headline: 'Bulk deal in Infosys with mixed unclear parties',
      newsSource: 'NSE Exchange Filing',
      newsTime: '2026-12-06T13:00:00.000Z',
    }).passed,
    false
  );

  // Score < 6.5 skipped (v3.3); sectorTailwind clamped [-0.5, +1.5]; SELL strictly F&O only
  assert.equal(
    scoreVerifiedNewsV3({ freshness: 2.0, surprise: 1.5, earningsImpact: 2.0, sectorTailwind: 0.8 }).passed,
    false
  ); // 6.3 < 6.5
  const clampedHighTailwind = scoreVerifiedNewsV3({
    freshness: 2.0,
    surprise: 2.0,
    earningsImpact: 2.5,
    sectorTailwind: 3.0,
  });
  assert.equal(clampedHighTailwind.breakdown.sectorTailwind, 1.5);
  assert.equal(clampedHighTailwind.passed, true);
  const clampedLowTailwind = scoreVerifiedNewsV3({
    freshness: 2.0,
    surprise: 2.0,
    earningsImpact: 3.0,
    sectorTailwind: -2.0,
  });
  assert.equal(clampedLowTailwind.breakdown.sectorTailwind, -0.5);
  assert.equal(clampedLowTailwind.breakdown.total, 6.5);
  assert.equal(clampedLowTailwind.passed, true);

  assert.equal(isFnoEligibleSymbol('RELIANCE'), true);
  assert.equal(validateSideEligibilityV3('RELIANCE', 'SELL').passed, true);
  assert.equal(validateSideEligibilityV3('TINYSMALLCAP', 'SELL').passed, false);
  assert.equal(validateSideEligibilityV3('TINYSMALLCAP', 'BUY').passed, true);
});

test('Section 6 & 14: PreOpen gap >= 1.2x ATR% = PRICED_IN, BUY gap -1.2% = NEWS_IGNORED, 10-day 2.3x ATR = skip, missing data = skip', () => {
  const base = {
    symbol: 'RELIANCE',
    side: 'BUY' as const,
    score: 8.2,
    newsTime: '2026-12-06T13:00:00.000Z',
    atr14: 20, // ATR% = 20/1000 = 2.0%
    prevClose: 1000,
    preOpenPrice: 1005, // +0.5% gap
    tenDayAgoClose: 990, // +0.5x ATR -> IMPACT_LEFT
    dailyTurnoverCr: 120,
    niftyGapPct: 0.2,
    indiaVix: 14,
  };

  // Clean pass
  const ok = evaluateSafetyAndPricedInGuardsV3(base);
  assert.equal(ok.passed, true);
  assert.equal(ok.impactTag, 'IMPACT_LEFT');
  assert.equal(ok.liquidityTag, 'LIQUID');
  assert.equal(ok.qtyMultiplier, 1);

  // Pre-open gap >= 1.2 x ATR% (2.0% * 1.2 = 2.4%) -> PRICED_IN
  const pricedIn = evaluateSafetyAndPricedInGuardsV3({ ...base, preOpenPrice: 1025 }); // +2.5%
  assert.equal(pricedIn.passed, false);
  assert.match(pricedIn.rejectReason || '', /PRICED_IN/);

  // BUY + gap -1.2% -> NEWS_IGNORED
  const ignoredBuy = evaluateSafetyAndPricedInGuardsV3({ ...base, preOpenPrice: 988 }); // -1.2%
  assert.equal(ignoredBuy.passed, false);
  assert.match(ignoredBuy.rejectReason || '', /NEWS_IGNORED/);

  // SELL + gap +1.2% -> NEWS_IGNORED
  const ignoredSell = evaluateSafetyAndPricedInGuardsV3({
    ...base,
    side: 'SELL',
    preOpenPrice: 1012, // +1.2%
    tenDayAgoClose: 1005,
  });
  assert.equal(ignoredSell.passed, false);
  assert.match(ignoredSell.rejectReason || '', /NEWS_IGNORED/);

  // 10-day move 2.3x ATR -> skip
  const tenDayTooMuch = evaluateSafetyAndPricedInGuardsV3({ ...base, tenDayAgoClose: 954 }); // (1000-954)/20 = 2.3x
  assert.equal(tenDayTooMuch.passed, false);
  assert.match(tenDayTooMuch.rejectReason || '', /10-day move/);

  // 10-day move 1.5x ATR -> PARTLY_PRICED (v3.3: needs score >= 7.8, qty half)
  const partlyLowScore = evaluateSafetyAndPricedInGuardsV3({ ...base, tenDayAgoClose: 970, score: 7.5 });
  assert.equal(partlyLowScore.passed, false);
  const partlyHighScore = evaluateSafetyAndPricedInGuardsV3({ ...base, tenDayAgoClose: 970, score: 7.9 });
  assert.equal(partlyHighScore.passed, true);
  assert.equal(partlyHighScore.impactTag, 'PARTLY_PRICED');
  assert.equal(partlyHighScore.qtyMultiplier, 0.5);

  // Missing ATR or pre-open -> SKIP, zero defaults
  assert.equal(evaluateSafetyAndPricedInGuardsV3({ ...base, atr14: null }).passed, false);
  assert.equal(evaluateSafetyAndPricedInGuardsV3({ ...base, preOpenPrice: null }).passed, false);
  assert.equal(evaluateSafetyAndPricedInGuardsV3({ ...base, indiaVix: null }).passed, false);

  // Turnover (v3.3): < 25 Cr = SKIP, 25-75 Cr = LOW LIQUIDITY (0.5x qty, 0.20R cost), >= 75 Cr = LIQUID (0.12R cost)
  assert.equal(evaluateSafetyAndPricedInGuardsV3({ ...base, dailyTurnoverCr: 20 }).passed, false);
  const lowLiq = evaluateSafetyAndPricedInGuardsV3({ ...base, dailyTurnoverCr: 50 });
  assert.equal(lowLiq.passed, true);
  assert.equal(lowLiq.liquidityTag, 'LOW LIQUIDITY');
  assert.equal(lowLiq.qtyMultiplier, 0.5);
  assert.equal(lowLiq.costR, 0.2);
  assert.equal(ok.costR, 0.12);

  // Surveillance stale caps qtyMultiplier at 0.5x
  const staleSurv = evaluateSafetyAndPricedInGuardsV3({ ...base, surveillanceStale: true });
  assert.equal(staleSurv.passed, true);
  assert.equal(staleSurv.surveillanceStale, true);
  assert.equal(staleSurv.qtyMultiplier, 0.5);

  // 5%/10% band & flat OHLC circuit lock detection
  assert.equal(
    evaluateSafetyAndPricedInGuardsV3({ ...base, priceBandPct: 5, first5mHigh: 1049.5, first5mLow: 1002 }).passed,
    false
  );
  assert.equal(
    evaluateSafetyAndPricedInGuardsV3({ ...base, first5mHigh: 1050, first5mLow: 1050 }).passed,
    false
  );

  // Nifty gap < -0.8% or VIX > 20 blocks BUY; Nifty gap > +0.8% halves SELL qty
  assert.equal(evaluateSafetyAndPricedInGuardsV3({ ...base, niftyGapPct: -0.9 }).passed, false);
  assert.equal(evaluateSafetyAndPricedInGuardsV3({ ...base, indiaVix: 21 }).passed, false);
  const sellGapUp = evaluateSafetyAndPricedInGuardsV3({
    ...base,
    side: 'SELL',
    preOpenPrice: 995, // -0.5%
    tenDayAgoClose: 1005, // 0.25x ATR down
    niftyGapPct: 1.0,
  });
  assert.equal(sellGapUp.passed, true);
  assert.equal(sellGapUp.qtyMultiplier, 0.5);
});

test('Section 7 & 9 (v3.3): NSE tiered ticks, 09:20 5m SL-Limit levels, 5m exhaustion guard, Dual R:R (>=1.50 / >=1.40), Qty guide, RankScore', () => {
  // P0 NSE Cash Tiered Tick Sizes across all 6 tiers
  assert.equal(getNseTickSize(150), 0.01);
  assert.equal(getNseTickSize(249.99), 0.01);
  assert.equal(getNseTickSize(250), 0.05);
  assert.equal(getNseTickSize(1000), 0.05);
  assert.equal(getNseTickSize(1000.05), 0.1);
  assert.equal(getNseTickSize(5000), 0.1);
  assert.equal(getNseTickSize(5001), 0.5);
  assert.equal(getNseTickSize(10000), 0.5);
  assert.equal(getNseTickSize(10001), 1.0);
  assert.equal(getNseTickSize(20000), 1.0);
  assert.equal(getNseTickSize(25000), 5.0);

  // Completed 09:15-09:20 5m BUY setup at ₹1005 (tick 0.10):
  // Trigger = 1005.10, Limit = 1006.70 (+0.08*20), Risk = clamp(10, 10.051, 25.1275) => SL = 995.00, risk = 10.10
  // Target = roundDown(1005.10 + 1.6*10.10 = 1021.26) = 1021.20; rr = 1.59, limitRr = 1.44
  const lvl = computeMorningIntradayLevelsV3({
    side: 'BUY',
    preOpenPrice: 1001,
    first5mOpen: 1001,
    first5mHigh: 1005,
    first5mLow: 999,
    first5mClose: 1004,
    atr14: 20,
    prevDayHigh: 1040,
  });
  assert.equal(lvl.passed, true);
  assert.equal(lvl.entry, 1005.1);
  assert.equal(lvl.entryMin, 1005.1);
  assert.equal(lvl.entryMax, 1006.7);
  assert.equal(lvl.sl, 995);
  assert.equal(lvl.target, 1021.2);
  assert.equal(lvl.rr, 1.59);
  assert.equal(lvl.limitRr, 1.44);

  // 5m Exhaustion Guard 1: 5m range > 0.8 * ATR14 (17 > 16) => SKIP
  const rangeExhausted = computeMorningIntradayLevelsV3({
    side: 'BUY',
    preOpenPrice: 1001,
    first5mOpen: 1001,
    first5mHigh: 1012,
    first5mLow: 995, // range 17 > 0.8 * 20 = 16
    first5mClose: 1010,
    atr14: 20,
    prevDayHigh: 1050,
  });
  assert.equal(rangeExhausted.passed, false);
  assert.match(rangeExhausted.rejectReason || '', /5m Exhaustion/);

  // 5m Exhaustion Guard 2: BUY closed strongly opposite (close < open - 0.3 * ATR14) => SKIP
  const oppClose = computeMorningIntradayLevelsV3({
    side: 'BUY',
    preOpenPrice: 1005,
    first5mOpen: 1005,
    first5mHigh: 1007,
    first5mLow: 998,
    first5mClose: 998.5, // < 1005 - 6 = 999
    atr14: 20,
    prevDayHigh: 1050,
  });
  assert.equal(oppClose.passed, false);
  assert.match(oppClose.rejectReason || '', /closed strongly opposite/);

  // Path-clear & Dual R:R check: prevDayHigh = 1020.5 compresses target to 1020.4 -> rr = 1.51 (>=1.50) BUT limitRr = 1.36 (<1.40) -> SKIP!
  const blockedByLimitRr = computeMorningIntradayLevelsV3({
    side: 'BUY',
    preOpenPrice: 1001,
    first5mOpen: 1001,
    first5mHigh: 1005,
    first5mLow: 999,
    first5mClose: 1004,
    atr14: 20,
    prevDayHigh: 1020.5,
  });
  assert.equal(blockedByLimitRr.passed, false);
  assert.equal(blockedByLimitRr.pathClearAdjusted, true);
  assert.match(blockedByLimitRr.rejectReason || '', /Limit fill R:R/);

  // Qty guide: capital 100000, riskPct 0.5% = Rs 500 risk / Rs 8 riskPerShare = 62 qty; half multiplier = 31
  assert.equal(computeQtyGuideV3({ capital: 100000, riskPct: 0.5, riskPerShare: 8, qtyMultiplier: 1 }), 62);
  assert.equal(computeQtyGuideV3({ capital: 100000, riskPct: 0.5, riskPerShare: 8, qtyMultiplier: 0.5 }), 31);

  // RankScore = NewsScore + min(volRatio, 3) + gapAlignBonus(1/0) + realRR
  assert.equal(
    computeRankScoreV3({ newsScore: 8.0, volumeSurgeRatio: 4.5, side: 'BUY', preOpenGapPct: 0.6, realRR: 1.6 }),
    13.6
  );
});

test('Section 8 & 14 (v3.3): 09:20-11:30 SL-Limit window, conservative fill, NO intra-bar look-ahead bias, same-bar SL priority & 15:15 exit (0.12R cost)', () => {
  // Trigger = 1502.0, Limit = 1503.6, SL = 1487.0 (risk 15.0), Target = 1526.0 (1.6R)
  const call = makeLockedCall({
    prevDayHigh: 1580,
    prevDayLow: 1450,
    entry: 1502,
    entryMin: 1502,
    entryMax: 1503.6,
    sl: 1487,
    target: 1526,
    risk: 15,
    rr: 1.6,
    costR: 0.12,
  });

  // 09:15-09:20 candle is IGNORED for entry (it formed the trigger); before 09:20 stays PENDING
  const bar0915 = {
    startUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 15),
    open: 1498,
    high: 1505,
    low: 1497,
    close: 1501,
  };
  const before0920 = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 19),
    interval5mBars: [bar0915],
    ltp: 1503,
  });
  assert.equal(before0920.status, 'PENDING');

  // 09:20-09:25 bar opens at 1500 and crosses trigger 1502 -> conservative slippage fill = min(1503.6, 1502 * 1.001) = 1503.5
  const bar0920Cross = {
    startUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 20),
    open: 1500,
    high: 1528, // even though high >= target 1526 on the SAME bar!
    low: 1499,
    close: 1520,
  };
  const triggerAt0925 = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 25),
    interval5mBars: [bar0915, bar0920Cross],
    ltp: 1520,
  });
  assert.equal(triggerAt0925.status, 'TRIGGERED');
  assert.equal(triggerAt0925.triggerPrice, 1503.5);

  // P0 NO INTRA-BAR LOOK-AHEAD BIAS: On the triggering 09:20 bar itself, high >= target MUST NOT produce TARGET_HIT!
  const triggeredOn0920 = makeLockedCall({
    ...call,
    status: 'TRIGGERED',
    triggeredAt: triggerAt0925.triggeredAt,
    triggerPrice: 1502,
  });
  const noLookaheadRes = evaluateIntradayExecutionStepV3({
    call: triggeredOn0920,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 25),
    interval5mBars: [bar0915, bar0920Cross],
    ltp: 1520,
  });
  assert.equal(noLookaheadRes.status, 'TRIGGERED', 'Triggering bar must NEVER award TARGET_HIT (intra-bar look-ahead bias)');

  // Subsequent 09:25 bar reaching target 1526 -> cleanly resolves TARGET_HIT with 0.12R cost (+1.48R net)!
  const bar0925Target = {
    startUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 25),
    open: 1520,
    high: 1527,
    low: 1518,
    close: 1526.5,
  };
  const nextBarTarget = evaluateIntradayExecutionStepV3({
    call: triggeredOn0920,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 30),
    interval5mBars: [bar0915, bar0920Cross, bar0925Target],
    ltp: 1526.5,
  });
  assert.equal(nextBarTarget.status, 'TARGET_HIT');
  assert.equal(nextBarTarget.grossR, 1.6);
  assert.equal(nextBarTarget.netR, 1.48);

  // Conservative gap-past-trigger fill: bar opens at 1503.0 (above trigger 1502, <= limit 1503.6) -> fillPrice = limitPrice (1503.6)
  const barGapOpen = {
    startUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 20),
    open: 1503.0,
    high: 1506,
    low: 1502.5,
    close: 1505,
  };
  const gapFillRes = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 25),
    interval5mBars: [barGapOpen],
    ltp: 1505,
  });
  assert.equal(gapFillRes.status, 'TRIGGERED');
  assert.equal(gapFillRes.triggerPrice, 1503.6);

  // If still PENDING at 11:30 IST cutoff -> OUT_OF_RANGE (no afternoon stale entries!)
  const barBelowTrigger = {
    startUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 25),
    open: 1495,
    high: 1500,
    low: 1492,
    close: 1498,
  };
  const cutoff1130 = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 11, 30),
    interval5mBars: [barBelowTrigger],
    ltp: 1498,
  });
  assert.equal(cutoff1130.status, 'OUT_OF_RANGE');

  // Same-window Target + SL breach => conservatively SL_HIT with actual risk denominator & 0.12R cost (-1.12R)!
  const whipBar = {
    startUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 30),
    open: 1505,
    high: 1530, // >= target 1526
    low: 1485, // <= sl 1487
    close: 1510,
  };
  const whipRes = evaluateIntradayExecutionStepV3({
    call: triggeredOn0920,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 9, 35),
    interval5mBars: [whipBar],
    ltp: 1510,
  });
  assert.equal(whipRes.status, 'SL_HIT');
  assert.equal(whipRes.grossR, -1);
  assert.equal(whipRes.netR, -1.12);

  // Hard exit at 15:15 => CLOSED_1515 with 0.12R cost
  const close1515 = evaluateIntradayExecutionStepV3({
    call: triggeredOn0920,
    nowUtcMs: parseIstDateTimeToUtcMs('2026-12-07', 15, 15),
    interval5mBars: [],
    ltp: 1509.5, // +7.5 / 15 = +0.5R gross, +0.38R net, WIN
  });
  assert.equal(close1515.status, 'CLOSED_1515');
  assert.equal(close1515.grossR, 0.5);
  assert.equal(close1515.netR, 0.38);
  assert.equal(close1515.outcome, 'WIN');
});

test('Section 10, 11, 12 & 14: Live News cross-tab guard, < 20 decided = Insufficient data, dynamic breakEvenWinRate, STOP FOR TODAY', () => {
  // Cross-tab guard blocks ANY Morning symbol for today (WATCHLIST/DRAFT/PENDING/TRIGGERED/SL_HIT/TARGET_HIT)
  const morningList = [
    makeLockedCall({ symbol: 'RELIANCE', status: 'PENDING', source: 'MORNING' }),
    makeLockedCall({ symbol: 'TCS', status: 'TRIGGERED', source: 'MORNING' }),
    makeLockedCall({ symbol: 'BEL', status: 'SL_HIT', source: 'MORNING' }),
  ];
  assert.equal(isBlockedByMorningCrossTabGuard('RELIANCE.NS', morningList), true);
  assert.equal(isBlockedByMorningCrossTabGuard('TCS', morningList), true);
  assert.equal(isBlockedByMorningCrossTabGuard('BEL', morningList), true);
  assert.equal(isBlockedByMorningCrossTabGuard('INFY', morningList), false);

  // Live levels + 0.6x ATR missed move check
  const liveOk = computeLiveNewsLevelsV3({
    side: 'BUY',
    first5mHigh: 1000,
    first5mLow: 993,
    atr14: 20,
    ltp: 1002, // +2 < 0.6*20 (12)
  });
  assert.equal(liveOk.passed, true);
  const liveMissed = computeLiveNewsLevelsV3({
    side: 'BUY',
    first5mHigh: 1000,
    first5mLow: 993,
    atr14: 20,
    ltp: 1013, // +13 >= 12 -> MISSED_MOVE
  });
  assert.equal(liveMissed.passed, false);
  assert.equal(liveMissed.missedMove, true);

  // Ledger metrics (v3.3): < 20 decided -> "Insufficient data", breakEvenWinRate = (1 + 0.12) / (1 + 1.6) = 43.08%
  const sampleCalls: NewsIntradayCall[] = Array.from({ length: 5 }, (_, i) =>
    makeLockedCall({
      id: `2026-12-0${i + 1}_RELIANCE`,
      status: i < 3 ? 'TARGET_HIT' : 'SL_HIT',
      rr: 1.6,
      grossR: i < 3 ? 1.6 : -1,
      netR: i < 3 ? 1.48 : -1.12,
      costR: 0.12,
      outcome: i < 3 ? 'WIN' : 'LOSS',
    })
  );
  const m5 = computeLedgerMetricsV3(sampleCalls);
  assert.equal(m5.accuracyLabel, 'Insufficient data');
  assert.equal(m5.winRate, null);
  assert.equal(m5.breakEvenWinRate, 43.08); // (1 + 0.12) / (1 + 1.6) * 100 = 43.0769... -> 43.08

  // 20 decided calls -> winRate calculated
  const calls20 = Array.from({ length: 20 }, (_, i) =>
    makeLockedCall({
      id: `call_${i}`,
      status: i < 12 ? 'TARGET_HIT' : 'SL_HIT',
      rr: 1.6,
      grossR: i < 12 ? 1.6 : -1,
      netR: i < 12 ? 1.45 : -1.15,
      outcome: i < 12 ? 'WIN' : 'LOSS',
    })
  );
  const m20 = computeLedgerMetricsV3(calls20);
  assert.equal(m20.winRate, 60);
  assert.equal(m20.accuracyLabel, 'Win-rate 60% (n=20)');

  // Day risk: 5 explicit STOP FOR TODAY banner cases
  // Case 1: 0 decided trades today (empty or only PENDING/WATCHLIST) -> strictly hidden
  const case1Empty = computeDayRiskStateV3([], { capital: 100_000, riskPct: 0.5 });
  assert.equal(case1Empty.stopForToday, false);
  assert.equal(case1Empty.todayDecidedCount, 0);
  assert.equal(case1Empty.stopReason, undefined);
  assert.deepEqual(case1Empty.triggeredConditions, []);

  const case1OnlyPending = computeDayRiskStateV3(
    [makeLockedCall({ id: 'p1', status: 'PENDING' }), makeLockedCall({ id: 'w1', status: 'WATCHLIST' })],
    { capital: 100_000, riskPct: 0.5 }
  );
  assert.equal(case1OnlyPending.stopForToday, false);
  assert.equal(case1OnlyPending.todayDecidedCount, 0);

  // Case 2: 2 SL_HIT, net R = -1.5R (above -2.0R and above -2% capital) -> hidden
  const case2 = computeDayRiskStateV3(
    [
      makeLockedCall({ id: 'c2_1', status: 'SL_HIT', grossR: -1, netR: -1.1, outcome: 'LOSS' }),
      makeLockedCall({ id: 'c2_2', status: 'SL_HIT', grossR: -1, netR: -1.1, outcome: 'LOSS' }),
      makeLockedCall({ id: 'c2_3', status: 'CLOSED_1515', grossR: 0.8, netR: 0.7, outcome: 'WIN' }),
    ],
    { capital: 100_000, riskPct: 0.5 }
  );
  assert.equal(case2.todaySlHits, 2);
  assert.equal(case2.todayNetR, -1.5);
  assert.equal(case2.stopForToday, false);
  assert.equal(case2.stopReason, undefined);

  // Case 3: 3 SL_HIT (net R = -1.2R via partial winner, capital = -0.6%) -> shown with ONLY SL_LIMIT
  const case3 = computeDayRiskStateV3(
    [
      makeLockedCall({ id: 'c3_1', status: 'SL_HIT', grossR: -1, netR: -1.1, outcome: 'LOSS' }),
      makeLockedCall({ id: 'c3_2', status: 'SL_HIT', grossR: -1, netR: -1.1, outcome: 'LOSS' }),
      makeLockedCall({ id: 'c3_3', status: 'SL_HIT', grossR: -1, netR: -1.1, outcome: 'LOSS' }),
      makeLockedCall({ id: 'c3_4', status: 'TARGET_HIT', grossR: 2.2, netR: 2.1, outcome: 'WIN' }),
    ],
    { capital: 100_000, riskPct: 0.5 }
  );
  assert.equal(case3.todaySlHits, 3);
  assert.equal(case3.todayNetR, -1.2);
  assert.equal(case3.stopForToday, true);
  assert.deepEqual(case3.triggeredConditions, ['SL_LIMIT']);
  assert.match(case3.stopReason || '', /3 SL hit today/);
  assert.doesNotMatch(case3.stopReason || '', /capital limit|-2\.0R/);

  // Case 4: -2.1R (2 SL_HIT, capital = -1.05%) -> shown with ONLY NET_R_LIMIT
  const case4 = computeDayRiskStateV3(
    [
      makeLockedCall({ id: 'c4_1', status: 'SL_HIT', grossR: -1, netR: -1.1, outcome: 'LOSS' }),
      makeLockedCall({ id: 'c4_2', status: 'SL_HIT', grossR: -1, netR: -1.0, outcome: 'LOSS' }),
    ],
    { capital: 100_000, riskPct: 0.5 }
  );
  assert.equal(case4.todaySlHits, 2);
  assert.equal(case4.todayNetR, -2.1);
  assert.equal(case4.stopForToday, true);
  assert.deepEqual(case4.triggeredConditions, ['NET_R_LIMIT']);
  assert.match(case4.stopReason || '', /-2\.10R <= -2\.0R/);
  assert.doesNotMatch(case4.stopReason || '', /SL hit today|capital limit/);

  // Case 5: -2.5% capital (-2500 on 100000 capital, 1 SL, -1.5R) -> shown with ONLY CAPITAL_PCT_LIMIT, "-2%" never "--2%"
  const case5 = computeDayRiskStateV3(
    [makeLockedCall({ id: 'c5_1', status: 'SL_HIT', grossR: -1, netR: -1.5, outcome: 'LOSS' })],
    { capital: 100_000, riskPct: 0.5, actualNetPnlInr: -2500 }
  );
  assert.equal(case5.todaySlHits, 1);
  assert.equal(case5.todayNetR, -1.5);
  assert.equal(case5.todayNetCapitalPct, -2.5);
  assert.equal(case5.stopForToday, true);
  assert.deepEqual(case5.triggeredConditions, ['CAPITAL_PCT_LIMIT']);
  assert.match(case5.stopReason || '', /-2\.50% <= -2% capital limit/);
  assert.equal((case5.stopReason || '').includes('--'), false, 'Banner text must never render double-negative --2%');
});

test('Audit regression guards: prevDayIndex, IST date, safe HTTP URL, symbol normalization & ETERNAL F&O', () => {
  // Pre-open (last completed daily bar is yesterday, not today) -> must pick length - 1
  assert.equal(
    resolveCompletedPrevDayIndex(['2026-12-02', '2026-12-03', '2026-12-04'], '2026-12-07'),
    2
  );
  // Live market (last daily bar IS today's partial candle) -> must pick length - 2 (yesterday)
  assert.equal(
    resolveCompletedPrevDayIndex(['2026-12-03', '2026-12-04', '2026-12-07'], '2026-12-07'),
    1
  );

  // IST date helper handles late-night UTC (20:00Z = 01:30 IST next day)
  assert.equal(getIstDateIso(new Date('2026-12-04T20:00:00.000Z')), '2026-12-05');

  // Safe HTTP(S) URL validator blocks javascript:/data: schemes
  assert.equal(toSafeHttpUrl('https://www.nseindia.com/filing?a=1'), 'https://www.nseindia.com/filing?a=1');
  assert.equal(toSafeHttpUrl('http://example.com/news'), 'http://example.com/news');
  assert.equal(toSafeHttpUrl('javascript:alert(1)'), null);
  assert.equal(toSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(toSafeHttpUrl(''), null);

  // Exchange symbol normalization strips .NS/.BO suffixes
  assert.equal(normalizeExchangeSymbol('reliance.ns'), 'RELIANCE');
  assert.equal(normalizeExchangeSymbol(' TCS.BO '), 'TCS');

  // Modern F&O renames (v3.3): ETERNAL & TMPV recognized, legacy ZOMATO ticker removed
  assert.equal(isFnoEligibleSymbol('ETERNAL'), true);
  assert.equal(isFnoEligibleSymbol('TMPV'), true);
  assert.equal(isFnoEligibleSymbol('ZOMATO'), false);
});

test('Full Official Nifty 500 coverage across Swing, Long Term & Intraday News Desk', () => {
  const official = getOfficialNifty500Stocks();
  assert.ok(official.length >= 490, `Expected >=490 official Nifty 500 stocks, got ${official.length}`);
  assert.ok(
    NIFTY_500_UNIVERSE.length >= 490,
    `Expected Swing/Long Term NIFTY_500_UNIVERSE >= 490, got ${NIFTY_500_UNIVERSE.length}`
  );
  assert.ok(
    getNewsDiscoveryUniverseCount() >= 490,
    `Expected News Desk discovery universe >= 490, got ${getNewsDiscoveryUniverseCount()}`
  );

  // Headline matcher accurately detects large, mid, and smallcap Nifty 500 stocks
  const m1 = matchNifty500StocksInHeadline('Kaynes Technology wins Rs 950 crore electronics order');
  assert.equal(m1[0]?.symbol, 'KAYNES');

  const m2 = matchNifty500StocksInHeadline('Larsen & Toubro bags mega EPC contract worth Rs 5,000 crore');
  assert.equal(m2[0]?.symbol, 'LT');

  const m3 = matchNifty500StocksInHeadline('Zomato parent Eternal reports strong Q3 PAT growth');
  assert.equal(m3[0]?.symbol, 'ETERNAL');

  const m4 = matchNifty500StocksInHeadline('Oil India Q4 net profit jumps 28% YoY on strong output');
  assert.equal(m4[0]?.symbol, 'OIL');

  // Generic English words like "oil" or "idea" or "clean" must NOT trigger false matches
  const mFalse = matchNifty500StocksInHeadline('Crude oil prices rise globally on clean energy idea');
  assert.equal(mFalse.length, 0);
});



