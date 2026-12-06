import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LockedDeskResponse, LockedSystemCall } from '../src/types.ts';
import {
  DEFAULT_LOCKED_CALLS_CONFIG,
  getLockedCallsConfig,
} from '../server/lockedCallsConfig.ts';
import {
  applyStickyScanMergeV2,
  computeStickyLiveCountV2,
  evaluateStickyCloseOnCandlesV2,
  getStickyCallStateV2,
  isStickyLiveCallsEnabled,
  toStickyFirestoreRecordV2,
} from '../server/stickyCallsV2.ts';
import { reconcileMissingCallsIntoStore } from '../server/lockedCallsEngine.ts';
import {
  isStickyLiveCallsUiEnabled,
  reconcileDeskWithVault,
} from '../src/utils/lockedCallVault.ts';

function makeCall(overrides: Partial<LockedSystemCall> = {}): LockedSystemCall {
  const symbol = overrides.symbol || 'RELIANCE';
  const section = overrides.section || 'swing';
  return {
    id: overrides.id || `lock_${section}_NSE_${symbol}_1796460000000`,
    section,
    market: overrides.market || 'NSE',
    symbol,
    companyName: overrides.companyName || `${symbol} Ltd`,
    exchange: 'NSE',
    sector: overrides.sector || 'Energy',
    currency: '₹',
    calledAt: overrides.calledAt || '2026-12-01T09:30:00.000Z',
    callDateLabel: '01 DEC 2026',
    expiryAt:
      overrides.expiryAt !== undefined
        ? overrides.expiryAt
        : section === 'swing'
          ? '2026-12-31T09:30:00.000Z'
          : '',
    callExpiryLabel: section === 'swing' ? '31 DEC 2026' : '',
    expiryDays: section === 'swing' ? (overrides.expiryDays ?? 30) : 0,
    holdingWindow: section === 'swing' ? '~30 Days (Swing)' : 'Long Term (1Y+)',
    entryPriceRef: overrides.entryPriceRef ?? 1000,
    entryMin: overrides.entryMin ?? 990,
    entryMax: overrides.entryMax ?? 1010,
    stopLoss: overrides.stopLoss ?? 920,
    target1: overrides.target1 ?? 1120,
    target2: overrides.target2 ?? 1240,
    riskReward: '1 : 3.0',
    slLogic: 'Structure SL',
    targetLogic: 'Technical Target',
    expiryLogic: section === 'swing' ? '30d Swing Window' : '',
    hdRating: overrides.hdRating ?? 8.5,
    accuracyScore: overrides.accuracyScore ?? 86,
    passCount: 8,
    totalChecks: 8,
    setupType: section === 'swing' ? 'A+ Swing' : 'A+ Compounder',
    entryRule: 'Buy in entry zone',
    exitRule: 'Hold till SL or Target',
    rationale: 'Strong breakout',
    parameters: [],
    sources: [],
    status: overrides.status || 'ACTIVE',
    isClosed: overrides.isClosed ?? false,
    outcome: overrides.outcome,
    closedAt: overrides.closedAt,
    currentPrice: overrides.currentPrice ?? 1015,
    dayChangePct: 0.8,
    liveReturnPct: 1.5,
    highestPriceSinceCall: 1020,
    lowestPriceSinceCall: 995,
    daysHeld: 3,
    lastCheckedAt: overrides.lastCheckedAt || '2026-12-04T09:30:00.000Z',
    retentionUntil: '2027-03-01T09:30:00.000Z',
    healthStatus: 'INTACT',
    healthWeakStreakDays: 0,
    rawHealthStatus: 'INTACT',
    stickyState: overrides.stickyState,
  };
}

function makeDesk(
  section: 'swing' | 'long_term',
  liveCalls: LockedSystemCall[],
  closedCalls: LockedSystemCall[] = []
): LockedDeskResponse {
  return {
    section,
    market: 'NSE',
    language: 'hinglish',
    syncedAt: '2026-12-05T10:00:00.000Z',
    autoScanIntervalMinutes: 60,
    marketRegime: 'BULLISH',
    marketNote: 'Bullish',
    summary: {
      liveCount: liveCalls.length,
      closedCount: closedCalls.length,
      winsCount: closedCalls.filter((c) => c.outcome === 'WIN').length,
      lossesCount: closedCalls.filter((c) => c.outcome === 'LOSS').length,
      t2HitCount: closedCalls.filter((c) => c.status === 'TARGET_2_HIT').length,
      t1BookedCount: 0,
      slHitCount: closedCalls.filter((c) => c.status === 'SL_HIT').length,
      winRatePct: null,
      avgClosedReturnPct: null,
      maxLiveSlots: DEFAULT_LOCKED_CALLS_CONFIG.MAX_OPEN_CALLS,
      cadenceLabel: 'Nifty 500',
      retentionDays: section === 'swing' ? 90 : 365,
      deterioratedCount: 0,
    },
    liveCalls,
    closedCalls,
    stickyModeEnabled: true,
  };
}

async function run() {
  console.log('=== PART 4 TESTS: LONG + SWING STICKY CALLS ===');

  // 4.1: Flag OFF by default (purana app untouched) + config default MAX_OPEN_CALLS = 12
  assert.equal(isStickyLiveCallsEnabled(undefined, {}), false, 'Server flag must default OFF');
  assert.equal(isStickyLiveCallsUiEnabled(), false, 'Client flag must default OFF');
  assert.equal(isStickyLiveCallsEnabled(undefined, { STICKY_LIVE_CALLS_ENABLED: 'true' }), true);
  const defaultCfg = getLockedCallsConfig(undefined, {});
  assert.equal(defaultCfg.MAX_OPEN_CALLS, 12, 'Default MAX_OPEN_CALLS must be 12 from central config');
  assert.equal(
    getLockedCallsConfig(undefined, { LOCKED_MAX_OPEN_CALLS: '9' }).MAX_OPEN_CALLS,
    9,
    'LOCKED_MAX_OPEN_CALLS env override must propagate via config'
  );
  console.log('  PASS: 4.1: Flag STICKY_LIVE_CALLS_ENABLED defaults OFF + MAX_OPEN_CALLS=12 in central config');

  // 4.2: Filter fail hua OPEN call list me rahe (scan only ADDS new calls, NEVER removes/replaces OPEN)
  const existingOpenFailFilter = makeCall({
    symbol: 'INFY',
    entryPriceRef: 1500,
    stopLoss: 1380,
    target1: 1650,
    target2: 1800,
  });
  const existingOpen2 = makeCall({ symbol: 'TCS', entryPriceRef: 4000, stopLoss: 3750, target2: 4500 });
  const newScanPick = makeCall({ symbol: 'TRENT', entryPriceRef: 6500, stopLoss: 6000, target2: 7600 });

  // Scan returns ONLY TRENT (INFY and TCS failed latest scan filters!)
  const scanRes = applyStickyScanMergeV2({
    section: 'swing',
    existingSectionCalls: [existingOpenFailFilter, existingOpen2],
    proposedNewCalls: [newScanPick],
  });
  assert.equal(scanRes.openCalls.length, 3, 'Filter-failed OPEN calls (INFY, TCS) must stay in list');
  assert.equal(scanRes.liveCount, 3, 'Single-source liveCount must equal openCalls.length');
  assert.ok(scanRes.openCalls.some((c) => c.symbol === 'INFY' && c.stopLoss === 1380));
  assert.ok(scanRes.openCalls.some((c) => c.symbol === 'TCS'));
  assert.ok(scanRes.openCalls.some((c) => c.symbol === 'TRENT'));
  assert.equal(scanRes.addedCalls.length, 1);

  // Verify Firestore OPEN projection carries required fields: symbol, entry, SL, target, createdAt
  const fsProj = toStickyFirestoreRecordV2(existingOpenFailFilter);
  assert.deepEqual(
    {
      symbol: fsProj.symbol,
      entry: fsProj.entry,
      sl: fsProj.sl,
      target: fsProj.target,
      createdAt: fsProj.createdAt,
      stickyState: fsProj.stickyState,
    },
    {
      symbol: 'INFY',
      entry: 1500,
      sl: 1380,
      target: 1800,
      createdAt: existingOpenFailFilter.calledAt,
      stickyState: 'OPEN',
    }
  );
  console.log('  PASS: 4.2: Filter-failed OPEN calls stay intact; scan only adds new calls + Firestore OPEN fields verified');

  // 4.3: Refresh par count wahi (repeated refreshes + cold-start server missing calls never fluctuate count)
  const openVault = [existingOpenFailFilter, existingOpen2, newScanPick];
  const r1 = reconcileDeskWithVault({
    serverDesk: makeDesk('swing', openVault, []),
    vaultCalls: openVault,
  });
  const r2 = reconcileDeskWithVault({
    serverDesk: makeDesk('swing', [existingOpenFailFilter], []), // simulated cold start
    vaultCalls: r1.nextVaultCalls,
  });
  assert.equal(r1.mergedDesk.summary.liveCount, 3);
  assert.equal(r2.mergedDesk.summary.liveCount, 3, 'Refresh after cold start must keep exact same Live count');
  assert.equal(r2.mergedDesk.liveCalls.length, r2.mergedDesk.summary.liveCount);
  assert.equal(computeStickyLiveCountV2(r2.mergedDesk.liveCalls), 3);
  console.log('  PASS: 4.3: Refresh keeps exact same OPEN list and single-source Live count');

  // 4.4: SL / Target / Both-hit close rules + Swing expiry rule unchanged (Long Term no expiry)
  const baseCall = makeCall({
    section: 'swing',
    symbol: 'SBIN',
    entryPriceRef: 800,
    stopLoss: 740,
    target1: 880,
    target2: 960,
    calledAt: '2026-12-01T09:30:00.000Z',
    expiryAt: '2026-12-31T09:30:00.000Z',
    expiryDays: 30,
  });

  // 4.4a: high >= target -> TARGET_HIT (Closed)
  const targetHit = evaluateStickyCloseOnCandlesV2({
    call: baseCall,
    feed: {
      currentPrice: 955,
      dayChangePct: 2.1,
      candles: [{ dateIso: '2026-12-05', high: 965, low: 820, close: 955 }],
    },
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  });
  assert.equal(targetHit.closedNow, true);
  assert.equal(targetHit.stickyState, 'TARGET_HIT');
  assert.equal(targetHit.updatedCall.isClosed, true);
  assert.equal(targetHit.updatedCall.status, 'TARGET_2_HIT');
  assert.equal(targetHit.updatedCall.outcome, 'WIN');
  assert.equal(getStickyCallStateV2(targetHit.updatedCall), 'TARGET_HIT');

  // 4.4b: low <= SL -> SL_HIT (Closed)
  const slHit = evaluateStickyCloseOnCandlesV2({
    call: baseCall,
    feed: {
      currentPrice: 750,
      dayChangePct: -4.2,
      candles: [{ dateIso: '2026-12-05', high: 810, low: 738, close: 750 }],
    },
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  });
  assert.equal(slHit.closedNow, true);
  assert.equal(slHit.stickyState, 'SL_HIT');
  assert.equal(slHit.updatedCall.isClosed, true);
  assert.equal(slHit.updatedCall.status, 'SL_HIT');
  assert.equal(slHit.updatedCall.outcome, 'LOSS');

  // 4.4c: BOTH high >= target AND low <= SL on same candle -> SL_HIT!
  const bothHit = evaluateStickyCloseOnCandlesV2({
    call: baseCall,
    feed: {
      currentPrice: 970,
      dayChangePct: 5.0,
      candles: [{ dateIso: '2026-12-05', high: 980, low: 735, close: 970 }],
    },
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  });
  assert.equal(bothHit.closedNow, true);
  assert.equal(bothHit.stickyState, 'SL_HIT', 'Both Target and SL on same candle MUST resolve to SL_HIT');
  assert.equal(bothHit.updatedCall.status, 'SL_HIT');

  // 4.4d: Swing expiry rule unchanged -> EXPIRED; Long Term has NO expiry
  const swingExpired = evaluateStickyCloseOnCandlesV2({
    call: baseCall,
    feed: {
      currentPrice: 830,
      dayChangePct: 0.4,
      candles: [{ dateIso: '2026-12-20', high: 850, low: 790, close: 830 }],
    },
    nowMs: Date.parse('2027-01-05T10:00:00.000Z'),
  });
  assert.equal(swingExpired.closedNow, true);
  assert.equal(swingExpired.stickyState, 'EXPIRED');
  assert.equal(swingExpired.updatedCall.status, 'EXPIRED');

  const ltCall = makeCall({ section: 'long_term', symbol: 'HDFCBANK', stopLoss: 900, target2: 1400 });
  const ltStillOpen = evaluateStickyCloseOnCandlesV2({
    call: ltCall,
    feed: {
      currentPrice: 1050,
      dayChangePct: 0.2,
      candles: [{ dateIso: '2027-06-01', high: 1100, low: 950, close: 1050 }],
    },
    nowMs: Date.parse('2027-06-02T10:00:00.000Z'),
  });
  assert.equal(ltStillOpen.closedNow, false, 'Long Term call must NOT expire on time');
  assert.equal(ltStillOpen.stickyState, 'OPEN');
  console.log('  PASS: 4.4: Target hit, SL hit, Both=SL_HIT tie-break, Swing expiry unchanged, Long Term no expiry');

  // 4.5: Data na mile -> OPEN rahe
  const missingFeed = evaluateStickyCloseOnCandlesV2({
    call: baseCall,
    feed: null,
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  });
  assert.equal(missingFeed.dataUnavailable, true);
  assert.equal(missingFeed.closedNow, false);
  assert.equal(missingFeed.stickyState, 'OPEN');
  assert.equal(missingFeed.updatedCall.isClosed, false, 'Missing price data must keep call OPEN');

  const zeroPriceFeed = evaluateStickyCloseOnCandlesV2({
    call: baseCall,
    feed: { currentPrice: 0, dayChangePct: 0, candles: [] },
    nowMs: Date.parse('2026-12-05T10:00:00.000Z'),
  });
  assert.equal(zeroPriceFeed.dataUnavailable, true);
  assert.equal(zeroPriceFeed.updatedCall.isClosed, false, 'Zero/invalid price data must keep call OPEN');
  console.log('  PASS: 4.5: Missing or invalid price data keeps call OPEN');

  // 4.6: Duplicate nahi (same section, suffix .NS/.BO, opposite section) + max OPEN limit (default 12)
  const dupScan = applyStickyScanMergeV2({
    section: 'swing',
    existingSectionCalls: [makeCall({ symbol: 'INFY' })],
    otherSectionOpenSymbols: ['HDFCBANK'],
    proposedNewCalls: [
      makeCall({ symbol: 'INFY.NS', id: 'dup_1' }),
      makeCall({ symbol: 'HDFCBANK', id: 'dup_other' }),
      makeCall({ symbol: 'BEL', id: 'new_1' }),
      makeCall({ symbol: 'BEL.BO', id: 'dup_in_batch' }),
    ],
  });
  assert.deepEqual(
    dupScan.openCalls.map((c) => c.symbol).sort(),
    ['BEL', 'INFY'],
    'No duplicate symbols allowed within batch, section, or opposite section'
  );
  assert.equal(dupScan.skippedDuplicates.length, 3);

  // Max OPEN limit default 12: fill 12, try adding 13th & 14th -> skipped, existing 12 untouched
  const twelveExisting = Array.from({ length: 12 }, (_, i) =>
    makeCall({ symbol: `STK${i + 1}`, id: `lock_swing_NSE_STK${i + 1}_1796460000000` })
  );
  const overLimitRes = applyStickyScanMergeV2({
    section: 'swing',
    existingSectionCalls: twelveExisting,
    proposedNewCalls: [
      makeCall({ symbol: 'STK13', id: 'lock_swing_NSE_STK13_1796460000000' }),
      makeCall({ symbol: 'STK14', id: 'lock_swing_NSE_STK14_1796460000000' }),
    ],
  });
  assert.equal(overLimitRes.openCalls.length, 12);
  assert.equal(overLimitRes.addedCalls.length, 0);
  assert.deepEqual(overLimitRes.skippedByLimit, ['STK13', 'STK14']);
  console.log('  PASS: 4.6: Zero duplicates (same/other section/suffix) + MAX_OPEN_CALLS (12) enforced without evicting OPEN');

  // 4.7: Store reconcile respects Flag OFF (legacy swing cap = 8) vs Flag ON (config cap = 12)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-part4-sticky-'));
  const prevFlag = process.env.STICKY_LIVE_CALLS_ENABLED;
  try {
    const tenSwingCalls = Array.from({ length: 10 }, (_, i) =>
      makeCall({ section: 'swing', symbol: `SWG${i + 1}`, id: `lock_swing_NSE_SWG${i + 1}_1796460000000` })
    );

    // Flag OFF -> legacy swing cap 8
    delete process.env.STICKY_LIVE_CALLS_ENABLED;
    const offPath = path.join(tmpDir, 'off-store.json');
    const offRes = reconcileMissingCallsIntoStore({
      section: 'swing',
      incomingCalls: tenSwingCalls,
      filePath: offPath,
    });
    assert.equal(offRes.added.length, 8, 'Flag OFF must preserve legacy Swing max 8 slots');

    // Flag ON -> sticky config cap 12 -> all 10 accepted!
    process.env.STICKY_LIVE_CALLS_ENABLED = 'true';
    const onPath = path.join(tmpDir, 'on-store.json');
    const onRes = reconcileMissingCallsIntoStore({
      section: 'swing',
      incomingCalls: tenSwingCalls,
      filePath: onPath,
    });
    assert.equal(onRes.added.length, 10, 'Flag ON must honor config MAX_OPEN_CALLS=12');
  } finally {
    if (prevFlag === undefined) {
      delete process.env.STICKY_LIVE_CALLS_ENABLED;
    } else {
      process.env.STICKY_LIVE_CALLS_ENABLED = prevFlag;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  PASS: 4.7: Flag OFF preserves legacy Swing cap (8), Flag ON enforces central config MAX_OPEN_CALLS (12)');

  console.log('ALL PART 4 TESTS PASSED (7 test groups).');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
