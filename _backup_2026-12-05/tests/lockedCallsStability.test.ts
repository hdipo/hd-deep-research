import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  reconcileMissingCallsIntoStore,
  shouldAutoScanIssueNewCalls,
  validateReconcileCandidateCall,
} from '../server/lockedCallsEngine.ts';
import {
  mergeVaultSources,
  reconcileDeskWithVault,
} from '../src/utils/lockedCallVault.ts';
import type { LockedDeskResponse, LockedSystemCall } from '../src/types.ts';

function makeCall(overrides: Partial<LockedSystemCall> = {}): LockedSystemCall {
  return {
    id: overrides.id || 'lock_swing_NSE_LODHA_1796460000000',
    section: overrides.section || 'swing',
    market: overrides.market || 'NSE',
    symbol: overrides.symbol || 'LODHA',
    companyName: overrides.companyName || 'Macrotech Developers Ltd',
    exchange: 'NSE',
    sector: 'Realty',
    currency: '₹',
    calledAt: overrides.calledAt || '2026-12-05T09:00:00.000Z',
    callDateLabel: '05 DEC 2026',
    expiryAt: '2027-01-10T09:00:00.000Z',
    callExpiryLabel: '10 JAN 2027',
    expiryDays: 36,
    holdingWindow: '~36 Days (Swing 1W–2M)',
    entryPriceRef: overrides.entryPriceRef ?? 1200,
    entryMin: overrides.entryMin ?? 1188,
    entryMax: overrides.entryMax ?? 1212,
    stopLoss: overrides.stopLoss ?? 1110,
    target1: overrides.target1 ?? 1320,
    target2: overrides.target2 ?? 1440,
    riskReward: '1 : 2.6',
    slLogic: 'Swing Pivot - ATR',
    targetLogic: 'Measured Move',
    expiryLogic: 'ATR Window',
    hdRating: overrides.hdRating ?? 8.6,
    accuracyScore: overrides.accuracyScore ?? 88,
    passCount: 9,
    totalChecks: 10,
    setupType: 'A+ High-Conviction Swing (~36d)',
    entryRule: 'Buy near entry zone',
    exitRule: 'Hold till SL or T2',
    rationale: 'Strong breakout',
    parameters: [],
    sources: [],
    status: overrides.status || 'ACTIVE',
    isClosed: overrides.isClosed ?? false,
    outcome: overrides.outcome,
    closedAt: overrides.closedAt,
    currentPrice: overrides.currentPrice ?? 1210,
    dayChangePct: 1.2,
    liveReturnPct: 0.83,
    highestPriceSinceCall: 1220,
    lowestPriceSinceCall: 1190,
    daysHeld: 1,
    lastCheckedAt: overrides.lastCheckedAt || '2026-12-05T09:30:00.000Z',
    retentionUntil: '2027-03-05T09:00:00.000Z',
    healthStatus: overrides.healthStatus || 'INTACT',
    healthWeakStreakDays: 0,
    rawHealthStatus: 'INTACT',
  };
}

function makeDesk(liveCalls: LockedSystemCall[], closedCalls: LockedSystemCall[] = []): LockedDeskResponse {
  return {
    section: 'swing',
    market: 'NSE',
    language: 'hinglish',
    syncedAt: '2026-12-05T10:00:00.000Z',
    autoScanIntervalMinutes: 60,
    marketRegime: 'BULLISH',
    marketNote: 'NIFTY bullish',
    summary: {
      liveCount: liveCalls.length,
      closedCount: closedCalls.length,
      winsCount: closedCalls.filter((c) => c.outcome === 'WIN').length,
      lossesCount: closedCalls.filter((c) => c.outcome === 'LOSS').length,
      t2HitCount: 0,
      t1BookedCount: 0,
      slHitCount: closedCalls.filter((c) => c.status === 'SL_HIT').length,
      winRatePct: null,
      avgClosedReturnPct: null,
      maxLiveSlots: 8,
      cadenceLabel: 'Nifty 500',
      retentionDays: 90,
      deterioratedCount: 0,
    },
    liveCalls,
    closedCalls,
  };
}

async function run() {
  // 1. Auto-scan MUST NEVER issue new calls when NSE market is CLOSED (weekends / holidays / night)
  assert.equal(
    shouldAutoScanIssueNewCalls({
      isMarketOpen: false,
      lastAutoScanAt: '2026-12-01T04:00:00.000Z',
      nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
    }),
    false,
    'Closed market must block background new-call discovery'
  );

  // 2. Auto-scan respects 6-hour cooldown even during open NSE market hours
  const openNow = Date.parse('2026-12-07T08:00:00.000Z');
  assert.equal(
    shouldAutoScanIssueNewCalls({
      isMarketOpen: true,
      lastAutoScanAt: new Date(openNow - 2 * 60 * 60 * 1000).toISOString(),
      nowMs: openNow,
    }),
    false,
    'Auto-scan within 6h cooldown must not churn new calls'
  );
  assert.equal(
    shouldAutoScanIssueNewCalls({
      isMarketOpen: true,
      lastAutoScanAt: new Date(openNow - 7 * 60 * 60 * 1000).toISOString(),
      nowMs: openNow,
    }),
    true,
    'Auto-scan after 6h during open market should be allowed'
  );

  // 3. Client Vault NEVER drops an active locked call if a restarted container returns fewer calls
  const axis = makeCall({ id: 'lock_swing_NSE_AXISBANK_1', symbol: 'AXISBANK', accuracyScore: 91 });
  const lodha = makeCall({ id: 'lock_swing_NSE_LODHA_2', symbol: 'LODHA', accuracyScore: 87 });
  const bajaj = makeCall({ id: 'lock_swing_NSE_BAJAJHLDNG_3', symbol: 'BAJAJHLDNG', accuracyScore: 89 });

  const restartedServerDesk = makeDesk([axis], []);
  const { mergedDesk, missingActiveCalls } = reconcileDeskWithVault({
    serverDesk: restartedServerDesk,
    vaultCalls: [axis, lodha, bajaj],
  });

  assert.equal(mergedDesk.liveCalls.length, 3, 'Restarted server must not drop active vault calls');
  assert.equal(mergedDesk.summary.liveCount, 3, 'Summary liveCount must stay accurate');
  assert.deepEqual(
    missingActiveCalls.map((c) => c.symbol).sort(),
    ['BAJAJHLDNG', 'LODHA'],
    'Missing calls should be flagged for server re-hydration'
  );

  // 4. If server genuinely CLOSES a call (SL_HIT / TARGET_2_HIT), vault promotes it cleanly and never resurrects it
  const lodhaClosed = makeCall({
    id: 'lock_swing_NSE_LODHA_2',
    symbol: 'LODHA',
    status: 'SL_HIT',
    isClosed: true,
    outcome: 'LOSS',
    closedAt: '2026-12-06T09:00:00.000Z',
  });
  const afterClose = reconcileDeskWithVault({
    serverDesk: makeDesk([axis, bajaj], [lodhaClosed]),
    vaultCalls: [axis, lodha, bajaj],
  });
  assert.equal(afterClose.mergedDesk.liveCalls.length, 2, 'Genuinely closed call leaves Live Calls');
  assert.equal(afterClose.mergedDesk.closedCalls.length, 1, 'Closed call appears in Closed ledger');
  assert.equal(afterClose.missingActiveCalls.length, 0, 'Closed call must NOT be sent for resurrection');

  // 5. Validation rejects malformed or tampered reconcile payloads (SL >= Entry or Target <= Entry)
  assert.equal(
    validateReconcileCandidateCall(
      makeCall({ stopLoss: 1300, entryPriceRef: 1200 }),
      'swing'
    ),
    null,
    'Invalid SL >= Entry must be rejected'
  );
  assert.equal(
    validateReconcileCandidateCall(
      makeCall({ isClosed: true, status: 'SL_HIT' }),
      'swing'
    ),
    null,
    'Already-closed call cannot be reconciled as active'
  );
  assert.ok(
    validateReconcileCandidateCall(lodha, 'swing'),
    'Valid active locked call must pass validation'
  );

  // 6. Server store reconciliation restores missing calls without duplicating existing or resurrecting closed calls
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-reconcile-test-'));
  const storePath = path.join(tmpDir, 'locked-calls.json');
  try {
    fs.writeFileSync(
      storePath,
      JSON.stringify({
        version: 2,
        updatedAt: '2026-12-05T09:00:00.000Z',
        calls: [axis, lodhaClosed],
      }),
      'utf-8'
    );

    const res = reconcileMissingCallsIntoStore({
      section: 'swing',
      incomingCalls: [axis, lodha, bajaj],
      filePath: storePath,
    });
    assert.equal(res.added.length, 1, 'Only truly missing active call (BAJAJHLDNG) should be added');
    assert.equal(res.added[0].symbol, 'BAJAJHLDNG');
    assert.equal(res.skippedCount, 2, 'Existing active (AXISBANK) and closed (LODHA) must be skipped');

    const persisted = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as { calls: LockedSystemCall[] };
    assert.equal(persisted.calls.length, 3);
    assert.equal(
      persisted.calls.find((c) => c.symbol === 'LODHA')?.isClosed,
      true,
      'Closed LODHA must remain closed'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 7. Cloud + local vault merge prefers closed state over stale active copy
  const mergedSources = mergeVaultSources('swing', [lodha], [lodhaClosed]);
  assert.equal(mergedSources.length, 1);
  assert.equal(mergedSources[0].isClosed, true);

  console.log('ALL 7 LOCKED CALLS STABILITY & RECONCILIATION TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
