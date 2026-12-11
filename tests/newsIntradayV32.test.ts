import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEWS_DESK_CONFIG,
  parseIstDateTimeToUtcMs,
} from '../server/newsDeskConfig.ts';
import {
  apply0920DayRiskCapsV32,
  computeLedgerMetricsV3,
  computeMorningIntradayLevelsV3,
  computeRankScoreV3,
  evaluateIntradayExecutionStepV3,
  evaluateSingleShotEntry0920V32,
  type DayCapCandidateInputV32,
  type Intraday5mIntervalBar,
} from '../server/newsIntradayEngine.ts';
import { shouldRunAutoNewsTickAt } from '../server/newsAutoScheduler.ts';
import type { NewsIntradayCall } from '../src/types.ts';

function makeLockedPendingCall(overrides: Partial<NewsIntradayCall> = {}): NewsIntradayCall {
  // Base math: PreOpen=1000, ATR14=20
  // Entry (BUY) = 1000 + 0.1*20 = 1002
  // Risk = 0.4*20 = 8 -> SL = 994
  // Target = 1002 + 1.6*8 = 1014.8
  const tradeDate = overrides.tradeDate ?? '2026-07-06';
  const symbol = overrides.symbol ?? 'RELIANCE';
  return {
    id: overrides.id ?? `${tradeDate}_${symbol}_MORNING`,
    tradeDate,
    symbol,
    companyName: overrides.companyName ?? `${symbol} Ltd.`,
    exchange: 'NSE',
    sector: overrides.sector ?? 'Energy',
    side: overrides.side ?? 'BUY',
    category: 'ORDER_WIN',
    newsTitle: `${symbol} wins major contract`,
    newsSource: 'NSE Corporate Filings',
    newsTime: new Date(parseIstDateTimeToUtcMs(tradeDate, 8, 10)).toISOString(),
    filterTime: new Date(parseIstDateTimeToUtcMs(tradeDate, 9, 12)).toISOString(),
    score: overrides.score ?? 8.2,
    scoreBreakdown: {
      freshness: 2.5,
      surprise: 2.0,
      earningsImpact: 2.2,
      sectorTailwind: 1.5,
      total: overrides.score ?? 8.2,
    },
    impactTag: 'IMPACT_LEFT',
    entry: overrides.entry ?? 1002,
    sl: overrides.sl ?? 994,
    target: overrides.target ?? 1014.8,
    risk: overrides.risk ?? 8,
    rr: overrides.rr ?? 1.6,
    tag: 'LIQUID',
    qtyMultiplier: overrides.qtyMultiplier ?? 1,
    status: overrides.status ?? 'PENDING',
    rank: overrides.rank ?? 1,
    rankScore: 12,
    source: 'MORNING',
    atr14: overrides.atr14 ?? 20,
    prevClose: overrides.prevClose ?? 995,
    preOpenPrice: overrides.preOpenPrice ?? 1000,
    prevDayHigh: overrides.prevDayHigh ?? 1040,
    prevDayLow: overrides.prevDayLow ?? 960,
    dailyTurnoverCr: 250,
    createdAt: new Date(parseIstDateTimeToUtcMs(tradeDate, 8, 15)).toISOString(),
    expiresAt: new Date(parseIstDateTimeToUtcMs(tradeDate, 8, 15) + 90 * 86_400_000).toISOString(),
    updatedAt: new Date(parseIstDateTimeToUtcMs(tradeDate, 9, 12)).toISOString(),
    ...overrides,
  };
}

test('v3.2 config constants: LIVE_NEWS_ENABLED=false, COST_R=0.15, 09:14 Final Max-4, 09:15 immediate open & Day caps 4/2.0%/2-per-sector', () => {
  assert.equal(NEWS_DESK_CONFIG.SPEC_VERSION, '3.2');
  assert.equal(NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED, false);
  assert.equal(NEWS_DESK_CONFIG.COST_R, 0.15);
  assert.equal(NEWS_DESK_CONFIG.MORNING_MAX_LOCKED, 4);
  assert.equal(NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN, 9 * 60 + 15);
  assert.equal(NEWS_DESK_CONFIG.ENTRY_CHECK_GRACE_SEC, 0);
  assert.equal(NEWS_DESK_CONFIG.DAY_MAX_OPEN_TRADES, 4);
  assert.equal(NEWS_DESK_CONFIG.DAY_MAX_OPEN_RISK_PCT, 2.0);
  assert.equal(NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR, 2);
});

test('Case 1 (In-range BUY at 09:20:00): fills inside static Entry Range, preserves immutable 09:14 SL & Target, enforces 0.15R cost and same-bar SL priority', () => {
  const tradeDate = '2026-07-06';
  const locked = computeMorningIntradayLevelsV3({
    side: 'BUY',
    preOpenPrice: 1000,
    atr14: 20,
    prevDayHigh: 1050,
    prevDayLow: 960,
  });
  assert.equal(locked.passed, true);
  assert.equal(locked.entry, 1002);
  assert.equal(locked.entryMin, 1000);
  assert.equal(locked.entryMax, 1004);
  assert.equal(locked.sl, 994);
  assert.equal(locked.target, 1014.8);

  const call = makeLockedPendingCall({
    tradeDate,
    entry: locked.entry!,
    entryMin: locked.entryMin!,
    entryMax: locked.entryMax!,
    sl: locked.sl!,
    target: locked.target!,
    risk: locked.risk!,
    rr: locked.rr!,
    prevDayHigh: 1050,
  });

  // Before 09:15 (e.g. 09:14:30) stays PENDING ready for market open
  const beforeOpen = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 14, 30),
    interval5mBars: [],
    ltp: 1003.5,
  });
  assert.equal(beforeOpen.status, 'PENDING');

  // Immediately at 09:15:02 IST (no 09:20 wait!), live price 1003.50 inside static Entry Range [1000, 1004] -> TRIGGERED!
  const checkUtc = parseIstDateTimeToUtcMs(tradeDate, 9, 15, 2);
  const preBar: Intraday5mIntervalBar = {
    startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 15),
    high: 1004,
    low: 999,
    close: 1003,
  };
  const step = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: checkUtc,
    interval5mBars: [],
    ltp: 1003.5,
  });

  assert.equal(step.status, 'TRIGGERED');
  assert.equal(step.triggerPrice, 1003.5);
  // Static 09:14 levels MUST stay 100% immutable after 09:15 fill!
  assert.equal(step.entry, 1002);
  assert.equal(step.sl, 994);
  assert.equal(step.target, 1014.8);
  assert.equal(step.risk, 8);
  assert.equal(step.rr, 1.6);

  // Post-fill: Target hit applies 0.15R cost -> netR = 1.6 - 0.15 = +1.45R
  const triggeredCall: NewsIntradayCall = {
    ...call,
    status: 'TRIGGERED',
    entry: step.entry!,
    sl: step.sl!,
    target: step.target!,
    risk: step.risk!,
    rr: step.rr!,
    triggeredAt: step.triggeredAt!,
    triggerPrice: step.triggerPrice!,
  };

  const targetBar: Intraday5mIntervalBar = {
    startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 30),
    high: 1017,
    low: 1002,
    close: 1016.5,
  };
  const winStep = evaluateIntradayExecutionStepV3({
    call: triggeredCall,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 35),
    interval5mBars: [preBar, targetBar],
    ltp: 1016.5,
  });
  // Post-fill: real fill was 1003.5 inside static Entry Range [1000, 1004], exiting at static Target 1014.8:
  // grossR = (1014.8 - 1003.5) / 8 = 1.41R; netR after 0.15R cost = 1.26R
  assert.equal(winStep.status, 'TARGET_HIT');
  assert.equal(winStep.grossR, 1.41);
  assert.equal(winStep.netR, 1.26); // 1.41 - 0.15R

  // Same 5m bar touching BOTH SL and Target => conservatively SL_HIT (-1.0 - 0.15 = -1.15R)
  const whipsawBar: Intraday5mIntervalBar = {
    startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 30),
    high: 1018,
    low: 994,
    close: 1000,
  };
  const slPriority = evaluateIntradayExecutionStepV3({
    call: triggeredCall,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 35),
    interval5mBars: [preBar, whipsawBar],
    ltp: 1000,
  });
  assert.equal(slPriority.status, 'SL_HIT');
  // Real fill 1003.5 -> static SL 994: grossR = -9.5/8 = -1.19R; netR after 0.15R cost = -1.34R
  assert.equal(slPriority.netR, -1.34);
});

test('Case 2 (Static Entry Range waiting & 15:15 OUT_OF_RANGE): stays PENDING while outside range during market hours, triggers when range touched, expires OUT_OF_RANGE at 15:15 if untouched', () => {
  const tradeDate = '2026-07-06';
  const call = makeLockedPendingCall({ tradeDate, entryMin: 1000, entryMax: 1004 });
  const aboveRangeBar: Intraday5mIntervalBar = {
    startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 15),
    high: 1008,
    low: 1005, // strictly above static range [1000, 1004]
    close: 1006,
  };

  // 2a: At 09:18 price is strictly above [1000, 1004] -> stays PENDING waiting for pullback into range
  const waitingAbove = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 18),
    interval5mBars: [aboveRangeBar],
    ltp: 1006,
  });
  assert.equal(waitingAbove.status, 'PENDING');

  // 2b: Below PreOpen / range at 09:25 -> stays PENDING (never triggers below PreOpen)
  const waitingBelow = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 25),
    interval5mBars: [],
    ltp: 999.2,
  });
  assert.equal(waitingBelow.status, 'PENDING');

  // 2c: Pulls back into Static Entry Range at 09:35 -> triggers immediately!
  const triggeredLater = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 35),
    interval5mBars: [aboveRangeBar],
    ltp: 1002.5,
  });
  assert.equal(triggeredLater.status, 'TRIGGERED');
  assert.equal(triggeredLater.triggerPrice, 1002.5);

  // 2d: Untouched all day until 15:15 IST -> closes cleanly as OUT_OF_RANGE
  const untouchedAtClose = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 15, 15),
    interval5mBars: [aboveRangeBar],
    ltp: 1007,
  });
  assert.equal(untouchedAtClose.status, 'OUT_OF_RANGE');
});

test('Case 3 (Gap-away SL_TOUCHED_PRE_ENTRY + TARGET_TOUCHED_PRE_ENTRY + CIRCUIT_AT_ENTRY + Path-Clear R:R < 1.5)', () => {
  const tradeDate = '2026-07-06';
  const call = makeLockedPendingCall({ tradeDate, entryMin: 1000, entryMax: 1004 });
  const checkUtc = parseIstDateTimeToUtcMs(tradeDate, 9, 16);

  // 3a: Gap-down bar strictly below Entry Range [1000, 1004] hits locked SL 994 without entering range
  const slTouched = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: checkUtc,
    interval5mBars: [
      {
        startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 15),
        high: 998.5, // never entered [1000, 1004]
        low: 993.5, // breached SL 994
        close: 995,
      },
    ],
    ltp: 995,
  });
  assert.equal(slTouched.status, 'SL_TOUCHED_PRE_ENTRY');

  // 3b: Gap-up bar strictly above Entry Range [1000, 1004] hits locked Target 1014.8 without entering range
  const targetTouched = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: checkUtc,
    interval5mBars: [
      {
        startUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 15),
        high: 1015.2,
        low: 1006, // strictly above [1000, 1004]
        close: 1014,
      },
    ],
    ltp: 1014,
  });
  assert.equal(targetTouched.status, 'TARGET_TOUCHED_PRE_ENTRY');

  // 3c: Circuit locked at 09:20
  const circuit = evaluateSingleShotEntry0920V32({
    call,
    nowUtcMs: checkUtc,
    interval5mBars: [],
    ltp: 1002,
    isCircuitLocked: true,
  });
  assert.equal(circuit.status, 'CIRCUIT_AT_ENTRY');

  // 3d: Path-clear check at 09:14 lock rejects call when Prev-Day High caps Real R:R < 1.5
  const blockedAtLock = computeMorningIntradayLevelsV3({
    side: 'BUY',
    preOpenPrice: 1000,
    atr14: 20,
    prevDayHigh: 1012, // Caps target at 1011.95 -> reward 9.95 / risk 8 = 1.24 < 1.5
    prevDayLow: 960,
  });
  assert.equal(blockedAtLock.passed, false);
  assert.match(blockedAtLock.rejectReason || '', /Real R:R/i);

  // Also reject at 09:20 if a legacy/corrupt call has static rr < 1.5
  const callLowRr = makeLockedPendingCall({ tradeDate, rr: 1.3 });
  const rrFailed = evaluateSingleShotEntry0920V32({
    call: callLowRr,
    nowUtcMs: checkUtc,
    interval5mBars: [],
    ltp: 1002,
  });
  assert.equal(rrFailed.status, 'RR_FAILED_AT_ENTRY');
});

test('Case 4 (6 valid calls at 09:20 -> only 4 fill; sector cap max 2; open risk <= 2.0%; ledger skipCounts separate from winRate)', () => {
  const tradeDate = '2026-07-06';
  const checkUtc = parseIstDateTimeToUtcMs(tradeDate, 9, 20) + 4_000;

  const specs = [
    { rank: 1, symbol: 'TCS', sector: 'IT' },
    { rank: 2, symbol: 'INFY', sector: 'IT' },
    { rank: 3, symbol: 'HDFCBANK', sector: 'Banking' },
    { rank: 4, symbol: 'SUNPHARMA', sector: 'Pharma' },
    { rank: 5, symbol: 'RELIANCE', sector: 'Energy' },
    { rank: 6, symbol: 'LT', sector: 'Infrastructure' },
  ];

  const candidates: DayCapCandidateInputV32[] = specs.map((s) => {
    const call = makeLockedPendingCall({
      tradeDate,
      rank: s.rank,
      symbol: s.symbol,
      sector: s.sector,
    });
    const entryResult = evaluateSingleShotEntry0920V32({
      call,
      nowUtcMs: checkUtc,
      interval5mBars: [],
      ltp: 1002,
    });
    assert.equal(entryResult.status, 'TRIGGERED');
    return { call, sector: s.sector, entryResult };
  });

  const applied = apply0920DayRiskCapsV32({
    candidates,
    riskPctPerTrade: 0.5,
    nowUtcMs: checkUtc,
  });

  const filled = applied.filter((r) => r.step.status === 'TRIGGERED');
  const skippedCap = applied.filter((r) => r.step.status === 'SKIPPED_CAP');
  assert.equal(filled.length, 4);
  assert.equal(skippedCap.length, 2);
  assert.deepEqual(
    filled.map((r) => r.call.symbol),
    ['TCS', 'INFY', 'HDFCBANK', 'SUNPHARMA']
  );
  assert.deepEqual(
    skippedCap.map((r) => r.call.symbol),
    ['RELIANCE', 'LT']
  );

  // Sector cap test: 3rd IT stock (WIPRO, rank #3) must be SKIPPED_CAP while #4 Banking fills
  const sectorSpecs = [
    { rank: 1, symbol: 'TCS', sector: 'IT' },
    { rank: 2, symbol: 'INFY', sector: 'IT' },
    { rank: 3, symbol: 'WIPRO', sector: 'IT' },
    { rank: 4, symbol: 'HDFCBANK', sector: 'Banking' },
  ];
  const sectorApplied = apply0920DayRiskCapsV32({
    candidates: sectorSpecs.map((s) => {
      const call = makeLockedPendingCall({ tradeDate, rank: s.rank, symbol: s.symbol, sector: s.sector });
      return {
        call,
        sector: s.sector,
        entryResult: evaluateSingleShotEntry0920V32({ call, nowUtcMs: checkUtc, interval5mBars: [], ltp: 1002 }),
      };
    }),
    riskPctPerTrade: 0.5,
    nowUtcMs: checkUtc,
  });
  assert.equal(sectorApplied.find((r) => r.call.symbol === 'WIPRO')?.step.status, 'SKIPPED_CAP');
  assert.equal(sectorApplied.find((r) => r.call.symbol === 'HDFCBANK')?.step.status, 'TRIGGERED');

  // Ledger metrics test: skip statuses excluded from winRate & counted separately in skipCounts
  const decidedWin = makeLockedPendingCall({
    id: 'win_1',
    symbol: 'TCS',
    status: 'TARGET_HIT',
    grossR: 1.6,
    netR: 1.45,
    outcome: 'WIN',
  });
  const skipOut = makeLockedPendingCall({ id: 'skip_1', symbol: 'SBIN', status: 'OUT_OF_RANGE' });
  const skipCap = makeLockedPendingCall({ id: 'skip_2', symbol: 'LT', status: 'SKIPPED_CAP' });
  const skipSlPre = makeLockedPendingCall({
    id: 'skip_3',
    symbol: 'ITC',
    status: 'SL_TOUCHED_PRE_ENTRY',
  });

  const ledger = computeLedgerMetricsV3([decidedWin, skipOut, skipCap, skipSlPre]);
  assert.equal(ledger.decidedCount, 1);
  assert.equal(ledger.winsCount, 1);
  assert.equal(ledger.netR, 1.45);
  assert.equal(ledger.skipCounts?.outOfRange, 1);
  assert.equal(ledger.skipCounts?.skippedCap, 1);
  assert.equal(ledger.skipCounts?.slTouchedPreEntry, 1);
  assert.equal(ledger.skipCounts?.totalSkipped, 3);
});

test('Auto-scheduler guarantees immediate tick at 09:15:02 IST right after 09:14 Final Lock (no 09:20 wait)', () => {
  const tradeDate = '2026-07-06'; // Monday
  const t0914 = parseIstDateTimeToUtcMs(tradeDate, 9, 14);
  const t091502 = parseIstDateTimeToUtcMs(tradeDate, 9, 15, 2);

  const decision = shouldRunAutoNewsTickAt(t091502, {
    lastRunAtMs: t0914,
    lastRunStage: 'MARKET_EXECUTION',
    lastEntryCheck0920DateIso: null,
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });

  assert.equal(decision.shouldRun, true);
  assert.equal(decision.mode, 'MARKET');
  assert.match(decision.reason, /09:15/);
});

test('MARKET tick cleans leftover WATCHLIST calls when 09:12–09:16 pre-open lock window was missed', async () => {
  const { clearNewsStoreV3ForTest, upsertNewsCallV3, listCallsForTradeDateV3, listRejectsV3 } =
    await import('../server/newsCallsStore.ts');
  const { runNewsTickV3 } = await import('../server/newsScheduler.ts');

  clearNewsStoreV3ForTest();
  const tradeDate = '2026-07-06'; // Monday
  const staleWatchlist = makeLockedPendingCall({
    id: `${tradeDate}_COALINDIA`,
    tradeDate,
    symbol: 'COALINDIA',
    status: 'WATCHLIST',
    statusReason: 'Pending 09:12 NSE pre-open equilibrium price & guards.',
    entry: null,
    sl: null,
    target: null,
    risk: null,
    rr: null,
  });
  upsertNewsCallV3(staleWatchlist);

  const marketTickMs = parseIstDateTimeToUtcMs(tradeDate, 10, 30);
  const res = await runNewsTickV3({
    mode: 'MARKET',
    nowUtcMs: marketTickMs,
    injectedQuotes: {},
    injected5mBars: {},
    injectedMarketRegime: { niftyGapPct: 0.25, indiaVix: 13.5 },
  });

  assert.equal(res.summary.cleanedToRejects, 1);
  assert.equal(listCallsForTradeDateV3(tradeDate, 'MORNING').length, 0);
  const rejects = listRejectsV3(tradeDate);
  assert.equal(rejects.length, 1);
  assert.equal(rejects[0].symbol, 'COALINDIA');
  assert.match(rejects[0].reason, /09:12–09:16 pre-open lock window miss/i);
});

test('Smart Reaction Engine: multi-source + AI conviction + EMA trend alignment boost RankScore and 09:14 locks Final Top-4 with Static Entry Range', async () => {
  const { clearNewsStoreV3ForTest, listCallsForTradeDateV3 } = await import(
    '../server/newsCallsStore.ts'
  );
  const { runNewsTickV3 } = await import('../server/newsScheduler.ts');

  // 1) Pure Smart Rank boost verification
  const baseRank = computeRankScoreV3({
    newsScore: 7.5,
    volumeSurgeRatio: 1.5,
    side: 'BUY',
    preOpenGapPct: 0.5,
    realRR: 1.6,
  });
  const smartRank = computeRankScoreV3({
    newsScore: 7.5,
    volumeSurgeRatio: 1.5,
    side: 'BUY',
    preOpenGapPct: 0.5,
    realRR: 1.6,
    sourceConfirmCount: 3, // +1.2
    aiConvictionScore: 9, // +1.35
    aiReactionLabel: 'STRONG_FOLLOW_THROUGH', // +1.2
    trendAligned: true, // +1.0
    ret5dPct: 2.5, // +0.4
  });
  assert.ok(smartRank > baseRank + 4.5, `Expected strong smart boost: ${smartRank} vs ${baseRank}`);

  // 2) Full 09:14 Final Max-4 Static Lock: 6 valid stocks -> ONLY Top 4 locked (#1..#4) with static Entry Range
  clearNewsStoreV3ForTest();
  const tradeDate = '2026-07-06'; // Monday
  const nightMs = parseIstDateTimeToUtcMs('2026-07-05', 21, 0);
  const symbols = ['BEL', 'HAL', 'TCS', 'INFY', 'SUNPHARMA', 'LT'];
  const newsItems = [
    ...symbols.map((sym, idx) => ({
      symbol: sym,
      companyName: `${sym} Ltd`,
      title: `${sym} bags Rs ${1200 + idx * 300} crore major order win`,
      source: 'NSE Corporate Filings',
      newsTimeIso: new Date(nightMs - idx * 60_000).toISOString(),
      sectorTailwindScore: 1.8,
    })),
    // Second distinct source reporting BEL -> should boost BEL's sourceConfirmCount to 2!
    {
      symbol: 'BEL',
      companyName: 'BEL Ltd',
      title: 'BEL bags Rs 1200 crore defence radar order',
      source: 'Moneycontrol',
      newsTimeIso: new Date(nightMs + 30_000).toISOString(),
      sectorTailwindScore: 1.8,
    },
  ];

  await runNewsTickV3({
    mode: 'NIGHT_INGEST',
    nowUtcMs: nightMs,
    injectedNews: newsItems,
  });

  const watchlist = listCallsForTradeDateV3(tradeDate, 'MORNING');
  assert.equal(watchlist.length, 6);
  const belWatch = watchlist.find((c) => c.symbol === 'BEL');
  assert.equal(belWatch?.sourceConfirmCount, 2);
  assert.deepEqual(belWatch?.confirmedSources, ['NSE Corporate Filings', 'Moneycontrol']);

  // Stage 1 shortlist at 08:55 IST (deterministic unit test)
  await runNewsTickV3({
    mode: 'PRE_OPEN',
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 8, 55),
    injectedQuotes: {},
  });

  // Stage 2 Final Lock at 09:13 IST with real quote snapshots -> MUST lock strictly Max 4!
  const quotes: Record<string, any> = {};
  for (const sym of symbols) {
    quotes[sym] = {
      symbol: sym,
      prevClose: 1000,
      preOpenPrice: 1005,
      ltp: 1005,
      atr14: 20,
      dailyTurnoverCr: 300,
      prevDayHigh: 1060,
      prevDayLow: 950,
      tenDayAgoClose: 995,
      volumeSurgeRatio: 1.8,
      ema20: 990,
      ema50: 970,
      ret5dPct: 2.0,
    };
  }

  const stage2Res = await runNewsTickV3({
    mode: 'PRE_OPEN',
    nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 9, 13),
    injectedMarketRegime: { niftyGapPct: 0.2, indiaVix: 13.0 },
    injectedQuotes: quotes,
  });

  assert.equal(stage2Res.summary.locked, 4);
  const lockedCalls = listCallsForTradeDateV3(tradeDate, 'MORNING').filter(
    (c) => c.status === 'PENDING'
  );
  assert.equal(lockedCalls.length, 4);
  assert.deepEqual(
    lockedCalls.map((c) => c.rank).sort((a, b) => a - b),
    [1, 2, 3, 4]
  );
  // Multi-source confirmed BEL must be ranked #1 and have static Entry Range!
  const belLocked = lockedCalls.find((c) => c.symbol === 'BEL');
  assert.ok(belLocked);
  assert.equal(belLocked.rank, 1);
  assert.equal(belLocked.trendAligned, true);
  assert.ok(typeof belLocked.entryMin === 'number' && typeof belLocked.entryMax === 'number');
  assert.ok(belLocked.entryMin! < belLocked.entryMax!);
});

test('Strict SL & Target immutability once locked + monotonic cold-boot rehydration', async () => {
  const {
    clearNewsStoreV3ForTest,
    upsertNewsCallV3,
    getCallByIdV3,
    rehydrateLockedNewsCallsV3,
  } = await import('../server/newsCallsStore.ts');

  clearNewsStoreV3ForTest();
  const locked = makeLockedPendingCall({
    id: '2026-07-06_ASTERDM',
    symbol: 'ASTERDM',
    entry: 780.4,
    entryMin: 777.8,
    entryMax: 783,
    sl: 770.15,
    target: 796.8,
    risk: 10.25,
    rr: 1.6,
  });
  upsertNewsCallV3(locked);

  // Even if a subsequent PENDING -> TRIGGERED update passes different entry/sl/target,
  // locked levels MUST remain 100% unchanged!
  upsertNewsCallV3({
    ...locked,
    status: 'TRIGGERED',
    triggerPrice: 781.2,
    entry: 790,
    sl: 779,
    target: 810,
    updatedAt: '2026-07-06T03:50:00.000Z',
  });
  const afterTrigger = getCallByIdV3(locked.id);
  assert.ok(afterTrigger);
  assert.equal(afterTrigger.status, 'TRIGGERED');
  assert.equal(afterTrigger.entry, 780.4);
  assert.equal(afterTrigger.entryMin, 777.8);
  assert.equal(afterTrigger.entryMax, 783);
  assert.equal(afterTrigger.sl, 770.15);
  assert.equal(afterTrigger.target, 796.8);

  // Cold-boot simulation: server wakes up with unlocked WATCHLIST row -> rehydrate restores locked levels
  clearNewsStoreV3ForTest();
  upsertNewsCallV3({
    ...locked,
    status: 'WATCHLIST',
    entry: null,
    entryMin: null,
    entryMax: null,
    sl: null,
    target: null,
  });
  const restored = rehydrateLockedNewsCallsV3([afterTrigger]);
  assert.equal(restored, 1);
  const rehydrated = getCallByIdV3(locked.id);
  assert.ok(rehydrated);
  assert.equal(rehydrated.status, 'TRIGGERED');
  assert.equal(rehydrated.sl, 770.15);
  assert.equal(rehydrated.target, 796.8);
});
