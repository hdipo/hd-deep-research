// ============================================================================
// PART 1 — PIPELINE STATUS & RISK FORMATTING HELPERS (Flag-Gated, Default OFF)
// Zero secrets exposed. All numeric thresholds come strictly from NEWS_DESK_CONFIG.
// ============================================================================

import {
  NEWS_DESK_CONFIG,
  getIstClock,
  type NewsDeskQuantConfig,
} from './newsDeskConfig.ts';
import type {
  NewsPipelineFunnel,
  NewsPipelineStatusSnapshot,
  NewsPipelineTopReject,
  NewsRejectRecord,
} from '../src/types.ts';

export interface NewsPipelineTelemetryState {
  tradeDate: string | null;
  lastIngestAtIso: string | null;
  newsFetchedCount: number | null;
  fetched: number | null;
  verified: number | null;
  scorePassed: number | null;
  pricedInPassed: number | null;
  liquidityPassed: number | null;
}

export function createEmptyPipelineTelemetry(): NewsPipelineTelemetryState {
  return {
    tradeDate: null,
    lastIngestAtIso: null,
    newsFetchedCount: null,
    fetched: null,
    verified: null,
    scorePassed: null,
    pricedInPassed: null,
    liquidityPassed: null,
  };
}

/**
 * Feature flag for PIPELINE STATUS panel (server-side).
 * Strictly defaults to OFF (false) unless explicitly enabled with 'true'.
 */
export function isPipelineStatusPanelEnabled(
  envValue: string | undefined = process.env.PIPELINE_STATUS_PANEL_ENABLED
): boolean {
  return String(envValue || '').trim().toLowerCase() === 'true';
}

/**
 * Normalizes -0 to 0 and guarantees a single sign (never "--2%").
 */
export function formatSingleSignPct(
  value: number,
  decimals = 1,
  includePlus = false
): string {
  if (!Number.isFinite(value)) return 'DATA NOT AVAILABLE';
  const normalized = Math.abs(value) < 0.0005 ? 0 : value;
  const fixed = Math.abs(normalized).toFixed(decimals);
  if (normalized < 0) return `-${fixed}%`;
  if (normalized > 0 && includePlus) return `+${fixed}%`;
  return `${fixed}%`;
}

/**
 * Formats a loss limit percentage with a single leading minus sign (e.g., "-2%").
 * Guards against double-minus even if a caller supplies a positive or negative number.
 */
export function formatSingleNegativeLimitPct(thresholdPct: number): string {
  const absVal = Math.abs(thresholdPct);
  const label = Number.isInteger(absVal) ? String(absVal) : absVal.toFixed(1);
  return `-${label}%`;
}

export function formatIstTimestampLabel(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const ist = getIstClock(ms);
  const hh = String(ist.hour).padStart(2, '0');
  const mm = String(ist.minute).padStart(2, '0');
  return `${ist.dateIso} ${hh}:${mm} IST`;
}

function normalizeRejectReasonBucket(rawReason: string): string {
  const cleaned = String(rawReason || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) return 'Unknown reject reason';
  // Collapse per-stock numeric variations into clean bucket labels while keeping real reason readable
  if (/^PRICED_IN:/i.test(cleaned)) return 'PRICED_IN: Pre-open/post-news move exceeded ATR guard';
  if (/^NEWS_IGNORED:/i.test(cleaned)) return 'NEWS_IGNORED: Price moved opposite to news';
  if (/Daily turnover/i.test(cleaned)) return 'Liquidity below minimum turnover threshold';
  if (/Score\s+[\d.]+\s*</i.test(cleaned) || /Score\s*</i.test(cleaned)) {
    return `Score below ${NEWS_DESK_CONFIG.MIN_NEWS_SCORE} threshold`;
  }
  if (/Outside morning news window/i.test(cleaned)) return 'Outside morning news window';
  if (/Duplicate news story|Duplicate stock\/story/i.test(cleaned)) {
    return 'Duplicate story or symbol already processed';
  }
  if (/Market Regime Guard/i.test(cleaned)) return 'Market Regime Guard (Nifty gap / India VIX)';
  if (/ASM\/GSM|T2T|circuit-locked/i.test(cleaned)) return 'Safety guard (ASM/GSM, T2T, or circuit-locked)';
  if (/SELL blocked on cash-only/i.test(cleaned)) return 'SELL blocked on cash-only (non-F&O) stock';
  if (/DATA_MISSING:/i.test(cleaned)) return cleaned.slice(0, 96);
  return cleaned.slice(0, 96);
}

export function aggregateTopRejectReasonsV1(
  rejects: ReadonlyArray<Pick<NewsRejectRecord, 'reason'>>,
  limit: number = NEWS_DESK_CONFIG.PIPELINE_TOP_REJECTS_LIMIT
): NewsPipelineTopReject[] {
  const counts = new Map<string, number>();
  for (const r of rejects) {
    const bucket = normalizeRejectReasonBucket(r.reason);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.reason.localeCompare(b.reason)))
    .slice(0, Math.max(1, limit));
}

export interface BuildPipelineStatusParams {
  telemetry: NewsPipelineTelemetryState;
  watchlistCount: number;
  rejects: ReadonlyArray<Pick<NewsRejectRecord, 'reason'>>;
  nowUtcMs?: number;
  cronSecretRaw?: string | undefined;
  config?: NewsDeskQuantConfig;
}

/**
 * Builds the real-data PIPELINE STATUS snapshot.
 * - Scheduler status is 'NOT RUNNING' when lastIngestAt is missing OR age >= PIPELINE_SCHEDULER_STALE_MIN (30m).
 * - cronSecretConfigured is strictly a boolean — NEVER includes or logs the secret value.
 */
export function buildPipelineStatusSnapshotV1(
  params: BuildPipelineStatusParams
): NewsPipelineStatusSnapshot {
  const cfg = params.config ?? NEWS_DESK_CONFIG;
  const nowUtcMs = params.nowUtcMs ?? Date.now();
  const lastIngestAt = params.telemetry.lastIngestAtIso;
  const lastIngestMs = lastIngestAt ? Date.parse(lastIngestAt) : NaN;

  let minutesSinceLastIngest: number | null = null;
  let schedulerStatus: 'OK' | 'NOT RUNNING' = 'NOT RUNNING';

  if (Number.isFinite(lastIngestMs)) {
    const diffMin = Math.max(0, Math.floor((nowUtcMs - lastIngestMs) / 60_000));
    minutesSinceLastIngest = diffMin;
    schedulerStatus = diffMin >= cfg.PIPELINE_SCHEDULER_STALE_MIN ? 'NOT RUNNING' : 'OK';
  }

  const funnel: NewsPipelineFunnel = {
    fetched: params.telemetry.fetched,
    verified: params.telemetry.verified,
    scorePassed: params.telemetry.scorePassed,
    pricedInPassed: params.telemetry.pricedInPassed,
    liquidityPassed: params.telemetry.liquidityPassed,
    watchlist: Math.max(0, params.watchlistCount),
  };

  return {
    lastIngestAt: Number.isFinite(lastIngestMs) ? lastIngestAt : null,
    lastIngestAtIst: formatIstTimestampLabel(Number.isFinite(lastIngestMs) ? lastIngestAt : null),
    minutesSinceLastIngest,
    schedulerStatus,
    schedulerStaleThresholdMin: cfg.PIPELINE_SCHEDULER_STALE_MIN,
    newsFetchedCount: params.telemetry.newsFetchedCount,
    funnel,
    topRejectReasons: aggregateTopRejectReasonsV1(params.rejects, cfg.PIPELINE_TOP_REJECTS_LIMIT),
    cronSecretConfigured: Boolean(String(params.cronSecretRaw || '').trim()),
  };
}
