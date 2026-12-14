import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NEWS_DESK_CONFIG, parseIstDateTimeToUtcMs } from '../server/newsDeskConfig.ts';
import {
  CALL_REMOVED_CANCEL_ORDER_MESSAGE,
  NEWS_REJECT_HINGLISH_CONFIG,
  classifyRejectReasonToWaitInfo,
  computeEntryOnlyLedgerMetricsV2,
  computeWaitExpiresAtIstV2,
  filterActiveWaitItemsServerIstV2,
  getLifecycleCardGuidanceTextV2,
  isEntryOnlyLedgerEnabled,
  isWaitList1DayEnabled,
  isWatchlistVisibleEnabled,
} from '../server/newsLifecycleV2.ts';
import {
  clearNewsStoreV3ForTest,
  getDebugCountersV2,
  getNewsDeskResponseV3,
  listActiveWaitItemsV2,
  listCallsForTradeDateV3,
  recordWaitItemV2,
  upsertNewsCallV3,
} from '../server/newsCallsStore.ts';
import { runNewsTickV3 } from '../server/newsScheduler.ts';
import type { NewsIntradayCall } from '../src/types.ts';

let passed = 0;

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  PASS: ${name}`);
    });
}

function makeCall(overrides: Partial<NewsIntradayCall>): NewsIntradayCall {
  return {
    id: overrides.id ?? '2026-06-15_RELIANCE',
    tradeDate: '2026-06-15',
    symbol: overrides.symbol ?? 'RELIANCE',
    companyName: 'Reliance Industries',
    exchange: 'NSE',
    side: 'BUY',
    category: 'RESULTS',
    newsTitle: 'Reliance Q4 net profit jumps 28% YoY, beats estimates',
    newsSource: 'NSE Filing',
    newsTime: '2026-06-14T15:00:00.000Z',
    filterTime: '2026-06-14T15:05:00.000Z',
    score: 8.5,
    scoreBreakdown: { freshness: 2.2, surprise: 2.3, earningsImpact: 2.8, sectorTailwind: 1.2, total: 8.5 },
    impactTag: 'IMPACT_LEFT',
    entry: 1002,
    sl: 994,
    target: 1015,
    risk: 8,
    rr: 1.62,
    tag: 'LIQUID',
    qtyMultiplier: 1,
    status: overrides.status ?? 'TARGET_HIT',
    rank: 1,
    rankScore: 80,
    source: 'MORNING',
    storyHash: 'hash_part2',
    triggeredAt: '2026-06-15T04:00:00.000Z',
    createdAt: '2026-06-14T15:05:00.000Z',
    expiresAt: '2026-09-12T15:05:00.000Z',
    updatedAt: '2026-06-15T06:00:00.000Z',
    ...overrides,
  };
}

function withEnvFlags(
  flags: Partial<Record<'WATCHLIST_VISIBLE_ENABLED' | 'ENTRY_ONLY_LEDGER_ENABLED' | 'WAIT_LIST_1DAY_ENABLED', string>>,
  fn: () => void | Promise<void>
): Promise<void> {
  const keys = ['WATCHLIST_VISIBLE_ENABLED', 'ENTRY_ONLY_LEDGER_ENABLED', 'WAIT_LIST_1DAY_ENABLED'] as const;
  const backup: Record<string, string | undefined> = {};
  for (const k of keys) {
    backup[k] = process.env[k];
    if (flags[k] === undefined) delete process.env[k];
    else process.env[k] = flags[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of keys) {
        if (backup[k] === undefined) delete process.env[k];
        else process.env[k] = backup[k];
      }
    });
}

async function run(): Promise<void> {
  console.log('\n=== PART 2 TESTS: NEWS DESK LIFECYCLE (v3.1.1+) ===');

  // 1. Raat ko watchlist (rank 999, levels null / Pending 09:20)
  await test('2.1: Raat ko verified news -> WATCHLIST (rank 999, levels Pending 09:20)', async () => {
    clearNewsStoreV3ForTest();
    // Monday 2026-06-15 morning night window (Sunday 2026-06-14 20:00 IST)
    const nightMs = parseIstDateTimeToUtcMs('2026-06-14', 20, 0);
    await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: nightMs,
      injectedNews: [
        {
          symbol: 'RELIANCE',
          companyName: 'Reliance Industries',
          title: 'Reliance Q4 net profit jumps 28% YoY, beats estimates on retail expansion',
          source: 'NSE Filing',
          newsTimeIso: new Date(parseIstDateTimeToUtcMs('2026-06-14', 19, 30)).toISOString(),
          sectorTailwindScore: 1.0,
        },
      ],
    });

    const morning = listCallsForTradeDateV3('2026-06-15', 'MORNING');
    assert.equal(morning.length, 1);
    assert.equal(morning[0].status, 'WATCHLIST');
    assert.equal(morning[0].rank, NEWS_DESK_CONFIG.WATCHLIST_RANK);
    assert.equal(morning[0].entry, null);
    assert.equal(morning[0].sl, null);
    assert.equal(morning[0].target, null);
    assert.ok(morning[0].newsTime && morning[0].filterTime && morning[0].impactTag);

    const cardCopy = getLifecycleCardGuidanceTextV2({
      call: morning[0],
      serverMinutesIst: 20 * 60,
    });
    assert.ok(cardCopy?.includes('Pending 09:20'));
  });

  // 2 & 3. 09:20 pass = PENDING, fail = removed from active list -> WAIT (news_wait_1d)
  await test('2.2 & 2.3: 09:20 guard pass = PENDING, fail = active list se hat & WAIT me', async () => {
    clearNewsStoreV3ForTest();
    const nightMs = parseIstDateTimeToUtcMs('2026-06-14', 21, 0);
    await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: nightMs,
      injectedNews: [
        {
          symbol: 'RELIANCE',
          companyName: 'Reliance Industries',
          title: 'Reliance Q4 net profit jumps 32% YoY, beats estimates',
          source: 'NSE Filing',
          newsTimeIso: new Date(parseIstDateTimeToUtcMs('2026-06-14', 20, 30)).toISOString(),
          sectorTailwindScore: 1.0,
        },
        {
          symbol: 'INFY',
          companyName: 'Infosys',
          title: 'Infosys wins order worth Rs 3200 crore cloud contract',
          source: 'BSE Filing',
          newsTimeIso: new Date(parseIstDateTimeToUtcMs('2026-06-14', 20, 35)).toISOString(),
          sectorTailwindScore: 1.0,
        },
      ],
    });

    const lockMs = parseIstDateTimeToUtcMs('2026-06-15', 9, 20, 5);
    await runNewsTickV3({
      mode: 'PRE_OPEN',
      nowUtcMs: lockMs,
      injectedMarketRegime: { niftyGapPct: 0.2, indiaVix: 14.0 },
      injectedQuotes: {
        RELIANCE: {
          symbol: 'RELIANCE',
          prevClose: 1000,
          preOpenPrice: 1005,
          first5mOpen: 1005,
          first5mHigh: 1008,
          first5mLow: 1002,
          first5mClose: 1007,
          atr14: 20,
          dailyTurnoverCr: 150,
          prevDayHigh: 1045,
          prevDayLow: 980,
          tenDayAgoClose: 995,
          volumeSurgeRatio: 1.8,
        },
        INFY: {
          symbol: 'INFY',
          prevClose: 1500,
          preOpenPrice: 1560, // +4% gap vs ATR 30 (2%) => >= 1.2x ATR => PRICED_IN fail!
          first5mOpen: 1560,
          first5mHigh: 1565,
          first5mLow: 1555,
          first5mClose: 1562,
          atr14: 30,
          dailyTurnoverCr: 120,
          prevDayHigh: 1590,
          prevDayLow: 1480,
          tenDayAgoClose: 1495,
          volumeSurgeRatio: 1.5,
        },
      },
    });

    const active = listCallsForTradeDateV3('2026-06-15', 'MORNING');
    assert.equal(active.length, 1);
    assert.equal(active[0].symbol, 'RELIANCE');
    assert.equal(active[0].status, 'PENDING');

    // Card copy at 09:19 (waiting for 09:20 lock), 09:25 (SL-Limit active 09:20-11:30), and 11:30 (window closed -> null)
    assert.equal(
      getLifecycleCardGuidanceTextV2({ call: active[0], serverMinutesIst: 9 * 60 + 19 }),
      '09:20 IST par SL-Limit levels lock honge (09:20–11:30 window).'
    );
    assert.equal(
      getLifecycleCardGuidanceTextV2({ call: active[0], serverMinutesIst: 9 * 60 + 25 }),
      'SL-Limit Entry Window (09:20–11:30 IST) active hai — Set & Forget order lagao.'
    );
    assert.equal(
      getLifecycleCardGuidanceTextV2({ call: active[0], serverMinutesIst: 11 * 60 + 30 }),
      null
    );

    // INFY failed guard -> removed from active list -> present in news_wait_1d with doc ID {tradeDate}_{SYMBOL}
    const waitList = listActiveWaitItemsV2(parseIstDateTimeToUtcMs('2026-06-15', 9, 21));
    const infyWait = waitList.find((w) => w.symbol === 'INFY');
    assert.ok(infyWait, 'INFY should be in news_wait_1d');
    assert.equal(infyWait?.id, '2026-06-15_INFY');
    assert.equal(infyWait?.reasonCode, 'PRICED_IN');
    assert.equal(infyWait?.removalNotice, CALL_REMOVED_CANCEL_ORDER_MESSAGE);
    assert.ok(infyWait?.reasonText.length > 10);
  });

  // 4. WAIT par Buy/Add Portfolio nahi & UI me "Reject" shabd nahi
  await test('2.4: WAIT list panel has NO Buy/Portfolio button and NO "Reject" word in UI', () => {
    const panelSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/NewsWaitListPanel.tsx'),
      'utf-8'
    );
    assert.ok(panelSource.includes('WAIT list (research ke liye, aaj call nahi)'));
    assert.ok(panelSource.includes('WAIT · Aaj entry nahi'));
    assert.ok(panelSource.includes('Full HD Check'));
    assert.ok(panelSource.includes('Chart'));
    assert.ok(!panelSource.includes('onAddToPortfolio'), 'WAIT panel must not wire Add to Portfolio');
    assert.ok(!panelSource.includes('Bought'), 'WAIT panel must not show Bought/Buy button');
    // Check visible JSX strings don't contain the word Reject
    const jsxPart = panelSource.slice(panelSource.indexOf('return ('));
    assert.ok(!/\breject\b/i.test(jsxPart), 'WAIT panel UI must never contain the word "Reject"');
  });

  // 5 & 6. WAIT ledger me nahi; Entry hui = ledger me; Accuracy = TARGET_HIT / triggered
  await test('2.5 & 2.6: ENTRY_ONLY_LEDGER excludes WAIT/NOT_TRIGGERED/MISSED_MOVE; TRIGGERED + final in ledger; Accuracy = TARGET_HIT / triggered', async () => {
    clearNewsStoreV3ForTest();
    upsertNewsCallV3(makeCall({ id: '2026-06-15_RELIANCE', symbol: 'RELIANCE', status: 'TARGET_HIT', outcome: 'WIN', netR: 1.5 }));
    upsertNewsCallV3(makeCall({ id: '2026-06-15_TCS', symbol: 'TCS', status: 'SL_HIT', outcome: 'LOSS', netR: -1.1 }));
    upsertNewsCallV3(makeCall({ id: '2026-06-15_HDFCBANK', symbol: 'HDFCBANK', status: 'CLOSED_1515', outcome: 'WIN', netR: 0.4 }));
    upsertNewsCallV3(makeCall({ id: '2026-06-15_ICICIBANK', symbol: 'ICICIBANK', status: 'NOT_TRIGGERED', triggeredAt: undefined, outcome: null, netR: undefined }));
    upsertNewsCallV3(makeCall({ id: '2026-06-15_SBIN', symbol: 'SBIN', status: 'MISSED_MOVE', triggeredAt: undefined, outcome: null, netR: undefined }));
    recordWaitItemV2({
      tradeDate: '2026-06-15',
      symbol: 'INFY',
      side: 'BUY',
      news: 'Infosys news',
      stage: 'STAGE2',
      rawReason: 'PRICED_IN: gap too large',
      nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 9, 13),
    });

    await withEnvFlags(
      { ENTRY_ONLY_LEDGER_ENABLED: 'true', WAIT_LIST_1DAY_ENABLED: 'true' },
      () => {
        const res = getNewsDeskResponseV3({ nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 15, 20) });
        const closedSyms = res.closed.map((c) => c.symbol).sort();
        // ONLY triggered final statuses (TARGET_HIT, SL_HIT, CLOSED_1515) in ledger — NO WAIT, NO NOT_TRIGGERED, NO MISSED_MOVE
        assert.deepEqual(closedSyms, ['HDFCBANK', 'RELIANCE', 'TCS']);
        assert.ok(!closedSyms.includes('INFY'));
        assert.ok(!closedSyms.includes('ICICIBANK'));
        assert.ok(!closedSyms.includes('SBIN'));

        // Accuracy = TARGET_HIT / triggered = 1 / 3 = 33.33% (NOT 2/3 from profitable CLOSED_1515!)
        assert.equal(res.metrics.triggeredCount, 3);
        assert.equal(res.metrics.targetHitCount, 1);
        assert.equal(res.metrics.rawAccuracyPct, 33.33);

        // With threshold lowered to 3, winRate reflects exact TARGET_HIT / triggered
        const customMetrics = computeEntryOnlyLedgerMetricsV2(res.closed, {
          ...NEWS_DESK_CONFIG,
          MIN_WINRATE_SAMPLE_SIZE: 3,
        });
        assert.equal(customMetrics.winRate, 33.33);
      }
    );

    // STRONG ENTRY ✓ HH:MM text on TRIGGERED call
    const triggeredCopy = getLifecycleCardGuidanceTextV2({
      call: {
        status: 'TRIGGERED',
        source: 'MORNING',
        triggeredAt: new Date(parseIstDateTimeToUtcMs('2026-06-15', 9, 35)).toISOString(),
      },
      serverMinutesIst: 9 * 60 + 40,
    });
    assert.equal(triggeredCopy, 'STRONG ENTRY ✓ 09:35');
  });

  // 7. Friday WAIT -> Monday 09:14 tak visible / Monday 09:15 par gayab
  await test('2.7: Friday WAIT visible until Monday 09:14 IST, disappears at Monday 09:15 IST', () => {
    clearNewsStoreV3ForTest();
    // Friday 2026-06-12 09:13 IST (STAGE2 fail) -> next trading day is Monday 2026-06-15 09:15 IST
    const friWait = recordWaitItemV2({
      tradeDate: '2026-06-12',
      symbol: 'TATAMOTORS',
      side: 'BUY',
      news: 'Tata Motors EV order update',
      stage: 'STAGE2',
      rawReason: 'PRICED_IN: gap too high',
      nowUtcMs: parseIstDateTimeToUtcMs('2026-06-12', 9, 13),
    });

    const mon0914 = parseIstDateTimeToUtcMs('2026-06-15', 9, 14, 59);
    const mon0915 = parseIstDateTimeToUtcMs('2026-06-15', 9, 15, 0);

    assert.equal(listActiveWaitItemsV2(mon0914).length, 1);
    assert.equal(listActiveWaitItemsV2(mon0914)[0].id, friWait.id);
    assert.equal(listActiveWaitItemsV2(mon0915).length, 0);
  });

  // 8. Monday 9:12 ka WAIT -> Tuesday 09:14 tak visible / Tuesday 09:15 par gayab
  await test('2.8: Monday 09:12 WAIT visible until Tuesday 09:14 IST, disappears at Tuesday 09:15 IST (+ holiday calendar & fallback alert)', () => {
    clearNewsStoreV3ForTest();
    // Monday 2026-06-15 09:12 IST -> Tuesday 2026-06-16 09:15 IST
    recordWaitItemV2({
      tradeDate: '2026-06-15',
      symbol: 'WIPRO',
      side: 'BUY',
      news: 'Wipro deal win news',
      stage: 'STAGE2',
      rawReason: 'SKIP: Daily turnover ₹5 Cr < ₹10 Cr minimum',
      nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 9, 12),
    });

    assert.equal(listActiveWaitItemsV2(parseIstDateTimeToUtcMs('2026-06-16', 9, 14)).length, 1);
    assert.equal(listActiveWaitItemsV2(parseIstDateTimeToUtcMs('2026-06-16', 9, 15)).length, 0);

    // Night filter reject for Monday 2026-06-15 (Sunday 22:00 IST) -> expires Monday 2026-06-15 09:15 IST
    const nightExp = computeWaitExpiresAtIstV2({
      tradeDate: '2026-06-15',
      stage: 'NIGHT',
      removedAtMs: parseIstDateTimeToUtcMs('2026-06-14', 22, 0),
    });
    assert.equal(nightExp.expiryDateIso, '2026-06-15');
    assert.equal(nightExp.expiresAtIso, new Date(parseIstDateTimeToUtcMs('2026-06-15', 9, 15)).toISOString());

    // Missing holiday calendar year (e.g. 2029) -> falls back to next Mon-Fri AND fires alert log
    const alerts: string[] = [];
    const fallbackExp = computeWaitExpiresAtIstV2({
      tradeDate: '2029-06-15', // Friday in 2029
      stage: 'STAGE2',
      removedAtMs: parseIstDateTimeToUtcMs('2029-06-15', 9, 13),
      onCalendarAlert: (msg) => alerts.push(msg),
    });
    assert.equal(fallbackExp.expiryDateIso, '2029-06-18'); // Next Monday
    assert.equal(fallbackExp.usedMonFriFallback, true);
    assert.equal(alerts.length, 1);
  });

  // 9. Phone time galat phir bhi sahi (server IST clock governs, expired item hidden even if TTL didn't delete)
  await test('2.9: Server IST clock filters WAIT items even when client/phone clock is wrong or TTL lags', async () => {
    clearNewsStoreV3ForTest();
    const waitItem = recordWaitItemV2({
      tradeDate: '2026-06-15',
      symbol: 'LT',
      side: 'BUY',
      news: 'L&T order win',
      stage: 'STAGE2',
      rawReason: 'PRICED_IN: gap too large',
      nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 9, 13),
    });

    // Simulate client/phone clock set 1 day behind (still Monday 10:00 IST) while server clock is Tuesday 09:16 IST
    const wrongPhoneClockMs = parseIstDateTimeToUtcMs('2026-06-15', 10, 0);
    const trueServerClockMs = parseIstDateTimeToUtcMs('2026-06-16', 9, 16);
    assert.ok(Date.parse(waitItem.expiresAt) > wrongPhoneClockMs);

    // Server IST filtering hides the expired item immediately even before TTL physical deletion
    const filteredByServer = filterActiveWaitItemsServerIstV2([waitItem], trueServerClockMs);
    assert.equal(filteredByServer.length, 0);

    await withEnvFlags({ WAIT_LIST_1DAY_ENABLED: 'true' }, () => {
      const apiRes = getNewsDeskResponseV3({ nowUtcMs: trueServerClockMs });
      assert.deepEqual(apiRes.waitList, []);
    });
  });

  // 10. Flags OFF = purana app + anonymous debug counter check (zero symbols, 7d TTL) + Hinglish config check
  await test('2.10: All Part 2 flags default OFF (old app untouched) + anonymous 7-day debug counters + Hinglish config', async () => {
    assert.equal(isWatchlistVisibleEnabled(undefined), false);
    assert.equal(isEntryOnlyLedgerEnabled(undefined), false);
    assert.equal(isWaitList1DayEnabled(undefined), false);

    clearNewsStoreV3ForTest();
    upsertNewsCallV3(makeCall({ id: '2026-06-15_RELIANCE', symbol: 'RELIANCE', status: 'TARGET_HIT', outcome: 'WIN', netR: 1.5 }));
    upsertNewsCallV3(makeCall({ id: '2026-06-15_ICICIBANK', symbol: 'ICICIBANK', status: 'NOT_TRIGGERED', triggeredAt: undefined, outcome: null, netR: undefined }));
    recordWaitItemV2({
      tradeDate: '2026-06-15',
      symbol: 'INFY',
      side: 'BUY',
      news: 'Infosys news',
      stage: 'STAGE2',
      rawReason: 'SKIP: Daily turnover ₹5 Cr < ₹10 Cr minimum',
      nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 9, 13),
    });

    await withEnvFlags({}, () => {
      const resOff = getNewsDeskResponseV3({ nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 15, 20) });
      // Flag OFF: waitList is undefined, serverMinutesIst is undefined, NOT_TRIGGERED remains in closed (legacy!)
      assert.equal(resOff.waitList, undefined);
      assert.equal(resOff.serverMinutesIst, undefined);
      assert.equal(resOff.closed.length, 2);
      assert.ok(resOff.closed.some((c) => c.status === 'NOT_TRIGGERED'));
    });

    // Anonymous debug counters: 7-day TTL, ZERO stock symbols/names stored!
    const counters = getDebugCountersV2(parseIstDateTimeToUtcMs('2026-06-15', 15, 20));
    assert.equal(counters.length, 1);
    assert.equal(counters[0].kaaranWiseGinti.LOW_LIQUIDITY, 1);
    const serialized = JSON.stringify(counters[0]);
    assert.ok(!serialized.includes('INFY'), 'Debug counters must never store stock symbols');
    assert.ok(!serialized.includes('RELIANCE'), 'Debug counters must never store stock symbols');
    // After 7 days, counter expires
    const after7Days = parseIstDateTimeToUtcMs('2026-06-22', 15, 20);
    assert.equal(getDebugCountersV2(after7Days).length, 0);

    // Hinglish reject reason config check
    assert.ok(Object.keys(NEWS_REJECT_HINGLISH_CONFIG).length >= 15);
    const info = classifyRejectReasonToWaitInfo('SKIP: Daily turnover ₹5.2 Cr < ₹10 Cr minimum');
    assert.equal(info.reasonCode, 'LOW_LIQUIDITY');
    assert.ok(info.reasonText.includes('₹5.2 Cr'));
  });

  console.log(`\nALL PART 2 TESTS PASSED (${passed} test groups).\n`);
}

run().catch((err) => {
  console.error('PART 2 TEST FAILED:', err);
  process.exit(1);
});
