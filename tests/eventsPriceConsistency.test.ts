import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeHistoricalCloseSeries,
  alignSeriesToCmpScale,
  lookupCloseForIsoDate,
  type DailyClosePoint,
  type RawDailyPriceBar,
  type SplitAdjustmentEvent,
} from '../server/eventsV2AuditEngine';
import { applyLiveQuoteToRadarItem } from '../src/events/radarEngine';
import type { FutureRadarItem } from '../src/events/radarTypes';

test('sanitizeHistoricalCloseSeries strips pre-IRP synthetic flat zero-volume bars and >75% structural cliff', () => {
  const rawBars: RawDailyPriceBar[] = [
    { date: '2026-10-28', open: 520.39, high: 520.39, low: 520.39, close: 520.39, volume: 0 },
    { date: '2026-10-29', open: 520.39, high: 520.39, low: 520.39, close: 520.39, volume: 0 },
    { date: '2026-10-30', open: 520.39, high: 520.39, low: 520.39, close: 520.39, volume: 0 },
    { date: '2026-11-04', open: 520.39, high: 520.39, low: 520.39, close: 520.39, volume: 0 },
    { date: '2026-11-05', open: 5.8, high: 6.09, low: 5.8, close: 6.09, volume: 49 },
    { date: '2026-11-06', open: 6.39, high: 6.39, low: 6.39, close: 6.39, volume: 301 },
    { date: '2026-12-10', open: 15.36, high: 15.36, low: 15.36, close: 15.36, volume: 7 },
  ];

  const clean = sanitizeHistoricalCloseSeries(rawBars);
  assert.equal(clean.length, 3);
  assert.equal(clean[0].date, '2026-11-05');
  assert.equal(clean[0].close, 6.09);
  assert.equal(clean[clean.length - 1].close, 15.36);
});

test('sanitizeHistoricalCloseSeries preserves normal volatile trading sessions without false truncation', () => {
  const rawBars: RawDailyPriceBar[] = [
    { date: '2026-11-01', open: 100, high: 105, low: 98, close: 102, volume: 50000 },
    { date: '2026-11-02', open: 85, high: 88, low: 82, close: 84, volume: 120000 }, // -17.6% earnings drop
    { date: '2026-11-03', open: 95, high: 100.8, low: 94, close: 100.8, volume: 200000 }, // +20% upper circuit
    { date: '2026-11-04', open: 101, high: 104, low: 100, close: 103.5, volume: 80000 },
  ];

  const clean = sanitizeHistoricalCloseSeries(rawBars);
  assert.equal(clean.length, 4);
  assert.equal(clean[0].date, '2026-11-01');
  assert.equal(clean[3].close, 103.5);
});

test('alignSeriesToCmpScale rescales Yahoo bonus-adjusted history to match unadjusted BSE LTP (no +1666% bug)', () => {
  const yahooAdjustedSeries: DailyClosePoint[] = [
    { date: '2026-11-05', close: 6.09, volume: 49 },
    { date: '2026-12-09', close: 14.63, volume: 7 },
    { date: '2026-12-10', close: 15.36, volume: 7 },
  ];
  const splits: SplitAdjustmentEvent[] = [
    { date: '2026-12-11', numerator: 7, denominator: 1, factor: 7 },
  ];

  const aligned = alignSeriesToCmpScale(yahooAdjustedSeries, 107.55, splits, 7);
  assert.equal(aligned[0].close, 42.63);
  assert.equal(aligned[2].close, 107.52);

  const pct = Math.round(((107.55 - aligned[0].close) / aligned[0].close) * 1000) / 10;
  assert.equal(pct, 152.3);
});

test('alignSeriesToCmpScale adjusts unadjusted BSE CSV to Ex-Bonus CMP while preserving intraday gain', () => {
  const bseUnadjustedSeries: DailyClosePoint[] = [
    { date: '2026-11-05', close: 42.63, volume: 7 },
    { date: '2026-12-09', close: 102.43, volume: 1 },
    { date: '2026-12-10', close: 107.55, volume: 1 },
  ];

  // On Ex-Date, theoretical ex-bonus price is 107.55 / 7 = 15.364; suppose it rallies +5% intraday to 16.13
  const aligned = alignSeriesToCmpScale(bseUnadjustedSeries, 16.13, [], 7);
  assert.equal(aligned[0].close, 6.09);
  assert.equal(aligned[2].close, 15.36);

  const finalToTodayPct = Math.round(((16.13 - aligned[0].close) / aligned[0].close) * 1000) / 10;
  assert.equal(finalToTodayPct, 164.9);
});

test('lookupCloseForIsoDate never borrows finalApprovalDate price for an earlier suspended boardMeetingDate', () => {
  const postIrpSeries: DailyClosePoint[] = [
    { date: '2026-11-05', close: 6.09, volume: 49 },
    { date: '2026-11-06', close: 6.39, volume: 301 },
    { date: '2026-12-10', close: 15.36, volume: 7 },
  ];

  const bmPrice = lookupCloseForIsoDate(postIrpSeries, '2026-10-30', '2026-11-05');
  const finPrice = lookupCloseForIsoDate(postIrpSeries, '2026-11-05');
  assert.equal(bmPrice, null);
  assert.equal(finPrice, 6.09);
});

test('applyLiveQuoteToRadarItem clears stale corrupted boardMeetingPrice on both WATCHLIST and EXITED cards', () => {
  const baseItem: FutureRadarItem = {
    id: 'radar_bse_AVENIQUE_BONUS_2026-12-11',
    lifecycle: 'EXITED',
    createdAt: '2026-12-10T05:00:00.000Z',
    recordDateConfirmed: true,
    liveCmp: 107.55,
    actualBuyPrice: 90,
    actualExitPrice: 105,
    record: {
      id: 'radar_bse_AVENIQUE_BONUS_2026-12-11',
      stockName: 'Avenique Ltd',
      symbol: 'AVENIQUE',
      bseScripCode: '530701',
      exchange: 'BSE',
      eventType: 'BONUS',
      announceDate: '2026-10-30',
      boardMeetingDate: '2026-10-30',
      finalApprovalDate: '2026-11-05',
      boardMeetingPrice: 520.39,
      finalApprovalPrice: 6.09,
      announceToFinalPct: -98.8,
      finalToTodayPct: 1666.0,
      announceToTodayPct: -79.3,
      buyDate: '2026-12-09',
      recordOrExDate: '2026-12-11',
      tMinus1ExitDate: '2026-12-10',
      entryPrice: 107.55,
      upperCircuitLocked: true,
      entryDayGapUpPct: 5,
      avgDailyValueCr: 0.01,
      aboveEma50: false,
      aboveEma200: false,
      rsi14: 100,
      promoterPledgePct: null,
      netProfitPositive: null,
      asmGsmFlag: true,
      preAnnounce15dReturnPct: 0,
      bonusRatioLabel: '6:1',
      bonusRatioValue: 6,
      high52W: 520.39,
      distanceFrom52WHighPct: 97,
      aboveEma20: false,
    },
  };

  const healedExited = applyLiveQuoteToRadarItem(baseItem, 15.36, '2026-12-11T09:30:00.000Z', {
    high52W: 15.36,
    distanceFrom52WHighPct: 0,
    boardMeetingDate: '2026-10-30',
    finalApprovalDate: '2026-11-05',
    boardMeetingPrice: null,
    finalApprovalPrice: 6.09,
    announceToFinalPct: null,
    finalToTodayPct: 152.2,
    announceToTodayPct: null,
    preAnnounce15dReturnPct: null,
  });

  // Preserves user's actual trade journal prices on EXITED item
  assert.equal(healedExited.actualBuyPrice, 90);
  assert.equal(healedExited.actualExitPrice, 105);
  assert.equal(healedExited.record.entryPrice, 107.55);

  // Clears corrupted cached milestone metrics & updates to clean scale-aligned numbers
  assert.equal(healedExited.liveCmp, 15.36);
  assert.equal(healedExited.record.boardMeetingPrice, null);
  assert.equal(healedExited.record.finalApprovalPrice, 6.09);
  assert.equal(healedExited.record.announceToFinalPct, null);
  assert.equal(healedExited.record.announceToTodayPct, null);
  assert.equal(healedExited.record.finalToTodayPct, 152.2);
  assert.equal(healedExited.record.preAnnounce15dReturnPct, null);
  assert.equal(healedExited.record.high52W, 15.36);

  // Also verify WATCHLIST lifecycle clears stale corrupted cache cleanly
  const watchlistItem: FutureRadarItem = { ...baseItem, lifecycle: 'WATCHLIST' };
  const healedWatchlist = applyLiveQuoteToRadarItem(watchlistItem, 15.36, '2026-12-11T09:30:00.000Z', {
    high52W: 15.36,
    distanceFrom52WHighPct: 0,
    boardMeetingPrice: null,
    finalApprovalPrice: 6.09,
    announceToFinalPct: null,
    finalToTodayPct: 152.2,
    announceToTodayPct: null,
    preAnnounce15dReturnPct: null,
  });
  assert.equal(healedWatchlist.record.entryPrice, 15.36);
  assert.equal(healedWatchlist.record.boardMeetingPrice, null);
  assert.equal(healedWatchlist.record.announceToFinalPct, null);
  assert.equal(healedWatchlist.record.announceToTodayPct, null);
  assert.equal(healedWatchlist.record.finalToTodayPct, 152.2);
});
