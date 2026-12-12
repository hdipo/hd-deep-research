import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustLockedCallLevelsForSplits,
  extractYahooSplitEvents,
  findStructuralRegimeStartIndex,
  normalizeUnadjustedExchangeBars,
  reconcilePrevCloseAndDayChange,
  unixSecToIstIso,
} from '../server/priceConsistencyGuard.ts';

test('findStructuralRegimeStartIndex strips pre-IRP flat zero-volume cliff & leading flat bars', () => {
  const bars = [
    { dateIso: '2026-10-28', open: 1.5, high: 1.5, low: 1.5, close: 1.5, volume: 0 },
    { dateIso: '2026-10-29', open: 1.5, high: 1.5, low: 1.5, close: 1.5, volume: 0 },
    { dateIso: '2026-10-30', open: 1.5, high: 1.5, low: 1.5, close: 1.5, volume: 0 },
    { dateIso: '2026-11-04', open: 1.5, high: 1.5, low: 1.5, close: 1.5, volume: 0 },
    // IRP recommencement jump > 300%
    { dateIso: '2026-11-05', open: 8.2, high: 8.2, low: 8.2, close: 8.2, volume: 0 },
    { dateIso: '2026-11-06', open: 8.2, high: 8.2, low: 8.2, close: 8.2, volume: 12000 },
    { dateIso: '2026-11-07', open: 8.6, high: 8.61, low: 8.4, close: 8.61, volume: 18500 },
  ];

  const { startIdx, cliffTruncated } = findStructuralRegimeStartIndex(bars);
  assert.equal(cliffTruncated, true);
  // Index 4 is the cliff bar, and it is a synthetic flat zero-vol duplicate of index 5, so trimmed to 5
  assert.equal(startIdx, 5);
  assert.equal(bars[startIdx].dateIso, '2026-11-06');
});

test('findStructuralRegimeStartIndex preserves normal volatile trading sessions untouched', () => {
  const bars = [
    { dateIso: '2026-11-01', open: 100, high: 105, low: 98, close: 102, volume: 50000 },
    { dateIso: '2026-11-02', open: 102, high: 103, low: 85, close: 86, volume: 120000 }, // -15.7%
    { dateIso: '2026-11-03', open: 86, high: 103, low: 85, close: 102, volume: 98000 },  // +18.6%
  ];

  const { startIdx, cliffTruncated } = findStructuralRegimeStartIndex(bars);
  assert.equal(cliffTruncated, false);
  assert.equal(startIdx, 0);
});

test('normalizeUnadjustedExchangeBars normalizes BSE unadjusted 6:1 bonus without double-dividing earlier bars', () => {
  const unadjusted = [
    { dateIso: '2026-12-08', open: 98.0, high: 100.0, low: 97.0, close: 99.4 },
    { dateIso: '2026-12-09', open: 100.0, high: 103.0, low: 99.5, close: 102.43 },
    { dateIso: '2026-12-10', open: 104.0, high: 107.55, low: 103.5, close: 107.55 },
    // Ex-Bonus 6:1 day (factor 7)
    { dateIso: '2026-12-11', open: 15.36, high: 16.12, low: 15.36, close: 15.36 },
  ];

  const normalized = normalizeUnadjustedExchangeBars(unadjusted);
  assert.equal(normalized.length, 4);
  assert.equal(normalized[3].close, 15.36);
  assert.equal(normalized[2].close, 15.36); // 107.55 / 7 = 15.36
  assert.equal(normalized[1].close, 14.63); // 102.43 / 7 = 14.63 (NOT double-divided!)
  assert.equal(normalized[0].close, 14.2);  // 99.4 / 7 = 14.2
  assert.equal(normalized[0].high, 14.29);  // 100 / 7 = 14.29
});

test('normalizeUnadjustedExchangeBars handles 1:5 split + intraday +2% gain and sequential multiple splits', () => {
  const splitBars = [
    { dateIso: '2026-01-01', open: 495, high: 505, low: 490, close: 500 },
    { dateIso: '2026-01-02', open: 100, high: 104, low: 99, close: 102 }, // 1:5 split + 2% gain
  ];
  const normSingle = normalizeUnadjustedExchangeBars(splitBars);
  assert.equal(normSingle[0].close, 100);
  assert.equal(normSingle[1].close, 102);

  // Two consecutive 1:1 bonuses (total factor 4)
  const multiBars = [
    { dateIso: '2025-01-01', close: 400 },
    { dateIso: '2025-06-01', close: 200 },
    { dateIso: '2026-01-01', close: 100 },
  ];
  const normMulti = normalizeUnadjustedExchangeBars(multiBars);
  assert.equal(normMulti[0].close, 100);
  assert.equal(normMulti[1].close, 100);
  assert.equal(normMulti[2].close, 100);
});

test('normalizeUnadjustedExchangeBars leaves normal -15% market correction untouched', () => {
  const normal = [
    { dateIso: '2026-12-09', close: 100 },
    { dateIso: '2026-12-10', close: 85 },
  ];
  const out = normalizeUnadjustedExchangeBars(normal);
  assert.equal(out[0].close, 100);
  assert.equal(out[1].close, 85);
});

test('reconcilePrevCloseAndDayChange adjusts unadjusted ex-bonus metaPreviousClose and rejects -85% fake crash', () => {
  const splits = extractYahooSplitEvents({
    '1765411200': { date: 1765411200, numerator: 7, denominator: 1 }, // 6:1 bonus
  });

  const res = reconcilePrevCloseAndDayChange({
    currentPrice: 15.36,
    todayIst: '2026-12-11',
    metaPreviousClose: 107.55,
    metaRegularMarketChangePercent: -85.72,
    validBars: [
      { dateIso: '2026-12-10', close: 15.36 },
      { dateIso: '2026-12-11', close: 15.36 },
    ],
    splits,
  });

  assert.equal(res.prevClose, 15.36);
  assert.equal(res.dayChangePct, 0);
});

test('reconcilePrevCloseAndDayChange rejects stale 0% Yahoo meta when live price actually moved +5%', () => {
  const res = reconcilePrevCloseAndDayChange({
    currentPrice: 105,
    todayIst: '2026-12-11',
    metaPreviousClose: 100,
    metaRegularMarketChangePercent: 0,
    validBars: [
      { dateIso: '2026-12-10', close: 100 },
      { dateIso: '2026-12-11', close: 105 },
    ],
    splits: [],
  });

  assert.equal(res.prevClose, 100);
  assert.equal(res.dayChangePct, 5);
});

test('adjustLockedCallLevelsForSplits rescales open call once on post-call split and is idempotent', () => {
  const call = {
    calledAt: '2026-10-01T04:00:00.000Z',
    entryMin: 980,
    entryMax: 1020,
    entryPriceRef: 1000,
    stopLoss: 900,
    target1: 1200,
    target2: 1400,
    highestPriceSinceCall: 1080,
    lowestPriceSinceCall: 970,
  };

  const splits = [
    { dateIso: '2026-11-15', numerator: 5, denominator: 1, factor: 5 },
  ];

  // First pass: post-split CMP is ₹210 -> rescales all levels by /5
  const first = adjustLockedCallLevelsForSplits(call, 210, splits);
  assert.equal(first.adjusted, true);
  assert.equal(first.appliedFactor, 5);
  assert.equal(first.call.entryPriceRef, 200);
  assert.equal(first.call.stopLoss, 180);
  assert.equal(first.call.target1, 240);
  assert.equal(first.call.target2, 280);
  assert.equal(first.call.highestPriceSinceCall, 216);
  assert.equal(first.call.lowestPriceSinceCall, 194);

  // Second pass on already-adjusted call MUST be a no-op (never double-divide!)
  const second = adjustLockedCallLevelsForSplits(first.call, 210, splits);
  assert.equal(second.adjusted, false);
  assert.equal(second.call.entryPriceRef, 200);
  assert.equal(second.call.stopLoss, 180);

  // Split BEFORE calledAt must be ignored
  const preCallSplit = [
    { dateIso: '2026-09-15', numerator: 5, denominator: 1, factor: 5 },
  ];
  const third = adjustLockedCallLevelsForSplits(call, 210, preCallSplit);
  assert.equal(third.adjusted, false);
  assert.equal(third.call.entryPriceRef, 1000);
});

test('unixSecToIstIso converts UTC timestamps accurately to IST date strings', () => {
  // 2026-12-10T20:00:00Z = 2026-12-11T01:30:00 IST
  const ts = Math.floor(Date.parse('2026-12-10T20:00:00Z') / 1000);
  assert.equal(unixSecToIstIso(ts), '2026-12-11');
});
