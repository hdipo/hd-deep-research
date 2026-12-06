import { NEWS_DESK_CONFIG, getIstClock } from './newsDeskConfig.ts';
import { resolveAutoTickMode, runNewsTickV3, type NewsTickResult } from './newsScheduler.ts';

/**
 * Built-in 24/7 IST Auto-Scheduler for Intraday News Desk + Daily Backup.
 *
 * Eliminates any need for manual Force Tick or external cron setup:
 * - Warm-up tick runs automatically shortly after server boot.
 * - Coordinator checks every 1 minute on IST boundaries (all intervals from NEWS_DESK_CONFIG):
 *   - NIGHT_INGEST (15:30–08:44 IST, daily incl. weekends/holidays): every NIGHT_INGEST_INTERVAL_MIN (15m)
 *   - PRE_OPEN STAGE1 (08:45–09:10 IST, trading days): every MARKET_BAR_INTERVAL_MIN (5m) & on entry
 *   - PRE_OPEN STAGE2 (09:12–09:14 IST, trading days): every 1m (never misses 09:12 NSE equilibrium lock)
 *   - PRE_OPEN FALLBACK (09:16–09:19 IST, trading days): every 1m (never misses 09:16 fallback/cleanup)
 *   - MARKET (09:20–15:29 IST, trading days): every MARKET_BAR_INTERVAL_MIN (5m) + exact 15:15 hard exit
 *   - AUDIT (16:05–16:09 IST, trading days): once per trading day + triggers automatic daily backup
 */

export interface NewsAutoSchedulerState {
  started: boolean;
  running: boolean;
  lastRunAtMs: number | null;
  lastRunStage: string | null;
  lastRunMode: string | null;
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
  lastAuditDateIso: null,
  lastHardExitDateIso: null,
  lastError: null,
  totalRuns: 0,
};

let coordinatorTimer: ReturnType<typeof setInterval> | null = null;
let warmupTimer: ReturnType<typeof setTimeout> | null = null;

export function shouldRunAutoNewsTickAt(
  nowUtcMs: number,
  state: Pick<
    NewsAutoSchedulerState,
    'lastRunAtMs' | 'lastRunStage' | 'lastAuditDateIso' | 'lastHardExitDateIso'
  >
): AutoTickDecision {
  const ist = getIstClock(nowUtcMs);
  const resolved = resolveAutoTickMode(nowUtcMs);

  if (resolved.mode === 'SKIPPED_NON_TRADING_DAY') {
    return {
      shouldRun: false,
      mode: resolved.mode,
      stage: resolved.stage,
      reason: 'Daytime skipped on NSE weekend/holiday',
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

  // MARKET window (09:20–15:29 IST): 5m bar interval + guaranteed exact 15:15 IST hard exit
  if (resolved.mode === 'MARKET') {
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
    const marketIntervalMs = NEWS_DESK_CONFIG.MARKET_BAR_INTERVAL_MIN * 60_000;
    const due = state.lastRunStage !== resolved.stage || elapsedMs >= marketIntervalMs - 5_000;
    return {
      shouldRun: due,
      mode: resolved.mode,
      stage: resolved.stage,
      reason: due ? '5-minute market execution & live news tick due' : 'Market interval not yet elapsed',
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
  const runner =
    options?.tickRunner ?? ((nowUtcMs: number) => runNewsTickV3({ mode: 'AUTO', nowUtcMs }));

  const executeIfDue = async (forceInitial = false) => {
    if (schedulerState.running) return;
    const nowUtcMs = Date.now();
    const ist = getIstClock(nowUtcMs);
    const decision = forceInitial
      ? {
          ...resolveAutoTickMode(nowUtcMs),
          shouldRun: resolveAutoTickMode(nowUtcMs).mode !== 'SKIPPED_NON_TRADING_DAY',
          reason: 'Startup warm-up automatic tick',
        }
      : shouldRunAutoNewsTickAt(nowUtcMs, schedulerState);

    if (!decision.shouldRun) return;

    schedulerState.running = true;
    try {
      const result = await runner(nowUtcMs);
      schedulerState.lastRunAtMs = nowUtcMs;
      schedulerState.lastRunStage = result.stage || decision.stage;
      schedulerState.lastRunMode = result.modeExecuted || decision.mode;
      schedulerState.lastError = null;
      schedulerState.totalRuns += 1;

      if (result.modeExecuted === 'AUDIT') {
        schedulerState.lastAuditDateIso = ist.dateIso;
        try {
          options?.onDailyBackup?.();
        } catch {
          // Non-fatal daily backup error
        }
      }
      if (
        result.modeExecuted === 'MARKET' &&
        ist.minutesOfDay >= NEWS_DESK_CONFIG.HARD_EXIT_MIN
      ) {
        schedulerState.lastHardExitDateIso = ist.dateIso;
      }
    } catch (err) {
      schedulerState.lastError = err instanceof Error ? err.message : 'Auto tick failed';
      console.error('[NewsDeskAutoScheduler] Tick error:', schedulerState.lastError);
    } finally {
      schedulerState.running = false;
    }
  };

  warmupTimer = setTimeout(() => {
    void executeIfDue(true);
  }, warmupDelayMs);
  warmupTimer.unref();

  coordinatorTimer = setInterval(() => {
    void executeIfDue(false);
  }, checkIntervalMs);
  coordinatorTimer.unref();
}

export function stopNewsDeskAutoSchedulerForTest(): void {
  if (warmupTimer) {
    clearTimeout(warmupTimer);
    warmupTimer = null;
  }
  if (coordinatorTimer) {
    clearInterval(coordinatorTimer);
    coordinatorTimer = null;
  }
  schedulerState.started = false;
  schedulerState.running = false;
  schedulerState.lastRunAtMs = null;
  schedulerState.lastRunStage = null;
  schedulerState.lastRunMode = null;
  schedulerState.lastAuditDateIso = null;
  schedulerState.lastHardExitDateIso = null;
  schedulerState.lastError = null;
  schedulerState.totalRuns = 0;
}
