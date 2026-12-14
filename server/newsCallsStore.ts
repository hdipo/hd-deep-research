import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NEWS_DESK_CONFIG,
  getIstClock,
  isNseTradingDay,
  resolveNewsTradeDate,
} from './newsDeskConfig.ts';
import {
  buildLiveDocId,
  buildMorningDocId,
  computeDayRiskStateV3,
  computeExpiresAtIso,
  computeLedgerMetricsV3,
  getPipelineStageAtUtcMs,
} from './newsIntradayEngine.ts';
import {
  buildPipelineStatusSnapshotV1,
  createEmptyPipelineTelemetry,
  isPipelineStatusPanelEnabled,
  type NewsPipelineTelemetryState,
} from './newsPipelineStatus.ts';
import {
  CALL_REMOVED_CANCEL_ORDER_MESSAGE,
  classifyRejectReasonToWaitInfo,
  computeEntryOnlyLedgerMetricsV2,
  computeWaitExpiresAtIstV2,
  createEmptyDebugCounterRecordV2,
  filterActiveWaitItemsServerIstV2,
  filterEntryOnlyClosedLedgerV2,
  isEntryOnlyLedgerEnabled,
  isWaitList1DayEnabled,
  isWatchlistVisibleEnabled,
  makeNewsWaitDocId,
} from './newsLifecycleV2.ts';
import type {
  NewsDebugCounterRecord,
  NewsIntradayCall,
  NewsIntradayDeskResponse,
  NewsIntradayStatus,
  NewsMarketRegimeSnapshot,
  NewsPipelineStatusSnapshot,
  NewsRejectRecord,
  NewsIntradaySide,
  NewsWaitItem,
  NewsWaitReasonCode,
  NewsWaitStage,
} from '../src/types.ts';

/**
 * MASTER SPEC v3.1.1 — Persistent + Firestore-Mirrored News Intraday Store
 *
 * - Persists state atomically to data/news-v3-ledger.json so restarts never wipe
 *   overnight WATCHLIST / DRAFT / locked calls or 90-day ledger (auto-disabled
 *   during unit tests when clearNewsStoreV3ForTest() is invoked).
 * - ZERO in-process setInterval timers (driven strictly by Cloud Scheduler POST /api/tick
 *   and owner-only POST /api/owner/news/force-tick).
 * - Collections modeled 1:1 with Firestore:
 *     1. news_intraday_calls (Doc ID: {tradeDate}_{SYMBOL} or {tradeDate}_{SYMBOL}_LIVE)
 *     2. news_rejects        (90-day TTL on expiresAt)
 * - Once a call is locked (PENDING+), its entry, sl, target, risk, rr, tradeDate, symbol,
 *   source, and createdAt are strictly immutable.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const NEWS_V3_STORE_PATH = path.resolve(__dirname, '..', 'data', 'news-v3-ledger.json');
const NEWS_V3_STORE_BACKUP_PATH = path.resolve(__dirname, '..', 'data', 'news-v3-ledger.json.bak');

let diskPersistenceEnabled = process.env.NODE_ENV !== 'test';
let storeHydrated = false;

const TERMINAL_STATUSES = new Set<NewsIntradayStatus>([
  'TARGET_HIT',
  'SL_HIT',
  'NOT_TRIGGERED',
  'MISSED_MOVE',
  'OUT_OF_RANGE',
  'SL_TOUCHED_PRE_ENTRY',
  'TARGET_TOUCHED_PRE_ENTRY',
  'CIRCUIT_AT_ENTRY',
  'SKIPPED_CAP',
  'SKIPPED_KILL_SWITCH',
  'RR_FAILED_AT_ENTRY',
  'DATA_MISSING_AT_ENTRY',
  'CLOSED_1515',
]);

const LOCKED_OR_TERMINAL_STATUSES = new Set<NewsIntradayStatus>([
  'PENDING',
  'TRIGGERED',
  'TARGET_HIT',
  'SL_HIT',
  'NOT_TRIGGERED',
  'MISSED_MOVE',
  'OUT_OF_RANGE',
  'SL_TOUCHED_PRE_ENTRY',
  'TARGET_TOUCHED_PRE_ENTRY',
  'CIRCUIT_AT_ENTRY',
  'SKIPPED_CAP',
  'SKIPPED_KILL_SWITCH',
  'RR_FAILED_AT_ENTRY',
  'DATA_MISSING_AT_ENTRY',
  'CLOSED_1515',
]);

const callsById = new Map<string, NewsIntradayCall>();
const rejectsById = new Map<string, NewsRejectRecord>();
const waitItemsById = new Map<string, NewsWaitItem>();
const debugCountersByDate = new Map<string, NewsDebugCounterRecord>();

let lastTickAtIso: string | null = null;
let lastTickStage = 'IDLE';
let pipelineTelemetry: NewsPipelineTelemetryState = createEmptyPipelineTelemetry();
let marketRegimeSnapshot: NewsMarketRegimeSnapshot = {
  niftyGapPct: null,
  indiaVix: null,
  buyBlocked: false,
  sellHalfQty: false,
  note: 'Awaiting 09:20 IST market regime & 5m candle lock check.',
  checkedAt: '',
};

export function makeNewsCallDocId(
  tradeDate: string,
  symbol: string,
  source: 'MORNING' | 'LIVE'
): string {
  return source === 'LIVE'
    ? buildLiveDocId(tradeDate, symbol)
    : buildMorningDocId(tradeDate, symbol);
}

export function computeExpiresAt90Days(createdAtMs: number): string {
  return computeExpiresAtIso(new Date(createdAtMs).toISOString(), NEWS_DESK_CONFIG.RETENTION_DAYS);
}

export function isTerminalNewsStatus(status: NewsIntradayStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

function hydrateNewsStoreFromDiskOnce(): void {
  if (storeHydrated) return;
  storeHydrated = true;
  if (!diskPersistenceEnabled) return;
  try {
    if (fs.existsSync(NEWS_V3_STORE_PATH)) {
      const raw = fs.readFileSync(NEWS_V3_STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as {
        calls?: NewsIntradayCall[];
        rejects?: NewsRejectRecord[];
        waitItems?: NewsWaitItem[];
        debugCounters?: NewsDebugCounterRecord[];
        lastTickAtIso?: string | null;
        lastTickStage?: string;
        marketRegimeSnapshot?: NewsMarketRegimeSnapshot;
        pipelineTelemetry?: Partial<NewsPipelineTelemetryState>;
      };
      if (Array.isArray(parsed.calls)) {
        for (const c of parsed.calls) {
          if (c && typeof c.id === 'string' && c.id) {
            callsById.set(c.id, c);
          }
        }
      }
      if (Array.isArray(parsed.rejects)) {
        for (const r of parsed.rejects) {
          if (r && typeof r.id === 'string' && r.id) {
            rejectsById.set(r.id, r);
          }
        }
      }
      if (Array.isArray(parsed.waitItems)) {
        for (const w of parsed.waitItems) {
          if (w && typeof w.id === 'string' && w.id) {
            waitItemsById.set(w.id, w);
          }
        }
      }
      if (Array.isArray(parsed.debugCounters)) {
        for (const d of parsed.debugCounters) {
          if (d && typeof d.tradeDate === 'string' && d.tradeDate) {
            debugCountersByDate.set(d.tradeDate, d);
          }
        }
      }
      if (typeof parsed.lastTickAtIso === 'string') lastTickAtIso = parsed.lastTickAtIso;
      if (typeof parsed.lastTickStage === 'string' && parsed.lastTickStage) {
        lastTickStage = parsed.lastTickStage;
      }
      if (parsed.marketRegimeSnapshot && typeof parsed.marketRegimeSnapshot === 'object') {
        marketRegimeSnapshot = { ...marketRegimeSnapshot, ...parsed.marketRegimeSnapshot };
      }
      if (parsed.pipelineTelemetry && typeof parsed.pipelineTelemetry === 'object') {
        pipelineTelemetry = { ...createEmptyPipelineTelemetry(), ...parsed.pipelineTelemetry };
      }
    }
  } catch {
    // Ignore corrupted or unreadable primary cache; fall through to backup recovery
  }

  // Self-heal: recover any locked/terminal calls from .bak if primary ledger lost them on restart
  try {
    if (fs.existsSync(NEWS_V3_STORE_BACKUP_PATH)) {
      const bakRaw = fs.readFileSync(NEWS_V3_STORE_BACKUP_PATH, 'utf-8');
      const bakParsed = JSON.parse(bakRaw) as { calls?: NewsIntradayCall[] };
      if (Array.isArray(bakParsed.calls)) {
        for (const c of bakParsed.calls) {
          if (
            !c ||
            typeof c.id !== 'string' ||
            !c.id ||
            !LOCKED_OR_TERMINAL_STATUSES.has(c.status) ||
            typeof c.entry !== 'number' ||
            typeof c.sl !== 'number' ||
            typeof c.target !== 'number'
          ) {
            continue;
          }
          const existing = callsById.get(c.id);
          if (!existing || existing.status === 'WATCHLIST' || existing.status === 'DRAFT') {
            callsById.set(c.id, c);
          }
        }
      }
    }
  } catch {
    // Best-effort backup recovery
  }
}

export function reloadNewsStoreV3FromDisk(): void {
  callsById.clear();
  rejectsById.clear();
  waitItemsById.clear();
  debugCountersByDate.clear();
  lastTickAtIso = null;
  lastTickStage = 'IDLE';
  pipelineTelemetry = createEmptyPipelineTelemetry();
  storeHydrated = false;
  hydrateNewsStoreFromDiskOnce();
}

let persistDirty = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
const MAX_STORED_REJECTS = 350;
const MAX_STORED_WAIT_ITEMS = 200;

function trimMapToLimit<K, V>(map: Map<K, V>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function flushNewsStoreToDisk(force = false): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!diskPersistenceEnabled) {
    persistDirty = false;
    return;
  }
  if (!force && !persistDirty) return;
  persistDirty = false;
  try {
    const dir = path.dirname(NEWS_V3_STORE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    trimMapToLimit(rejectsById, MAX_STORED_REJECTS);
    trimMapToLimit(waitItemsById, MAX_STORED_WAIT_ITEMS);
    const payload = JSON.stringify({
      version: NEWS_DESK_CONFIG.SPEC_VERSION,
      updatedAt: new Date().toISOString(),
      lastTickAtIso,
      lastTickStage,
      marketRegimeSnapshot,
      pipelineTelemetry,
      calls: Array.from(callsById.values()),
      rejects: Array.from(rejectsById.values()),
      waitItems: Array.from(waitItemsById.values()),
      debugCounters: Array.from(debugCountersByDate.values()).slice(-30),
    });
    const tmpPath = `${NEWS_V3_STORE_PATH}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, payload, 'utf-8');
    fs.renameSync(tmpPath, NEWS_V3_STORE_PATH);

    // Keep a secondary .bak whenever locked/terminal calls exist so restarts never wipe locked history
    const hasLockedOrTerminal = Array.from(callsById.values()).some((c) =>
      LOCKED_OR_TERMINAL_STATUSES.has(c.status)
    );
    if (hasLockedOrTerminal || !fs.existsSync(NEWS_V3_STORE_BACKUP_PATH)) {
      const bakTmpPath = `${NEWS_V3_STORE_BACKUP_PATH}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(bakTmpPath, payload, 'utf-8');
      fs.renameSync(bakTmpPath, NEWS_V3_STORE_BACKUP_PATH);
    }
  } catch {
    // Best-effort atomic disk snapshot
  }
}

function schedulePersistNewsStoreToDisk(): void {
  if (!diskPersistenceEnabled) return;
  persistDirty = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushNewsStoreToDisk(false);
  }, 250);
  persistTimer.unref?.();
}

function persistNewsStoreToDisk(): void {
  if (!diskPersistenceEnabled) return;
  persistDirty = true;
  flushNewsStoreToDisk(true);
}

hydrateNewsStoreFromDiskOnce();

export function setMarketRegimeSnapshotV3(snapshot: NewsMarketRegimeSnapshot): void {
  hydrateNewsStoreFromDiskOnce();
  marketRegimeSnapshot = { ...snapshot };
  persistNewsStoreToDisk();
}

export function getMarketRegimeSnapshotV3(): NewsMarketRegimeSnapshot {
  hydrateNewsStoreFromDiskOnce();
  return { ...marketRegimeSnapshot };
}

export function recordNewsTickMetaV3(stage: string, nowUtcMs = Date.now()): void {
  hydrateNewsStoreFromDiskOnce();
  lastTickAtIso = new Date(nowUtcMs).toISOString();
  lastTickStage = stage;
  persistNewsStoreToDisk();
}

export function recordNewsPipelineTelemetryV1(patch: {
  tradeDate: string;
  nowUtcMs?: number;
  isIngestRun?: boolean;
  fetched?: number;
  verified?: number;
  scorePassed?: number;
  pricedInPassed?: number;
  liquidityPassed?: number;
}): void {
  hydrateNewsStoreFromDiskOnce();
  const nowIso = new Date(patch.nowUtcMs ?? Date.now()).toISOString();
  const sameTradeDate = pipelineTelemetry.tradeDate === patch.tradeDate;
  const base = sameTradeDate ? { ...pipelineTelemetry } : createEmptyPipelineTelemetry();
  base.tradeDate = patch.tradeDate;
  if (patch.isIngestRun) {
    base.lastIngestAtIso = nowIso;
  }
  if (typeof patch.fetched === 'number') {
    base.newsFetchedCount = patch.fetched;
    base.fetched = patch.fetched;
  }
  if (typeof patch.verified === 'number') {
    base.verified = patch.verified;
  }
  if (typeof patch.scorePassed === 'number') {
    base.scorePassed = patch.scorePassed;
  }
  if (typeof patch.pricedInPassed === 'number') {
    base.pricedInPassed = patch.pricedInPassed;
  }
  if (typeof patch.liquidityPassed === 'number') {
    base.liquidityPassed = patch.liquidityPassed;
  }
  pipelineTelemetry = base;
  schedulePersistNewsStoreToDisk();
}

export function hasIngestedForTradeDateV3(tradeDate: string): boolean {
  hydrateNewsStoreFromDiskOnce();
  return pipelineTelemetry.tradeDate === tradeDate && Boolean(pipelineTelemetry.lastIngestAtIso);
}

export function getPipelineStatusSnapshotV3(params?: {
  nowUtcMs?: number;
  cronSecretRaw?: string | undefined;
}): NewsPipelineStatusSnapshot {
  hydrateNewsStoreFromDiskOnce();
  const nowUtcMs = params?.nowUtcMs ?? Date.now();
  const activeTradeDate = resolveNewsTradeDate(nowUtcMs);
  const tradeDateCalls = listCallsForTradeDateV3(activeTradeDate, 'MORNING');
  const watchlistCount = tradeDateCalls.filter(
    (c) => c.status === 'WATCHLIST' || c.status === 'DRAFT' || c.status === 'PENDING' || c.status === 'TRIGGERED'
  ).length;
  const tradeDateRejects = listRejectsV3(activeTradeDate);
  const effectiveTelemetry: NewsPipelineTelemetryState =
    pipelineTelemetry.tradeDate === activeTradeDate
      ? pipelineTelemetry
      : {
          ...createEmptyPipelineTelemetry(),
          lastIngestAtIso: pipelineTelemetry.lastIngestAtIso,
        };

  return buildPipelineStatusSnapshotV1({
    telemetry: effectiveTelemetry,
    watchlistCount,
    rejects: tradeDateRejects,
    nowUtcMs,
    cronSecretRaw: params && 'cronSecretRaw' in params ? params.cronSecretRaw : process.env.CRON_SECRET,
  });
}

export function recordDebugCounterDeltaV2(params: {
  tradeDate: string;
  nowUtcMs?: number;
  newsAayiDelta?: number;
  callBaniDelta?: number;
  entryHuiDelta?: number;
  reasonCode?: NewsWaitReasonCode;
}): NewsDebugCounterRecord {
  hydrateNewsStoreFromDiskOnce();
  const nowMs = params.nowUtcMs ?? Date.now();
  const existing =
    debugCountersByDate.get(params.tradeDate) ??
    createEmptyDebugCounterRecordV2(params.tradeDate, nowMs);
  const next: NewsDebugCounterRecord = {
    ...existing,
    newsAayi: existing.newsAayi + (params.newsAayiDelta ?? 0),
    callBani: existing.callBani + (params.callBaniDelta ?? 0),
    entryHui: existing.entryHui + (params.entryHuiDelta ?? 0),
    kaaranWiseGinti: { ...existing.kaaranWiseGinti },
    updatedAt: new Date(nowMs).toISOString(),
  };
  if (params.reasonCode) {
    next.kaaranWiseGinti[params.reasonCode] = (next.kaaranWiseGinti[params.reasonCode] ?? 0) + 1;
  }
  debugCountersByDate.set(params.tradeDate, next);
  schedulePersistNewsStoreToDisk();
  return { ...next, kaaranWiseGinti: { ...next.kaaranWiseGinti } };
}

export function getDebugCountersV2(nowUtcMs = Date.now()): NewsDebugCounterRecord[] {
  hydrateNewsStoreFromDiskOnce();
  const out: NewsDebugCounterRecord[] = [];
  for (const rec of debugCountersByDate.values()) {
    const expMs = Date.parse(rec.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowUtcMs) continue;
    out.push({ ...rec, kaaranWiseGinti: { ...rec.kaaranWiseGinti } });
  }
  return out.sort((a, b) => b.tradeDate.localeCompare(a.tradeDate));
}

export function recordWaitItemV2(params: {
  tradeDate: string;
  symbol: string;
  companyName?: string;
  side?: NewsIntradaySide | 'NEUTRAL';
  news: string;
  newsSource?: string;
  newsTime?: string | null;
  filterTime?: string | null;
  stage: NewsWaitStage;
  rawReason: string;
  score?: number | null;
  nowUtcMs?: number;
  customHolidays?: ReadonlySet<string>;
  onCalendarAlert?: (message: string) => void;
}): NewsWaitItem {
  hydrateNewsStoreFromDiskOnce();
  const nowMs = params.nowUtcMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const id = makeNewsWaitDocId(params.tradeDate, params.symbol);
  const cleanSym =
    String(params.symbol || 'UNKNOWN')
      .trim()
      .toUpperCase()
      .replace(/\.(NS|BO)$/i, '')
      .replace(/[^A-Z0-9&-]/g, '') || 'UNKNOWN';

  const { reasonCode, reasonText } = classifyRejectReasonToWaitInfo(params.rawReason);
  const exp = computeWaitExpiresAtIstV2({
    tradeDate: params.tradeDate,
    stage: params.stage,
    removedAtMs: nowMs,
    customHolidays: params.customHolidays,
    onCalendarAlert: params.onCalendarAlert,
  });

  const isPostLockOrEntryRemoval =
    params.stage === 'STAGE2' ||
    params.stage === 'FALLBACK_0916' ||
    params.stage === 'ENTRY_WINDOW' ||
    params.stage === 'LIVE';

  const item: NewsWaitItem = {
    id,
    tradeDate: params.tradeDate,
    symbol: cleanSym,
    companyName: params.companyName,
    side: params.side ?? 'NEUTRAL',
    news: String(params.news || 'Skipped news item').trim().slice(0, 300),
    newsSource: params.newsSource ? String(params.newsSource).trim().slice(0, 100) : undefined,
    newsTime: params.newsTime || nowIso,
    filterTime: params.filterTime || nowIso,
    removedAt: nowIso,
    reasonCode,
    reasonText,
    stage: params.stage,
    score: typeof params.score === 'number' && Number.isFinite(params.score) ? params.score : null,
    expiresAt: exp.expiresAtIso,
    removalNotice: isPostLockOrEntryRemoval ? CALL_REMOVED_CANCEL_ORDER_MESSAGE : undefined,
  };

  waitItemsById.set(id, item);
  trimMapToLimit(waitItemsById, MAX_STORED_WAIT_ITEMS);
  recordDebugCounterDeltaV2({
    tradeDate: params.tradeDate,
    nowUtcMs: nowMs,
    reasonCode,
  });
  schedulePersistNewsStoreToDisk();
  return { ...item };
}

export function listActiveWaitItemsV2(nowUtcMs = Date.now()): NewsWaitItem[] {
  hydrateNewsStoreFromDiskOnce();
  return filterActiveWaitItemsServerIstV2(Array.from(waitItemsById.values()), nowUtcMs).map((w) => ({
    ...w,
  }));
}

export function getCallByIdV3(id: string): NewsIntradayCall | null {
  hydrateNewsStoreFromDiskOnce();
  const found = callsById.get(id);
  return found ? { ...found } : null;
}

export function upsertNewsCallV3(next: NewsIntradayCall): NewsIntradayCall {
  hydrateNewsStoreFromDiskOnce();
  const existing = callsById.get(next.id);
  if (!existing) {
    const saved = { ...next };
    callsById.set(saved.id, saved);
    persistNewsStoreToDisk();
    return { ...saved };
  }

  // Enforce terminal immutability
  if (TERMINAL_STATUSES.has(existing.status)) {
    return { ...existing };
  }

  // Enforce STRICT locked-level immutability once status is PENDING+:
  // Entry, Entry Range (entryMin/entryMax), SL, Target, Risk, and R:R NEVER change once locked!
  if (LOCKED_OR_TERMINAL_STATUSES.has(existing.status)) {
    const merged: NewsIntradayCall = {
      ...existing,
      status: next.status,
      statusReason: next.statusReason ?? existing.statusReason,
      triggeredAt: next.triggeredAt ?? existing.triggeredAt,
      triggerPrice: next.triggerPrice ?? existing.triggerPrice,
      liveLtp: next.liveLtp !== undefined ? next.liveLtp : existing.liveLtp,
      exitTime: next.exitTime ?? existing.exitTime,
      exitPrice: next.exitPrice ?? existing.exitPrice,
      grossR: next.grossR ?? existing.grossR,
      netR: next.netR ?? existing.netR,
      outcome: next.outcome ?? existing.outcome,
      updatedAt: next.updatedAt,
    };
    callsById.set(merged.id, merged);
    persistNewsStoreToDisk();
    return { ...merged };
  }

  // WATCHLIST / DRAFT -> allow promotion to DRAFT or lock to PENDING with levels & rank
  const merged: NewsIntradayCall = {
    ...existing,
    ...next,
    id: existing.id,
    tradeDate: existing.tradeDate,
    symbol: existing.symbol,
    source: existing.source,
    createdAt: existing.createdAt,
    expiresAt: existing.expiresAt,
  };
  callsById.set(merged.id, merged);
  if (merged.status === 'PENDING' || merged.status === 'TRIGGERED') {
    waitItemsById.delete(makeNewsWaitDocId(merged.tradeDate, merged.symbol));
  }
  persistNewsStoreToDisk();
  return { ...merged };
}

/**
 * Monotonic re-hydration after stateless container wake-up:
 * Restores already-locked (PENDING / TRIGGERED / terminal) calls from client/cloud vault
 * ONLY when server has no locked/terminal call for that ID yet (missing or WATCHLIST/DRAFT),
 * or advances PENDING -> TRIGGERED -> terminal while ALWAYS preserving original Entry/SL/Target.
 */
export function rehydrateLockedNewsCallsV3(calls: NewsIntradayCall[]): number {
  hydrateNewsStoreFromDiskOnce();
  if (!Array.isArray(calls) || calls.length === 0) return 0;

  let restored = 0;
  for (const incoming of calls) {
    if (
      !incoming ||
      typeof incoming.id !== 'string' ||
      !incoming.id ||
      typeof incoming.symbol !== 'string' ||
      !incoming.symbol ||
      typeof incoming.tradeDate !== 'string' ||
      !incoming.tradeDate ||
      !LOCKED_OR_TERMINAL_STATUSES.has(incoming.status) ||
      typeof incoming.entry !== 'number' ||
      typeof incoming.sl !== 'number' ||
      typeof incoming.target !== 'number'
    ) {
      continue;
    }

    const existing = callsById.get(incoming.id);
    // Never overwrite an already-terminal server record (only backfill missing exitTime if absent)
    if (existing && TERMINAL_STATUSES.has(existing.status)) {
      if (!existing.exitTime && incoming.exitTime) {
        callsById.set(incoming.id, { ...existing, exitTime: incoming.exitTime });
        restored += 1;
      }
      continue;
    }

    if (!existing || existing.status === 'WATCHLIST' || existing.status === 'DRAFT') {
      callsById.set(incoming.id, { ...incoming });
      waitItemsById.delete(makeNewsWaitDocId(incoming.tradeDate, incoming.symbol));
      restored += 1;
      continue;
    }

    // Both existing & incoming are locked: keep the EARLIER-locked levels (by createdAt/updatedAt) if different,
    // and never regress TRIGGERED -> PENDING or terminal -> non-terminal.
    const existingRank = TERMINAL_STATUSES.has(existing.status)
      ? 3
      : existing.status === 'TRIGGERED'
        ? 2
        : 1;
    const incomingRank = TERMINAL_STATUSES.has(incoming.status)
      ? 3
      : incoming.status === 'TRIGGERED'
        ? 2
        : 1;
    if (incomingRank > existingRank) {
      callsById.set(incoming.id, {
        ...existing,
        status: incoming.status,
        statusReason: incoming.statusReason ?? existing.statusReason,
        triggeredAt: incoming.triggeredAt ?? existing.triggeredAt,
        triggerPrice: incoming.triggerPrice ?? existing.triggerPrice,
        exitTime: incoming.exitTime ?? existing.exitTime,
        exitPrice: incoming.exitPrice ?? existing.exitPrice,
        grossR: incoming.grossR ?? existing.grossR,
        netR: incoming.netR ?? existing.netR,
        outcome: incoming.outcome ?? existing.outcome,
        updatedAt: incoming.updatedAt || existing.updatedAt,
      });
      restored += 1;
    }
  }

  if (restored > 0) {
    persistNewsStoreToDisk();
  }
  return restored;
}

export function deleteUnlockedCallV3(id: string): boolean {
  hydrateNewsStoreFromDiskOnce();
  const existing = callsById.get(id);
  if (!existing) return false;
  if (existing.status !== 'WATCHLIST' && existing.status !== 'DRAFT') {
    return false;
  }
  const deleted = callsById.delete(id);
  if (deleted) persistNewsStoreToDisk();
  return deleted;
}

export function logRejectV3(params: {
  tradeDate: string;
  symbol: string;
  companyName?: string;
  side?: NewsIntradaySide | 'NEUTRAL';
  score?: number | null;
  source: 'MORNING' | 'LIVE';
  stage: NewsRejectRecord['stage'];
  newsTitle: string;
  newsSource: string;
  newsTime?: string | null;
  filterTime?: string | null;
  reason: string;
  nowUtcMs?: number;
}): NewsRejectRecord {
  const nowMs = params.nowUtcMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cleanSym =
    (params.symbol || 'UNKNOWN').trim().toUpperCase().replace(/[^A-Z0-9&-]/g, '') || 'UNKNOWN';
  const hash = crypto
    .createHash('sha1')
    .update(`${params.tradeDate}|${cleanSym}|${params.stage}|${params.newsTitle.slice(0, 80)}`)
    .digest('hex')
    .slice(0, 8);
  const id = `rej_${params.tradeDate.replace(/-/g, '')}_${cleanSym.slice(0, 14)}_${hash}`;

  const rec: NewsRejectRecord = {
    id,
    tradeDate: params.tradeDate,
    symbol: cleanSym,
    source: params.source,
    stage: params.stage,
    newsTitle: params.newsTitle.trim().slice(0, 300) || 'Skipped news item',
    newsSource: params.newsSource.trim().slice(0, 100) || 'Unknown',
    newsTime: params.newsTime || nowIso,
    filterTime: params.filterTime || nowIso,
    reason: params.reason.trim().slice(0, 300),
    createdAt: nowIso,
    expiresAt: computeExpiresAt90Days(nowMs),
  };

  rejectsById.set(rec.id, rec);

  // Part 2: Mirror into news_wait_1d ({tradeDate}_{SYMBOL}) if not already an active locked call
  const morningCallId = makeNewsCallDocId(params.tradeDate, cleanSym, 'MORNING');
  const existingMorning = callsById.get(morningCallId);
  const isAlreadyActiveLocked =
    existingMorning &&
    (existingMorning.status === 'PENDING' || existingMorning.status === 'TRIGGERED');
  if (!isAlreadyActiveLocked && cleanSym !== 'UNKNOWN') {
    recordWaitItemV2({
      tradeDate: params.tradeDate,
      symbol: cleanSym,
      companyName: params.companyName,
      side: params.side ?? 'NEUTRAL',
      news: rec.newsTitle,
      newsSource: rec.newsSource,
      newsTime: rec.newsTime,
      filterTime: rec.filterTime,
      stage: params.stage,
      rawReason: rec.reason,
      score: params.score ?? null,
      nowUtcMs: nowMs,
    });
  } else {
    trimMapToLimit(rejectsById, MAX_STORED_REJECTS);
    schedulePersistNewsStoreToDisk();
  }
  return { ...rec };
}

export function moveUnlockedCallToRejectsV3(
  callId: string,
  stage: NewsRejectRecord['stage'],
  reason: string,
  nowUtcMs = Date.now()
): NewsRejectRecord | null {
  hydrateNewsStoreFromDiskOnce();
  const existing = callsById.get(callId);
  if (!existing) return null;
  if (existing.status !== 'WATCHLIST' && existing.status !== 'DRAFT') {
    return null;
  }
  const rec = logRejectV3({
    tradeDate: existing.tradeDate,
    symbol: existing.symbol,
    companyName: existing.companyName,
    side: existing.side,
    score: existing.score,
    source: existing.source,
    stage,
    newsTitle: existing.newsTitle,
    newsSource: existing.newsSource,
    newsTime: existing.newsTime,
    filterTime: existing.filterTime,
    reason,
    nowUtcMs,
  });
  callsById.delete(callId);
  persistNewsStoreToDisk();
  return rec;
}

export function listAllCallsV3(): NewsIntradayCall[] {
  hydrateNewsStoreFromDiskOnce();
  return Array.from(callsById.values()).map((c) => ({ ...c }));
}

export function listCallsForTradeDateV3(
  tradeDate: string,
  source?: 'MORNING' | 'LIVE'
): NewsIntradayCall[] {
  hydrateNewsStoreFromDiskOnce();
  const out: NewsIntradayCall[] = [];
  for (const c of callsById.values()) {
    if (c.tradeDate !== tradeDate) continue;
    if (source && c.source !== source) continue;
    out.push({ ...c });
  }
  return out;
}

export function listRejectsV3(tradeDate?: string): NewsRejectRecord[] {
  hydrateNewsStoreFromDiskOnce();
  const out: NewsRejectRecord[] = [];
  for (const r of rejectsById.values()) {
    if (tradeDate && r.tradeDate !== tradeDate) continue;
    out.push({ ...r });
  }
  return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function pruneExpiredNewsRecordsV3(nowUtcMs = Date.now()): {
  removedCalls: number;
  removedRejects: number;
} {
  hydrateNewsStoreFromDiskOnce();
  let removedCalls = 0;
  let removedRejects = 0;

  for (const [id, c] of callsById.entries()) {
    const expMs = Date.parse(c.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowUtcMs) {
      callsById.delete(id);
      removedCalls += 1;
    }
  }

  for (const [id, r] of rejectsById.entries()) {
    const expMs = Date.parse(r.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowUtcMs) {
      rejectsById.delete(id);
      removedRejects += 1;
    }
  }

  let removedWaitOrDebug = 0;
  for (const [id, w] of waitItemsById.entries()) {
    const expMs = Date.parse(w.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowUtcMs) {
      waitItemsById.delete(id);
      removedWaitOrDebug += 1;
    }
  }
  for (const [dateKey, d] of debugCountersByDate.entries()) {
    const expMs = Date.parse(d.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowUtcMs) {
      debugCountersByDate.delete(dateKey);
      removedWaitOrDebug += 1;
    }
  }

  if (removedCalls > 0 || removedRejects > 0 || removedWaitOrDebug > 0) {
    schedulePersistNewsStoreToDisk();
  }
  return { removedCalls, removedRejects };
}

export function clearNewsStoreV3ForTest(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  persistDirty = false;
  diskPersistenceEnabled = false;
  storeHydrated = true;
  callsById.clear();
  rejectsById.clear();
  waitItemsById.clear();
  debugCountersByDate.clear();
  lastTickAtIso = null;
  lastTickStage = 'IDLE';
  pipelineTelemetry = createEmptyPipelineTelemetry();
  marketRegimeSnapshot = {
    niftyGapPct: null,
    indiaVix: null,
    buyBlocked: false,
    sellHalfQty: false,
    note: 'Awaiting 09:20 IST market regime & 5m candle lock check.',
    checkedAt: '',
  };
}

function sortActiveCalls(calls: NewsIntradayCall[]): NewsIntradayCall[] {
  return [...calls].sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (b.score !== a.score) return b.score - a.score;
    return Date.parse(b.newsTime) - Date.parse(a.newsTime);
  });
}

function formatServerTimeIst(nowUtcMs: number): string {
  const ist = getIstClock(nowUtcMs);
  const hh = String(ist.hour).padStart(2, '0');
  const mm = String(ist.minute).padStart(2, '0');
  return `${ist.dateIso} ${hh}:${mm} IST`;
}

export function getNewsDeskResponseV3(params?: {
  nowUtcMs?: number;
  capital?: number;
  riskPct?: number;
}): NewsIntradayDeskResponse {
  const nowUtcMs = params?.nowUtcMs ?? Date.now();
  pruneExpiredNewsRecordsV3(nowUtcMs);

  const ist = getIstClock(nowUtcMs);
  const activeTradeDate = resolveNewsTradeDate(nowUtcMs);
  const allCalls = listAllCallsV3();

  // Today's Morning calls: NEVER show DRAFT in UI!
  // Post-15:30 IST safeguard: activeTradeDate rolls over to the next trading day at 15:30 IST,
  // so keep any still-open (PENDING/TRIGGERED) call from today's IST date visible AND keep
  // today's locked/finalized Morning calls visible until next trading day's watchlist forms.
  const activeDateMorning = allCalls.filter(
    (c) =>
      c.source === 'MORNING' &&
      c.tradeDate === activeTradeDate &&
      c.status !== 'DRAFT'
  );
  const postMarketSameDayMorning =
    ist.dateIso < activeTradeDate
      ? allCalls.filter((c) => {
          if (c.source !== 'MORNING' || c.tradeDate !== ist.dateIso) return false;
          if (c.status === 'PENDING' || c.status === 'TRIGGERED') return true;
          return activeDateMorning.length === 0 && LOCKED_OR_TERMINAL_STATUSES.has(c.status);
        })
      : [];
  const todayMorning = sortActiveCalls([...activeDateMorning, ...postMarketSameDayMorning]);

  // Today's Live News calls (disabled when LIVE_NEWS_ENABLED=false in v3.2)
  const activeDateLive = NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED
    ? allCalls.filter(
        (c) =>
          c.source === 'LIVE' &&
          c.tradeDate === activeTradeDate &&
          c.status !== 'DRAFT'
      )
    : [];
  const postMarketSameDayLive =
    NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED && ist.dateIso < activeTradeDate
      ? allCalls.filter((c) => {
          if (c.source !== 'LIVE' || c.tradeDate !== ist.dateIso) return false;
          if (c.status === 'PENDING' || c.status === 'TRIGGERED') return true;
          return activeDateLive.length === 0 && LOCKED_OR_TERMINAL_STATUSES.has(c.status);
        })
      : [];
  const todayLive = sortActiveCalls([...activeDateLive, ...postMarketSameDayLive]);

  // Closed 90-day ledger:
  // - Flag ENTRY_ONLY_LEDGER_ENABLED ON => ONLY triggered calls with final status (TARGET_HIT, SL_HIT, CLOSED_1515)
  // - Flag OFF => all terminal records (win rate strictly from TARGET_HIT, SL_HIT, CLOSED_1515; skips counted separately)
  const entryOnlyLedgerOn = isEntryOnlyLedgerEnabled();
  const closed = entryOnlyLedgerOn
    ? filterEntryOnlyClosedLedgerV2(allCalls)
    : allCalls
        .filter((c) => TERMINAL_STATUSES.has(c.status))
        .sort((a, b) => {
          if (a.tradeDate !== b.tradeDate) return b.tradeDate.localeCompare(a.tradeDate);
          return Date.parse(b.exitTime || b.updatedAt) - Date.parse(a.exitTime || a.updatedAt);
        });

  const metrics = entryOnlyLedgerOn
    ? computeEntryOnlyLedgerMetricsV2(allCalls)
    : computeLedgerMetricsV3(closed);

  // Day Risk Guard applies to today's decided calls (Morning + Live for activeTradeDate)
  const todayClosed = closed.filter((c) => c.tradeDate === activeTradeDate);
  const dayRisk = computeDayRiskStateV3(todayClosed, {
    capital: params?.capital,
    riskPct: params?.riskPct,
  });

  const response: NewsIntradayDeskResponse = {
    tradeDate: activeTradeDate,
    serverTimeIst: formatServerTimeIst(nowUtcMs),
    isTradingDay: isNseTradingDay(ist.dateIso),
    stage: getPipelineStageAtUtcMs(nowUtcMs).stage,
    today: todayMorning,
    live: todayLive,
    closed,
    accuracyLabel: metrics.accuracyLabel,
    winRate: metrics.winRate,
    avgR: metrics.avgR,
    netR: metrics.netR,
    breakEvenWinRate: metrics.breakEvenWinRate,
    metrics,
    dayRisk,
    marketRegime: getMarketRegimeSnapshotV3(),
  };

  if (isPipelineStatusPanelEnabled()) {
    response.pipelineStatus = getPipelineStatusSnapshotV3({ nowUtcMs });
  }

  if (isWatchlistVisibleEnabled() || isWaitList1DayEnabled()) {
    response.serverMinutesIst = ist.minutesOfDay;
  }

  if (isWaitList1DayEnabled()) {
    response.waitList = listActiveWaitItemsV2(nowUtcMs);
  }

  return response;
}

export function getNewsDeskAuditSnapshotV3() {
  const all = listAllCallsV3();
  const active = all.filter((c) => !TERMINAL_STATUSES.has(c.status) && c.status !== 'DRAFT');
  const closed = all.filter((c) => TERMINAL_STATUSES.has(c.status));
  const brokenLevels = all.filter((c) => {
    if (c.entry === null || c.sl === null || c.target === null) return false;
    if (c.side === 'BUY') {
      return !(c.sl < c.entry && c.entry < c.target);
    }
    return !(c.target < c.entry && c.entry < c.sl);
  });
  const invalidDraftExposed = all.filter((c) => c.status === 'DRAFT' && c.rank < 999);
  return {
    totalCalls: all.length,
    activeCalls: active.length,
    closedCalls: closed.length,
    rejectsCount: rejectsById.size,
    brokenLevelsCount: brokenLevels.length,
    invalidDraftExposedCount: invalidDraftExposed.length,
    lastTickAt: lastTickAtIso,
    lastTickStage,
    schedulerMode: 'CLOUD_SCHEDULER_TICK',
  };
}
