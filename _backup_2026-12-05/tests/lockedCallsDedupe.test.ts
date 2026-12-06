import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LockedSystemCall } from '../src/types.ts';
import {
  dedupeLockedCalls,
  getActiveSymbolsInOtherSection,
  healLockedCallsStoreOnDisk,
  mergeAndWriteSectionCallsToPath,
  normalizeLockedSymbol,
  readLockedStoreFromPath,
  writeLockedStoreToPath,
} from '../server/lockedCallsEngine.ts';

function makeCall(overrides: Partial<LockedSystemCall>): LockedSystemCall {
  return {
    id: overrides.id || 'lock_swing_NSE_AXISBANK_1000',
    section: overrides.section || 'swing',
    market: overrides.market || 'NSE',
    symbol: overrides.symbol || 'AXISBANK',
    companyName: overrides.companyName || 'Axis Bank Ltd',
    exchange: overrides.exchange || 'NSE',
    sector: overrides.sector || 'Banking',
    currency: '₹',
    calledAt: overrides.calledAt || '2026-11-28T12:24:30.505Z',
    callDateLabel: overrides.callDateLabel || '28 NOV 2026',
    expiryAt: overrides.expiryAt || '2027-01-03T12:24:30.505Z',
    callExpiryLabel: overrides.callExpiryLabel || '03 JAN 2027',
    expiryDays: overrides.expiryDays ?? 36,
    holdingWindow: '2–8 Weeks',
    entryPriceRef: overrides.entryPriceRef ?? 1374,
    entryMin: overrides.entryMin ?? 1358,
    entryMax: overrides.entryMax ?? 1390,
    stopLoss: overrides.stopLoss ?? 1285,
    target1: overrides.target1 ?? 1550,
    target2: overrides.target2 ?? 1658,
    riskReward: '1:2.8',
    slLogic: 'ATR + Support',
    targetLogic: 'Resistance',
    expiryLogic: 'ATR swing',
    hdRating: overrides.hdRating ?? 8.4,
    accuracyScore: 86,
    passCount: 7,
    totalChecks: 8,
    setupType: 'A+ Swing',
    entryRule: 'Buy in zone',
    exitRule: 'Strict SL',
    rationale: 'Strong setup',
    parameters: [],
    sources: [],
    status: overrides.status || 'ACTIVE',
    isClosed: overrides.isClosed ?? false,
    currentPrice: overrides.currentPrice ?? 1380,
    dayChangePct: 0.5,
    liveReturnPct: 0.44,
    highestPriceSinceCall: 1390,
    lowestPriceSinceCall: 1365,
    daysHeld: 2,
    lastCheckedAt: '2026-12-04T05:00:00.000Z',
    ...overrides,
  };
}

test('normalizeLockedSymbol strips .NS/.BO suffixes and trims/uppercases', () => {
  assert.equal(normalizeLockedSymbol(' axisbank.ns '), 'AXISBANK');
  assert.equal(normalizeLockedSymbol('EICHERMOT.BO'), 'EICHERMOT');
  assert.equal(normalizeLockedSymbol('siemens'), 'SIEMENS');
});

test('dedupeLockedCalls removes NSE/BSE duplicates in Swing and Long Term keeping earliest locked call', () => {
  const swingNseOld = makeCall({
    id: 'lock_swing_NSE_AXISBANK_1795868670505',
    section: 'swing',
    market: 'NSE',
    symbol: 'AXISBANK',
    calledAt: '2026-11-28T12:24:30.505Z',
    stopLoss: 1285.03,
  });
  const swingBseDup = makeCall({
    id: 'lock_swing_BSE_AXISBANK_1795872689518',
    section: 'swing',
    market: 'BSE',
    symbol: 'AXISBANK.BO',
    calledAt: '2026-11-28T13:31:29.518Z',
    stopLoss: 1280.52,
  });
  const ltNseOld = makeCall({
    id: 'lock_long_term_NSE_EICHERMOT_1795868671249',
    section: 'long_term',
    market: 'NSE',
    symbol: 'EICHERMOT',
    calledAt: '2026-11-28T12:24:31.249Z',
    stopLoss: 6881.24,
  });
  const ltBseDup = makeCall({
    id: 'lock_long_term_BSE_EICHERMOT_1795872887290',
    section: 'long_term',
    market: 'BSE',
    symbol: 'EICHERMOT',
    calledAt: '2026-11-28T13:34:47.290Z',
    stopLoss: 7033.87,
  });
  // Same symbol active across BOTH Swing and Long Term is BLOCKED (earliest locked call wins!)
  const ltAxisLater = makeCall({
    id: 'lock_long_term_NSE_AXISBANK_1795890000000',
    section: 'long_term',
    market: 'NSE',
    symbol: 'AXISBANK',
    calledAt: '2026-11-29T05:00:00.000Z',
  });
  const swingEicherLater = makeCall({
    id: 'lock_swing_NSE_EICHERMOT_1795890000001',
    section: 'swing',
    market: 'NSE',
    symbol: 'EICHERMOT',
    calledAt: '2026-11-29T06:00:00.000Z',
  });
  // A historical CLOSED call in Swing does NOT erase an active Long Term call (and stays in closed history)
  const closedSwingEicher = makeCall({
    id: 'lock_swing_NSE_EICHERMOT_1790000000000',
    section: 'swing',
    market: 'NSE',
    symbol: 'EICHERMOT',
    calledAt: '2026-10-01T05:00:00.000Z',
    isClosed: true,
    status: 'TARGET_2_HIT',
  });

  const deduped = dedupeLockedCalls([
    swingBseDup,
    swingNseOld,
    ltBseDup,
    ltNseOld,
    ltAxisLater,
    swingEicherLater,
    closedSwingEicher,
  ]);
  const activeDeduped = deduped.filter((c) => !c.isClosed);
  assert.equal(activeDeduped.length, 2);

  // AXISBANK stays ONLY in swing (locked earlier), NOT in long_term
  const swingAxis = activeDeduped.find((c) => c.section === 'swing' && c.symbol === 'AXISBANK');
  assert.ok(swingAxis);
  assert.equal(swingAxis.id, swingNseOld.id);
  assert.equal(swingAxis.stopLoss, 1285.03);
  assert.equal(activeDeduped.find((c) => c.section === 'long_term' && c.symbol === 'AXISBANK'), undefined);

  // EICHERMOT stays ONLY in long_term (locked earlier), NOT in swing
  const ltEicher = activeDeduped.find((c) => c.section === 'long_term' && c.symbol === 'EICHERMOT');
  assert.ok(ltEicher);
  assert.equal(ltEicher.id, ltNseOld.id);
  assert.equal(ltEicher.stopLoss, 6881.24);
  assert.equal(activeDeduped.find((c) => c.section === 'swing' && c.symbol === 'EICHERMOT'), undefined);

  // Historical closed Swing record is preserved untouched
  assert.ok(deduped.find((c) => c.isClosed && c.section === 'swing' && c.symbol === 'EICHERMOT'));
});

test('mergeAndWriteSectionCallsToPath preserves other section, blocks duplicates, and keeps locked levels immutable', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-locked-test-'));
  const filePath = path.join(tmpDir, 'locked-calls.json');

  try {
    const swingCall = makeCall({
      id: 'lock_swing_NSE_SIEMENS_1',
      section: 'swing',
      symbol: 'SIEMENS',
      stopLoss: 3447.7,
      target1: 3990.98,
      target2: 4316.94,
    });
    const ltCall = makeCall({
      id: 'lock_long_term_NSE_HAL_1',
      section: 'long_term',
      symbol: 'HAL',
      stopLoss: 4499.6,
      target1: 6582.17,
      target2: 7456.8,
    });

    writeLockedStoreToPath(
      { version: 2, updatedAt: '2026-12-04T05:00:00.000Z', calls: [swingCall, ltCall] },
      filePath
    );

    // Attempt to write a duplicate SIEMENS.NS + mutated SL on existing SIEMENS
    const mutatedSwing = makeCall({
      ...swingCall,
      currentPrice: 3710,
      stopLoss: 3000, // should be ignored to protect locked level
    });
    const dupSwing = makeCall({
      id: 'lock_swing_BSE_SIEMENS_2',
      section: 'swing',
      market: 'BSE',
      symbol: 'SIEMENS.BO',
      calledAt: '2026-12-04T15:00:00.000Z',
    });

    const savedSwing = mergeAndWriteSectionCallsToPath({
      section: 'swing',
      updatedSectionCalls: [mutatedSwing, dupSwing],
      nowIso: '2026-12-04T06:00:00.000Z',
      filePath,
    });

    assert.equal(savedSwing.length, 1);
    assert.equal(savedSwing[0].id, swingCall.id);
    assert.equal(savedSwing[0].stopLoss, 3447.7); // Locked SL preserved!
    assert.equal(savedSwing[0].currentPrice, 3710); // Live price updated!

    const afterStore = readLockedStoreFromPath(filePath);
    assert.equal(afterStore.calls.length, 2);
    assert.ok(afterStore.calls.find((c) => c.section === 'long_term' && c.symbol === 'HAL'));

    // Cross-section mutual exclusion: trying to add HAL into Swing (already active in Long Term) MUST be blocked!
    const swingHalAttempt = makeCall({
      id: 'lock_swing_NSE_HAL_999',
      section: 'swing',
      symbol: 'HAL',
      calledAt: '2026-12-04T07:00:00.000Z',
    });
    const savedSwingWithHal = mergeAndWriteSectionCallsToPath({
      section: 'swing',
      updatedSectionCalls: [mutatedSwing, swingHalAttempt],
      nowIso: '2026-12-04T07:00:00.000Z',
      filePath,
    });
    assert.equal(savedSwingWithHal.length, 1);
    assert.equal(savedSwingWithHal.some((c) => c.symbol === 'HAL'), false);

    // And trying to add SIEMENS into Long Term (already active in Swing) MUST be blocked!
    const ltSiemensAttempt = makeCall({
      id: 'lock_long_term_NSE_SIEMENS_999',
      section: 'long_term',
      symbol: 'SIEMENS',
      calledAt: '2026-12-04T08:00:00.000Z',
    });
    const savedLtWithSiemens = mergeAndWriteSectionCallsToPath({
      section: 'long_term',
      updatedSectionCalls: [ltCall, ltSiemensAttempt],
      nowIso: '2026-12-04T08:00:00.000Z',
      filePath,
    });
    assert.equal(savedLtWithSiemens.length, 1);
    assert.equal(savedLtWithSiemens.some((c) => c.symbol === 'SIEMENS'), false);

    // Verify getActiveSymbolsInOtherSection returns exact opposite-section active symbols
    assert.deepEqual(Array.from(getActiveSymbolsInOtherSection('swing', filePath)), ['HAL']);
    assert.deepEqual(Array.from(getActiveSymbolsInOtherSection('long_term', filePath)), ['SIEMENS']);

    // Zero leftover .tmp files
    const leftoverTmp = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
    assert.equal(leftoverTmp.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readLockedStoreFromPath recovers from backup on corruption and refuses silent wipe without backup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-locked-recover-'));
  const filePath = path.join(tmpDir, 'locked-calls.json');

  try {
    const swingCall = makeCall({
      id: 'lock_swing_NSE_AXISBANK_1',
      section: 'swing',
      symbol: 'AXISBANK',
    });
    writeLockedStoreToPath(
      { version: 2, updatedAt: '2026-12-04T05:00:00.000Z', calls: [swingCall] },
      filePath
    );

    // Simulate torn/corrupted primary file — must recover from .bak automatically!
    fs.writeFileSync(filePath, '{"version": 2, "calls": [TRUNCATED', 'utf-8');
    const recovered = readLockedStoreFromPath(filePath);
    assert.equal(recovered.calls.length, 1);
    assert.equal(recovered.calls[0].symbol, 'AXISBANK');

    // Simulate corruption when BOTH primary is corrupted and backup is deleted -> must THROW instead of wiping to []
    fs.unlinkSync(`${filePath}.bak`);
    fs.writeFileSync(filePath, '{"version": 2, "calls": [BROKEN', 'utf-8');
    assert.throws(() => readLockedStoreFromPath(filePath), /refusing to reset calls/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('healLockedCallsStoreOnDisk cleans duplicate records in place', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-locked-heal-'));
  const filePath = path.join(tmpDir, 'locked-calls.json');

  try {
    const raw = {
      version: 2,
      updatedAt: '2026-12-04T05:00:00.000Z',
      calls: [
        makeCall({ id: 'a1', section: 'swing', market: 'NSE', symbol: 'AXISBANK', calledAt: '2026-11-28T12:00:00.000Z' }),
        makeCall({ id: 'a2', section: 'swing', market: 'BSE', symbol: 'AXISBANK', calledAt: '2026-11-28T13:00:00.000Z' }),
      ],
    };
    fs.writeFileSync(filePath, JSON.stringify(raw, null, 2), 'utf-8');
    const res = healLockedCallsStoreOnDisk(filePath);
    assert.equal(res.beforeCount, 2);
    assert.equal(res.afterCount, 1);
    assert.equal(res.removedCount, 1);

    const store = readLockedStoreFromPath(filePath);
    assert.equal(store.calls.length, 1);
    assert.equal(store.calls[0].id, 'a1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
