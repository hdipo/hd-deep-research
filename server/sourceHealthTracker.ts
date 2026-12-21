import { getIstClock, isNseTradingDay } from './newsDeskConfig.ts';

export type MarketDataSource = 'yahoo' | 'nse' | 'bse';
export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface SourceHealthMetrics {
  source: MarketDataSource;
  totalRequests: number;
  successCount: number;
  failureCount: number;
  rateLimitCount: number; // 401, 403, 429
  consecutiveFailures: number;
  lastStatusCode: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  circuitState: CircuitState;
  circuitOpenUntilMs: number | null;
  cooldownMs: number;
  circuitOpenCount: number;
  halfOpenProbeInFlight: boolean;
}

export interface SourceHealthSnapshot {
  checkedAt: string;
  criticalNewsLockWindowIst: boolean;
  sources: Record<MarketDataSource, SourceHealthMetrics>;
}

interface InternalSourceState extends SourceHealthMetrics {}

const RATE_LIMIT_STATUSES = new Set([401, 403, 429]);

function createInitialState(source: MarketDataSource): InternalSourceState {
  return {
    source,
    totalRequests: 0,
    successCount: 0,
    failureCount: 0,
    rateLimitCount: 0,
    consecutiveFailures: 0,
    lastStatusCode: null,
    lastError: null,
    lastLatencyMs: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    circuitState: 'CLOSED',
    circuitOpenUntilMs: null,
    cooldownMs: 0,
    circuitOpenCount: 0,
    halfOpenProbeInFlight: false,
  };
}

const sourceStates: Record<MarketDataSource, InternalSourceState> = {
  yahoo: createInitialState('yahoo'),
  nse: createInitialState('nse'),
  bse: createInitialState('bse'),
};

/**
 * Returns true during the critical News Desk morning execution lock window
 * (09:15–09:25 IST on NSE trading days) where a slow/throttled endpoint
 * must fail fast instead of blocking the 09:20:05 IST lock.
 */
export function isCriticalNewsLockWindowIst(nowMs: number = Date.now()): boolean {
  const ist = getIstClock(nowMs);
  if (!isNseTradingDay(ist.dateIso)) return false;
  return ist.minutesOfDay >= 9 * 60 + 15 && ist.minutesOfDay <= 9 * 60 + 25;
}

export function isRateLimitStatus(statusCode: number | null | undefined): boolean {
  return typeof statusCode === 'number' && RATE_LIMIT_STATUSES.has(statusCode);
}

/**
 * Computes bounded exponential backoff in ms. During 09:15–09:25 IST critical lock window,
 * throttled 401/403/429 responses return 0ms so the caller fails fast without stalling.
 */
export function computeRetryBackoffMs(
  attempt: number,
  statusCode: number | null | undefined,
  nowMs: number = Date.now()
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const criticalWindow = isCriticalNewsLockWindowIst(nowMs);
  if (criticalWindow) {
    if (isRateLimitStatus(statusCode)) return 0;
    return Math.min(350, 120 * Math.pow(2, safeAttempt));
  }
  if (isRateLimitStatus(statusCode)) {
    return Math.min(3500, 600 * Math.pow(2, safeAttempt));
  }
  return Math.min(2000, 300 * Math.pow(2, safeAttempt));
}

export function canAttemptSourceRequest(
  source: MarketDataSource,
  nowMs: number = Date.now()
): boolean {
  const st = sourceStates[source];
  if (st.circuitState === 'CLOSED') {
    return true;
  }
  if (st.circuitState === 'OPEN') {
    if (st.circuitOpenUntilMs !== null && nowMs >= st.circuitOpenUntilMs) {
      st.circuitState = 'HALF_OPEN';
      st.halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }
  // HALF_OPEN: allow only one concurrent probe at a time
  if (!st.halfOpenProbeInFlight) {
    st.halfOpenProbeInFlight = true;
    return true;
  }
  return false;
}

export function recordSourceSuccess(
  source: MarketDataSource,
  statusCode: number = 200,
  latencyMs: number | null = null,
  nowMs: number = Date.now()
): void {
  const st = sourceStates[source];
  st.totalRequests += 1;
  st.successCount += 1;
  st.consecutiveFailures = 0;
  st.lastStatusCode = statusCode;
  st.lastError = null;
  if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
    st.lastLatencyMs = Math.max(0, Math.round(latencyMs));
  }
  st.lastSuccessAt = new Date(nowMs).toISOString();
  st.circuitState = 'CLOSED';
  st.circuitOpenUntilMs = null;
  st.cooldownMs = 0;
  st.halfOpenProbeInFlight = false;
}

export function recordSourceFailure(
  source: MarketDataSource,
  statusCode: number | null = null,
  errorMessage?: string | null,
  latencyMs: number | null = null,
  nowMs: number = Date.now()
): void {
  const st = sourceStates[source];
  st.totalRequests += 1;
  st.failureCount += 1;
  st.consecutiveFailures += 1;
  st.lastStatusCode = statusCode;
  st.lastError = errorMessage ? String(errorMessage).slice(0, 180) : statusCode ? `HTTP ${statusCode}` : 'Network/Timeout error';
  if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
    st.lastLatencyMs = Math.max(0, Math.round(latencyMs));
  }
  st.lastFailureAt = new Date(nowMs).toISOString();
  st.halfOpenProbeInFlight = false;

  const rateLimited = isRateLimitStatus(statusCode);
  if (rateLimited) {
    st.rateLimitCount += 1;
  }

  const criticalWindow = isCriticalNewsLockWindowIst(nowMs);
  const threshold = criticalWindow
    ? rateLimited
      ? source === 'yahoo'
        ? 2
        : 1
      : 2
    : rateLimited
      ? 2
      : 3;

  const wasHalfOpen = st.circuitState === 'HALF_OPEN';
  if (wasHalfOpen || st.consecutiveFailures >= threshold) {
    st.circuitOpenCount += 1;
    const baseCooldown = criticalWindow ? 60_000 : 30_000;
    const expFactor = Math.pow(2, Math.min(3, Math.max(0, st.circuitOpenCount - 1)));
    const cooldownMs = Math.min(5 * 60_000, Math.round(baseCooldown * expFactor));
    st.circuitState = 'OPEN';
    st.cooldownMs = cooldownMs;
    st.circuitOpenUntilMs = nowMs + cooldownMs;
  }
}

export interface TrackedFetchOptions {
  timeoutMs?: number;
  retries?: number;
  bypassCircuit?: boolean;
  nowMsProvider?: () => number;
}

/**
 * Wraps fetch() with per-source circuit breaking, exponential backoff, and
 * 401/403/429/5xx health telemetry. Returns null immediately if the circuit is OPEN
 * or if all attempts fail due to network/timeout errors.
 * Note: HTTP 404 on a single ticker is NOT treated as an API outage.
 */
export async function trackedFetch(
  source: MarketDataSource,
  url: string,
  init: RequestInit = {},
  options: TrackedFetchOptions = {}
): Promise<Response | null> {
  const getNow = options.nowMsProvider ?? Date.now;
  const maxRetries = Math.max(0, options.retries ?? 0);
  const timeoutMs = Math.max(500, options.timeoutMs ?? 6000);

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const nowMs = getNow();
    if (!options.bypassCircuit && !canAttemptSourceRequest(source, nowMs)) {
      return null;
    }

    const started = Date.now();
    try {
      const res = await fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      });
      const latency = Date.now() - started;

      // 404/400 on a specific ticker symbol is a valid negative response, not a source outage
      if (res.ok || res.status === 404 || res.status === 400) {
        recordSourceSuccess(source, res.status, latency, getNow());
        return res;
      }

      recordSourceFailure(source, res.status, `HTTP ${res.status}`, latency, getNow());

      if (attempt < maxRetries) {
        const criticalWindow = isCriticalNewsLockWindowIst(getNow());
        if (criticalWindow && isRateLimitStatus(res.status)) {
          return res;
        }
        const waitMs = computeRetryBackoffMs(attempt, res.status, getNow());
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        continue;
      }

      return res;
    } catch (err) {
      const latency = Date.now() - started;
      const errMsg = err instanceof Error ? err.message : String(err);
      recordSourceFailure(source, null, errMsg, latency, getNow());

      if (attempt < maxRetries) {
        const waitMs = computeRetryBackoffMs(attempt, null, getNow());
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        continue;
      }
      return null;
    }
  }

  return null;
}

export function getSourceHealthSnapshot(nowMs: number = Date.now()): SourceHealthSnapshot {
  // Normalize expired OPEN windows for display without mutating probe state aggressively
  const cloneMetric = (s: MarketDataSource): SourceHealthMetrics => {
    const st = sourceStates[s];
    const effectiveState: CircuitState =
      st.circuitState === 'OPEN' && st.circuitOpenUntilMs !== null && nowMs >= st.circuitOpenUntilMs
        ? 'HALF_OPEN'
        : st.circuitState;
    return {
      ...st,
      circuitState: effectiveState,
    };
  };
  return {
    checkedAt: new Date(nowMs).toISOString(),
    criticalNewsLockWindowIst: isCriticalNewsLockWindowIst(nowMs),
    sources: {
      yahoo: cloneMetric('yahoo'),
      nse: cloneMetric('nse'),
      bse: cloneMetric('bse'),
    },
  };
}

export function resetSourceHealthForTest(): void {
  sourceStates.yahoo = createInitialState('yahoo');
  sourceStates.nse = createInitialState('nse');
  sourceStates.bse = createInitialState('bse');
}
