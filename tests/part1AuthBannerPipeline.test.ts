import assert from 'node:assert/strict';
import { NEWS_DESK_CONFIG, parseIstDateTimeToUtcMs } from '../server/newsDeskConfig.ts';
import { computeDayRiskStateV3 } from '../server/newsIntradayEngine.ts';
import {
  buildPipelineStatusSnapshotV1,
  createEmptyPipelineTelemetry,
  formatSingleNegativeLimitPct,
  formatSingleSignPct,
  isPipelineStatusPanelEnabled,
} from '../server/newsPipelineStatus.ts';
import {
  clearNewsStoreV3ForTest,
  getNewsDeskResponseV3,
  getPipelineStatusSnapshotV3,
} from '../server/newsCallsStore.ts';
import { runNewsTickV3, verifyCronSecretHeader } from '../server/newsScheduler.ts';
import type { NewsIntradayCall } from '../src/types.ts';

function makeDecidedCall(overrides: Partial<NewsIntradayCall>): NewsIntradayCall {
  return {
    id: overrides.id ?? '2026-06-15_RELIANCE',
    tradeDate: '2026-06-15',
    symbol: overrides.symbol ?? 'RELIANCE',
    companyName: 'Reliance Industries',
    exchange: 'NSE',
    side: 'BUY',
    category: 'RESULTS',
    newsTitle: 'Test results news',
    newsSource: 'NSE Filing',
    newsTime: '2026-06-15T02:00:00.000Z',
    filterTime: '2026-06-15T02:05:00.000Z',
    score: 8.2,
    scoreBreakdown: { freshness: 2.2, surprise: 2.2, earningsImpact: 2.6, sectorTailwind: 1.2, total: 8.2 },
    impactTag: 'IMPACT_LEFT',
    entry: 2950,
    sl: 2920,
    target: 2998,
    risk: 30,
    rr: 1.6,
    tag: 'LIQUID',
    qtyMultiplier: 1,
    status: overrides.status ?? 'SL_HIT',
    rank: 1,
    rankScore: 80,
    source: 'MORNING',
    storyHash: 'hash_test',
    createdAt: '2026-06-15T02:05:00.000Z',
    expiresAt: '2026-09-13T02:05:00.000Z',
    updatedAt: '2026-06-15T05:00:00.000Z',
    ...overrides,
  };
}

let passed = 0;

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  PASS: ${name}`);
    });
}

async function run(): Promise<void> {
  console.log('\n=== PART 1 TESTS: AUTH + STOP FOR TODAY BANNER + PIPELINE STATUS ===');

  // --------------------------------------------------------------------------
  // 1a) /api/tick CRON_SECRET auth (503 unset, 401 wrong/missing, timingSafeEqual, no secret leak)
  // --------------------------------------------------------------------------
  await test('1a.1: CRON_SECRET unset => 503 fail-closed', () => {
    const r1 = verifyCronSecretHeader('anything', undefined);
    assert.equal(r1.ok, false);
    if (!r1.ok) {
      assert.equal(r1.status, 503);
      assert.ok(!r1.error.includes('anything'));
    }

    const r2 = verifyCronSecretHeader('anything', '   ');
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.status, 503);
  });

  await test('1a.2: Missing, wrong, or different-length x-cron-secret => 401 without secret leak', () => {
    const configured = 'super-secret-cron-token-9876543210';
    const wrong = 'wrong-token';

    const missingRes = verifyCronSecretHeader(undefined, configured);
    assert.equal(missingRes.ok, false);
    if (!missingRes.ok) {
      assert.equal(missingRes.status, 401);
      assert.ok(!missingRes.error.includes(configured));
    }

    const wrongRes = verifyCronSecretHeader(wrong, configured);
    assert.equal(wrongRes.ok, false);
    if (!wrongRes.ok) {
      assert.equal(wrongRes.status, 401);
      assert.ok(!wrongRes.error.includes(configured));
      assert.ok(!wrongRes.error.includes(wrong));
    }

    const arrayWrongRes = verifyCronSecretHeader([wrong, configured], configured);
    assert.equal(arrayWrongRes.ok, false);
    if (!arrayWrongRes.ok) assert.equal(arrayWrongRes.status, 401);
  });

  await test('1a.3: Valid x-cron-secret => ok: true', () => {
    const configured = 'super-secret-cron-token-9876543210';
    const validRes = verifyCronSecretHeader(configured, configured);
    assert.equal(validRes.ok, true);
  });

  // --------------------------------------------------------------------------
  // 1b) STOP FOR TODAY banner — all 5 required cases + single minus + condition-only
  // --------------------------------------------------------------------------
  await test('1b.1: 0 decided trades => STOP FOR TODAY hidden', () => {
    const state = computeDayRiskStateV3([]);
    assert.equal(state.todayDecidedCount, 0);
    assert.equal(state.stopForToday, false);
    assert.deepEqual(state.triggeredConditions, []);
    assert.equal(state.stopReason, undefined);

    // Non-decided statuses (WATCHLIST/PENDING/TRIGGERED) must also stay hidden
    const nonDecided = computeDayRiskStateV3([
      makeDecidedCall({ id: 'p1', status: 'PENDING', netR: undefined }),
      makeDecidedCall({ id: 't1', status: 'TRIGGERED', netR: undefined }),
    ]);
    assert.equal(nonDecided.todayDecidedCount, 0);
    assert.equal(nonDecided.stopForToday, false);
  });

  await test('1b.2: 2 SL and -1.5R => STOP FOR TODAY hidden', () => {
    const state = computeDayRiskStateV3(
      [
        makeDecidedCall({ id: 's1', status: 'SL_HIT', netR: -1.1 }),
        makeDecidedCall({ id: 's2', status: 'SL_HIT', netR: -1.1 }),
        makeDecidedCall({ id: 'w1', status: 'CLOSED_1515', netR: 0.7 }),
      ],
      { capital: 100_000, riskPct: 0.5 }
    );
    assert.equal(state.todaySlHits, 2);
    assert.equal(state.todayNetR, -1.5);
    assert.equal(state.todayNetCapitalPct, -0.75);
    assert.equal(state.stopForToday, false);
    assert.deepEqual(state.triggeredConditions, []);
  });

  await test('1b.3: 3 SL hits (net R & capital% still safe) => visible with SL_LIMIT only', () => {
    const state = computeDayRiskStateV3(
      [
        makeDecidedCall({ id: 's1', status: 'SL_HIT', netR: -1.1 }),
        makeDecidedCall({ id: 's2', status: 'SL_HIT', netR: -1.1 }),
        makeDecidedCall({ id: 's3', status: 'SL_HIT', netR: -1.1 }),
        makeDecidedCall({ id: 't1', status: 'TARGET_HIT', netR: 2.0 }),
      ],
      { capital: 100_000, riskPct: 0.5 }
    );
    assert.equal(state.todaySlHits, 3);
    assert.equal(state.todayNetR, -1.3);
    assert.equal(state.stopForToday, true);
    assert.deepEqual(state.triggeredConditions, ['SL_LIMIT']);
    assert.ok(state.stopReason?.includes('3 SL hit'));
    assert.ok(!state.stopReason?.includes('capital limit'));
    assert.ok(!state.stopReason?.includes('R limit'));
  });

  await test('1b.4: -2.1R net loss (< 3 SL, capital% > -2%) => visible with NET_R_LIMIT only', () => {
    const state = computeDayRiskStateV3(
      [
        makeDecidedCall({ id: 's1', status: 'SL_HIT', netR: -1.05 }),
        makeDecidedCall({ id: 's2', status: 'SL_HIT', netR: -1.05 }),
      ],
      { capital: 100_000, riskPct: 0.5 }
    );
    assert.equal(state.todaySlHits, 2);
    assert.equal(state.todayNetR, -2.1);
    assert.equal(state.todayNetCapitalPct, -1.05);
    assert.equal(state.stopForToday, true);
    assert.deepEqual(state.triggeredConditions, ['NET_R_LIMIT']);
    assert.ok(state.stopReason?.includes('-2.10R'));
    assert.ok(!state.stopReason?.includes('SL hit'));
    assert.ok(!state.stopReason?.includes('capital limit'));
    assert.ok(!state.stopReason?.includes('--'));
  });

  await test('1b.5: -2.5% capital loss (< 3 SL, net R > -2.0) => visible with CAPITAL_PCT_LIMIT only and single minus "-2%"', () => {
    const state = computeDayRiskStateV3(
      [makeDecidedCall({ id: 's1', status: 'SL_HIT', netR: -1.1 })],
      { capital: 100_000, riskPct: 0.5, actualNetPnlInr: -2500 }
    );
    assert.equal(state.todaySlHits, 1);
    assert.equal(state.todayNetR, -1.1);
    assert.equal(state.todayNetCapitalPct, -2.5);
    assert.equal(state.stopForToday, true);
    assert.deepEqual(state.triggeredConditions, ['CAPITAL_PCT_LIMIT']);
    assert.ok(state.stopReason?.includes('-2.50%'));
    assert.ok(state.stopReason?.includes('-2%'));
    assert.ok(!state.stopReason?.includes('--'), `Double minus found in: ${state.stopReason}`);
    assert.ok(!state.stopReason?.includes('SL hit'));
    assert.ok(!state.stopReason?.includes('R limit'));

    // Single-sign formatters never produce double minus
    assert.equal(formatSingleNegativeLimitPct(-2), '-2%');
    assert.equal(formatSingleNegativeLimitPct(2), '-2%');
    assert.equal(formatSingleSignPct(-2.5, 1), '-2.5%');
    assert.equal(formatSingleSignPct(-0.0001, 1), '0.0%');
  });

  // --------------------------------------------------------------------------
  // 1c) PIPELINE STATUS panel — flag default OFF, 30 min stale rule, real funnel, no secret leak
  // --------------------------------------------------------------------------
  await test('1c.1: Flag PIPELINE_STATUS_PANEL_ENABLED defaults OFF (old response unchanged)', () => {
    assert.equal(isPipelineStatusPanelEnabled(undefined), false);
    assert.equal(isPipelineStatusPanelEnabled('false'), false);
    assert.equal(isPipelineStatusPanelEnabled(''), false);
    assert.equal(isPipelineStatusPanelEnabled('true'), true);

    clearNewsStoreV3ForTest();
    const prevFlag = process.env.PIPELINE_STATUS_PANEL_ENABLED;
    delete process.env.PIPELINE_STATUS_PANEL_ENABLED;
    try {
      const deskOff = getNewsDeskResponseV3({ nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 8, 30) });
      assert.equal(deskOff.pipelineStatus, undefined);
    } finally {
      if (prevFlag !== undefined) process.env.PIPELINE_STATUS_PANEL_ENABLED = prevFlag;
    }
  });

  await test('1c.2: Scheduler OK (<30m) vs NOT RUNNING (null or >=30m) from central config', () => {
    const staleMin = NEWS_DESK_CONFIG.PIPELINE_SCHEDULER_STALE_MIN;
    assert.equal(staleMin, 30);

    const nowMs = parseIstDateTimeToUtcMs('2026-06-15', 8, 30);
    const noIngest = buildPipelineStatusSnapshotV1({
      telemetry: createEmptyPipelineTelemetry(),
      watchlistCount: 0,
      rejects: [],
      nowUtcMs: nowMs,
      cronSecretRaw: undefined,
    });
    assert.equal(noIngest.schedulerStatus, 'NOT RUNNING');
    assert.equal(noIngest.lastIngestAt, null);
    assert.equal(noIngest.cronSecretConfigured, false);

    const freshIngest = buildPipelineStatusSnapshotV1({
      telemetry: {
        ...createEmptyPipelineTelemetry(),
        tradeDate: '2026-06-15',
        lastIngestAtIso: new Date(nowMs - (staleMin - 1) * 60_000).toISOString(),
        newsFetchedCount: 12,
        fetched: 12,
        verified: 6,
        scorePassed: 4,
      },
      watchlistCount: 3,
      rejects: [],
      nowUtcMs: nowMs,
      cronSecretRaw: 'never-expose-this-secret-value',
    });
    assert.equal(freshIngest.schedulerStatus, 'OK');
    assert.equal(freshIngest.minutesSinceLastIngest, staleMin - 1);
    assert.equal(freshIngest.cronSecretConfigured, true);
    assert.ok(!JSON.stringify(freshIngest).includes('never-expose-this-secret-value'));

    const staleIngest = buildPipelineStatusSnapshotV1({
      telemetry: {
        ...createEmptyPipelineTelemetry(),
        tradeDate: '2026-06-15',
        lastIngestAtIso: new Date(nowMs - staleMin * 60_000).toISOString(),
      },
      watchlistCount: 0,
      rejects: [],
      nowUtcMs: nowMs,
      cronSecretRaw: '',
    });
    assert.equal(staleIngest.schedulerStatus, 'NOT RUNNING');
    assert.equal(staleIngest.minutesSinceLastIngest, staleMin);
  });

  await test('1c.3: End-to-end NIGHT_INGEST populates real funnel & top reject reasons (flag ON exposes pipelineStatus)', async () => {
    clearNewsStoreV3ForTest();
    const nightMs = parseIstDateTimeToUtcMs('2026-06-15', 7, 30);
    await runNewsTickV3({
      mode: 'NIGHT_INGEST',
      nowUtcMs: nightMs,
      injectedNews: [
        {
          symbol: 'RELIANCE',
          companyName: 'Reliance Industries',
          title: 'Reliance Q4 net profit jumps 28% YoY, beats estimates on retail expansion',
          source: 'NSE Filing',
          newsTimeIso: new Date(parseIstDateTimeToUtcMs('2026-06-15', 7, 0)).toISOString(),
        },
        {
          symbol: 'TCS',
          companyName: 'Tata Consultancy Services',
          title: 'Market chatter and rumor around TCS client talks',
          source: 'Economic Times',
          newsTimeIso: new Date(parseIstDateTimeToUtcMs('2026-06-15', 7, 5)).toISOString(),
        },
        {
          symbol: 'INFY',
          companyName: 'Infosys',
          title: 'Infosys wins order worth Rs 2500 crore multi-year cloud contract',
          source: 'BSE Filing',
          newsTimeIso: new Date(parseIstDateTimeToUtcMs('2026-06-15', 7, 10)).toISOString(),
        },
      ],
    });

    const snap = getPipelineStatusSnapshotV3({
      nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 7, 45),
      cronSecretRaw: 'test-secret-only-boolean-exposed',
    });
    assert.equal(snap.schedulerStatus, 'OK');
    assert.equal(snap.newsFetchedCount, 3);
    assert.equal(snap.funnel.fetched, 3);
    assert.equal(snap.funnel.verified, 2);
    assert.equal(snap.funnel.scorePassed, 2);
    assert.equal(snap.funnel.watchlist, 2);
    assert.equal(snap.funnel.pricedInPassed, null); // Stage 2 hasn't run yet => zero fake data
    assert.equal(snap.funnel.liquidityPassed, null);
    assert.ok(snap.topRejectReasons.length >= 1);
    assert.equal(snap.cronSecretConfigured, true);
    assert.ok(!JSON.stringify(snap).includes('test-secret-only-boolean-exposed'));

    // When server flag is ON, getNewsDeskResponseV3 includes pipelineStatus
    const prevFlag = process.env.PIPELINE_STATUS_PANEL_ENABLED;
    process.env.PIPELINE_STATUS_PANEL_ENABLED = 'true';
    try {
      const deskOn = getNewsDeskResponseV3({ nowUtcMs: parseIstDateTimeToUtcMs('2026-06-15', 7, 45) });
      assert.ok(deskOn.pipelineStatus);
      assert.equal(deskOn.pipelineStatus?.funnel.fetched, 3);
      assert.equal(deskOn.pipelineStatus?.funnel.watchlist, 2);
    } finally {
      if (prevFlag === undefined) delete process.env.PIPELINE_STATUS_PANEL_ENABLED;
      else process.env.PIPELINE_STATUS_PANEL_ENABLED = prevFlag;
    }
  });

  console.log(`\nALL PART 1 TESTS PASSED (${passed} assertions groups).\n`);
}

run().catch((err) => {
  console.error('PART 1 TEST FAILED:', err);
  process.exit(1);
});
