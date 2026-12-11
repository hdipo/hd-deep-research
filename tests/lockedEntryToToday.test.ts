import assert from 'node:assert/strict';
import {
  computeIstCalendarDaysHeld,
  computePrevCloseAndDayChangePct,
  mergeYahooChartDailyCandles,
} from '../server/lockedCallsEngine.ts';

async function run() {
  console.log('=== SWING & LONG TERM ENTRY-TO-TODAY DATA INTEGRITY TESTS ===');

  // 1. IST calendar days held (no 24h UTC clock-hour off-by-1 drift)
  const calledNov28Evening = '2026-11-28T12:24:30.505Z'; // 28 Nov 2026 17:54 IST
  const nowDec08Morning = Date.parse('2026-12-08T04:10:00.000Z'); // 08 Dec 2026 09:40 IST
  assert.equal(
    computeIstCalendarDaysHeld(calledNov28Evening, nowDec08Morning),
    10,
    '28 Nov IST -> 08 Dec IST must be 10 calendar days regardless of time of day'
  );
  assert.equal(
    computeIstCalendarDaysHeld('2026-12-08T03:50:00.000Z', nowDec08Morning),
    0,
    'Same IST calendar date must be 0 days held'
  );
  console.log('  PASS: 1. IST calendar daysHeld exact (no off-by-1 drift)');

  // 2. prevClose & dayChangePct when Yahoo omits meta.previousClose during live market hours
  const liveCalc = computePrevCloseAndDayChangePct({
    currentPrice: 5510.5,
    todayIst: '2026-12-08',
    metaPreviousClose: undefined,
    metaRegularMarketChangePercent: undefined,
    validBars: [
      { dateIso: '2026-12-04', close: 5450 },
      { dateIso: '2026-12-08', close: 5510.5 }, // Today's live partial candle
    ],
  });
  assert.equal(liveCalc.prevClose, 5450, 'Must pick last valid close strictly before todayIst');
  assert.equal(liveCalc.dayChangePct, 1.11, 'Day change % must compute against 5450, not 5510.5');
  console.log('  PASS: 2. prevClose & dayChangePct accurate without meta.previousClose');

  // 3. Yahoo null-OHLC trading-day bar backfill from alternate exchange (.NS <-> .BO) + today intraday H/L
  const tsDec04 = Math.floor(Date.parse('2026-12-04T03:45:00.000Z') / 1000);
  const tsDec07 = Math.floor(Date.parse('2026-12-07T03:45:00.000Z') / 1000);
  const tsDec08 = Math.floor(Date.parse('2026-12-08T03:45:00.000Z') / 1000);

  const merged = mergeYahooChartDailyCandles({
    primary: {
      meta: {
        regularMarketPrice: 5510.5,
        regularMarketDayHigh: 5531.55,
        regularMarketDayLow: 5452.0,
        regularMarketChangePercent: 1.11,
      },
      timestamp: [tsDec04, tsDec07, tsDec08],
      indicators: {
        quote: [
          {
            high: [5507, null, 5520],
            low: [5431, null, 5455],
            close: [5450, null, 5510.5],
          },
        ],
      },
    },
    alternate: {
      meta: { regularMarketPrice: 5510.0 },
      timestamp: [tsDec04, tsDec07, tsDec08],
      indicators: {
        quote: [
          {
            high: [5505, 5525, 5528],
            low: [5430, 5440, 5453],
            close: [5449, 5495, 5510],
          },
        ],
      },
    },
    sinceDateStr: '2026-11-28',
    todayIst: '2026-12-08',
  });

  assert.ok(merged, 'Merged candles result must not be null');
  assert.equal(merged.hadMissingPrimaryBars, true, 'Must flag missing primary bar on 2026-12-07');
  assert.equal(merged.candles.length, 3, 'Must recover 2026-12-07 from alternate exchange');
  const dec07 = merged.candles.find((b) => b.dateIso === '2026-12-07');
  assert.ok(dec07 && dec07.high === 5525 && dec07.low === 5440, 'Backfilled Dec 07 OHLC must match alternate');
  const dec08 = merged.candles.find((b) => b.dateIso === '2026-12-08');
  assert.ok(
    dec08 && dec08.high === 5531.55 && dec08.low === 5452,
    'Today candle must incorporate meta.regularMarketDayHigh and regularMarketDayLow'
  );
  console.log('  PASS: 3. Null-OHLC alternate exchange backfill + today intraday high/low merge verified');

  console.log('ALL ENTRY-TO-TODAY SWING/LONG TESTS PASSED!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
