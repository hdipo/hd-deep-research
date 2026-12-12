import test from 'node:test';
import assert from 'node:assert/strict';
import { extractScheduledBoardMeetingDateIso } from '../server/eventsEngine';
import { evaluateCorporateEvent } from '../src/events/engine';
import { DEFAULT_STRATEGY_CONFIG } from '../src/events/dataset';
import {
  archiveAndPruneClosedRadarItems,
  dedupeWatchlistRadarItems,
  evaluateRadarItem,
} from '../src/events/radarEngine';
import type { CorporateEventRecord } from '../src/events/types';
import type { FutureRadarItem } from '../src/events/radarTypes';

function makeBaseRecord(overrides: Partial<CorporateEventRecord> = {}): CorporateEventRecord {
  return {
    id: 'evt_test_1',
    stockName: 'Test Precision Ltd',
    symbol: 'TESTPREC',
    bseScripCode: '532706',
    exchange: 'BSE',
    eventType: 'BONUS',
    eventStage: 'INTIMATION_ONLY',
    strictAllIndiaV2: true,
    announceDate: '2026-12-12',
    boardMeetingDate: '2026-12-12',
    buyDate: '2026-12-12',
    recordOrExDate: '2027-01-05',
    tMinus1ExitDate: '2027-01-04',
    entryPrice: 185,
    upperCircuitLocked: false,
    entryDayGapUpPct: 1.2,
    avgDailyValueCr: 18,
    aboveEma50: true,
    aboveEma200: true,
    rsi14: 56,
    promoterPledgePct: 0,
    netProfitPositive: true,
    asmGsmFlag: false,
    marketCapCr: 2200,
    avgDelivery5dPct: 52,
    preAnnounce15dReturnPct: 6.4,
    roePct: 16.5,
    announcementVolumeMultiple: 1.0,
    ...overrides,
  };
}

function makeRadarItem(overrides: Partial<FutureRadarItem> = {}, recordOverrides: Partial<CorporateEventRecord> = {}): FutureRadarItem {
  const record = makeBaseRecord(recordOverrides);
  return {
    id: overrides.id || record.id,
    record,
    lifecycle: 'WATCHLIST',
    recordDateConfirmed: record.eventStage === 'RECORD_DATE_DECLARED',
    createdAt: '2026-12-11T09:00:00.000Z',
    ...overrides,
  };
}

test('extractScheduledBoardMeetingDateIso parses official BSE Board Meeting date patterns', () => {
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Board Meeting Intimation for Bonus Issue scheduled on 12/12/2026',
      '2026-12-09'
    ),
    '2026-12-12'
  );
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Meeting of the Board of Directors to be held on December 14, 2026 to consider Buyback',
      '2026-12-10'
    ),
    '2026-12-14'
  );
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Prior Intimation — Board Meeting on 18 Dec 2026 for Sub-division / Split',
      '2026-12-11'
    ),
    '2026-12-18'
  );
  // Implausible old historical date (>2 days before filing) is rejected
  assert.equal(
    extractScheduledBoardMeetingDateIso(
      'Reference to earlier meeting held on 15/06/2024',
      '2026-12-11'
    ),
    null
  );
});

test('Upcoming Pre-Screening: clean Bonus/Split/Buyback INTIMATION_ONLY passes into PRE_WATCHLIST', () => {
  const cleanBonus = evaluateCorporateEvent(
    makeBaseRecord({ eventType: 'BONUS', eventStage: 'INTIMATION_ONLY', bonusRatioLabel: undefined }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(cleanBonus.status, 'PRE_WATCHLIST');

  const cleanSplit = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'INTIMATION_ONLY',
      entryPrice: 240,
      roePct: null,
      splitRatioLabel: undefined,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(cleanSplit.status, 'PRE_WATCHLIST');

  const cleanBuyback = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'BUYBACK',
      eventStage: 'INTIMATION_ONLY',
      entryPrice: 980,
      offerType: 'TENDER',
      buybackPrice: 0,
      announcementVolumeMultiple: 0.9,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(cleanBuyback.status, 'PRE_WATCHLIST');
});

test('Upcoming Pre-Screening: rejects pumped, expensive, overbought, loss-making, ASM, or Open Market intimations into SKIP', () => {
  // Pumped 15D > +15%
  assert.equal(
    evaluateCorporateEvent(
      makeBaseRecord({ preAnnounce15dReturnPct: 22.5 }),
      DEFAULT_STRATEGY_CONFIG
    ).status,
    'SKIP'
  );
  // Overbought RSI > 70
  assert.equal(
    evaluateCorporateEvent(makeBaseRecord({ rsi14: 76 }), DEFAULT_STRATEGY_CONFIG).status,
    'SKIP'
  );
  // Price > ₹300 for Split/Bonus
  assert.equal(
    evaluateCorporateEvent(
      makeBaseRecord({ eventType: 'SPLIT', entryPrice: 450 }),
      DEFAULT_STRATEGY_CONFIG
    ).status,
    'SKIP'
  );
  // Loss-making ROE <= 0%
  assert.equal(
    evaluateCorporateEvent(makeBaseRecord({ roePct: -4.2 }), DEFAULT_STRATEGY_CONFIG).status,
    'SKIP'
  );
  // ASM/GSM Surveillance
  assert.equal(
    evaluateCorporateEvent(makeBaseRecord({ asmGsmFlag: true }), DEFAULT_STRATEGY_CONFIG).status,
    'SKIP'
  );
  // Open Market Buyback
  assert.equal(
    evaluateCorporateEvent(
      makeBaseRecord({ eventType: 'BUYBACK', entryPrice: 800, offerType: 'OPEN_MARKET', buybackPrice: 0 }),
      DEFAULT_STRATEGY_CONFIG
    ).status,
    'SKIP'
  );
});

test('Confirmed event rules stay strictly intact (confirmed 1:2 Split still SKIP)', () => {
  const confirmedWeakSplit = evaluateCorporateEvent(
    makeBaseRecord({
      eventType: 'SPLIT',
      eventStage: 'RECORD_DATE_DECLARED',
      splitRatioLabel: '1:2',
      splitFactor: 2,
      announcementVolumeMultiple: 2.2,
    }),
    DEFAULT_STRATEGY_CONFIG
  );
  assert.equal(confirmedWeakSplit.status, 'SKIP');
});

test('Auto-promotion replaces INTIMATION_ONLY card when BOARD_APPROVED / RECORD_DATE_DECLARED arrives', () => {
  const intimation = makeRadarItem(
    { id: 'radar_bse_PFOCUS_BONUS_bm_2026-12-12' },
    {
      symbol: 'PFOCUS',
      eventType: 'BONUS',
      eventStage: 'INTIMATION_ONLY',
      sourceFilingUrl: 'https://bseindia.com/intimation.pdf',
    }
  );
  const confirmed = makeRadarItem(
    { id: 'radar_bse_PFOCUS_BONUS_2026-12-28', recordDateConfirmed: true },
    {
      symbol: 'PFOCUS',
      eventType: 'BONUS',
      eventStage: 'RECORD_DATE_DECLARED',
      bonusRatioLabel: '5:1',
      bonusRatioValue: 5,
      sourceFilingUrl: undefined,
    }
  );
  const deduped = dedupeWatchlistRadarItems([intimation, confirmed]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].record.eventStage, 'RECORD_DATE_DECLARED');
  assert.equal(deduped[0].record.sourceFilingUrl, 'https://bseindia.com/intimation.pdf');
});

test('Stale unapproved INTIMATION_ONLY > 3 days past meeting auto-removes while active meetings stay', () => {
  const stale = makeRadarItem(
    { id: 'stale_bm' },
    { boardMeetingDate: '2026-12-06', announceDate: '2026-12-06' }
  );
  const awaited = makeRadarItem(
    { id: 'awaited_bm' },
    { boardMeetingDate: '2026-12-09', announceDate: '2026-12-09' }
  );
  const upcoming = makeRadarItem(
    { id: 'upcoming_bm' },
    { boardMeetingDate: '2026-12-14', announceDate: '2026-12-14' }
  );

  const kept = archiveAndPruneClosedRadarItems([stale, awaited, upcoming], '2026-12-11');
  const ids = kept.map((k) => k.id);
  assert.deepEqual(ids, ['awaited_bm', 'upcoming_bm']);
});

test('evaluateRadarItem generates accurate Board Meeting countdown labels for INTIMATION_ONLY', () => {
  const todayEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-11', announceDate: '2026-12-11' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(todayEv.buyCountdownLabel, 'Meeting Today — Wait Outcome');

  const tomorrowEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-12', announceDate: '2026-12-12' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(tomorrowEv.buyCountdownLabel, 'Meeting Tomorrow');

  const futureEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-15', announceDate: '2026-12-15' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(futureEv.buyCountdownLabel, 'Meeting in 4d');

  const awaitedEv = evaluateRadarItem(
    makeRadarItem({}, { boardMeetingDate: '2026-12-09', announceDate: '2026-12-09' }),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-11'
  );
  assert.equal(awaitedEv.buyCountdownLabel, 'Outcome Awaited (+2d)');
});
