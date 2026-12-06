import assert from 'node:assert/strict';
import {
  DEFAULT_LOCKED_CALLS_CONFIG,
  getLockedCallsConfig,
} from '../server/lockedCallsConfig.ts';
import {
  buildStrictPicksFunnelSummaryV2,
  computeStrictDailyNewCapV2,
  evaluateStrictLiquidityGateV2,
  evaluateStrictQualityGateV2,
  isStrictPicksEnabled,
  selectStrictTopPicksV2,
  type StrictRankedCandidate,
} from '../server/strictPicksV2.ts';
import { isStrictPicksUiEnabled } from '../src/components/StrictPicksFunnelStrip.tsx';
import type { LockedSystemCall, StrictPicksSkipLogEntry } from '../src/types.ts';

function makeOpenCall(
  symbol: string,
  sector: string,
  section: 'swing' | 'long_term' = 'swing',
  calledAt = '2026-12-01T09:30:00.000Z'
): Pick<LockedSystemCall, 'symbol' | 'sector' | 'isClosed' | 'calledAt'> {
  return {
    symbol,
    sector,
    isClosed: false,
    calledAt,
  };
}

function makeCandidate(
  symbol: string,
  sector: string,
  rankScore: number,
  section: 'swing' | 'long_term' = 'swing'
): StrictRankedCandidate<{ symbol: string }> {
  return {
    symbol,
    sector,
    section,
    rankScore,
    payload: { symbol },
  };
}

async function run() {
  console.log('=== PART 5 TESTS: STRICT PICKS (flag STRICT_PICKS_ENABLED) ===');

  // 5.1: Flag defaults OFF + central config values verified
  assert.equal(isStrictPicksEnabled(undefined, {}), false, 'STRICT_PICKS_ENABLED must default OFF');
  assert.equal(isStrictPicksUiEnabled(), false, 'VITE_STRICT_PICKS_ENABLED must default OFF');
  assert.equal(isStrictPicksEnabled(undefined, { STRICT_PICKS_ENABLED: 'true' }), true);

  const cfg = getLockedCallsConfig(undefined, {});
  assert.equal(cfg.STRICT_MIN_TURNOVER_CR, 20);
  assert.equal(cfg.STRICT_RSI_MIN, 45);
  assert.equal(cfg.STRICT_RSI_MAX, 65);
  assert.equal(cfg.STRICT_MAX_DIST_20EMA_PCT, 3.0);
  assert.equal(cfg.STRICT_MIN_RR, 2.0);
  assert.equal(cfg.STRICT_DAILY_TOP_NEW_CALLS, 3);
  assert.equal(cfg.STRICT_MAX_TOTAL_OPEN_COMBINED, 10);
  assert.equal(cfg.STRICT_MAX_OPEN_PER_SECTOR, 2);
  assert.equal(
    getLockedCallsConfig(undefined, { STRICT_PICKS_MAX_TOTAL_OPEN: '8' }).STRICT_MAX_TOTAL_OPEN_COMBINED,
    8
  );
  console.log('  PASS: 5.1: Flag defaults OFF + all Strict Picks limits loaded from central config');

  // 5.2: Stage 1 Liquidity Gate (< ₹20 Cr, ASM/GSM, circuit lock skip)
  const asmSet = new Set(['ASMSTOCK']);
  assert.equal(
    evaluateStrictLiquidityGateV2({ symbol: 'ILLIQ', avgTurnoverCr: 19.9, dayChangePct: 1.2 }).reasonCode,
    'LOW_LIQUIDITY'
  );
  assert.equal(
    evaluateStrictLiquidityGateV2({
      symbol: 'ASMSTOCK',
      avgTurnoverCr: 85,
      dayChangePct: 1.0,
      asmGsmSymbols: asmSet,
      asmGsmFeedAvailable: true,
    }).reasonCode,
    'ASM_GSM'
  );
  assert.equal(
    evaluateStrictLiquidityGateV2({
      symbol: 'CIRCUIT1',
      avgTurnoverCr: 50,
      dayChangePct: 20.0,
    }).reasonCode,
    'CIRCUIT_LOCKED'
  );
  assert.equal(
    evaluateStrictLiquidityGateV2({
      symbol: 'CIRCUIT2',
      avgTurnoverCr: 50,
      dayChangePct: 5.0,
      dayHigh: 105,
      dayLow: 105,
    }).reasonCode,
    'CIRCUIT_LOCKED'
  );
  assert.equal(
    evaluateStrictLiquidityGateV2({
      symbol: 'CLEAN',
      avgTurnoverCr: 45,
      dayChangePct: 1.8,
      dayHigh: 102,
      dayLow: 99,
      asmGsmSymbols: asmSet,
      asmGsmFeedAvailable: true,
    }).passed,
    true
  );
  console.log('  PASS: 5.2: Liquidity gate skips < ₹20 Cr, ASM/GSM, and circuit-locked stocks');

  // 5.3: Stage 2 Quality Gate (20/50/200 EMA, 3M > Nifty, MACD bullish, RSI 45-65, within 3% of 20 EMA, R:R >= 1:2)
  const baseQuality = {
    symbol: 'QUAL1',
    close: 1020,
    ema20: 1000, // 2% above 20 EMA (within 3%)
    ema50: 970,
    ema200: 900,
    ret3M: 14.5,
    niftyRet3M: 6.0,
    macdHist: 3.2,
    rsi14: 58,
    rrValue: 2.3,
  };
  assert.equal(evaluateStrictQualityGateV2(baseQuality).passed, true);
  assert.equal(
    evaluateStrictQualityGateV2({ ...baseQuality, close: 960 }).reasonCode,
    'BELOW_EMA_TREND'
  );
  assert.equal(
    evaluateStrictQualityGateV2({ ...baseQuality, ret3M: 5.5 }).reasonCode,
    'UNDERPERFORMING_NIFTY_3M'
  );
  assert.equal(
    evaluateStrictQualityGateV2({ ...baseQuality, macdHist: -0.5 }).reasonCode,
    'MACD_NOT_BULLISH'
  );
  assert.equal(
    evaluateStrictQualityGateV2({ ...baseQuality, rsi14: 44.5 }).reasonCode,
    'RSI_OUT_OF_RANGE'
  );
  assert.equal(
    evaluateStrictQualityGateV2({ ...baseQuality, rsi14: 66 }).reasonCode,
    'RSI_OUT_OF_RANGE'
  );
  assert.equal(
    evaluateStrictQualityGateV2({ ...baseQuality, close: 1035 }).reasonCode,
    'FAR_FROM_20EMA'
  );
  assert.equal(
    evaluateStrictQualityGateV2({ ...baseQuality, rrValue: 1.9 }).reasonCode,
    'RR_BELOW_MIN'
  );
  console.log('  PASS: 5.3: Quality gate enforces EMA 20/50/200, 3M > Nifty, MACD+, RSI 45–65, 20 EMA <= 3%, R:R >= 1:2');

  // 5.4: Rank + TOP 3 NEW calls/day + halved when Nifty < 50 EMA
  assert.equal(computeStrictDailyNewCapV2(false), 3);
  assert.equal(computeStrictDailyNewCapV2(true), 1, 'Nifty < 50 EMA must halve daily cap (3 -> 1)');
  assert.equal(
    computeStrictDailyNewCapV2(true, { STRICT_DAILY_TOP_NEW_CALLS: 4 }),
    2,
    'Nifty < 50 EMA must halve configured cap (4 -> 2)'
  );

  const sixCandidates = [
    makeCandidate('STK_A', 'IT', 95),
    makeCandidate('STK_B', 'Banking', 92),
    makeCandidate('STK_C', 'Pharma', 90),
    makeCandidate('STK_D', 'Auto', 88),
    makeCandidate('STK_E', 'Energy', 85),
    makeCandidate('STK_F', 'Metals', 82),
  ];

  const top3Normal = selectStrictTopPicksV2({
    rankedCandidates: sixCandidates,
    existingOpenCallsAllSections: [],
    niftyBelow50Ema: false,
    todayIstDate: '2026-12-05',
  });
  assert.deepEqual(
    top3Normal.selected.map((c) => c.symbol),
    ['STK_A', 'STK_B', 'STK_C'],
    'Normal market must pick strictly TOP 3 ranked calls'
  );
  assert.equal(
    top3Normal.skipped.filter((s) => s.reasonCode === 'DAILY_CAP_REACHED').length,
    3
  );

  const halvedNifty = selectStrictTopPicksV2({
    rankedCandidates: sixCandidates,
    existingOpenCallsAllSections: [],
    niftyBelow50Ema: true,
    todayIstDate: '2026-12-05',
  });
  assert.deepEqual(
    halvedNifty.selected.map((c) => c.symbol),
    ['STK_A'],
    'Nifty < 50 EMA must halve daily new calls (3 -> 1)'
  );
  console.log('  PASS: 5.4: Daily TOP 3 ranking + Nifty < 50 EMA halved cap verified');

  // 5.5: Combined Total OPEN max 10 (Long+Swing) & Max 2 per sector — limit full skips new, never evicts old!
  const nineCombinedOpen = [
    makeOpenCall('LT1', 'Banking', 'long_term'),
    makeOpenCall('LT2', 'Banking', 'long_term'), // Banking already at max 2!
    makeOpenCall('LT3', 'IT', 'long_term'),
    makeOpenCall('LT4', 'Pharma', 'long_term'),
    makeOpenCall('LT5', 'Auto', 'long_term'),
    makeOpenCall('SW1', 'Energy', 'swing'),
    makeOpenCall('SW2', 'Metals', 'swing'),
    makeOpenCall('SW3', 'FMCG', 'swing'),
    makeOpenCall('SW4', 'Realty', 'swing'),
  ];

  // Candidate 1 is Banking (sector already has 2 -> must skip!), Candidate 2 is Capital Goods (takes 10th slot), Candidate 3 skips due to Total OPEN=10!
  const capRes = selectStrictTopPicksV2({
    rankedCandidates: [
      makeCandidate('BANK3', 'Banking', 99),
      makeCandidate('CAP1', 'Capital Goods', 96),
      makeCandidate('TEL1', 'Telecom', 94),
    ],
    existingOpenCallsAllSections: nineCombinedOpen,
    niftyBelow50Ema: false,
    todayIstDate: '2026-12-05',
  });
  assert.deepEqual(capRes.selected.map((c) => c.symbol), ['CAP1']);
  assert.equal(capRes.totalOpenBefore, 9);
  assert.equal(capRes.totalOpenAfter, 10);
  assert.equal(
    capRes.skipped.find((s) => s.symbol === 'BANK3')?.reasonCode,
    'SECTOR_LIMIT_REACHED'
  );
  assert.equal(
    capRes.skipped.find((s) => s.symbol === 'TEL1')?.reasonCode,
    'TOTAL_OPEN_LIMIT_REACHED'
  );

  // Already at 10 OPEN -> 0 new calls added, existing 10 untouched
  const tenCombinedOpen = [...nineCombinedOpen, makeOpenCall('CAP1', 'Capital Goods', 'swing')];
  const fullRes = selectStrictTopPicksV2({
    rankedCandidates: [makeCandidate('EXTRA1', 'Chemicals', 98)],
    existingOpenCallsAllSections: tenCombinedOpen,
    niftyBelow50Ema: false,
    todayIstDate: '2026-12-05',
  });
  assert.equal(fullRes.selected.length, 0);
  assert.equal(fullRes.totalOpenBefore, 10);
  assert.equal(fullRes.totalOpenAfter, 10);
  assert.equal(fullRes.skipped[0]?.reasonCode, 'TOTAL_OPEN_LIMIT_REACHED');
  console.log('  PASS: 5.5: Combined Total OPEN max 10 (Long+Swing) & max 2/sector enforced without evicting old OPEN');

  // 5.6: UI Funnel Summary (500 > liquidity > quality > top 3) + skip reason log aggregation
  const sampleSkips: StrictPicksSkipLogEntry[] = [
    { symbol: 'A', stage: 'LIQUIDITY', reasonCode: 'LOW_LIQUIDITY', detail: 'Turnover < 20 Cr' },
    { symbol: 'B', stage: 'LIQUIDITY', reasonCode: 'ASM_GSM', detail: 'ASM' },
    { symbol: 'C', stage: 'QUALITY', reasonCode: 'RSI_OUT_OF_RANGE', detail: 'RSI 72' },
    { symbol: 'D', stage: 'QUALITY', reasonCode: 'RSI_OUT_OF_RANGE', detail: 'RSI 38' },
    ...capRes.skipped,
  ];
  const funnel = buildStrictPicksFunnelSummaryV2({
    universeCount: 500,
    liquidityPassedCount: 310,
    qualityPassedCount: 18,
    selectedCount: capRes.selected.length,
    dailyNewCap: capRes.effectiveDailyCap,
    dailyIssuedSoFar: 1,
    niftyBelow50Ema: false,
    totalOpenCombined: capRes.totalOpenAfter,
    skipLogs: sampleSkips,
    config: DEFAULT_LOCKED_CALLS_CONFIG,
  });
  assert.equal(funnel.universeCount, 500);
  assert.equal(funnel.liquidityPassedCount, 310);
  assert.equal(funnel.qualityPassedCount, 18);
  assert.equal(funnel.selectedCount, 1);
  assert.equal(funnel.skipReasonCounts.RSI_OUT_OF_RANGE, 2);
  assert.equal(funnel.skipReasonCounts.SECTOR_LIMIT_REACHED, 1);
  assert.equal(funnel.skipReasonCounts.TOTAL_OPEN_LIMIT_REACHED, 1);
  console.log('  PASS: 5.6: UI Funnel (500 > liquidity > quality > top 3) & skip reason counts verified');

  console.log('ALL PART 5 TESTS PASSED (6 test groups).');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
