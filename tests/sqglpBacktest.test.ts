import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SQGLP_FILTERS,
  evaluateSqglpFuturePicks,
  evaluateSqglpPointInTime,
  loadSqglpHistoricalUniverse,
  sanitizeSqglpFilters,
  type SqglpAnnualSnapshot,
  type SqglpStockHistory,
} from '../server/sqglpBacktestEngine';

function makeAnnual(overrides: Partial<SqglpAnnualSnapshot> & { fiscalYear: number }): SqglpAnnualSnapshot {
  const yr = overrides.fiscalYear;
  return {
    period: `Mar ${yr}`,
    filingDate: `${yr}-05-25`,
    tradingDate: `${yr}-05-28`,
    adjClose: 100,
    marketCapCr: 2000,
    salesCr: 500,
    patCr: 80,
    netWorthCr: 300,
    debtCr: 30,
    cfoCr: 90,
    rocePct: 28,
    roePct: 24,
    debtToEquity: 0.1,
    promoterHoldingPct: 62,
    pledgedPct: 0,
    ...overrides,
  };
}

test('sanitizeSqglpFilters enforces defaults, clamps bounds, and swaps inverted Market Cap', () => {
  const defaults = sanitizeSqglpFilters({});
  assert.deepEqual(defaults, DEFAULT_SQGLP_FILTERS);

  const sanitized = sanitizeSqglpFilters({
    minMarketCapCr: 25000,
    maxMarketCapCr: 1000,
    minAvgRoce3Yr: 'not-a-number',
    maxPegRatio: -5,
    minProfitableYears5Yr: 99,
  });
  assert.equal(sanitized.minMarketCapCr, 1000);
  assert.equal(sanitized.maxMarketCapCr, 25000);
  assert.equal(sanitized.minAvgRoce3Yr, DEFAULT_SQGLP_FILTERS.minAvgRoce3Yr);
  assert.equal(sanitized.maxPegRatio, 0.1);
  assert.equal(sanitized.minProfitableYears5Yr, 5);
});

test('evaluateSqglpPointInTime tracks ONLY first chronological qualification date without look-ahead bias', () => {
  const stock: SqglpStockHistory = {
    symbol: 'COMPOUND',
    companyName: 'Compound Precision Ltd',
    exchange: 'NSE',
    sector: 'Capital Goods',
    currentMcapCr: 16000,
    snapshotLivePrice: 800,
    snapshotAsOf: '2026-12-11',
    annuals: [
      makeAnnual({ fiscalYear: 2017, salesCr: 200, patCr: 25, cfoCr: 30, adjClose: 90, marketCapCr: 900 }),
      makeAnnual({ fiscalYear: 2018, salesCr: 260, patCr: 36, cfoCr: 40, adjClose: 110, marketCapCr: 1100 }),
      makeAnnual({ fiscalYear: 2019, salesCr: 340, patCr: 52, cfoCr: 58, adjClose: 140, marketCapCr: 1400 }),
      // First year with 3Y history (2017->2020): Sales CAGR ~35%, PAT CAGR ~44%, PE ~20, PEG ~0.45 -> QUALIFIES!
      makeAnnual({ fiscalYear: 2020, salesCr: 490, patCr: 75, cfoCr: 82, adjClose: 200, marketCapCr: 2000 }),
      // Also qualifies in 2021 & 2022, MUST NOT create duplicate rows!
      makeAnnual({ fiscalYear: 2021, salesCr: 650, patCr: 110, cfoCr: 115, adjClose: 350, marketCapCr: 3500 }),
      makeAnnual({ fiscalYear: 2022, salesCr: 880, patCr: 155, cfoCr: 160, adjClose: 500, marketCapCr: 5000 }),
    ],
  };

  const res = evaluateSqglpPointInTime([stock], DEFAULT_SQGLP_FILTERS, {
    todayIso: '2026-12-11',
  });

  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].passedDate, '2020-05-28');
  assert.equal(res.results[0].entryPrice, 200);
  assert.equal(res.results[0].currentPrice, 800);
  assert.equal(res.results[0].totalReturnPct, 300);
  assert.equal(res.results[0].status, 'Active Multibagger 2x+');
  assert.equal(res.summary.activeMultibaggersCount, 1);
  assert.equal(res.summary.overallWinRatePct, 100);
});

test('evaluateSqglpPointInTime rejects stocks failing any SQGLP pillar and classifies statuses accurately', () => {
  const loserStock: SqglpStockHistory = {
    symbol: 'FADECO',
    companyName: 'Fade Systems Ltd',
    exchange: 'NSE',
    sector: 'IT Services',
    currentMcapCr: 1200,
    snapshotLivePrice: 120,
    snapshotAsOf: '2026-12-11',
    annuals: [
      makeAnnual({ fiscalYear: 2018, salesCr: 200, patCr: 25, cfoCr: 30, adjClose: 100, marketCapCr: 1000 }),
      makeAnnual({ fiscalYear: 2019, salesCr: 270, patCr: 38, cfoCr: 42, adjClose: 130, marketCapCr: 1300 }),
      makeAnnual({ fiscalYear: 2020, salesCr: 360, patCr: 55, cfoCr: 60, adjClose: 160, marketCapCr: 1600 }),
      makeAnnual({ fiscalYear: 2021, salesCr: 500, patCr: 82, cfoCr: 90, adjClose: 200, marketCapCr: 2000 }),
    ],
  };

  const highPledgeStock: SqglpStockHistory = {
    ...loserStock,
    symbol: 'PLEDGED',
    annuals: loserStock.annuals.map((a) => ({ ...a, pledgedPct: 12 })),
  };

  const poorCashflowStock: SqglpStockHistory = {
    ...loserStock,
    symbol: 'LOWCFO',
    annuals: loserStock.annuals.map((a) => ({ ...a, cfoCr: 10 })),
  };

  const res = evaluateSqglpPointInTime(
    [loserStock, highPledgeStock, poorCashflowStock],
    DEFAULT_SQGLP_FILTERS,
    { todayIso: '2026-12-11' }
  );

  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].symbol, 'FADECO');
  assert.equal(res.results[0].totalReturnPct, -40);
  assert.equal(res.results[0].status, 'Underperformer');
  assert.equal(res.summary.overallWinRatePct, 0);
});

test('Real audited NSE/BSE 95-stock dataset executes default 10Y SQGLP backtest cleanly', () => {
  const universe = loadSqglpHistoricalUniverse();
  assert.ok(universe.length >= 80, `Expected >=80 real Indian stocks, got ${universe.length}`);

  const res = evaluateSqglpPointInTime(universe, DEFAULT_SQGLP_FILTERS, {
    todayIso: '2026-12-11',
  });

  assert.ok(res.summary.totalStocksPassed >= 10, 'Expected >=10 real qualifiers on default SQGLP');
  assert.ok(res.summary.activeMultibaggersCount >= 4, 'Expected >=4 active 2x+ multibaggers');
  // Every qualified stock must be unique (no duplicate entries)
  const uniqueSymbols = new Set(res.results.map((r) => r.symbol));
  assert.equal(uniqueSymbols.size, res.results.length);
  // Every entry must satisfy all default SQGLP thresholds
  for (const r of res.results) {
    assert.ok(r.entryMarketCapCr >= 500 && r.entryMarketCapCr <= 15000);
    assert.ok(r.entryRoce3YrPct > 20);
    assert.ok(r.entryRoe3YrPct > 15);
    assert.ok(r.entryDebtToEquity < 0.5);
    assert.ok(r.entryPromoterHoldingPct > 50);
    assert.ok(r.entryPledgedPct < 5);
    assert.ok(r.entrySalesCagr3YrPct >= 15);
    assert.ok(r.entryPatCagr3YrPct >= 20);
    assert.ok(r.entryCumCfoToPat3Yr >= 0.8);
    assert.ok(r.entryProfitableYears5Yr >= 4);
    assert.ok(r.entryPegRatio > 0 && r.entryPegRatio <= 1.2);
  }
});

test('evaluateSqglpFuturePicks enforces FY25+ freshness, scales live Market Cap & PEG, and splits Strong Picks vs Watchlist', () => {
  const strongFuture: SqglpStockHistory = {
    symbol: 'NEXTBIG',
    companyName: 'NextBig Precision Ltd',
    exchange: 'NSE',
    sector: 'Industrials',
    currentMcapCr: 4000,
    snapshotLivePrice: 400,
    snapshotAsOf: '2026-12-11',
    annuals: [
      makeAnnual({ fiscalYear: 2022, salesCr: 300, patCr: 40, cfoCr: 45 }),
      makeAnnual({ fiscalYear: 2023, salesCr: 420, patCr: 62, cfoCr: 65 }),
      makeAnnual({ fiscalYear: 2024, salesCr: 580, patCr: 92, cfoCr: 95 }),
      makeAnnual({ fiscalYear: 2025, salesCr: 800, patCr: 135, cfoCr: 140 }),
      // 3Y PAT CAGR (2022->2025) = 50%; Live MCap 4400 / PAT 135 = PE 32.6 -> PEG 0.65 (< 1.2)
    ],
  };

  const nearMissWatchlist: SqglpStockHistory = {
    ...strongFuture,
    symbol: 'ALMOST10',
    companyName: 'Almost Ten Ltd',
    // Promoter 46% fails (>50%), all other 10/11 pass
    annuals: strongFuture.annuals.map((a) => ({ ...a, promoterHoldingPct: 46 })),
  };

  const staleStock: SqglpStockHistory = {
    ...strongFuture,
    symbol: 'STALE20',
    companyName: 'Stale Old Filings Ltd',
    annuals: [
      makeAnnual({ fiscalYear: 2017, salesCr: 300, patCr: 40, cfoCr: 45 }),
      makeAnnual({ fiscalYear: 2018, salesCr: 420, patCr: 62, cfoCr: 65 }),
      makeAnnual({ fiscalYear: 2019, salesCr: 580, patCr: 92, cfoCr: 95 }),
      makeAnnual({ fiscalYear: 2020, salesCr: 800, patCr: 135, cfoCr: 140 }),
    ],
  };

  // Simulate live price +10% above snapshot price (440 vs 400 -> live MCap scales 4000 -> 4400 Cr)
  const livePrices = new Map<string, { price: number; asOfIso: string }>([
    ['NEXTBIG', { price: 440, asOfIso: '2026-12-11' }],
  ]);

  const res = evaluateSqglpFuturePicks(
    [strongFuture, nearMissWatchlist, staleStock],
    DEFAULT_SQGLP_FILTERS,
    { todayIso: '2026-12-11', livePrices }
  );

  // Stale FY20 stock must be strictly excluded from freshFinancialsCount and results
  assert.equal(res.summary.freshFinancialsCount, 2);
  assert.equal(res.strongPicks.length, 1);
  assert.equal(res.strongPicks[0].symbol, 'NEXTBIG');
  assert.equal(res.strongPicks[0].liveMarketCapCr, 4400);
  assert.equal(res.strongPicks[0].checksPassedCount, 11);
  assert.equal(res.strongPicks[0].failedCheckLabels.length, 0);
  assert.equal(res.strongPicks[0].passedDate, '2025-05-28');
  assert.equal(res.strongPicks[0].passedDateSource, 'historical');

  assert.equal(res.watchlist.length, 1);
  assert.equal(res.watchlist[0].symbol, 'ALMOST10');
  assert.equal(res.watchlist[0].checksPassedCount, 10);
  assert.equal(res.watchlist[0].passedDate, null);
  assert.equal(res.watchlist[0].passedDateSource, 'not_passed');
  assert.ok(res.watchlist[0].failedCheckLabels[0].includes('Promoter Holding'));
});

test('Real audited 146-stock NSE/BSE dataset returns live Future Strong Picks & Watchlist on default SQGLP', () => {
  const universe = loadSqglpHistoricalUniverse();
  assert.ok(universe.length >= 140, `Expected >=140 real Indian stocks, got ${universe.length}`);

  const res = evaluateSqglpFuturePicks(universe, DEFAULT_SQGLP_FILTERS, {
    todayIso: '2026-12-11',
  });

  assert.ok(res.summary.freshFinancialsCount >= 135, 'Expected >=135 stocks with fresh FY25/26 filings');
  assert.ok(res.strongPicks.length >= 2, `Expected >=2 live Strong Picks, got ${res.strongPicks.length}`);
  assert.ok(res.watchlist.length >= 8, `Expected >=8 live Watchlist near-misses, got ${res.watchlist.length}`);

  for (const p of res.strongPicks) {
    assert.equal(p.checksPassedCount, 11);
    assert.ok(p.liveMarketCapCr >= 500 && p.liveMarketCapCr <= 15000);
    assert.ok(p.livePegRatio !== null && p.livePegRatio > 0 && p.livePegRatio < 1.2);
    assert.ok(
      typeof p.passedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.passedDate),
      `Expected valid passedDate on ${p.symbol}, got ${p.passedDate}`
    );
  }
});

