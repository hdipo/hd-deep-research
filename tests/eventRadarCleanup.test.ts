import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_STRATEGY_CONFIG } from '../src/events/dataset';
import {
  archiveAndPruneClosedRadarItems,
  buildClosedSavedLedgerEntry,
  evaluateRadarItem,
  filterActionableMainViewItems,
  isActionableBuySetup,
  isFilteredOrSkippedSetup,
  mergeClosedSavedLedgerEntries,
} from '../src/events/radarEngine';
import type { CorporateEventRecord } from '../src/events/types';
import type { FutureRadarItem } from '../src/events/radarTypes';
import {
  deleteEventRadarLedgerEntry,
  readEventRadarLedger,
  syncEventRadarLedgerEntries,
  upsertEventRadarLedgerEntry,
} from '../server/eventRadarLedger';

function makeCleanBonusRecord(overrides: Partial<CorporateEventRecord> = {}): CorporateEventRecord {
  return {
    id: 'evt_clean_bonus_1',
    stockName: 'Precision Compounders Ltd',
    symbol: 'PRECCOMP',
    bseScripCode: '532706',
    exchange: 'NSE',
    eventType: 'BONUS',
    eventStage: 'RECORD_DATE_DECLARED',
    strictAllIndiaV2: true,
    announceDate: '2026-12-10',
    boardMeetingDate: '2026-12-10',
    buyDate: '2026-12-12',
    recordOrExDate: '2026-12-30',
    tMinus1ExitDate: '2026-12-29',
    entryPrice: 1200,
    upperCircuitLocked: false,
    priceBandPct: 20,
    entryDayGapUpPct: 1.5,
    avgDailyValueCr: 120,
    aboveEma50: true,
    aboveEma200: true,
    aboveEma20: true,
    rsi14: 58,
    promoterPledgePct: 0,
    netProfitPositive: true,
    operatingCashflowPositive: true,
    asmGsmFlag: false,
    isTradeToTrade: false,
    combinedDilutionRedFlag: false,
    marketCapCr: 4500,
    avgDelivery5dPct: 54,
    preAnnounce15dReturnPct: 5.5,
    roePct: 22,
    healthyFreeReserves: true,
    bonusRatioLabel: '1:1',
    bonusRatioValue: 1,
    high52W: 1280,
    distanceFrom52WHighPct: 6.25,
    announcementVolumeMultiple: 2.3,
    ...overrides,
  };
}

function makeRadarItem(
  overrides: Partial<FutureRadarItem> = {},
  recordOverrides: Partial<CorporateEventRecord> = {}
): FutureRadarItem {
  const record = makeCleanBonusRecord(recordOverrides);
  return {
    id: overrides.id || record.id,
    record,
    lifecycle: 'WATCHLIST',
    recordDateConfirmed: record.eventStage === 'RECORD_DATE_DECLARED',
    createdAt: '2026-12-11T09:00:00.000Z',
    ...overrides,
  };
}

test('Main active BUY-only filter shows PASS & BOUGHT items and moves SKIP/AVOID/VERIFY/ENTRY_CLOSED to filteredSkipped', () => {
  const todayIso = '2026-12-14';

  const passBuyItem = evaluateRadarItem(
    makeRadarItem({ id: 'pass_buy' }, { id: 'pass_buy', symbol: 'BUYOK' }),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );
  assert.equal(passBuyItem.evaluated.status, 'PASS');
  assert.equal(isActionableBuySetup(passBuyItem), true);
  assert.equal(isFilteredOrSkippedSetup(passBuyItem), false);

  const activeHoldingItem = evaluateRadarItem(
    makeRadarItem(
      {
        id: 'bought_hold',
        lifecycle: 'BOUGHT',
        actualBuyPrice: 1210,
        actualBuyDate: '2026-12-12',
        actualQuantity: 40,
      },
      { id: 'bought_hold', symbol: 'HOLDING' }
    ),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );
  assert.equal(isActionableBuySetup(activeHoldingItem), false);
  assert.equal(isFilteredOrSkippedSetup(activeHoldingItem), false);

  const avoidCircuitItem = evaluateRadarItem(
    makeRadarItem(
      { id: 'avoid_trap' },
      { id: 'avoid_trap', symbol: 'TRAPUC', upperCircuitLocked: true }
    ),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );
  assert.equal(avoidCircuitItem.evaluated.status, 'SKIP');
  assert.equal(isActionableBuySetup(avoidCircuitItem), false);
  assert.equal(isFilteredOrSkippedSetup(avoidCircuitItem), true);

  // Entry window closed (T-1 reached / Ex-Date tomorrow) -> SKIP
  const entryClosedItem = evaluateRadarItem(
    makeRadarItem(
      { id: 'entry_closed' },
      {
        id: 'entry_closed',
        symbol: 'LATEWIN',
        announceDate: '2026-11-25',
        buyDate: '2026-12-01',
        recordOrExDate: '2026-12-15',
        tMinus1ExitDate: '2026-12-14',
      }
    ),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );
  assert.equal(entryClosedItem.evaluated.status, 'SKIP');
  assert.equal(isFilteredOrSkippedSetup(entryClosedItem), true);

  // Missing required buyback route -> PENDING_VERIFICATION
  const pendingVerifyItem = evaluateRadarItem(
    makeRadarItem(
      { id: 'pending_verify' },
      {
        id: 'pending_verify',
        symbol: 'MISSINGF',
        eventType: 'BUYBACK',
        offerType: 'UNKNOWN',
        buybackPrice: 1550,
        promoterParticipating: false,
        sebiRetailQuotaApplicable: true,
        acceptanceRatioPct: 50,
        bonusRatioLabel: undefined,
        bonusRatioValue: undefined,
      }
    ),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );
  assert.equal(pendingVerifyItem.evaluated.status, 'PENDING_VERIFICATION');
  assert.equal(isFilteredOrSkippedSetup(pendingVerifyItem), true);

  // Upcoming pre-watchlist intimation -> neither main active nor skipped
  const upcomingPreWatch = evaluateRadarItem(
    makeRadarItem(
      { id: 'pre_watch', recordDateConfirmed: false },
      {
        id: 'pre_watch',
        symbol: 'PREMEET',
        eventStage: 'INTIMATION_ONLY',
        bonusRatioLabel: undefined,
      }
    ),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );
  assert.equal(upcomingPreWatch.evaluated.status, 'PRE_WATCHLIST');
  assert.equal(isActionableBuySetup(upcomingPreWatch), false);
  assert.equal(isFilteredOrSkippedSetup(upcomingPreWatch), false);

  const exitedItem = evaluateRadarItem(
    makeRadarItem(
      {
        id: 'exited_1',
        lifecycle: 'EXITED',
        actualBuyPrice: 1200,
        actualBuyDate: '2026-12-01',
        actualExitPrice: 1320,
        actualExitDate: '2026-12-13',
        actualQuantity: 40,
      },
      { id: 'exited_1', symbol: 'CLOSED1' }
    ),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );

  const mainVisible = filterActionableMainViewItems([
    passBuyItem,
    activeHoldingItem,
    avoidCircuitItem,
    entryClosedItem,
    pendingVerifyItem,
    upcomingPreWatch,
    exitedItem,
  ]);
  assert.deepEqual(
    mainVisible.map((x) => x.item.id),
    ['pass_buy', 'bought_hold']
  );

  const skippedVisible = [
    passBuyItem,
    activeHoldingItem,
    avoidCircuitItem,
    entryClosedItem,
    pendingVerifyItem,
    upcomingPreWatch,
    exitedItem,
  ].filter(isFilteredOrSkippedSetup);
  assert.deepEqual(
    skippedVisible.map((x) => x.item.id),
    ['avoid_trap', 'entry_closed', 'pending_verify']
  );
});

test('Closed / Saved Ledger builds permanent SAVED_ACTIVE & EXITED entries with net P&L% and preserves saved history past 90 days', () => {
  const todayIso = '2026-12-14';
  const passEval = evaluateRadarItem(
    makeRadarItem(
      {
        id: 'saved_buy_1',
        savedToHistory: true,
        savedAt: '2026-12-14T04:00:00.000Z',
        savedDate: '2026-12-14',
        savedEntryPrice: 1200,
        savedQuantity: 40,
        liveCmp: 1272,
      },
      { id: 'saved_buy_1', symbol: 'SAVE1' }
    ),
    DEFAULT_STRATEGY_CONFIG,
    todayIso
  );

  const activeLedgerEntry = buildClosedSavedLedgerEntry(passEval, null, '2026-12-14T05:00:00.000Z');
  assert.equal(activeLedgerEntry.status, 'SAVED_ACTIVE');
  assert.equal(activeLedgerEntry.entryPrice, 1200);
  assert.equal(activeLedgerEntry.exitPrice, 1272);
  assert.ok(activeLedgerEntry.netPnlPct > 0);
  assert.match(activeLedgerEntry.exitReason, /Saved BUY/i);

  // Now simulate later exit on the same saved setup -> merge prefers EXITED & retains savedAt
  const exitedEval = evaluateRadarItem(
    makeRadarItem(
      {
        id: 'saved_buy_1',
        lifecycle: 'EXITED',
        savedToHistory: true,
        actualBuyPrice: 1200,
        actualBuyDate: '2026-12-14',
        actualExitPrice: 1344,
        actualExitDate: '2026-12-28',
        actualQuantity: 40,
        exitReason: 'Target Achieved',
      },
      { id: 'saved_buy_1', symbol: 'SAVE1' }
    ),
    DEFAULT_STRATEGY_CONFIG,
    '2026-12-28'
  );
  const exitedLedgerEntry = buildClosedSavedLedgerEntry(
    exitedEval,
    activeLedgerEntry,
    '2026-12-28T10:00:00.000Z'
  );
  assert.equal(exitedLedgerEntry.status, 'EXITED');
  assert.equal(exitedLedgerEntry.exitReason, 'Target Achieved');
  assert.ok(exitedLedgerEntry.netPnlPct > 8);

  const merged = mergeClosedSavedLedgerEntries([activeLedgerEntry], [exitedLedgerEntry]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, 'EXITED');
  assert.equal(merged[0].savedAt, activeLedgerEntry.savedAt);

  // 200-day-old EXITED item with savedToHistory=true must NOT be pruned; unsaved 200-day-old EXITED IS pruned
  const oldSaved = makeRadarItem(
    {
      id: 'old_saved',
      lifecycle: 'EXITED',
      savedToHistory: true,
      actualBuyPrice: 1000,
      actualBuyDate: '2026-04-01',
      actualExitPrice: 1120,
      actualExitDate: '2026-04-20',
      actualQuantity: 25,
    },
    { id: 'old_saved', symbol: 'OLDSAV', recordOrExDate: '2026-04-21', tMinus1ExitDate: '2026-04-20' }
  );
  const oldUnsaved = makeRadarItem(
    {
      id: 'old_unsaved',
      lifecycle: 'EXITED',
      savedToHistory: false,
      actualBuyPrice: 1000,
      actualBuyDate: '2026-04-01',
      actualExitPrice: 1100,
      actualExitDate: '2026-04-20',
      actualQuantity: 25,
    },
    { id: 'old_unsaved', symbol: 'OLDUNSAV', recordOrExDate: '2026-04-21', tMinus1ExitDate: '2026-04-20' }
  );
  const retained = archiveAndPruneClosedRadarItems([oldSaved, oldUnsaved], '2026-12-14');
  assert.deepEqual(
    retained.map((x) => x.id),
    ['old_saved']
  );
});

test('Server Event Radar ledger persists, merges, and deletes entries atomically', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'event-radar-ledger-'));
  const ledgerPath = path.join(tmpDir, 'event-radar-ledger.json');

  try {
    const empty = readEventRadarLedger(ledgerPath);
    assert.deepEqual(empty.entries, []);

    const evalItem = evaluateRadarItem(
      makeRadarItem(
        {
          id: 'srv_save_1',
          savedToHistory: true,
          savedEntryPrice: 1200,
          savedQuantity: 30,
          liveCmp: 1260,
        },
        { id: 'srv_save_1', symbol: 'SRVSAV' }
      ),
      DEFAULT_STRATEGY_CONFIG,
      '2026-12-14'
    );
    const activeEntry = buildClosedSavedLedgerEntry(evalItem, null, '2026-12-14T06:00:00.000Z');

    const afterUpsert = await upsertEventRadarLedgerEntry(activeEntry, ledgerPath);
    assert.equal(afterUpsert.entries.length, 1);
    assert.equal(afterUpsert.entries[0].symbol, 'SRVSAV');

    const closedEntry = {
      ...activeEntry,
      status: 'EXITED' as const,
      exitPrice: 1320,
      exitDate: '2026-12-22',
      exitReason: 'T-1 Golden Exit',
      netPnlInr: 2700,
      netPnlPct: 7.5,
      updatedAt: '2026-12-22T10:00:00.000Z',
    };
    const afterSync = await syncEventRadarLedgerEntries([closedEntry], ledgerPath);
    assert.equal(afterSync.entries.length, 1);
    assert.equal(afterSync.entries[0].status, 'EXITED');
    assert.equal(afterSync.entries[0].exitReason, 'T-1 Golden Exit');

    const reloaded = readEventRadarLedger(ledgerPath);
    assert.equal(reloaded.entries.length, 1);
    assert.equal(reloaded.entries[0].netPnlPct, 7.5);

    const afterDelete = await deleteEventRadarLedgerEntry('srv_save_1', ledgerPath);
    assert.equal(afterDelete.entries.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
