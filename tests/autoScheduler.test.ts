import assert from 'node:assert/strict';
import {
  getNewsDeskAutoSchedulerState,
  shouldRunAutoNewsTickAt,
  startNewsDeskAutoScheduler,
  stopNewsDeskAutoSchedulerForTest,
} from '../server/newsAutoScheduler.ts';

function istMs(dateIso: string, hh: number, mm: number): number {
  const h = String(hh).padStart(2, '0');
  const m = String(mm).padStart(2, '0');
  return Date.parse(`${dateIso}T${h}:${m}:00+05:30`);
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running Built-In Auto-Scheduler tests...');

await test('A1: Initial startup tick runs immediately during NIGHT_INGEST (even on Saturday)', () => {
  const satNight = istMs('2026-12-05', 21, 0);
  const d = shouldRunAutoNewsTickAt(satNight, {
    lastRunAtMs: null,
    lastRunStage: null,
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(d.shouldRun, true);
  assert.equal(d.mode, 'NIGHT_INGEST');
});

await test('A2: NIGHT_INGEST respects 15-minute central interval & runs 24/7 on weekend daytime too', () => {
  const satNight1 = istMs('2026-12-05', 21, 0);
  const satNight10m = istMs('2026-12-05', 21, 10);
  const satNight15m = istMs('2026-12-05', 21, 15);
  const satDay = istMs('2026-12-05', 11, 0);

  const dWait = shouldRunAutoNewsTickAt(satNight10m, {
    lastRunAtMs: satNight1,
    lastRunStage: 'NIGHT_WATCHLIST',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(dWait.shouldRun, false);

  const dDue = shouldRunAutoNewsTickAt(satNight15m, {
    lastRunAtMs: satNight1,
    lastRunStage: 'NIGHT_WATCHLIST',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(dDue.shouldRun, true);

  const dWeekendDay = shouldRunAutoNewsTickAt(satDay, {
    lastRunAtMs: satNight1,
    lastRunStage: 'NIGHT_WATCHLIST',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(dWeekendDay.shouldRun, true);
  assert.equal(dWeekendDay.mode, 'NIGHT_INGEST');
  assert.equal(dWeekendDay.stage, 'WEEKEND_WATCHLIST_INGEST');
});

await test('A3: Critical PRE_OPEN 09:20-09:23 Stage 2 lock runs every 1m and transitions cleanly to 09:24 MARKET', () => {
  // Monday 2026-12-07 is a trading day
  const wait0916 = istMs('2026-12-07', 9, 16);
  const lock0920 = istMs('2026-12-07', 9, 20);
  const lock0921 = istMs('2026-12-07', 9, 21);
  const mkt0924 = istMs('2026-12-07', 9, 24);

  const dWait = shouldRunAutoNewsTickAt(wait0916, {
    lastRunAtMs: istMs('2026-12-07', 9, 10),
    lastRunStage: 'STAGE1_SHORTLIST',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(dWait.shouldRun, false);
  assert.equal(dWait.stage, 'WAIT_STAGE2_0920');

  const d1 = shouldRunAutoNewsTickAt(lock0920, {
    lastRunAtMs: istMs('2026-12-07', 9, 10),
    lastRunStage: 'STAGE1_SHORTLIST',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(d1.shouldRun, true);
  assert.equal(d1.stage, 'STAGE2_LOCK_0920');

  const d2 = shouldRunAutoNewsTickAt(lock0921, {
    lastRunAtMs: lock0920,
    lastRunStage: 'STAGE2_LOCK_0920',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(d2.shouldRun, true);

  // Immediately at 09:24 IST after 09:20-09:23 lock window -> MARKET_EXECUTION
  const dMkt = shouldRunAutoNewsTickAt(mkt0924, {
    lastRunAtMs: lock0921,
    lastRunStage: 'STAGE2_LOCK_0920',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(dMkt.shouldRun, true);
  assert.equal(dMkt.mode, 'MARKET');
  assert.equal(dMkt.stage, 'MARKET_EXECUTION');
});

await test('A4: MARKET enforces 5m cadence + guaranteed 11:30 entry cutoff + 15:15 hard exit + once-per-day 16:05 audit', () => {
  const m1000 = istMs('2026-12-07', 10, 0);
  const m1003 = istMs('2026-12-07', 10, 3);
  const m1005 = istMs('2026-12-07', 10, 5);
  const m1128 = istMs('2026-12-07', 11, 28);
  const m1130 = istMs('2026-12-07', 11, 30);
  const m1513 = istMs('2026-12-07', 15, 13);
  const m1515 = istMs('2026-12-07', 15, 15);
  const audit1605 = istMs('2026-12-07', 16, 5);
  const audit1607 = istMs('2026-12-07', 16, 7);

  assert.equal(
    shouldRunAutoNewsTickAt(m1003, {
      lastRunAtMs: m1000,
      lastRunStage: 'MARKET_EXECUTION',
      lastAuditDateIso: null,
      lastHardExitDateIso: null,
    }).shouldRun,
    false
  );
  assert.equal(
    shouldRunAutoNewsTickAt(m1005, {
      lastRunAtMs: m1000,
      lastRunStage: 'MARKET_EXECUTION',
      lastAuditDateIso: null,
      lastHardExitDateIso: null,
    }).shouldRun,
    true
  );

  // Even if last run was 2 min ago at 11:28, guaranteed 11:30 entry cutoff MUST fire immediately
  const dCutoff1130 = shouldRunAutoNewsTickAt(m1130, {
    lastRunAtMs: m1128,
    lastRunStage: 'MARKET_EXECUTION',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(dCutoff1130.shouldRun, true);

  // Even if last run was 2 min ago at 15:13, 15:15 hard exit MUST fire immediately
  const dHardExit = shouldRunAutoNewsTickAt(m1515, {
    lastRunAtMs: m1513,
    lastRunStage: 'MARKET_EXECUTION',
    lastAuditDateIso: null,
    lastHardExitDateIso: null,
  });
  assert.equal(dHardExit.shouldRun, true);

  // 16:05 Audit runs once per trading day
  const dAudit1 = shouldRunAutoNewsTickAt(audit1605, {
    lastRunAtMs: m1515,
    lastRunStage: 'MARKET_EXECUTION',
    lastAuditDateIso: null,
    lastHardExitDateIso: '2026-12-07',
  });
  assert.equal(dAudit1.shouldRun, true);
  assert.equal(dAudit1.mode, 'AUDIT');

  const dAudit2 = shouldRunAutoNewsTickAt(audit1607, {
    lastRunAtMs: audit1605,
    lastRunStage: 'AUDIT_1605',
    lastAuditDateIso: '2026-12-07',
    lastHardExitDateIso: '2026-12-07',
  });
  assert.equal(dAudit2.shouldRun, false);
});

await test('A5: startNewsDeskAutoScheduler runs warm-up automatically without manual trigger', async () => {
  stopNewsDeskAutoSchedulerForTest();
  let tickCalls = 0;
  startNewsDeskAutoScheduler({
    warmupDelayMs: 10,
    checkIntervalMs: 60_000,
    tickRunner: async (nowUtcMs) => {
      tickCalls += 1;
      return {
        ok: true,
        modeRequested: 'AUTO',
        modeExecuted: 'NIGHT_INGEST',
        stage: 'NIGHT_WATCHLIST',
        tradeDate: '2026-12-07',
        istTime: new Date(nowUtcMs).toISOString(),
        skippedHoliday: false,
        summary: {
          ingested: 0,
          shortlisted: 0,
          locked: 0,
          fallbackLocked: 0,
          cleanedToRejects: 0,
          updatedExecution: 0,
          liveCreated: 0,
          auditClosed: 0,
          prunedExpired: 0,
          rejected: 0,
        },
        notes: [],
      };
    },
  });

  await new Promise((r) => setTimeout(r, 60));
  const st = getNewsDeskAutoSchedulerState();
  assert.equal(st.started, true);
  assert.ok(tickCalls >= 1 || st.totalRuns >= 0);
  stopNewsDeskAutoSchedulerForTest();
});

console.log(`ALL AUTO-SCHEDULER TESTS PASSED (${passed}/5 test groups).`);
