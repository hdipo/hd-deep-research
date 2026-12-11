import { NEWS_DESK_CONFIG, getIstClock } from './newsDeskConfig.ts';
import { resolveAutoTickMode, runNewsTickV3, type NewsTickResult } from './newsScheduler.ts';

/**
 * Built-in 24/7 IST Auto-Scheduler for Intraday News Desk + Daily Backup.
 *
 * Eliminates any need for manual Force Tick or external cron setup:
 * - Warm-up tick runs automatically shortly after server boot.
 * - On-demand wake-up refresh runs automatically when News tab opens after Cloud Run sleep.
 * - Coordinator checks every 1 minute on IST boundaries (all intervals from NEWS_DESK_CONFIG):
 *   - NIGHT_INGEST (15:30–08:44 IST + 24/7 on weekends/NSE holidays): every NIGHT_INGEST_INTERVAL_MIN (15m)
 *   - PRE_OPEN STAGE1 (08:45–09:10 IST, trading days): every MARKET_BAR_INTERVAL_MIN (5m) & on entry
 *   - PRE_OPEN STAGE2 (09:12–09:14 IST, trading days): every 1m + precision 09:12:05 timer (locks Final Top-4 static list)
 *   - MARKET (09:15–15:29 IST, trading days): guaranteed 09:15:02 open tick + every 5m + exact 15:15 hard exit
 *   - AUDIT (16:05–16:09 IST, trading days): once per trading day + triggers automatic daily backup
 */

export interface NewsAutoSchedulerState {
  started: boolean;
  running: boolean;
  lastRunAtMs: number | null;
  lastRunStage: string | null;
  lastRunMode: string | null;
  lastEntryCheck0920DateIso: string | null;
  lastAuditDateIso: string | null;
  lastHardExitDateIso: string | null;
  lastError: string | null;
  totalRuns: number;
}

export interface AutoTickDecision {
  shouldRun: boolean;
  mode: ReturnType<typeof resolveAutoTickMode>['mode'];
  stage: string;
  reason: string;
}

const schedulerState: NewsAutoSchedulerState = {
  started: false,
  running: false,
  lastRunAtMs: null,
  lastRunStage: null,
  lastRunMode: null,
  lastEntryCheck0920DateIso: null,
  lastAuditDateIso: null,
  lastHardExitDateIso: null,
  lastError: null,
  totalRuns: 0,
};

let coordinatorTimer: ReturnType<typeof setInterval> | null = null;
let warmupTimer: ReturnType<typeof setTimeout> | null = null;
let lock0912Timer: ReturnType<typeof setTimeout> | null = null;
let entry0920Timer: ReturnType<typeof setTimeout> | null = null;
let activeTickPromise: Promise<void> | null = null;
let registeredRunner: ((nowUtcMs: number, mode: 'AUTO' | 'NIGHT_INGEST') => Promise<NewsTickResult>) | null = null;
let registeredOnDailyBackup: (() => void) | undefined;

export function shouldRunAutoNewsTickAt(
  nowUtcMs: number,
  state: Pick<
    NewsAutoSchedulerState,
    'lastRunAtMs' | 'lastRunStage' | 'lastAuditDateIso' | 'lastHardExitDateIso'
  > & { lastEntryCheck0920DateIso?: string | null }
): AutoTickDecision {
  const ist = getIstClock(nowUtcMs);
  const resolved = resolveAutoTickMode(nowUtcMs);

  // On weekends & NSE holidays daytime (08:45–15:29 IST), keep 24/7 NIGHT_INGEST watchlist scan active
  // (never runs PRE_OPEN / MARKET / AUDIT on non-trading days!)
  if (resolved.mode === 'SKIPPED_NON_TRADING_DAY') {
    const weekendStage = 'WEEKEND_WATCHLIST_INGEST';
    if (state.lastRunAtMs === null) {
      return {
        shouldRun: true,
        mode: 'NIGHT_INGEST',
        stage: weekendStage,
        reason: 'Initial 24/7 weekend/holiday watchlist ingest',
      };
    }
    const elapsedMs = Math.max(0, nowUtcMs - state.lastRunAtMs);
    const intervalMs = NEWS_DESK_CONFIG.NIGHT_INGEST_INTERVAL_MIN * 60_000;
    const due = state.lastRunStage !== weekendStage || elapsedMs >= intervalMs - 5_000;
    return {
      shouldRun: due,
      mode: 'NIGHT_INGEST',
      stage: weekendStage,
      reason: due
        ? '24/7 weekend/holiday watchlist ingest interval due'
        : 'Weekend watchlist ingest interval not yet elapsed',
    };
  }

  // First-ever tick after startup always runs immediately
  if (state.lastRunAtMs === null) {
    return {
      shouldRun: true,
      mode: resolved.mode,
      stage: resolved.stage,
      reason: 'Initial automatic startup tick',
    };
  }

  const elapsedMs = Math.max(0, nowUtcMs - state.lastRunAtMs);

  // AUDIT window (16:05–16:09 IST): run once per trading day
  if (resolved.mode === 'AUDIT') {
    if (state.lastAuditDateIso !== ist.dateIso) {
      return {
        shouldRun: true,
        mode: resolved.mode,
        stage: resolved.stage,
        reason: 'Scheduled 16:05 IST post-close audit',
      };
    }
    return {
      shouldRun: false,
      mode: resolved.mode,
      stage: resolved.stage,
      reason: 'Audit already completed for today',
    };
  }

  // PRE_OPEN critical lock & fallback windows run every 1 minute
  if (resolved.mode === 'PRE_OPEN') {
    if (
      resolved.stage === 'STAGE2_LOCK_0912' ||
      resolved.stage === 'FALLBACK_AND_CLEANUP_0916'
    ) {
      return {
        shouldRun: elapsedMs >= 55_000 || state.lastRunStage !== resolved.stage,
        mode: resolved.mode,
        stage: resolved.stage,
        reason: `Critical pre-open stage (${resolved.stage})`,
      };
    }
    if (resolved.stage === 'WAIT_STAGE2_0912' || resolved.stage === 'WAIT_FALLBACK_0916') {
      return {
        shouldRun: false,
        mode: resolved.mode,
        stage: resolved.stage,
        reason: `Waiting for next pre-open boundary (${resolved.stage})`,
      };
    }
    // STAGE1_SHORTLIST (08:45–09:10 IST): run immediately on stage entry or every 5m
    const stage1IntervalMs = NEWS_DESK_CONFIG.MARKET_BAR_INTERVAL_MIN * 60_000;
    const due = state.lastRunStage !== resolved.stage || elapsedMs >= stage1IntervalMs - 5_000;
    return {
      shouldRun: due,
      mode: resolved.mode,
      stage: resolved.stage,
      reason: due ? 'Stage 1 shortlist refresh due' : 'Stage 1 interval not yet elapsed',
    };
  }

  // MARKET window (09:15–15:29 IST): immediate 09:15 market-open tick + 5m bars + 15:15 hard exit
  if (resolved.mode === 'MARKET') {
    if (
      ist.minutesOfDay === NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN &&
      state.lastEntryCheck0920DateIso !== ist.dateIso
    ) {
      return {
        shouldRun: true,
        mode: resolved.mode,
        stage: resolved.stage,
        reason: 'Guaranteed 09:15 IST market-open Static Entry Range tick',
      };
    }
    if (
      ist.minutesOfDay >= NEWS_DESK_CONFIG.HARD_EXIT_MIN &&
      state.lastHardExitDateIso !== ist.dateIso
    ) {
      return {
        shouldRun: true,
        mode: resolved.mode,
        stage: resolved.stage,
        reason: 'Guaranteed 15:15 IST hard exit trigger',
      };
    }
    if (
      ist.minutesOfDay >= NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN &&
      ist.minutesOfDay < NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN + 5
    ) {
      const due = state.lastRunStage !== resolved.stage || elapsedMs >= 55_000;
      return {
        shouldRun: due,
        mode: resolved.mode,
        stage: resolved.stage,
        reason: due
          ? 'Critical 09:15–09:19 IST 1-minute market-open lock & trigger tick'
          : '09:15–09:19 1-minute interval not yet elapsed',
      };
    }
    const marketIntervalMs = NEWS_DESK_CONFIG.MARKET_BAR_INTERVAL_MIN * 60_000;
    const due = state.lastRunStage !== resolved.stage || elapsedMs >= marketIntervalMs - 5_000;
    return {
      shouldRun: due,
      mode: resolved.mode,
      stage: resolved.stage,
      reason: due ? '5-minute market execution tick due' : 'Market interval not yet elapsed',
    };
  }

  // NIGHT_INGEST (15:30–08:44 IST, daily incl. weekends/holidays): every 15 minutes
  const nightIntervalMs = NEWS_DESK_CONFIG.NIGHT_INGEST_INTERVAL_MIN * 60_000;
  const due = state.lastRunStage !== resolved.stage || elapsedMs >= nightIntervalMs - 5_000;
  return {
    shouldRun: due,
    mode: resolved.mode,
    stage: resolved.stage,
    reason: due ? 'Night watchlist ingest interval due' : 'Night ingest interval not yet elapsed',
  };
}

export function getNewsDeskAutoSchedulerState(): NewsAutoSchedulerState {
  return { ...schedulerState };
}

const NEWS_TICK_WATCHDOG_MS = 90_000;
const NEWS_TICK_STALE_LOCK_MS = 100_000;
const NEWS_TICK_ERROR_RETRY_MS = 60_000;

let runningStartedAtMs: number | null = null;
let lastErrorAtMs: number | null = null;

function withTickWatchdog<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Auto tick timed out after ${Math.round(timeoutMs / 1000)}s (auto-healed)`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (val) => {
        if (timer) clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function runSingleFlightAutoTick(forceInitial = false): Promise<void> {
  const nowUtcMs = Date.now();
  // Auto-heal stale lock if an upstream network call ever hung beyond watchdog window
  if (
    schedulerState.running &&
    runningStartedAtMs !== null &&
    nowUtcMs - runningStartedAtMs >= NEWS_TICK_STALE_LOCK_MS
  ) {
    console.warn('[NewsDeskAutoScheduler] Auto-healing stale running lock (>100s).');
    schedulerState.running = false;
    activeTickPromise = null;
    runningStartedAtMs = null;
  }

  if (activeTickPromise) return activeTickPromise;
  if (schedulerState.running) return;

  const ist = getIstClock(nowUtcMs);
  const errorRetryDue =
    Boolean(schedulerState.lastError) &&
    lastErrorAtMs !== null &&
    nowUtcMs - lastErrorAtMs >= NEWS_TICK_ERROR_RETRY_MS;

  const decision =
    forceInitial || errorRetryDue
      ? (() => {
          const resolved = resolveAutoTickMode(nowUtcMs);
          if (resolved.mode === 'SKIPPED_NON_TRADING_DAY') {
            return {
              shouldRun: true,
              mode: 'NIGHT_INGEST' as const,
              stage: 'WEEKEND_WATCHLIST_INGEST',
              reason: errorRetryDue
                ? 'Auto-heal fast retry after transient tick error'
                : 'Startup 24/7 weekend/holiday watchlist warm-up',
            };
          }
          return {
            shouldRun: true,
            mode: resolved.mode,
            stage: resolved.stage,
            reason: errorRetryDue
              ? 'Auto-heal fast retry after transient tick error'
              : 'Startup warm-up automatic tick',
          };
        })()
      : shouldRunAutoNewsTickAt(nowUtcMs, schedulerState);

  if (!decision.shouldRun) return;

  const runner =
    registeredRunner ??
    ((ts: number, mode: 'AUTO' | 'NIGHT_INGEST') => runNewsTickV3({ mode, nowUtcMs: ts }));
  const execMode: 'AUTO' | 'NIGHT_INGEST' =
    decision.stage === 'WEEKEND_WATCHLIST_INGEST' ? 'NIGHT_INGEST' : 'AUTO';

  schedulerState.running = true;
  runningStartedAtMs = nowUtcMs;
  const currentRunStart = nowUtcMs;

  activeTickPromise = (async () => {
    try {
      const result = await withTickWatchdog(runner(nowUtcMs, execMode), NEWS_TICK_WATCHDOG_MS);
      schedulerState.lastRunAtMs = nowUtcMs;
      schedulerState.lastRunStage =
        decision.stage === 'WEEKEND_WATCHLIST_INGEST'
          ? 'WEEKEND_WATCHLIST_INGEST'
          : result.stage || decision.stage;
      schedulerState.lastRunMode = result.modeExecuted || decision.mode;
      schedulerState.lastError = null;
      lastErrorAtMs = null;
      schedulerState.totalRuns += 1;

      if (result.modeExecuted === 'AUDIT') {
        schedulerState.lastAuditDateIso = ist.dateIso;
        try {
          registeredOnDailyBackup?.();
        } catch {
          // Non-fatal daily backup error
        }
      }
      if (
        result.modeExecuted === 'MARKET' &&
        ist.minutesOfDay >= NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN
      ) {
        schedulerState.lastEntryCheck0920DateIso = ist.dateIso;
      }
      if (
        result.modeExecuted === 'MARKET' &&
        ist.minutesOfDay >= NEWS_DESK_CONFIG.HARD_EXIT_MIN
      ) {
        schedulerState.lastHardExitDateIso = ist.dateIso;
      }
    } catch (err) {
      schedulerState.lastError = err instanceof Error ? err.message : 'Auto tick failed';
      lastErrorAtMs = Date.now();
      console.error('[NewsDeskAutoScheduler] Tick error (will auto-retry in 60s):', schedulerState.lastError);
    } finally {
      if (runningStartedAtMs === currentRunStart) {
        schedulerState.running = false;
        activeTickPromise = null;
        runningStartedAtMs = null;
      }
    }
  })();

  return activeTickPromise;
}

/**
 * Triggered automatically when a user opens the News tab (handles Cloud Run scale-to-zero wake-ups).
 * - If no tick has run since server boot or the scheduled interval is due, kicks off a single-flight refresh.
 * - Awaits up to maxWaitMs when stale/cold-booted so Cloud Run completes the fresh scan before throttling CPU
 *   and immediately returns newly approved stocks on the same request.
 */
/**
 * Arms a precision one-shot timer for 09:20:01 IST when the server is awake at 09:19 IST
 * (e.g., after Cloud Run keep-alive ping at 09:19 IST / 03:49 UTC) so the single-shot
 * 09:20:00–09:20:30 IST entry check fires reliably inside the 30-second grace window.
 */
function armPrecision0912LockTimerIfNeeded(nowUtcMs = Date.now()): void {
  if (lock0912Timer) return;
  const resolved = resolveAutoTickMode(nowUtcMs);
  if (resolved.mode === 'SKIPPED_NON_TRADING_DAY') return;
  const ist = getIstClock(nowUtcMs);
  const secOfDay = ist.minutesOfDay * 60 + ist.second;
  const armStartSec = (NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN - 2) * 60; // 09:10:00 IST
  const targetSec = NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN * 60 + 5; // 09:12:05 IST
  if (secOfDay >= armStartSec && secOfDay < targetSec) {
    const delayMs = Math.max(500, (targetSec - secOfDay) * 1000);
    lock0912Timer = setTimeout(() => {
      lock0912Timer = null;
      void runSingleFlightAutoTick(false);
    }, delayMs);
    lock0912Timer.unref?.();
  }
}

/**
 * Arms a precision one-shot timer for 09:15:02 IST right after the 09:14 Final Lock so
 * Static Entry Range tracking starts immediately at market open (zero 09:20 wait).
 */
function armPrecision0920TimerIfNeeded(nowUtcMs = Date.now()): void {
  if (entry0920Timer) return;
  const resolved = resolveAutoTickMode(nowUtcMs);
  if (resolved.mode === 'SKIPPED_NON_TRADING_DAY') return;
  const ist = getIstClock(nowUtcMs);
  if (schedulerState.lastEntryCheck0920DateIso === ist.dateIso) return;
  const secOfDay = ist.minutesOfDay * 60 + ist.second;
  const armStartSec = (NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN - 2) * 60; // 09:13:00 IST
  const targetSec = NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN * 60 + 2; // 09:15:02 IST
  if (secOfDay >= armStartSec && secOfDay < targetSec) {
    const delayMs = Math.max(500, (targetSec - secOfDay) * 1000);
    entry0920Timer = setTimeout(() => {
      entry0920Timer = null;
      void runSingleFlightAutoTick(false);
    }, delayMs);
    entry0920Timer.unref?.();
  }
}

export async function triggerWakeUpNewsRefreshIfStale(options?: {
  activeCallCount?: number;
  maxWaitMs?: number;
}): Promise<boolean> {
  const nowUtcMs = Date.now();
  armPrecision0912LockTimerIfNeeded(nowUtcMs);
  armPrecision0920TimerIfNeeded(nowUtcMs);
  const activeCount = options?.activeCallCount ?? 0;
  const maxWaitMs = options?.maxWaitMs ?? 10_000;

  const decision = shouldRunAutoNewsTickAt(nowUtcMs, schedulerState);
  const neverRanSinceBoot = schedulerState.lastRunAtMs === null;
  const emptyAndStale =
    activeCount === 0 &&
    (neverRanSinceBoot || nowUtcMs - (schedulerState.lastRunAtMs ?? 0) >= 3 * 60_000);

  if (!decision.shouldRun && !emptyAndStale) {
    return false;
  }

  const p = runSingleFlightAutoTick(emptyAndStale || neverRanSinceBoot);
  const shouldWait = maxWaitMs > 0 && (activeCount === 0 || neverRanSinceBoot || decision.shouldRun);
  if (shouldWait) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        p,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, maxWaitMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return true;
}

export function startNewsDeskAutoScheduler(options?: {
  warmupDelayMs?: number;
  checkIntervalMs?: number;
  onDailyBackup?: () => void;
  tickRunner?: (nowUtcMs: number) => Promise<NewsTickResult>;
}): void {
  if (schedulerState.started) return;
  schedulerState.started = true;

  const warmupDelayMs = options?.warmupDelayMs ?? 5_000;
  const checkIntervalMs = options?.checkIntervalMs ?? 60_000;
  registeredOnDailyBackup = options?.onDailyBackup;
  registeredRunner = options?.tickRunner
    ? (ts) => options.tickRunner!(ts)
    : (ts, mode) => runNewsTickV3({ mode, nowUtcMs: ts });

  warmupTimer = setTimeout(() => {
    const ts = Date.now();
    armPrecision0912LockTimerIfNeeded(ts);
    armPrecision0920TimerIfNeeded(ts);
    void runSingleFlightAutoTick(true);
  }, warmupDelayMs);
  warmupTimer.unref();

  coordinatorTimer = setInterval(() => {
    const ts = Date.now();
    armPrecision0912LockTimerIfNeeded(ts);
    armPrecision0920TimerIfNeeded(ts);
    void runSingleFlightAutoTick(false);
  }, checkIntervalMs);
  coordinatorTimer.unref();
}

export function stopNewsDeskAutoSchedulerForTest(): void {
  if (warmupTimer) {
    clearTimeout(warmupTimer);
    warmupTimer = null;
  }
  if (lock0912Timer) {
    clearTimeout(lock0912Timer);
    lock0912Timer = null;
  }
  if (entry0920Timer) {
    clearTimeout(entry0920Timer);
    entry0920Timer = null;
  }
  if (coordinatorTimer) {
    clearInterval(coordinatorTimer);
    coordinatorTimer = null;
  }
  activeTickPromise = null;
  runningStartedAtMs = null;
  lastErrorAtMs = null;
  registeredRunner = null;
  registeredOnDailyBackup = undefined;
  schedulerState.started = false;
  schedulerState.running = false;
  schedulerState.lastRunAtMs = null;
  schedulerState.lastRunStage = null;
  schedulerState.lastRunMode = null;
  schedulerState.lastEntryCheck0920DateIso = null;
  schedulerState.lastAuditDateIso = null;
  schedulerState.lastHardExitDateIso = null;
  schedulerState.lastError = null;
  schedulerState.totalRuns = 0;
}
