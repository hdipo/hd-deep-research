import fs from 'fs';
import path from 'path';
import type {
  LockedCallSection,
  LockedDeskResponse,
  LockedDeskSummary,
  LockedSystemCall,
  PortfolioAction,
  PortfolioAnalyzeResponse,
  PortfolioHolding,
  PortfolioHoldingAdvice,
  ResearchLanguage,
  SwingMarket,
} from '../src/types.ts';
import {
  BSE_LIQUID_UNIVERSE,
  buildSectionRiskLevels,
  type ChartMetrics,
  computeCallAccuracyScore,
  computeFundamentalFairValue,
  computeTrailingSlAfterT1,
  evaluateCandidate,
  fetchChartMetrics,
  fetchLiveFundamentals,
  fmtCurrency,
  isFinancialSector,
  KAB_EXIT_RULE_EXACT,
  type LiveFundamentals,
  mapWithConcurrency,
  NIFTY_500_UNIVERSE,
  resolveSymbolQuery,
  round2,
} from './marketEngine.ts';
import {
  evaluateCallParameterHealth,
  evaluatePersistentCallHealthV2,
  fetchLiveMarketFilterSnapshot,
  fetchNseAsmGsmSymbols,
  fetchNseSeriesAndCircuitBand,
  getIndianMarketSessionState,
  isLockedHealthGuardV2Enabled,
  shouldBlockNewCallByHealthV2,
} from './newsQuantEngine.ts';
import {
  computeLongTermTrailingSlAfterT1,
  computeSwingTrailingSlAfterT1,
  LONG_TERM_EXIT_RULE_EXACT,
  roundDownToNseTick,
  SWING_EXIT_RULE_EXACT,
} from './proAnalysisRules.ts';
import { listAllCallsV3 } from './newsCallsStore.ts';
import { maybeRefreshOfficialNifty500InBackground } from './nifty500Universe.ts';
import { getLockedCallsConfig } from './lockedCallsConfig.ts';
import {
  adjustLockedCallLevelsForSplits,
  extractYahooSplitEvents,
  findStructuralRegimeStartIndex,
  reconcilePrevCloseAndDayChange,
  type PriceSplitEvent,
} from './priceConsistencyGuard.ts';
import {
  applyStickyScanMergeV2,
  computeStickyLiveCountV2,
  evaluateStickyCloseOnCandlesV2,
  getStickyCallStateV2,
  isStickyLiveCallsEnabled,
} from './stickyCallsV2.ts';
import {
  buildStrictPicksFunnelSummaryV2,
  computeStrictDailyNewCapV2,
  evaluateStrictLiquidityGateV2,
  evaluateStrictQualityGateV2,
  isStrictPicksEnabled,
  logStrictPicksFunnelV2,
  selectStrictTopPicksV2,
  toIstDateKeyStrict,
  type StrictRankedCandidate,
} from './strictPicksV2.ts';
import {
  applyManualExitToCallV2,
  computeAccuracyExcludingManualExitV2,
  evaluateHealthLabelAfterCloseV2,
  isHealthLabelEnabled,
  shouldBlockNewCallByHealthLabelV2,
} from './healthLabelV2.ts';
import type {
  LongReportMetaV2,
  StrictPicksFunnelSummary,
  StrictPicksSkipLogEntry,
} from '../src/types.ts';

function isReportV2ServerFlagEnabled(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): boolean {
  return env.REPORT_V2_ENABLED !== 'false';
}

const lastStrictFunnelBySection = new Map<LockedCallSection, StrictPicksFunnelSummary>();

function getVerifiedNegativeNewsSymbolsRecent(): Set<string> {
  const out = new Set<string>();
  try {
    const calls = listAllCallsV3();
    const cutoffMs = Date.now() - 48 * 60 * 60 * 1000;
    for (const c of calls) {
      if (!c || c.side !== 'SELL') continue;
      const tMs = Date.parse(c.newsTime || c.createdAt || '');
      if (!Number.isFinite(tMs) || tMs >= cutoffMs) {
        const sym = normalizeLockedSymbol(c.symbol);
        if (sym) out.add(sym);
      }
    }
  } catch {
    // non-fatal
  }
  return out;
}

const LOCKED_CALLS_FILE = path.resolve(process.cwd(), 'data', 'locked-calls.json');
const LOCKED_AUTO_SCAN_INTERVAL_MINUTES = 60;
const LOCKED_AUTO_NEW_CALL_COOLDOWN_MS = 6 * 60 * 60 * 1000; // Max 1 background discovery scan per NSE trading session

export type LockedDeskTriggerSource = 'sync' | 'auto' | 'manual';

export function shouldAutoScanIssueNewCalls(params: {
  isMarketOpen: boolean;
  lastAutoScanAt?: string;
  nowMs?: number;
}): boolean {
  if (!params.isMarketOpen) return false;
  const nowMs = typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const lastMs = params.lastAutoScanAt ? Date.parse(params.lastAutoScanAt) : NaN;
  if (!Number.isFinite(lastMs) || lastMs <= 0) return true;
  return nowMs - lastMs >= LOCKED_AUTO_NEW_CALL_COOLDOWN_MS;
}

export interface LockedCallsStore {
  version: number;
  updatedAt: string;
  lastAutoScanAtSwing?: string;
  lastAutoScanAtLongTerm?: string;
  calls: LockedSystemCall[];
}

interface DailyCandle {
  dateIso: string; // YYYY-MM-DD (IST)
  tsMs: number;
  open?: number;
  high: number;
  low: number;
  close: number;
}

const activeMutex = new Map<string, Promise<LockedDeskResponse>>();
const sectionSerialQueue = new Map<string, Promise<unknown>>();

export function normalizeLockedSymbol(symbol: string): string {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
}

function toIstDateKey(isoOrMs: string | number | Date | undefined): string {
  if (isoOrMs === undefined || isoOrMs === null || isoOrMs === '') return '';
  const d = isoOrMs instanceof Date ? isoOrMs : new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function formatShortDate(isoOrDate: string | Date, includeYear = true): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  return d
    .toLocaleDateString('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      ...(includeYear ? { year: 'numeric' as const } : {}),
    })
    .toUpperCase();
}

function pickCanonicalEarlierCall(a: LockedSystemCall, b: LockedSystemCall): LockedSystemCall {
  const aMs = Date.parse(a.calledAt);
  const bMs = Date.parse(b.calledAt);
  const aValid = !Number.isNaN(aMs);
  const bValid = !Number.isNaN(bMs);
  if (aValid && bValid && aMs !== bMs) {
    return aMs < bMs ? a : b;
  }
  if (aValid !== bValid) {
    return aValid ? a : b;
  }
  // Tie-breaker: prefer primary NSE exchange over BSE, then deterministic id order
  if (a.market !== b.market) {
    return a.market === 'NSE' ? a : b;
  }
  return String(a.id || '').localeCompare(String(b.id || '')) <= 0 ? a : b;
}

/**
 * Guarantees zero duplicate calls:
 * - Active calls: strictly max 1 active call per canonicalSymbol across BOTH Swing & Long Term (and NSE+BSE).
 *   A stock active in Long Term cannot appear in Swing, and a stock active in Swing cannot appear in Long Term.
 *   If duplicates exist, keeps the earliest locked call so original entry/SL/targets stay intact.
 * - Closed calls: unique by id AND collapsed by (section, canonicalSymbol, calledAtIstDate).
 */
export function dedupeLockedCalls(calls: LockedSystemCall[]): LockedSystemCall[] {
  const activeByKey = new Map<string, LockedSystemCall>();
  const closedById = new Map<string, LockedSystemCall>();

  for (const raw of calls) {
    if (!raw || !raw.symbol || !raw.section) continue;
    const baseSym = normalizeLockedSymbol(raw.symbol);
    if (!baseSym) continue;
    const normalizedCall: LockedSystemCall =
      raw.symbol === baseSym ? raw : { ...raw, symbol: baseSym };

    if (!normalizedCall.isClosed) {
      // Mutual exclusion across Swing & Long Term: 1 active call per canonical symbol globally
      const key = baseSym;
      const existing = activeByKey.get(key);
      activeByKey.set(
        key,
        existing ? pickCanonicalEarlierCall(existing, normalizedCall) : normalizedCall
      );
    } else {
      const idKey =
        normalizedCall.id ||
        `${normalizedCall.section}:${baseSym}:${normalizedCall.calledAt || ''}`;
      const existingById = closedById.get(idKey);
      if (!existingById) {
        closedById.set(idKey, normalizedCall);
      }
    }
  }

  const closedBySemanticKey = new Map<string, LockedSystemCall>();
  for (const closed of closedById.values()) {
    const baseSym = normalizeLockedSymbol(closed.symbol);
    const dayKey = toIstDateKey(closed.calledAt) || closed.id;
    const semKey = `${closed.section}:${baseSym}:${dayKey}`;
    const existing = closedBySemanticKey.get(semKey);
    closedBySemanticKey.set(
      semKey,
      existing ? pickCanonicalEarlierCall(existing, closed) : closed
    );
  }

  return [...Array.from(activeByKey.values()), ...Array.from(closedBySemanticKey.values())];
}

function tryParseLockedStoreFile(filePath: string): LockedCallsStore | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf-8');
  if (!raw.trim()) return null;
  const parsed = JSON.parse(raw) as LockedCallsStore;
  if (!parsed || !Array.isArray(parsed.calls)) return null;
  return {
    ...parsed,
    calls: dedupeLockedCalls(parsed.calls),
  };
}

function atomicWriteJson(targetPath: string, payload: string): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const uniqueSuffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 10)}`;
  const tmpPath = `${targetPath}.${uniqueSuffix}.tmp`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf-8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

export function readLockedStoreFromPath(filePath = LOCKED_CALLS_FILE): LockedCallsStore {
  const backupPath = `${filePath}.bak`;
  const primaryExists = fs.existsSync(filePath);
  let primaryReadError: unknown = null;

  if (primaryExists) {
    try {
      const parsed = tryParseLockedStoreFile(filePath);
      if (parsed) return parsed;
      primaryReadError = new Error('Malformed or empty locked-calls store');
    } catch (err) {
      primaryReadError = err;
    }
  }

  // Fallback to backup if primary is missing or corrupted
  if (fs.existsSync(backupPath)) {
    try {
      const recovered = tryParseLockedStoreFile(backupPath);
      if (recovered) {
        console.warn(`[LockedCallsStore] Recovered store from backup: ${backupPath}`);
        try {
          atomicWriteJson(filePath, JSON.stringify(recovered, null, 2));
        } catch {
          // non-fatal recovery write failure
        }
        return recovered;
      }
    } catch {
      // fall through
    }
  }

  // CRITICAL: Never silently wipe an existing non-empty unreadable file to []!
  if (primaryExists && primaryReadError) {
    const size = (() => {
      try {
        return fs.statSync(filePath).size;
      } catch {
        return 0;
      }
    })();
    if (size > 2) {
      throw new Error(
        `Locked calls store (${path.basename(filePath)}) is temporarily unreadable; refusing to reset calls.`
      );
    }
  }

  return { version: 2, updatedAt: new Date().toISOString(), calls: [] };
}

export function writeLockedStoreToPath(
  store: LockedCallsStore,
  filePath = LOCKED_CALLS_FILE
): LockedCallsStore {
  const backupPath = `${filePath}.bak`;
  const normalizedStore: LockedCallsStore = {
    ...store,
    version: Math.max(2, store.version || 2),
    updatedAt: store.updatedAt || new Date().toISOString(),
    calls: dedupeLockedCalls(store.calls),
  };
  const serialized = JSON.stringify(normalizedStore, null, 2);

  // Refresh backup from previous valid primary before replacing primary
  try {
    if (fs.existsSync(filePath)) {
      const prev = tryParseLockedStoreFile(filePath);
      if (prev && prev.calls.length > 0) {
        atomicWriteJson(backupPath, JSON.stringify(prev, null, 2));
      }
    }
  } catch {
    // ignore backup errors when primary wasn't valid
  }

  atomicWriteJson(filePath, serialized);

  // Keep backup synced with latest valid non-empty store
  if (normalizedStore.calls.length > 0) {
    try {
      atomicWriteJson(backupPath, serialized);
    } catch {
      // non-fatal
    }
  }

  return normalizedStore;
}

function readLockedStore(): LockedCallsStore {
  return readLockedStoreFromPath(LOCKED_CALLS_FILE);
}

/**
 * Returns canonical symbols currently ACTIVE in the opposite section
 * (Long Term active symbols when checking Swing, and Swing active symbols when checking Long Term).
 */
export function getActiveSymbolsInOtherSection(
  section: LockedCallSection,
  filePath = LOCKED_CALLS_FILE
): Set<string> {
  const result = new Set<string>();
  try {
    const store = readLockedStoreFromPath(filePath);
    for (const c of store.calls) {
      if (!c.isClosed && c.section !== section) {
        const sym = normalizeLockedSymbol(c.symbol);
        if (sym) result.add(sym);
      }
    }
  } catch {
    // Non-fatal if store is not yet initialized
  }
  return result;
}

function preserveLockedFields(
  existing: LockedSystemCall,
  updated: LockedSystemCall
): LockedSystemCall {
  // Never flip a previously closed call back to live
  if (existing.isClosed && !updated.isClosed) {
    return existing;
  }
  return {
    ...updated,
    id: existing.id,
    section: existing.section,
    market: existing.market,
    symbol: normalizeLockedSymbol(existing.symbol),
    calledAt: existing.calledAt,
    callDateLabel: existing.callDateLabel,
    entryPriceRef: existing.entryPriceRef,
    entryMin: existing.entryMin,
    entryMax: existing.entryMax,
    stopLoss: existing.stopLoss,
    target1: existing.target1,
    target2: existing.target2,
    riskReward: existing.riskReward,
  };
}

/**
 * Race-safe merge write: re-reads latest disk state right before saving so concurrent
 * Swing & Long Term scans NEVER overwrite or drop each other's locked calls,
 * AND strictly enforces 1 active call per (section, canonicalSymbol)!
 */
export function mergeAndWriteSectionCallsToPath(params: {
  section: LockedCallSection;
  updatedSectionCalls: LockedSystemCall[];
  lastAutoScanAtSwing?: string;
  lastAutoScanAtLongTerm?: string;
  nowIso: string;
  filePath?: string;
}): LockedSystemCall[] {
  const targetPath = params.filePath || LOCKED_CALLS_FILE;
  const latest = readLockedStoreFromPath(targetPath);
  const otherSectionCalls = latest.calls.filter((c) => c.section !== params.section);

  const byId = new Map<string, LockedSystemCall>();
  // Keep any existing disk call for this section that might have been added concurrently
  for (const existing of latest.calls) {
    if (existing.section === params.section && existing.id) {
      byId.set(existing.id, existing);
    }
  }
  // Apply our freshest refreshed & newly locked calls on top while preserving locked levels
  for (const updated of params.updatedSectionCalls) {
    if (!updated.id) continue;
    const prev = byId.get(updated.id);
    byId.set(updated.id, prev ? preserveLockedFields(prev, updated) : updated);
  }

  const otherActiveSymbols = new Set<string>(
    otherSectionCalls
      .filter((c) => !c.isClosed)
      .map((c) => normalizeLockedSymbol(c.symbol))
      .filter(Boolean)
  );

  // Drop any newly proposed active call whose symbol is already active in the other section
  const filteredSectionCandidates = Array.from(byId.values()).filter((c) => {
    if (!c.isClosed && otherActiveSymbols.has(normalizeLockedSymbol(c.symbol))) {
      // Allow dedupeLockedCalls to arbitrate if this call was actually locked earlier on disk
      const existingOnDisk = latest.calls.some(
        (d) => d.id === c.id && d.section === params.section && !d.isClosed
      );
      return existingOnDisk;
    }
    return true;
  });

  const savedStore = writeLockedStoreToPath(
    {
      version: 2,
      updatedAt: params.nowIso,
      lastAutoScanAtSwing: params.lastAutoScanAtSwing || latest.lastAutoScanAtSwing,
      lastAutoScanAtLongTerm: params.lastAutoScanAtLongTerm || latest.lastAutoScanAtLongTerm,
      calls: [...otherSectionCalls, ...filteredSectionCandidates],
    },
    targetPath
  );

  return savedStore.calls.filter((c) => c.section === params.section);
}

function mergeAndWriteSectionCalls(params: {
  section: LockedCallSection;
  updatedSectionCalls: LockedSystemCall[];
  lastAutoScanAtSwing?: string;
  lastAutoScanAtLongTerm?: string;
  nowIso: string;
}): LockedSystemCall[] {
  return mergeAndWriteSectionCallsToPath({ ...params, filePath: LOCKED_CALLS_FILE });
}

/**
 * Heals any legacy duplicate active/closed calls on disk immediately without altering locked levels.
 */
export function healLockedCallsStoreOnDisk(filePath = LOCKED_CALLS_FILE): {
  beforeCount: number;
  afterCount: number;
  removedCount: number;
} {
  if (!fs.existsSync(filePath)) {
    return { beforeCount: 0, afterCount: 0, removedCount: 0 };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as LockedCallsStore;
  const beforeCalls = Array.isArray(raw?.calls) ? raw.calls : [];
  const afterCalls = dedupeLockedCalls(beforeCalls);
  if (afterCalls.length !== beforeCalls.length) {
    writeLockedStoreToPath(
      {
        ...raw,
        version: Math.max(2, raw.version || 2),
        updatedAt: new Date().toISOString(),
        calls: afterCalls,
      },
      filePath
    );
  }
  return {
    beforeCount: beforeCalls.length,
    afterCount: afterCalls.length,
    removedCount: beforeCalls.length - afterCalls.length,
  };
}

interface YahooDailyChartPayload {
  meta?: {
    regularMarketPrice?: number;
    previousClose?: number;
    regularMarketChangePercent?: number;
    regularMarketDayHigh?: number;
    regularMarketDayLow?: number;
  };
  timestamp?: number[];
  events?: {
    splits?: Record<string, unknown>;
  };
  indicators?: {
    quote?: Array<{
      open?: Array<number | null>;
      high?: Array<number | null>;
      low?: Array<number | null>;
      close?: Array<number | null>;
      volume?: Array<number | null>;
    }>;
  };
}

/**
 * Computes clean IST calendar days held between call creation and nowMs.
 * Avoids 24h UTC clock-hour off-by-1 drift (e.g. 28 Nov 5:54 PM -> 08 Dec 9:40 AM = 10d, not 9d).
 */
export function computeIstCalendarDaysHeld(
  calledAtIso: string,
  nowMs: number = Date.now()
): number {
  const calledMs = Date.parse(calledAtIso);
  if (Number.isNaN(calledMs)) return 0;
  const calledKey = toIstDateKey(calledMs);
  const nowKey = toIstDateKey(nowMs);
  const [cy, cm, cd] = calledKey.split('-').map(Number);
  const [ny, nm, nd] = nowKey.split('-').map(Number);
  if (!cy || !cm || !cd || !ny || !nm || !nd) {
    return Math.max(0, Math.floor((nowMs - calledMs) / (24 * 60 * 60 * 1000)));
  }
  const calledDayUtc = Date.UTC(cy, cm - 1, cd);
  const nowDayUtc = Date.UTC(ny, nm - 1, nd);
  return Math.max(0, Math.round((nowDayUtc - calledDayUtc) / (24 * 60 * 60 * 1000)));
}

/**
 * Computes accurate previous trading session close and daily % change even when
 * Yahoo Finance v8/finance/chart omits meta.previousClose during live NSE/BSE hours.
 */
export function computePrevCloseAndDayChangePct(params: {
  currentPrice: number;
  todayIst: string;
  metaPreviousClose?: number;
  metaRegularMarketChangePercent?: number;
  validBars: Array<{ dateIso: string; close: number }>;
  splits?: PriceSplitEvent[];
}): { prevClose: number; dayChangePct: number } {
  return reconcilePrevCloseAndDayChange({
    currentPrice: params.currentPrice,
    todayIst: params.todayIst,
    metaPreviousClose: params.metaPreviousClose,
    metaRegularMarketChangePercent: params.metaRegularMarketChangePercent,
    validBars: params.validBars,
    splits: params.splits,
  });
}

/**
 * Merges primary + optional alternate-exchange (.NS <-> .BO) Yahoo daily candles so
 * Yahoo null-OHLC trading-day glitches (e.g. missing single-day bars) never drop SL/Target/High/Low checks,
 * and incorporates live intraday regularMarketDayHigh/Low for today's candle.
 */
export function mergeYahooChartDailyCandles(params: {
  primary: YahooDailyChartPayload | null;
  alternate?: YahooDailyChartPayload | null;
  sinceDateStr: string;
  todayIst: string;
}): {
  candles: DailyCandle[];
  currentPrice: number;
  prevClose: number;
  dayChangePct: number;
  hadMissingPrimaryBars: boolean;
  splits: PriceSplitEvent[];
} | null {
  const active = params.primary || params.alternate;
  if (!active) return null;

  const extractBars = (payload: YahooDailyChartPayload | null | undefined) => {
    const validAll: Array<DailyCandle & { open?: number | null; volume?: number | null }> = [];
    const nullDatesAfterSince = new Set<string>();
    const timestamps = payload?.timestamp || [];
    const quote = payload?.indicators?.quote?.[0];
    if (!quote?.close || timestamps.length === 0) {
      return { validAll, nullDatesAfterSince };
    }
    for (let i = 0; i < timestamps.length; i++) {
      const tsMs = timestamps[i] * 1000;
      const dateIso = toIstDateKey(tsMs);
      const c = quote.close[i];
      if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) {
        if (dateIso > params.sinceDateStr) {
          nullDatesAfterSince.add(dateIso);
        }
        continue;
      }
      const rawO = quote.open?.[i];
      const rawH = quote.high?.[i];
      const rawL = quote.low?.[i];
      const rawV = quote.volume?.[i];
      const h = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : c;
      const l = typeof rawL === 'number' && Number.isFinite(rawL) && rawL > 0 ? rawL : c;
      validAll.push({
        dateIso,
        tsMs,
        open: typeof rawO === 'number' && Number.isFinite(rawO) && rawO > 0 ? round2(rawO) : undefined,
        high: round2(Math.max(h, c)),
        low: round2(Math.min(l, c)),
        close: round2(c),
        volume: typeof rawV === 'number' && Number.isFinite(rawV) ? rawV : null,
      });
    }
    return { validAll, nullDatesAfterSince };
  };

  const prim = extractBars(params.primary);
  const alt = extractBars(params.alternate);

  const byDateAll = new Map<string, DailyCandle & { open?: number | null; volume?: number | null }>();
  for (const bar of prim.validAll) {
    byDateAll.set(bar.dateIso, bar);
  }
  for (const bar of alt.validAll) {
    if (!byDateAll.has(bar.dateIso)) {
      byDateAll.set(bar.dateIso, bar);
    }
  }

  const allSortedRaw = Array.from(byDateAll.values()).sort((a, b) =>
    a.dateIso.localeCompare(b.dateIso)
  );
  const { startIdx } = findStructuralRegimeStartIndex(allSortedRaw);
  const allSorted = startIdx > 0 ? allSortedRaw.slice(startIdx) : allSortedRaw;
  const lastValidClose = allSorted.length > 0 ? allSorted[allSorted.length - 1].close : 0;

  const meta = params.primary?.meta || params.alternate?.meta || {};
  const currentPrice = round2(
    typeof meta.regularMarketPrice === 'number' &&
      Number.isFinite(meta.regularMarketPrice) &&
      meta.regularMarketPrice > 0
      ? meta.regularMarketPrice
      : lastValidClose
  );
  if (currentPrice <= 0) return null;

  const cleanByDate = new Map<string, DailyCandle>();
  for (const bar of allSorted) {
    cleanByDate.set(bar.dateIso, {
      dateIso: bar.dateIso,
      tsMs: bar.tsMs,
      open: typeof bar.open === 'number' && Number.isFinite(bar.open) && bar.open > 0 ? round2(bar.open) : undefined,
      high: bar.high,
      low: bar.low,
      close: bar.close,
    });
  }

  // Include live intraday high/low for today when today is strictly after the call date
  if (params.todayIst > params.sinceDateStr) {
    const dayH =
      typeof meta.regularMarketDayHigh === 'number' &&
      Number.isFinite(meta.regularMarketDayHigh) &&
      meta.regularMarketDayHigh > 0
        ? meta.regularMarketDayHigh
        : currentPrice;
    const dayL =
      typeof meta.regularMarketDayLow === 'number' &&
      Number.isFinite(meta.regularMarketDayLow) &&
      meta.regularMarketDayLow > 0
        ? meta.regularMarketDayLow
        : currentPrice;

    const existingToday = cleanByDate.get(params.todayIst);
    if (existingToday) {
      cleanByDate.set(params.todayIst, {
        ...existingToday,
        high: round2(Math.max(existingToday.high, dayH, currentPrice)),
        low: round2(Math.min(existingToday.low, dayL, currentPrice)),
        close: currentPrice,
      });
    } else if (dayH > 0 && dayL > 0 && params.primary?.meta?.regularMarketDayHigh) {
      cleanByDate.set(params.todayIst, {
        dateIso: params.todayIst,
        tsMs: Date.now(),
        high: round2(Math.max(dayH, currentPrice)),
        low: round2(Math.min(dayL, currentPrice)),
        close: currentPrice,
      });
    }
  }

  const mergedSorted = Array.from(cleanByDate.values()).sort((a, b) =>
    a.dateIso.localeCompare(b.dateIso)
  );
  // Only inspect candles strictly AFTER the IST call issuance date to check first-hit SL/Target cleanly
  const candles = mergedSorted.filter((b) => b.dateIso > params.sinceDateStr);

  const primarySplits = extractYahooSplitEvents(params.primary?.events?.splits);
  const splits =
    primarySplits.length > 0
      ? primarySplits
      : extractYahooSplitEvents(params.alternate?.events?.splits);

  const { prevClose, dayChangePct } = computePrevCloseAndDayChangePct({
    currentPrice,
    todayIst: params.todayIst,
    metaPreviousClose: meta.previousClose,
    metaRegularMarketChangePercent: meta.regularMarketChangePercent,
    validBars: mergedSorted,
    splits,
  });

  return {
    candles,
    currentPrice,
    prevClose,
    dayChangePct,
    hadMissingPrimaryBars: prim.nullDatesAfterSince.size > 0,
    splits,
  };
}

async function fetchYahooDailyChartRaw(
  yahooSymbol: string,
  range: string
): Promise<YahooDailyChartPayload | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    yahooSymbol
  )}?range=${range}&interval=1d&events=split`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      chart?: { result?: YahooDailyChartPayload[] };
    };
    return json.chart?.result?.[0] || null;
  } catch {
    return null;
  }
}

async function fetchDailyCandlesSince(
  symbol: string,
  market: SwingMarket,
  sinceIso: string
): Promise<{
  candles: DailyCandle[];
  currentPrice: number;
  prevClose: number;
  dayChangePct: number;
  splits: PriceSplitEvent[];
} | null> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  const primaryYahoo = market === 'BSE' ? `${cleanSym}.BO` : `${cleanSym}.NS`;
  const altYahoo = market === 'BSE' ? `${cleanSym}.NS` : `${cleanSym}.BO`;
  const sinceMs = Date.parse(sinceIso);
  const daysBack = Number.isNaN(sinceMs)
    ? 90
    : Math.max(5, Math.ceil((Date.now() - sinceMs) / (24 * 60 * 60 * 1000)) + 5);
  const range = daysBack <= 30 ? '1mo' : daysBack <= 90 ? '3mo' : daysBack <= 180 ? '6mo' : '2y';

  const sinceDateStr = Number.isNaN(sinceMs) ? '1970-01-01' : toIstDateKey(sinceMs);
  const todayIst = toIstDateKey(Date.now());

  try {
    const primary = await fetchYahooDailyChartRaw(primaryYahoo, range);
    const initialMerge = mergeYahooChartDailyCandles({
      primary,
      alternate: null,
      sinceDateStr,
      todayIst,
    });

    // If primary failed OR had Yahoo null-OHLC trading-day bars, backfill cleanly from alternate exchange (.NS <-> .BO)
    if (!initialMerge || initialMerge.hadMissingPrimaryBars) {
      const alternate = await fetchYahooDailyChartRaw(altYahoo, range);
      const merged = mergeYahooChartDailyCandles({
        primary,
        alternate,
        sinceDateStr,
        todayIst,
      });
      if (!merged) return null;
      return {
        candles: merged.candles,
        currentPrice: merged.currentPrice,
        prevClose: merged.prevClose,
        dayChangePct: merged.dayChangePct,
        splits: merged.splits,
      };
    }

    return {
      candles: initialMerge.candles,
      currentPrice: initialMerge.currentPrice,
      prevClose: initialMerge.prevClose,
      dayChangePct: initialMerge.dayChangePct,
      splits: initialMerge.splits,
    };
  } catch {
    return null;
  }
}

async function refreshActiveCallStatus(
  call: LockedSystemCall,
  healthCtx?: { niftyVixGuardBad?: boolean; negativeNewsSymbols?: ReadonlySet<string> }
): Promise<LockedSystemCall> {
  if (call.isClosed) return call;

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const calledMs = Date.parse(call.calledAt) || nowMs;
  const expiryMs = Date.parse(call.expiryAt) || calledMs + call.expiryDays * 24 * 60 * 60 * 1000;
  const daysHeld = computeIstCalendarDaysHeld(call.calledAt, nowMs);

  const [feed, liveMetrics] = await Promise.all([
    fetchDailyCandlesSince(call.symbol, call.market, call.calledAt),
    fetchChartMetrics(call.symbol, call.market, false),
  ]);

  // If the stock underwent a verified Split or Bonus strictly AFTER call issuance,
  // rescale Entry/SL/Target/High/Low onto the post-split scale so Yahoo's split-adjusted
  // candles never trigger a false SL_HIT or -80% fake loss.
  if (feed && feed.currentPrice > 0 && feed.splits.length > 0) {
    const splitRes = adjustLockedCallLevelsForSplits(call, feed.currentPrice, feed.splits);
    if (splitRes.adjusted) {
      call = splitRes.call;
    }
  }

  const computeHealthLabelV2Fields = (closePrice: number, marketSessionNow: ReturnType<typeof getIndianMarketSessionState>) => {
    if (!isHealthLabelEnabled()) return {};
    const sym = normalizeLockedSymbol(call.symbol);
    const hl = evaluateHealthLabelAfterCloseV2({
      signals: {
        close: closePrice,
        entryPriceRef: call.entryPriceRef,
        stopLoss: call.stopLoss,
        ema20: liveMetrics?.ema20 ?? null,
        ema50: liveMetrics?.ema50 ?? null,
        rsi14: liveMetrics?.rsi14 ?? null,
        macdHist: liveMetrics?.macdHist ?? null,
        hasVerifiedNegativeNews: Boolean(healthCtx?.negativeNewsSymbols?.has(sym)),
        niftyVixGuardBad: Boolean(healthCtx?.niftyVixGuardBad),
      },
      sessionDateIso: marketSessionNow.lastTradingDate,
      isAfterMarketClose: !marketSessionNow.isOpen,
      prevLabel: call.healthLabelV2,
      prevPendingLabel: call.healthLabelPendingV2,
      prevPendingDays: call.healthLabelPendingDaysV2,
      prevLastEvalDate: call.healthLabelLastEvalDateV2,
      prevHistory: call.healthLabelHistoryV2,
      nowIso,
    });
    return {
      healthLabelV2: hl.label,
      healthLabelReasonV2: hl.reason,
      healthLabelFlagsV2: hl.flags,
      healthLabelPendingV2: hl.pendingLabel,
      healthLabelPendingDaysV2: hl.pendingDays,
      healthLabelLastEvalDateV2: hl.lastEvalDate,
      healthLabelHistoryV2: hl.history,
    };
  };

  // PART 4 (flag STICKY_LIVE_CALLS_ENABLED, default OFF):
  // Strict sticky close rules: missing data stays OPEN; close ONLY on low <= SL (dono = SL_HIT),
  // high >= target (TARGET_HIT), or Swing expiry. Never alter entry/SL/target.
  if (isStickyLiveCallsEnabled()) {
    const stickyEval = evaluateStickyCloseOnCandlesV2({
      call,
      feed: feed
        ? {
            candles: feed.candles,
            currentPrice: feed.currentPrice,
            dayChangePct: feed.dayChangePct,
          }
        : null,
      nowMs,
    });

    if (stickyEval.dataUnavailable || stickyEval.closedNow) {
      return stickyEval.updatedCall;
    }

    const healthGuardV2Sticky = isLockedHealthGuardV2Enabled();
    const marketSessionSticky = getIndianMarketSessionState(nowMs);
    const stickyHealthInput = {
      scope: (call.section === 'long_term' ? 'long_term' : 'swing') as 'swing' | 'long_term',
      currentPrice: stickyEval.updatedCall.currentPrice,
      entryPriceRef: call.entryPriceRef,
      stopLoss: call.stopLoss,
      ema20: liveMetrics?.ema20 ?? null,
      ema50: liveMetrics?.ema50 ?? null,
      ema200: liveMetrics?.ema200 ?? null,
      rsi14: liveMetrics?.rsi14 ?? null,
      macdHist: liveMetrics?.macdHist ?? null,
      dayChangePct: stickyEval.updatedCall.dayChangePct,
      isMarketOpen: healthGuardV2Sticky ? marketSessionSticky.isOpen : true,
    };
    const stickyHealth = healthGuardV2Sticky
      ? evaluatePersistentCallHealthV2({
          input: stickyHealthInput,
          sessionDateIso: marketSessionSticky.lastTradingDate,
          prevWeakStreakDays: call.healthWeakStreakDays,
          prevWeakLastDate: call.healthWeakLastDate,
          daysHeld,
          flagEnabled: true,
        })
      : {
          ...evaluateCallParameterHealth(stickyHealthInput),
          healthWeakStreakDays: call.healthWeakStreakDays ?? 0,
          healthWeakLastDate: call.healthWeakLastDate,
          rawHealthStatus: call.rawHealthStatus,
        };

    return {
      ...stickyEval.updatedCall,
      healthStatus: stickyHealth.healthStatus,
      parameterWarning: stickyHealth.warningMessage,
      parameterWarningReasons: stickyHealth.warningReasons,
      parameterWarningAt:
        stickyHealth.healthStatus !== 'INTACT' ? call.parameterWarningAt || nowIso : undefined,
      healthWeakStreakDays: stickyHealth.healthWeakStreakDays,
      healthWeakLastDate: stickyHealth.healthWeakLastDate,
      rawHealthStatus: stickyHealth.rawHealthStatus,
      ...computeHealthLabelV2Fields(stickyEval.updatedCall.currentPrice, marketSessionSticky),
    };
  }

  if (!feed || feed.currentPrice <= 0) {
    return {
      ...call,
      daysHeld,
      lastCheckedAt: nowIso,
    };
  }

  const lockedCfg = getLockedCallsConfig();
  const isLongTerm = call.section === 'long_term';
  let status = call.status;
  let isClosed = false;
  let outcome = call.outcome;
  let t1HitAt = call.t1HitAt;
  let t1HitDateLabel = call.t1HitDateLabel;
  let activeTrailingSl = call.activeTrailingSl;
  let closedAt: string | undefined;
  let closedDateLabel: string | undefined;
  let closedPrice: number | undefined;
  let closedReason: string | undefined;
  let highest = Math.max(
    call.entryPriceRef,
    call.highestPriceSinceCall > 0 ? call.highestPriceSinceCall : call.entryPriceRef,
    feed.currentPrice
  );
  let lowest = Math.min(
    call.entryPriceRef,
    call.lowestPriceSinceCall > 0 ? call.lowestPriceSinceCall : call.entryPriceRef,
    feed.currentPrice
  );

  // Backward-compatibility: pre-update OPEN calls where T1 was ALREADY hit keep their existing trailed SL floor
  // and are NEVER lowered or retroactively force-closed; calls where T1 has NOT hit yet upgrade to Entry * 1.005 on future T1 hit.
  const t1WasAlreadyHitBeforeRefresh = Boolean(call.t1HitAt) || call.status === 'TARGET_1_HIT';
  const isSwing = call.section === 'swing';
  const resolvePreT1ActiveSl = (): number => {
    if (isLongTerm && call.longTermPolicyVersion === 'v2' && typeof activeTrailingSl === 'number' && Number.isFinite(activeTrailingSl)) {
      return round2(Math.max(call.stopLoss, activeTrailingSl));
    }
    return call.stopLoss;
  };
  const resolvePostT1TrailedSl = (newlyHitT1InThisRun: boolean): number => {
    const isUpgradedPolicy = isLongTerm
      ? call.longTermPolicyVersion === 'v2'
      : isSwing
        ? call.swingPolicyVersion === 'v2'
        : false;
    if (newlyHitT1InThisRun || isUpgradedPolicy) {
      const upgraded = isLongTerm
        ? computeLongTermTrailingSlAfterT1(call.entryPriceRef, call.stopLoss, activeTrailingSl)
        : computeSwingTrailingSlAfterT1(call.entryPriceRef, call.stopLoss, activeTrailingSl);
      activeTrailingSl = upgraded;
      return upgraded;
    }
    // Pre-update OPEN call where T1 had already hit earlier: preserve existing floor (never lower!)
    const legacyFloor = computeTrailingSlAfterT1(call.entryPriceRef, call.stopLoss, activeTrailingSl);
    return round2(Math.max(call.stopLoss, activeTrailingSl ?? legacyFloor, legacyFloor));
  };

  let t1HitNewlyDuringWalk = false;

  // Walk chronological daily candles AFTER call date to verify honestly what hit FIRST (SL vs T1 vs T2)
  for (const bar of feed.candles) {
    if (bar.high > highest) highest = bar.high;
    if (bar.low < lowest) lowest = bar.low;

    const alreadyHitT1 = Boolean(t1HitAt) || status === 'TARGET_1_HIT';

    if (!alreadyHitT1) {
      const activeSl = resolvePreT1ActiveSl();
      // Conservative honesty rule: if same day touches SL, count SL hit first
      if (bar.low <= activeSl) {
        status = 'SL_HIT';
        isClosed = true;
        outcome = 'LOSS';
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        const realisticSlFill =
          typeof bar.open === 'number' && Number.isFinite(bar.open) && bar.open > 0
            ? round2(Math.min(bar.open, activeSl))
            : activeSl;
        closedPrice = realisticSlFill;
        closedReason =
          realisticSlFill < activeSl
            ? `Gap-down SL fill (${fmtCurrency(realisticSlFill, call.currency)} vs SL ${fmtCurrency(activeSl, call.currency)}) on ${closedDateLabel} — auto Closed.`
            : `Stoploss (${fmtCurrency(activeSl, call.currency)}) pehle hit hua (${closedDateLabel}) — auto Closed.`;
        break;
      }
      if (bar.high >= call.target2) {
        status = 'TARGET_2_HIT';
        isClosed = true;
        outcome = 'WIN';
        t1HitAt = `${bar.dateIso}T15:30:00.000Z`;
        t1HitDateLabel = formatShortDate(bar.dateIso);
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        closedPrice = call.target2;
        closedReason = `Target 2 (${fmtCurrency(call.target2, call.currency)}) achieve hua (${closedDateLabel}) — Full Profit Closed!`;
        break;
      }
      if (bar.high >= call.target1) {
        status = 'TARGET_1_HIT';
        t1HitAt = `${bar.dateIso}T15:30:00.000Z`;
        t1HitDateLabel = formatShortDate(bar.dateIso);
        if (!t1WasAlreadyHitBeforeRefresh) {
          t1HitNewlyDuringWalk = true;
          activeTrailingSl = isLongTerm
            ? computeLongTermTrailingSlAfterT1(call.entryPriceRef, call.stopLoss, activeTrailingSl)
            : computeSwingTrailingSlAfterT1(call.entryPriceRef, call.stopLoss, activeTrailingSl);
        }
      }
    } else {
      const trailedSl = resolvePostT1TrailedSl(t1HitNewlyDuringWalk);
      // P0 Conservative Tie-Breaker: post-T1 check trailed SL BEFORE Target 2 on same daily candle (zero optimistic bias!)
      if (bar.low <= trailedSl) {
        const realisticTrailFill =
          typeof bar.open === 'number' && Number.isFinite(bar.open) && bar.open > 0
            ? round2(Math.min(bar.open, trailedSl))
            : trailedSl;
        // 30% booked at T1 + 70% exited at gap-down-aware trailed SL -> blended result
        const blendedExit = round2(0.3 * call.target1 + 0.7 * realisticTrailFill);
        status = 'T1_CLOSED_PROFIT';
        isClosed = true;
        outcome = blendedExit >= call.entryPriceRef ? 'WIN' : 'NEUTRAL';
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        closedPrice = blendedExit;
        const usesBreakevenTrail =
          isLongTerm || call.swingPolicyVersion === 'v2' || t1HitNewlyDuringWalk;
        closedReason = usesBreakevenTrail
          ? `Target 1 (${fmtCurrency(call.target1, call.currency)}) par 30% book ke baad trailed SL (${fmtCurrency(trailedSl, call.currency)}, fill ${fmtCurrency(realisticTrailFill, call.currency)}) hit hua — Gains Locked!`
          : `Target 1 (${fmtCurrency(call.target1, call.currency)}) par 30% book ke baad trailed SL (${fmtCurrency(trailedSl, call.currency)}, fill ${fmtCurrency(realisticTrailFill, call.currency)}) hit hua — Gains Locked!`;
        break;
      }
      if (bar.high >= call.target2) {
        status = 'TARGET_2_HIT';
        isClosed = true;
        outcome = 'WIN';
        closedAt = `${bar.dateIso}T15:30:00.000Z`;
        closedDateLabel = formatShortDate(bar.dateIso);
        closedPrice = round2(0.3 * call.target1 + 0.7 * call.target2);
        closedReason = `Target 2 (${fmtCurrency(call.target2, call.currency)}) achieve hua (${closedDateLabel}) — 30% T1 + 70% T2 Full Profit Closed!`;
        break;
      }
    }
  }

  // Also check live intraday quote if call is still active today (including same-day call)
  if (!isClosed) {
    const alreadyHitT1 = Boolean(t1HitAt) || status === 'TARGET_1_HIT';
    const activeSl = resolvePreT1ActiveSl();
    const trailedSl = resolvePostT1TrailedSl(t1HitNewlyDuringWalk);

    if (!alreadyHitT1 && feed.currentPrice <= activeSl) {
      status = 'SL_HIT';
      isClosed = true;
      outcome = 'LOSS';
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      closedPrice = round2(Math.min(feed.currentPrice, activeSl));
      closedReason =
        closedPrice < activeSl
          ? `Live gap-down SL fill (${fmtCurrency(closedPrice, call.currency)} vs SL ${fmtCurrency(activeSl, call.currency)}) — auto Closed.`
          : `Live price Stoploss (${fmtCurrency(activeSl, call.currency)}) ke neeche aa gaya — auto Closed.`;
    } else if (alreadyHitT1 && feed.currentPrice <= trailedSl) {
      const liveTrailFill = round2(Math.min(feed.currentPrice, trailedSl));
      const blendedExit = round2(0.3 * call.target1 + 0.7 * liveTrailFill);
      status = 'T1_CLOSED_PROFIT';
      isClosed = true;
      outcome = blendedExit >= call.entryPriceRef ? 'WIN' : 'NEUTRAL';
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      closedPrice = blendedExit;
      closedReason = `Target 1 (${fmtCurrency(call.target1, call.currency)}) par 30% book ke baad trailed SL (${fmtCurrency(trailedSl, call.currency)}, fill ${fmtCurrency(liveTrailFill, call.currency)}) hit hua — Gains Locked!`;
    } else if (feed.currentPrice >= call.target2) {
      status = 'TARGET_2_HIT';
      isClosed = true;
      outcome = 'WIN';
      if (!t1HitAt) {
        t1HitAt = nowIso;
        t1HitDateLabel = formatShortDate(nowIso);
      }
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      closedPrice = alreadyHitT1 ? round2(0.3 * call.target1 + 0.7 * call.target2) : call.target2;
      closedReason = `Target 2 (${fmtCurrency(call.target2, call.currency)}) live achieve hua — Full Profit Closed!`;
    } else if (!alreadyHitT1 && feed.currentPrice >= call.target1) {
      status = 'TARGET_1_HIT';
      t1HitAt = nowIso;
      t1HitDateLabel = formatShortDate(nowIso);
      activeTrailingSl = isLongTerm
        ? computeLongTermTrailingSlAfterT1(call.entryPriceRef, call.stopLoss, activeTrailingSl)
        : computeSwingTrailingSlAfterT1(call.entryPriceRef, call.stopLoss, activeTrailingSl);
    } else if (call.section !== 'long_term' && Number.isFinite(expiryMs) && expiryMs > 0 && nowMs > expiryMs) {
      status = 'EXPIRED';
      isClosed = true;
      closedAt = nowIso;
      closedDateLabel = formatShortDate(nowIso);
      const effectiveExit = alreadyHitT1
        ? round2(0.3 * call.target1 + 0.7 * feed.currentPrice)
        : feed.currentPrice;
      closedPrice = effectiveExit;
      const ret = call.entryPriceRef > 0 ? ((effectiveExit - call.entryPriceRef) / call.entryPriceRef) * 100 : 0;
      outcome = ret >= 2 ? 'WIN' : ret <= -1 ? 'LOSS' : 'NEUTRAL';
      closedReason = `Holding window (${call.expiryDays}d) poora hua — ${fmtCurrency(effectiveExit, call.currency)} par auto Closed.`;
    }
  }

  const refExitPrice = isClosed && closedPrice ? closedPrice : feed.currentPrice;
  const closedNetMetrics = isClosed
    ? isLongTerm
      ? computeLongTermClosedNetMetricsV2({
          entryPriceRef: call.entryPriceRef,
          stopLoss: call.stopLoss,
          exitPrice: refExitPrice,
          deliveryCostPct: lockedCfg.LONG_TERM_DELIVERY_COST_PCT,
        })
      : computeSwingClosedNetMetricsV2({
          entryPriceRef: call.entryPriceRef,
          stopLoss: call.stopLoss,
          exitPrice: refExitPrice,
          deliveryCostPct: lockedCfg.SWING_DELIVERY_COST_PCT,
        })
    : null;
  const liveReturnPct = closedNetMetrics
    ? closedNetMetrics.netReturnPct
    : call.entryPriceRef > 0
      ? round2(((refExitPrice - call.entryPriceRef) / call.entryPriceRef) * 100)
      : 0;

  // 90-Day Periodic Fundamental Re-Audit for OPEN Long Term calls (never auto-closes existing OPEN calls!)
  let thesisStatus = call.thesisStatus;
  let lastFundamentalAuditAt = call.lastFundamentalAuditAt;
  let fundamentalBreakReasons = call.fundamentalBreakReasons;
  let fundamentalAuditForcedExitSuggested = false;

  if (!isClosed && isLongTerm && daysHeld >= lockedCfg.LONG_TERM_FUNDAMENTAL_REAUDIT_DAYS) {
    const lastAuditMs = call.lastFundamentalAuditAt ? Date.parse(call.lastFundamentalAuditAt) : NaN;
    const dueForReaudit =
      Number.isNaN(lastAuditMs) ||
      nowMs - lastAuditMs >= lockedCfg.LONG_TERM_FUNDAMENTAL_REAUDIT_DAYS * 24 * 60 * 60 * 1000;
    if (dueForReaudit) {
      const liveFund = await fetchLiveFundamentals(call.symbol, call.market).catch(() => null);
      if (liveFund) {
        const auditRes = evaluateLongTerm90DayFundamentalAuditV2({
          call,
          fundamentals: liveFund,
          ema50: liveMetrics?.ema50 ?? null,
          currentActiveSl: activeTrailingSl ?? call.stopLoss,
          nowIso,
          config: lockedCfg,
        });
        thesisStatus = auditRes.thesisStatus;
        lastFundamentalAuditAt = auditRes.lastFundamentalAuditAt;
        fundamentalBreakReasons = auditRes.reasons;
        if (auditRes.nextActiveTrailingSl !== undefined) {
          activeTrailingSl = auditRes.nextActiveTrailingSl;
        }
        if (auditRes.thesisStatus === 'FUNDAMENTAL_BREAK') {
          fundamentalAuditForcedExitSuggested = true;
        }
      }
    } else if (call.thesisStatus === 'FUNDAMENTAL_BREAK') {
      fundamentalAuditForcedExitSuggested = true;
    }
  }

  // Live Parameter Deterioration Check — WARN trader if setup weakens; NEVER delete/hide the locked call!
  const healthGuardV2 = isLockedHealthGuardV2Enabled();
  const marketSession = getIndianMarketSessionState(nowMs);
  const healthInput = {
    scope: (call.section === 'long_term' ? 'long_term' : 'swing') as 'swing' | 'long_term',
    currentPrice: feed.currentPrice,
    entryPriceRef: call.entryPriceRef,
    stopLoss: call.stopLoss,
    ema20: liveMetrics?.ema20 ?? null,
    ema50: liveMetrics?.ema50 ?? null,
    ema200: liveMetrics?.ema200 ?? null,
    rsi14: liveMetrics?.rsi14 ?? null,
    macdHist: liveMetrics?.macdHist ?? null,
    dayChangePct: feed.dayChangePct,
    isMarketOpen: healthGuardV2 ? marketSession.isOpen : true,
  };

  const health = !isClosed
    ? healthGuardV2
      ? evaluatePersistentCallHealthV2({
          input: healthInput,
          sessionDateIso: marketSession.lastTradingDate,
          prevWeakStreakDays: call.healthWeakStreakDays,
          prevWeakLastDate: call.healthWeakLastDate,
          daysHeld,
          flagEnabled: true,
        })
      : {
          ...evaluateCallParameterHealth(healthInput),
          healthWeakStreakDays: call.healthWeakStreakDays ?? 0,
          healthWeakLastDate: call.healthWeakLastDate,
          rawHealthStatus: call.rawHealthStatus,
        }
    : {
        healthStatus: call.healthStatus ?? ('INTACT' as const),
        warningReasons: call.parameterWarningReasons ?? [],
        warningMessage: call.parameterWarning,
        healthWeakStreakDays: call.healthWeakStreakDays ?? 0,
        healthWeakLastDate: call.healthWeakLastDate,
        rawHealthStatus: call.rawHealthStatus,
      };

  const minRetentionDays = call.section === 'long_term' ? 365 : 90;
  const retentionUntil =
    call.retentionUntil ||
    new Date(calledMs + minRetentionDays * 24 * 60 * 60 * 1000).toISOString();

  const hlFields = !isClosed ? computeHealthLabelV2Fields(feed.currentPrice, marketSession) : {};
  const finalHealthLabelFields =
    !isClosed && fundamentalAuditForcedExitSuggested
      ? {
          ...hlFields,
          healthLabelV2: 'EXIT_SUGGESTED' as const,
          healthLabelReasonV2:
            fundamentalBreakReasons && fundamentalBreakReasons.length > 0
              ? `90-Day Fundamental Break: ${fundamentalBreakReasons.join(' · ')}`
              : '90-Day Fundamental Re-Audit detected thesis break — review exit.',
        }
      : hlFields;

  return {
    ...call,
    status,
    isClosed,
    outcome,
    currentPrice: feed.currentPrice,
    dayChangePct: feed.dayChangePct,
    liveReturnPct,
    ...(closedNetMetrics
      ? {
          grossReturnPct: closedNetMetrics.grossReturnPct,
          deliveryCostPct: closedNetMetrics.deliveryCostPct,
          netReturnPct: closedNetMetrics.netReturnPct,
          netR: closedNetMetrics.netR,
        }
      : {}),
    ...(activeTrailingSl !== undefined ? { activeTrailingSl } : {}),
    ...(thesisStatus ? { thesisStatus } : {}),
    ...(lastFundamentalAuditAt ? { lastFundamentalAuditAt } : {}),
    ...(fundamentalBreakReasons && fundamentalBreakReasons.length > 0
      ? { fundamentalBreakReasons }
      : {}),
    highestPriceSinceCall: round2(highest),
    lowestPriceSinceCall: round2(lowest),
    t1HitAt,
    t1HitDateLabel,
    closedAt,
    closedDateLabel,
    closedPrice,
    closedReason,
    daysHeld,
    lastCheckedAt: nowIso,
    retentionUntil,
    healthStatus: fundamentalAuditForcedExitSuggested ? 'DETERIORATED_WARN' : health.healthStatus,
    parameterWarning: fundamentalAuditForcedExitSuggested
      ? `90-Day Fundamental Break: ${(fundamentalBreakReasons || []).join('; ') || 'Thesis deteriorated — EXIT SUGGESTED (warning only).'}`
      : health.warningMessage,
    parameterWarningReasons: fundamentalAuditForcedExitSuggested
      ? [...(fundamentalBreakReasons || []), ...(health.warningReasons || [])]
      : health.warningReasons,
    parameterWarningAt:
      fundamentalAuditForcedExitSuggested || health.healthStatus !== 'INTACT'
        ? call.parameterWarningAt || nowIso
        : undefined,
    healthWeakStreakDays: health.healthWeakStreakDays,
    healthWeakLastDate: health.healthWeakLastDate,
    rawHealthStatus: health.rawHealthStatus,
    ...finalHealthLabelFields,
    ...(liveMetrics
      ? {
          reportMetaV2: {
            ...(call.reportMetaV2 || {}),
            ema200: liveMetrics.ema200 > 0 ? liveMetrics.ema200 : call.reportMetaV2?.ema200 ?? null,
            ema200SlopePct: Number.isFinite(liveMetrics.ema200SlopePct)
              ? liveMetrics.ema200SlopePct
              : call.reportMetaV2?.ema200SlopePct ?? null,
            ret3Y: Number.isFinite(liveMetrics.ret3Y)
              ? liveMetrics.ret3Y
              : call.reportMetaV2?.ret3Y ?? null,
            ret1Y: Number.isFinite(liveMetrics.ret1Y)
              ? liveMetrics.ret1Y
              : call.reportMetaV2?.ret1Y ?? null,
            ret3M: Number.isFinite(liveMetrics.ret3M)
              ? liveMetrics.ret3M
              : call.reportMetaV2?.ret3M ?? null,
          } satisfies LongReportMetaV2,
        }
      : {}),
  };
}

function parseRrRatio(rr: string): number {
  const m = rr.match(/1\s*:\s*(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 1.5;
}

const T2T_RESTRICTED_SERIES = new Set(['BE', 'BZ', 'T', 'Z']);

export function computeLongTermClosedNetMetricsV2(params: {
  entryPriceRef: number;
  stopLoss: number;
  exitPrice: number;
  deliveryCostPct?: number;
}): {
  grossReturnPct: number;
  deliveryCostPct: number;
  netReturnPct: number;
  netR: number;
} {
  const deliveryCostPct =
    typeof params.deliveryCostPct === 'number' && Number.isFinite(params.deliveryCostPct)
      ? params.deliveryCostPct
      : getLockedCallsConfig().LONG_TERM_DELIVERY_COST_PCT;
  const grossReturnPct =
    params.entryPriceRef > 0
      ? round2(((params.exitPrice - params.entryPriceRef) / params.entryPriceRef) * 100)
      : 0;
  const netReturnPct = round2(grossReturnPct - deliveryCostPct);
  const riskPct =
    params.entryPriceRef > 0 && params.stopLoss > 0 && params.entryPriceRef > params.stopLoss
      ? ((params.entryPriceRef - params.stopLoss) / params.entryPriceRef) * 100
      : 0;
  const netR = riskPct > 0 ? round2(netReturnPct / riskPct) : 0;
  return { grossReturnPct, deliveryCostPct, netReturnPct, netR };
}

export function computeSwingClosedNetMetricsV2(params: {
  entryPriceRef: number;
  stopLoss: number;
  exitPrice: number;
  deliveryCostPct?: number;
}): {
  grossReturnPct: number;
  deliveryCostPct: number;
  netReturnPct: number;
  netR: number;
} {
  const deliveryCostPct =
    typeof params.deliveryCostPct === 'number' && Number.isFinite(params.deliveryCostPct)
      ? params.deliveryCostPct
      : getLockedCallsConfig().SWING_DELIVERY_COST_PCT;
  return computeLongTermClosedNetMetricsV2({
    entryPriceRef: params.entryPriceRef,
    stopLoss: params.stopLoss,
    exitPrice: params.exitPrice,
    deliveryCostPct,
  });
}

export function evaluateSwingEarningsBlackoutV2(params: {
  nextEarningsDateIso?: string | null;
  nowMs?: number;
  blackoutDays?: number;
}): {
  blocked: boolean;
  reason?: string;
  earningsDateMissingFlag: boolean;
  daysUntilEarnings: number | null;
} {
  const blackoutDays =
    typeof params.blackoutDays === 'number' && Number.isFinite(params.blackoutDays)
      ? params.blackoutDays
      : getLockedCallsConfig().SWING_EARNINGS_BLACKOUT_DAYS;
  const rawIso = typeof params.nextEarningsDateIso === 'string' ? params.nextEarningsDateIso.trim() : '';
  if (!rawIso || !/^\d{4}-\d{2}-\d{2}$/.test(rawIso)) {
    return {
      blocked: false,
      earningsDateMissingFlag: true,
      daysUntilEarnings: null,
    };
  }
  const nowDate = new Date(params.nowMs ?? Date.now());
  const todayIstIso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(nowDate);
  const todayMidnightMs = Date.parse(`${todayIstIso}T00:00:00.000Z`);
  const earningsMidnightMs = Date.parse(`${rawIso}T00:00:00.000Z`);
  if (!Number.isFinite(todayMidnightMs) || !Number.isFinite(earningsMidnightMs)) {
    return {
      blocked: false,
      earningsDateMissingFlag: true,
      daysUntilEarnings: null,
    };
  }
  const daysUntilEarnings = Math.round((earningsMidnightMs - todayMidnightMs) / (24 * 60 * 60 * 1000));
  if (daysUntilEarnings >= 0 && daysUntilEarnings <= blackoutDays) {
    return {
      blocked: true,
      reason: 'SKIP: UPCOMING_EARNINGS_BLACKOUT',
      earningsDateMissingFlag: false,
      daysUntilEarnings,
    };
  }
  return {
    blocked: false,
    earningsDateMissingFlag: false,
    daysUntilEarnings,
  };
}

export function evaluateSwingStrictFundamentalsAndEarningsV2(params: {
  isFinancial: boolean;
  fund: LiveFundamentals | null;
  hdRating: number;
  passCount: number;
  failCount: number;
  rrValue: number;
  nowMs?: number;
  config?: ReturnType<typeof getLockedCallsConfig>;
}): {
  passed: boolean;
  reason?: string;
  nextEarningsDateIso: string | null;
  earningsDateMissingFlag: boolean;
} {
  const cfg = params.config || getLockedCallsConfig();
  const reject = (reason: string) => ({
    passed: false,
    reason,
    nextEarningsDateIso: params.fund?.nextEarningsDateIso ?? null,
    earningsDateMissingFlag: !params.fund?.nextEarningsDateIso,
  });

  if (params.failCount > 0) return reject('AUDIT_FAIL_PRESENT');
  if (params.hdRating < 7.8 || params.passCount < 6 || params.rrValue < 2.0) {
    return reject('LOW_AUDIT_OR_RR');
  }
  if (!params.fund) return reject('SKIP: MISSING_FUNDAMENTALS');

  // P0 Fail-Closed Market Cap Floor (>= ₹1,000 Cr across NSE/BSE)
  if (
    params.fund.marketCapCr === null ||
    params.fund.marketCapCr === undefined ||
    !Number.isFinite(params.fund.marketCapCr) ||
    params.fund.marketCapCr < cfg.SWING_MIN_MARKET_CAP_CR
  ) {
    return reject('LOW_OR_MISSING_MARKET_CAP');
  }

  // P1 Fail-Closed Missing Core Fundamentals (Zero Null Pass-Through)
  if (params.isFinancial) {
    if (params.fund.roePct === null || params.fund.roePct === undefined) {
      return reject('SKIP: MISSING_FUNDAMENTALS');
    }
  } else {
    const missingBothRoeAndDe =
      (params.fund.roePct === null || params.fund.roePct === undefined) &&
      (params.fund.debtToEquityRatio === null || params.fund.debtToEquityRatio === undefined);
    if (missingBothRoeAndDe || params.fund.trailingEps === null || params.fund.trailingEps === undefined) {
      return reject('SKIP: MISSING_FUNDAMENTALS');
    }
    if (params.fund.trailingEps <= 0) {
      return reject('LOSS_MAKING_EPS');
    }
  }

  // Hard ROE & Non-Financial D/E Quality Gates
  if (params.fund.roePct !== null && params.fund.roePct !== undefined && params.fund.roePct < 10) {
    return reject('LOW_ROE');
  }
  if (
    !params.isFinancial &&
    params.fund.debtToEquityRatio !== null &&
    params.fund.debtToEquityRatio !== undefined &&
    params.fund.debtToEquityRatio > 1.5
  ) {
    return reject('HIGH_DEBT_TO_EQUITY');
  }

  // P1 5-Day Pre-Earnings Blackout Guard
  const earningsCheck = evaluateSwingEarningsBlackoutV2({
    nextEarningsDateIso: params.fund.nextEarningsDateIso ?? null,
    nowMs: params.nowMs,
    blackoutDays: cfg.SWING_EARNINGS_BLACKOUT_DAYS,
  });
  if (earningsCheck.blocked) {
    return reject(earningsCheck.reason || 'SKIP: UPCOMING_EARNINGS_BLACKOUT');
  }

  return {
    passed: true,
    nextEarningsDateIso: params.fund.nextEarningsDateIso ?? null,
    earningsDateMissingFlag: earningsCheck.earningsDateMissingFlag,
  };
}

export function evaluateLongTermStage1FilterV2(params: {
  market: SwingMarket;
  m: ChartMetrics;
  config?: ReturnType<typeof getLockedCallsConfig>;
}): { passed: boolean; reason?: string } {
  const cfg = params.config || getLockedCallsConfig();
  const { m, market } = params;
  if (!m || m.currentPrice <= 0) return { passed: false, reason: 'NO_MARKET_DATA' };
  if (m.isMultiYearWeak) return { passed: false, reason: 'MULTI_YEAR_WEAK' };

  const minLiq =
    market === 'BSE' ? cfg.LONG_TERM_BSE_MIN_TURNOVER_CR : cfg.LONG_TERM_NSE_MIN_TURNOVER_CR;
  if (m.avgTurnoverCr < minLiq) return { passed: false, reason: 'LOW_LIQUIDITY' };

  // Structural uptrend above 200 EMA with rising 200 EMA slope
  if (m.currentPrice < m.ema200) return { passed: false, reason: 'BELOW_200EMA' };
  if (m.ema50 < m.ema200 * 0.99 || m.ema200SlopePct <= 0) {
    return { passed: false, reason: 'WEAK_STRUCTURAL_TREND' };
  }
  if (m.ret1Y < 8 || m.ret3Y < 20) return { passed: false, reason: 'WEAK_MULTI_YEAR_RETURN' };
  if (m.drawdownFromHighPct < -16) return { passed: false, reason: 'DEEP_DRAWDOWN' };
  if (m.volumeRatio < 0.75) return { passed: false, reason: 'LOW_VOLUME_RATIO' };

  // P1 Relaxed Long-Term Compounder Entry Zone (50-EMA to 20-EMA accumulation, RSI 40–66)
  // Note: macdHist > 0 and dayChangePct >= -0.6% are intentionally NOT hard rejection gates here.
  if (m.rsi14 < cfg.LONG_TERM_RSI_MIN || m.rsi14 > cfg.LONG_TERM_RSI_MAX) {
    return { passed: false, reason: 'RSI_OUT_OF_RANGE' };
  }
  const distFromEma50Pct = m.ema50 > 0 ? ((m.currentPrice - m.ema50) / m.ema50) * 100 : 100;
  const distFromEma20Pct = m.ema20 > 0 ? ((m.currentPrice - m.ema20) / m.ema20) * 100 : 100;
  const in50EmaBand =
    m.ema50 > 0 &&
    m.currentPrice >= m.ema50 * 0.98 &&
    distFromEma50Pct <= cfg.LONG_TERM_MAX_DIST_50EMA_PCT;
  const in20EmaBand =
    m.ema20 > 0 &&
    distFromEma20Pct >= cfg.LONG_TERM_MIN_DIST_20EMA_PCT &&
    distFromEma20Pct <= cfg.LONG_TERM_MAX_DIST_20EMA_PCT;

  if (!in50EmaBand && !in20EmaBand) {
    return { passed: false, reason: 'OUTSIDE_ACCUMULATION_ZONE' };
  }

  return { passed: true };
}

export function evaluateLongTermSurveillanceV2(params: {
  symbol: string;
  dayChangePct: number;
  dayHigh?: number;
  dayLow?: number;
  asmGsmSymbols?: ReadonlySet<string>;
  t2tSeriesInfo?: {
    isT2t?: boolean;
    series?: string | null;
    isSurveillance?: boolean;
    upperCircuit?: number | null;
    lowerCircuit?: number | null;
  } | null;
  currentPrice?: number;
  config?: ReturnType<typeof getLockedCallsConfig>;
}): { passed: boolean; reason?: string } {
  const cfg = params.config || getLockedCallsConfig();
  const sym = normalizeLockedSymbol(params.symbol);
  if (params.asmGsmSymbols && params.asmGsmSymbols.has(sym)) {
    return { passed: false, reason: 'ASM_GSM' };
  }
  const seriesUpper = String(params.t2tSeriesInfo?.series || '').trim().toUpperCase();
  if (
    params.t2tSeriesInfo?.isT2t ||
    (seriesUpper && T2T_RESTRICTED_SERIES.has(seriesUpper)) ||
    params.t2tSeriesInfo?.isSurveillance
  ) {
    return { passed: false, reason: 'T2T_SURVEILLANCE' };
  }
  const hasRange =
    typeof params.dayHigh === 'number' &&
    typeof params.dayLow === 'number' &&
    params.dayHigh > 0 &&
    params.dayLow > 0;
  const flatCircuit =
    hasRange &&
    (Math.abs((params.dayHigh as number) - (params.dayLow as number)) / (params.dayHigh as number)) *
      100 <=
      cfg.STRICT_CIRCUIT_FLAT_RANGE_PCT &&
    Math.abs(params.dayChangePct) >= cfg.STRICT_CIRCUIT_MIN_MOVE_PCT;
  const extremeCircuit = Math.abs(params.dayChangePct) >= cfg.STRICT_CIRCUIT_EXTREME_MOVE_PCT;
  const hitUpperBand =
    typeof params.currentPrice === 'number' &&
    params.currentPrice > 0 &&
    typeof params.t2tSeriesInfo?.upperCircuit === 'number' &&
    params.t2tSeriesInfo.upperCircuit > 0 &&
    params.currentPrice >= params.t2tSeriesInfo.upperCircuit * 0.998;
  const hitLowerBand =
    typeof params.currentPrice === 'number' &&
    params.currentPrice > 0 &&
    typeof params.t2tSeriesInfo?.lowerCircuit === 'number' &&
    params.t2tSeriesInfo.lowerCircuit > 0 &&
    params.currentPrice <= params.t2tSeriesInfo.lowerCircuit * 1.002;
  if (flatCircuit || extremeCircuit || hitUpperBand || hitLowerBand) {
    return { passed: false, reason: 'CIRCUIT_LOCKED' };
  }
  return { passed: true };
}

export function evaluateLongTermStrictFundamentalsV2(params: {
  isFinancial: boolean;
  fund: LiveFundamentals | null;
  valuation: { fairValue: number; upsidePct: number; basisLabel: string; hasFundamentalBasis: boolean };
  hdRating: number;
  passCount: number;
  failCount: number;
  entryMid: number;
  stopLoss: number;
  target1: number;
  target2: number;
  config?: ReturnType<typeof getLockedCallsConfig>;
}): {
  passed: boolean;
  reason?: string;
  adjustedTarget2: number;
  adjustedRrValue: number;
  adjustedRiskReward: string;
  valuationStretchedFlag: boolean;
  cfoToPatRatio: number | null;
  cfoMissingFlag: boolean;
} {
  const cfg = params.config || getLockedCallsConfig();
  const baseRisk = round2(params.entryMid - params.stopLoss);
  const baseBlended = 0.3 * params.target1 + 0.7 * params.target2;
  const baseRr = baseRisk > 0 ? round2((baseBlended - params.entryMid) / baseRisk) : 0;

  const reject = (reason: string) => ({
    passed: false,
    reason,
    adjustedTarget2: params.target2,
    adjustedRrValue: baseRr,
    adjustedRiskReward: baseRr > 0 ? `1 : ${baseRr.toFixed(1)}` : 'INVALID',
    valuationStretchedFlag: false,
    cfoToPatRatio: params.fund?.cfoToPatRatio ?? null,
    cfoMissingFlag: false,
  });

  if (params.failCount > 0) return reject('AUDIT_FAIL_PRESENT');
  if (params.hdRating < 8.0 || params.passCount < 6) return reject('LOW_AUDIT_SCORE');
  if (!params.fund) return reject('SKIP: MISSING_FUNDAMENTALS');

  // P0 Fail-Closed Market Cap Floor (>= ₹1,500 Cr across NSE/BSE)
  if (
    params.fund.marketCapCr === null ||
    params.fund.marketCapCr === undefined ||
    !Number.isFinite(params.fund.marketCapCr) ||
    params.fund.marketCapCr < cfg.LONG_TERM_MIN_MARKET_CAP_CR
  ) {
    return reject('LOW_OR_MISSING_MARKET_CAP');
  }

  // P0 Fail-Closed Missing Fundamentals (Zero Null Pass-Through)
  if (params.isFinancial) {
    const hasProfitabilityMetric =
      (params.fund.returnOnAssetsPct !== null && params.fund.returnOnAssetsPct !== undefined) ||
      (params.fund.profitMarginPct !== null && params.fund.profitMarginPct !== undefined);
    if (
      params.fund.roePct === null ||
      params.fund.roePct === undefined ||
      params.fund.bookValue === null ||
      params.fund.bookValue === undefined ||
      params.fund.bookValue <= 0 ||
      !hasProfitabilityMetric
    ) {
      return reject('SKIP: MISSING_FUNDAMENTALS');
    }
  } else {
    if (
      params.fund.roePct === null ||
      params.fund.roePct === undefined ||
      params.fund.debtToEquityRatio === null ||
      params.fund.debtToEquityRatio === undefined ||
      params.fund.trailingEps === null ||
      params.fund.trailingEps === undefined ||
      params.fund.trailingEps <= 0
    ) {
      return reject('SKIP: MISSING_FUNDAMENTALS');
    }
  }

  // Reject synthetic 200 EMA fallback fair value: must have real EPS/PB model or Analyst consensus
  if (!params.valuation.hasFundamentalBasis || !(params.valuation.fairValue > 0)) {
    return reject('SKIP: MISSING_FUNDAMENTALS');
  }

  // Hard ROE & D/E gates
  if (params.fund.roePct < (params.isFinancial ? 13.5 : 15)) {
    return reject('LOW_ROE');
  }
  if (!params.isFinancial && (params.fund.debtToEquityRatio as number) > 0.75) {
    return reject('HIGH_DEBT_TO_EQUITY');
  }

  // P1 Valuation Margin of Safety: >= +5% default, >= 0% allowed ONLY for ROE >= 22% compounders
  const minUpside =
    params.fund.roePct >= cfg.LONG_TERM_VALUATION_COMPOUNDER_MIN_ROE_PCT
      ? cfg.LONG_TERM_VALUATION_COMPOUNDER_MIN_UPSIDE_PCT
      : cfg.LONG_TERM_VALUATION_MIN_UPSIDE_PCT;
  if (params.valuation.upsidePct < minUpside) {
    return reject('INSUFFICIENT_MARGIN_OF_SAFETY');
  }

  // P1 Cash Flow Quality (Non-Financials: CFO > 0 && CFO/PAT >= 0.70 when available; flag if missing)
  let cfoToPatRatio: number | null = params.fund.cfoToPatRatio ?? null;
  let cfoMissingFlag = false;
  if (!params.isFinancial) {
    const ocf = params.fund.operatingCashflowCr;
    const pat = params.fund.netIncomeToCommonCr;
    if (typeof ocf === 'number' && Number.isFinite(ocf)) {
      if (ocf <= 0) {
        return reject('NEGATIVE_OPERATING_CASHFLOW');
      }
      if (typeof pat === 'number' && Number.isFinite(pat) && pat > 0) {
        cfoToPatRatio = round2(ocf / pat);
        if (cfoToPatRatio < cfg.LONG_TERM_MIN_CFO_TO_PAT_RATIO) {
          return reject('LOW_CFO_TO_PAT');
        }
      } else {
        cfoMissingFlag = true;
      }
    } else {
      cfoMissingFlag = true;
    }
  }

  // P1 Target 2 Fair Value Sanity Anchor
  let adjustedTarget2 = params.target2;
  let adjustedRrValue = baseRr;
  let valuationStretchedFlag = false;

  if (
    params.valuation.fairValue > 0 &&
    params.target2 > params.valuation.fairValue * cfg.LONG_TERM_T2_FAIR_VALUE_TRIGGER_MULT
  ) {
    const cappedT2 = roundDownToNseTick(
      Math.min(params.target2, params.valuation.fairValue * cfg.LONG_TERM_T2_FAIR_VALUE_CAP_MULT)
    );
    const cappedBlended = 0.3 * params.target1 + 0.7 * cappedT2;
    const cappedRr = baseRisk > 0 ? round2((cappedBlended - params.entryMid) / baseRisk) : 0;
    if (cappedT2 > params.target1 && cappedRr >= cfg.LONG_TERM_MIN_BLENDED_RR_CAPPED) {
      adjustedTarget2 = cappedT2;
      adjustedRrValue = cappedRr;
    } else {
      valuationStretchedFlag = true;
    }
  }

  const minRrRequired =
    adjustedTarget2 < params.target2 ? cfg.LONG_TERM_MIN_BLENDED_RR_CAPPED : 2.0;
  if (adjustedRrValue < minRrRequired) {
    return reject('RR_BELOW_MIN');
  }

  return {
    passed: true,
    adjustedTarget2,
    adjustedRrValue,
    adjustedRiskReward: `1 : ${adjustedRrValue.toFixed(1)}`,
    valuationStretchedFlag,
    cfoToPatRatio,
    cfoMissingFlag,
  };
}

export function canAcceptSectorUnderPortfolioCapV2(params: {
  sector: string;
  openLongTermCalls: ReadonlyArray<Pick<LockedSystemCall, 'sector' | 'isClosed'>>;
  openSwingCalls: ReadonlyArray<Pick<LockedSystemCall, 'sector' | 'isClosed'>>;
  config?: ReturnType<typeof getLockedCallsConfig>;
}): { allowed: boolean; ltCount: number; combinedCount: number } {
  const cfg = params.config || getLockedCallsConfig();
  const targetSector = String(params.sector || 'OTHER').trim().toUpperCase();
  const ltCount = params.openLongTermCalls.filter(
    (c) => !c.isClosed && String(c.sector || 'OTHER').trim().toUpperCase() === targetSector
  ).length;
  const swingCount = params.openSwingCalls.filter(
    (c) => !c.isClosed && String(c.sector || 'OTHER').trim().toUpperCase() === targetSector
  ).length;
  const combinedCount = ltCount + swingCount;
  const allowed =
    ltCount < cfg.LONG_TERM_MAX_OPEN_PER_SECTOR &&
    combinedCount < cfg.LONG_TERM_COMBINED_MAX_OPEN_PER_SECTOR;
  return { allowed, ltCount, combinedCount };
}

export function canAcceptSwingSectorUnderPortfolioCapV2(params: {
  sector: string;
  openSwingCalls: ReadonlyArray<Pick<LockedSystemCall, 'sector' | 'isClosed'>>;
  openLongTermCalls: ReadonlyArray<Pick<LockedSystemCall, 'sector' | 'isClosed'>>;
  config?: ReturnType<typeof getLockedCallsConfig>;
}): { allowed: boolean; swingCount: number; combinedCount: number } {
  const cfg = params.config || getLockedCallsConfig();
  const targetSector = String(params.sector || 'OTHER').trim().toUpperCase();
  const swingCount = params.openSwingCalls.filter(
    (c) => !c.isClosed && String(c.sector || 'OTHER').trim().toUpperCase() === targetSector
  ).length;
  const ltCount = params.openLongTermCalls.filter(
    (c) => !c.isClosed && String(c.sector || 'OTHER').trim().toUpperCase() === targetSector
  ).length;
  const combinedCount = swingCount + ltCount;
  const allowed =
    swingCount < cfg.SWING_MAX_OPEN_PER_SECTOR &&
    combinedCount < cfg.SWING_COMBINED_MAX_OPEN_PER_SECTOR;
  return { allowed, swingCount, combinedCount };
}

export function evaluateLongTerm90DayFundamentalAuditV2(params: {
  call: Pick<LockedSystemCall, 'section' | 'sector' | 'companyName' | 'stopLoss' | 'longTermPolicyVersion'>;
  fundamentals: LiveFundamentals;
  ema50: number | null;
  currentActiveSl: number;
  nowIso: string;
  config?: ReturnType<typeof getLockedCallsConfig>;
}): {
  thesisStatus: 'INTACT' | 'FUNDAMENTAL_BREAK';
  reasons: string[];
  lastFundamentalAuditAt: string;
  nextActiveTrailingSl?: number;
} {
  const cfg = params.config || getLockedCallsConfig();
  const isFin = isFinancialSector(params.call.sector, params.call.companyName);
  const reasons: string[] = [];

  if (
    params.fundamentals.roePct !== null &&
    params.fundamentals.roePct !== undefined &&
    params.fundamentals.roePct < cfg.LONG_TERM_BREAK_MIN_ROE_PCT
  ) {
    reasons.push(`ROE ${params.fundamentals.roePct.toFixed(1)}% < ${cfg.LONG_TERM_BREAK_MIN_ROE_PCT}%`);
  }
  if (
    params.fundamentals.earningsGrowthPct !== null &&
    params.fundamentals.earningsGrowthPct !== undefined &&
    params.fundamentals.earningsGrowthPct < cfg.LONG_TERM_BREAK_MIN_PAT_GROWTH_PCT
  ) {
    reasons.push(
      `PAT growth ${params.fundamentals.earningsGrowthPct.toFixed(1)}% < ${cfg.LONG_TERM_BREAK_MIN_PAT_GROWTH_PCT}%`
    );
  }
  if (
    !isFin &&
    params.fundamentals.debtToEquityRatio !== null &&
    params.fundamentals.debtToEquityRatio !== undefined &&
    params.fundamentals.debtToEquityRatio > cfg.LONG_TERM_BREAK_MAX_DE_RATIO
  ) {
    reasons.push(
      `D/E ${params.fundamentals.debtToEquityRatio.toFixed(2)}x > ${cfg.LONG_TERM_BREAK_MAX_DE_RATIO}x`
    );
  }

  if (reasons.length === 0) {
    return {
      thesisStatus: 'INTACT',
      reasons: [],
      lastFundamentalAuditAt: params.nowIso,
    };
  }

  // Backward-compatibility: ONLY tighten active trailing SL on NEW v2-policy calls;
  // pre-update existing OPEN calls receive warning-only badge with original SL untouched!
  let nextActiveTrailingSl: number | undefined;
  if (
    params.call.longTermPolicyVersion === 'v2' &&
    typeof params.ema50 === 'number' &&
    Number.isFinite(params.ema50) &&
    params.ema50 > 0
  ) {
    const tightenedSl = roundDownToNseTick(params.ema50 * 0.98);
    const floorSl = Math.max(params.call.stopLoss, params.currentActiveSl);
    nextActiveTrailingSl = round2(Math.max(floorSl, tightenedSl));
  }

  return {
    thesisStatus: 'FUNDAMENTAL_BREAK',
    reasons,
    lastFundamentalAuditAt: params.nowIso,
    nextActiveTrailingSl,
  };
}

export async function evaluateMarketRegime(
  market: SwingMarket,
  injectedBench?: ChartMetrics | null
): Promise<{
  regime: 'BULLISH' | 'NEUTRAL' | 'WEAK' | 'REGIME_UNKNOWN';
  benchRet1M: number;
  benchRet3M: number;
  hasBenchData: boolean;
  niftyBelow50Ema: boolean;
  note: string;
}> {
  const benchSym = market === 'BSE' ? '^BSESN' : '^NSEI';
  const benchName = market === 'BSE' ? 'BSE Sensex' : 'Nifty 50';
  const bench =
    injectedBench !== undefined ? injectedBench : await fetchChartMetrics(benchSym, market, false);

  if (!bench) {
    return {
      regime: 'REGIME_UNKNOWN',
      benchRet1M: 0,
      benchRet3M: 0,
      hasBenchData: false,
      niftyBelow50Ema: false,
      note: `${benchName} benchmark live feed unavailable (REGIME_UNKNOWN) — naye Swing aur Long Term calls fail-closed safety ke tahat rok diye gaye hain.`,
    };
  }

  const above50 = bench.currentPrice >= bench.ema50;
  const above200 = bench.currentPrice >= bench.ema200;
  const niftyBelow50Ema = !above50;

  if (!above50 && bench.ret1M <= -3.5) {
    return {
      regime: 'WEAK',
      benchRet1M: bench.ret1M,
      benchRet3M: bench.ret3M,
      hasBenchData: true,
      niftyBelow50Ema,
      note: `${benchName} weak zone me hai (50 EMA ke neeche, 1M ${bench.ret1M}%) — naye calls rok diye gaye hain, cash safe rakhein.`,
    };
  }

  if (above50 && above200 && bench.ret1M >= 0) {
    return {
      regime: 'BULLISH',
      benchRet1M: bench.ret1M,
      benchRet3M: bench.ret3M,
      hasBenchData: true,
      niftyBelow50Ema,
      note: `${benchName} bullish uptrend me hai (1M ${bench.ret1M >= 0 ? '+' : ''}${bench.ret1M}%) — sirf high-conviction A+ setups lock honge.`,
    };
  }

  return {
    regime: 'NEUTRAL',
    benchRet1M: bench.ret1M,
    benchRet3M: bench.ret3M,
    hasBenchData: true,
    niftyBelow50Ema,
    note: `${benchName} selective / consolidation zone me hai (1M ${bench.ret1M >= 0 ? '+' : ''}${bench.ret1M}%) — sirf ultra-strong leaders pass honge.`,
  };
}

/**
 * PART 5: STRICT PICKS discovery pipeline (flag STRICT_PICKS_ENABLED, default OFF).
 * Uses existing untouched buildSectionRiskLevels() for SL/Target calculation!
 */
async function discoverStrictPicksCallsV2(params: {
  section: LockedCallSection;
  language: ResearchLanguage;
  excludedSymbols: Set<string>;
  existingOpenCallsAllSections: LockedSystemCall[];
  benchRet1M: number;
  benchRet3M: number;
  niftyBelow50Ema: boolean;
}): Promise<{ calls: LockedSystemCall[]; funnel: StrictPicksFunnelSummary }> {
  const {
    section,
    language,
    excludedSymbols,
    existingOpenCallsAllSections,
    benchRet1M,
    benchRet3M,
    niftyBelow50Ema,
  } = params;
  const cfg = getLockedCallsConfig();
  const skipLogs: StrictPicksSkipLogEntry[] = [];

  // Deduplicated Nifty 500 universe
  const universe: Array<(typeof NIFTY_500_UNIVERSE)[number] & { stockMarket: SwingMarket }> = [];
  const seenSyms = new Set<string>();
  for (const s of NIFTY_500_UNIVERSE) {
    const sym = normalizeLockedSymbol(s.symbol);
    if (sym && !seenSyms.has(sym)) {
      seenSyms.add(sym);
      universe.push({ ...s, symbol: sym, stockMarket: 'NSE' });
    }
  }

  const asmGsm = await fetchNseAsmGsmSymbols();
  let liquidityPassedCount = 0;
  let qualityPassedCount = 0;

  type StrictStageCandidate = {
    stock: (typeof universe)[number];
    m: ChartMetrics;
    risk: ReturnType<typeof buildSectionRiskLevels>;
    rrNum: number;
    preScore: number;
  };

  const stageResults = await mapWithConcurrency(universe, 24, async (stock) => {
    if (excludedSymbols.has(stock.symbol)) {
      skipLogs.push({
        symbol: stock.symbol,
        stage: 'PORTFOLIO_LIMIT',
        reasonCode: 'ALREADY_OPEN',
        detail: `${stock.symbol}: Pehle se OPEN ya recent cooldown me hai`,
      });
      return null;
    }

    const m = await fetchChartMetrics(stock.symbol, stock.stockMarket, false);
    if (!m || m.currentPrice <= 0) {
      skipLogs.push({
        symbol: stock.symbol,
        stage: 'LIQUIDITY',
        reasonCode: 'NO_MARKET_DATA',
        detail: `${stock.symbol}: Live chart data unavailable`,
      });
      return null;
    }

    const liqGate = evaluateStrictLiquidityGateV2(
      {
        symbol: stock.symbol,
        avgTurnoverCr: m.avgTurnoverCr,
        dayChangePct: m.dayChangePct,
        dayHigh: m.dayHigh,
        dayLow: m.dayLow,
        asmGsmSymbols: asmGsm.symbols,
        asmGsmFeedAvailable: asmGsm.available,
      },
      cfg
    );
    if (!liqGate.passed) {
      skipLogs.push({
        symbol: stock.symbol,
        stage: 'LIQUIDITY',
        reasonCode: liqGate.reasonCode || 'LOW_LIQUIDITY',
        detail: liqGate.detail || `${stock.symbol}: Liquidity/safety skip`,
      });
      return null;
    }
    liquidityPassedCount += 1;

    // SL/Target formula 100% untouched (reuse buildSectionRiskLevels directly!)
    const risk = buildSectionRiskLevels(m, section, 'nifty500');
    const rrNum = parseRrRatio(risk.riskReward);

    const qualGate = evaluateStrictQualityGateV2(
      {
        symbol: stock.symbol,
        close: m.currentPrice,
        ema20: m.ema20,
        ema50: m.ema50,
        ema200: m.ema200,
        ret3M: m.ret3M,
        niftyRet3M: benchRet3M,
        macdHist: m.macdHist,
        rsi14: m.rsi14,
        rrValue: risk.levelsValid ? rrNum : 0,
      },
      cfg
    );
    if (!qualGate.passed) {
      skipLogs.push({
        symbol: stock.symbol,
        stage: 'QUALITY',
        reasonCode: qualGate.reasonCode || 'BELOW_EMA_TREND',
        detail: qualGate.detail || `${stock.symbol}: Quality gate skip`,
      });
      return null;
    }

    // PART 6 (flag HEALTH_LABEL_ENABLED): New call (0d) par WARNING/EXIT aaye to call bane hi nahi!
    if (isHealthLabelEnabled()) {
      const entryRefPreview = risk.entryMid ?? round2((risk.entryMin + risk.entryMax) / 2);
      const negNewsSet = getVerifiedNegativeNewsSymbolsRecent();
      const hlGate = shouldBlockNewCallByHealthLabelV2({
        close: m.currentPrice,
        entryPriceRef: entryRefPreview,
        stopLoss: risk.stopLoss,
        ema20: m.ema20,
        ema50: m.ema50,
        rsi14: m.rsi14,
        macdHist: m.macdHist,
        hasVerifiedNegativeNews: negNewsSet.has(stock.symbol),
        niftyVixGuardBad: false,
      });
      if (hlGate.blocked) {
        skipLogs.push({
          symbol: stock.symbol,
          stage: 'QUALITY',
          reasonCode: `HEALTH_${hlGate.rawLabel}`,
          detail: `${stock.symbol}: 0d Health Label ${hlGate.rawLabel} — call skip`,
        });
        return null;
      }
    }

    qualityPassedCount += 1;
    const preScore =
      (m.ret3M - benchRet3M) * 0.45 +
      (m.ret1M - benchRet1M) * 0.25 +
      rrNum * 4 +
      (m.volumeRatio >= 1.1 ? 6 : 0);

    return { stock, m, risk, rrNum, preScore } as StrictStageCandidate;
  });

  const qualityPassed = stageResults
    .filter((x): x is StrictStageCandidate => x !== null)
    .sort((a, b) => b.preScore - a.preScore || a.stock.symbol.localeCompare(b.stock.symbol))
    .slice(0, 16);

  const auditedRaw = await mapWithConcurrency(qualityPassed, 5, async ({ stock, m, risk, rrNum }) => {
    const [fund, t2tInfo] = await Promise.all([
      fetchLiveFundamentals(stock.symbol, stock.stockMarket),
      stock.stockMarket === 'NSE'
        ? fetchNseSeriesAndCircuitBand(stock.symbol).catch(() => null)
        : Promise.resolve(null),
    ]);

    // P0 Unified Surveillance Safety (ASM/GSM + T2T BE/BZ/T/Z + Circuit-Lock) across BOTH Swing & Long Term
    const survRes = evaluateLongTermSurveillanceV2({
      symbol: stock.symbol,
      dayChangePct: m.dayChangePct,
      dayHigh: m.dayHigh,
      dayLow: m.dayLow,
      asmGsmSymbols: asmGsm.symbols,
      t2tSeriesInfo: t2tInfo,
      currentPrice: m.currentPrice,
      config: cfg,
    });
    if (!survRes.passed) {
      skipLogs.push({
        symbol: stock.symbol,
        stage: 'LIQUIDITY',
        reasonCode: survRes.reason || 'T2T_SURVEILLANCE',
        detail: `${stock.symbol}: Surveillance/T2T/Circuit reject (${survRes.reason})`,
      });
      return null;
    }

    const isFin = isFinancialSector(stock.sector, stock.name);
    const evalRes = evaluateCandidate(stock, m, benchRet1M, benchRet3M, section, stock.stockMarket, 'nifty500', fund);
    const valuation = computeFundamentalFairValue(m, fund, stock.sector, stock.name);
    const passCount = evalRes.parameters.filter((p) => p.status === 'pass').length;
    const failCount = evalRes.parameters.filter((p) => p.status === 'fail').length;
    const entryMidPreview = risk.entryMid ?? round2((risk.entryMin + risk.entryMax) / 2);

    let effectiveTarget2 = risk.target2;
    let effectiveRiskReward = risk.riskReward;
    let effectiveRrNum = rrNum;
    let valuationStretchedFlag = false;
    let cfoToPatRatio: number | null = fund?.cfoToPatRatio ?? null;
    let cfoMissingFlag = false;
    let nextEarningsDateIso: string | null = fund?.nextEarningsDateIso ?? null;
    let earningsDateMissingFlag = false;

    if (section === 'long_term') {
      const strictFund = evaluateLongTermStrictFundamentalsV2({
        isFinancial: isFin,
        fund,
        valuation,
        hdRating: evalRes.hdRating,
        passCount,
        failCount,
        entryMid: entryMidPreview,
        stopLoss: risk.stopLoss,
        target1: risk.target1,
        target2: risk.target2,
        config: cfg,
      });
      if (!strictFund.passed) {
        skipLogs.push({
          symbol: stock.symbol,
          stage: 'QUALITY',
          reasonCode: strictFund.reason || 'MISSING_FUNDAMENTALS',
          detail: `${stock.symbol}: Long Term fundamental reject (${strictFund.reason})`,
        });
        return null;
      }
      effectiveTarget2 = strictFund.adjustedTarget2;
      effectiveRiskReward = strictFund.adjustedRiskReward;
      effectiveRrNum = strictFund.adjustedRrValue;
      valuationStretchedFlag = strictFund.valuationStretchedFlag;
      cfoToPatRatio = strictFund.cfoToPatRatio;
      cfoMissingFlag = strictFund.cfoMissingFlag;
    } else {
      if (!risk.levelsValid) {
        skipLogs.push({
          symbol: stock.symbol,
          stage: 'QUALITY',
          reasonCode: 'INVALID_LEVELS',
          detail: `${stock.symbol}: Swing SL/Level validation failed (${risk.actionLabel})`,
        });
        return null;
      }
      const swingGate = evaluateSwingStrictFundamentalsAndEarningsV2({
        isFinancial: isFin,
        fund,
        hdRating: evalRes.hdRating,
        passCount,
        failCount,
        rrValue: rrNum,
        config: cfg,
      });
      if (!swingGate.passed) {
        skipLogs.push({
          symbol: stock.symbol,
          stage: 'QUALITY',
          reasonCode: swingGate.reason || 'MISSING_FUNDAMENTALS',
          detail: `${stock.symbol}: Swing fundamental/earnings reject (${swingGate.reason})`,
        });
        return null;
      }
      nextEarningsDateIso = swingGate.nextEarningsDateIso;
      earningsDateMissingFlag = swingGate.earningsDateMissingFlag;
    }

    const rankScore =
      evalRes.hdRating * 10 +
      passCount * 3 +
      effectiveRrNum * 2.5 +
      (m.ret3M - benchRet3M) * 0.3 +
      (fund?.roePct ? Math.min(fund.roePct, 30) * 0.2 : 0);

    return {
      symbol: stock.symbol,
      sector: stock.sector,
      section,
      rankScore,
      payload: {
        stock,
        m,
        fund,
        evalRes,
        risk: {
          ...risk,
          target2: effectiveTarget2,
          riskReward: effectiveRiskReward,
        },
        valuation,
        passCount,
        rrNum: effectiveRrNum,
        valuationStretchedFlag,
        cfoToPatRatio,
        cfoMissingFlag,
        nextEarningsDateIso,
        earningsDateMissingFlag,
      },
    } satisfies StrictRankedCandidate<{
      stock: (typeof universe)[number];
      m: ChartMetrics;
      fund: LiveFundamentals | null;
      evalRes: ReturnType<typeof evaluateCandidate>;
      risk: ReturnType<typeof buildSectionRiskLevels>;
      valuation: ReturnType<typeof computeFundamentalFairValue>;
      passCount: number;
      rrNum: number;
      valuationStretchedFlag: boolean;
      cfoToPatRatio: number | null;
      cfoMissingFlag: boolean;
      nextEarningsDateIso: string | null;
      earningsDateMissingFlag: boolean;
    }>;
  });

  const audited = auditedRaw.filter((x): x is NonNullable<typeof x> => x !== null);

  const todayIst = toIstDateKeyStrict(Date.now());
  const selection = selectStrictTopPicksV2({
    rankedCandidates: audited,
    existingOpenCallsAllSections,
    niftyBelow50Ema,
    todayIstDate: todayIst,
    config: cfg,
  });

  skipLogs.push(...selection.skipped);

  const now = new Date();
  const nowIso = now.toISOString();
  const isEn = language === 'en';

  const calls: LockedSystemCall[] = selection.selected.map(({ payload }) => {
    const {
      stock,
      m,
      fund,
      evalRes,
      risk,
      valuation,
      passCount,
      rrNum,
      valuationStretchedFlag,
      cfoToPatRatio,
      cfoMissingFlag,
      nextEarningsDateIso,
      earningsDateMissingFlag,
    } = payload;
    const expiryDate = new Date(now.getTime() + risk.expiryDays * 24 * 60 * 60 * 1000);
    const entryMid = risk.entryMid ?? round2((risk.entryMin + risk.entryMax) / 2);

    const entryRule = isEn
      ? `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, 20 EMA ${fmtCurrency(m.ema20, m.currency)}, 50 EMA ${fmtCurrency(m.ema50, m.currency)}).`
      : `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, 20 EMA ${fmtCurrency(m.ema20, m.currency)}, 50 EMA ${fmtCurrency(m.ema50, m.currency)}).`;

    const exitRule =
      section === 'long_term'
        ? `Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). ${LONG_TERM_EXIT_RULE_EXACT} Target 1: ${fmtCurrency(risk.target1, m.currency)} · Trailed SL: ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} · Target 2: ${fmtCurrency(risk.target2, m.currency)}.`
        : `Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). ${SWING_EXIT_RULE_EXACT} Target 1: ${fmtCurrency(risk.target1, m.currency)} · Trailed SL: ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} · Target 2: ${fmtCurrency(risk.target2, m.currency)}.`;

    const rationale =
      section === 'long_term'
        ? isEn
          ? `${stock.name} passed strict surveillance & compounder fundamental gates (${passCount}/8 checks, HD ${evalRes.hdRating}/10, Fair Value ${fmtCurrency(valuation.fairValue, m.currency)}, 3M ${m.ret3M >= 0 ? '+' : ''}${m.ret3M}% vs Nifty ${benchRet3M}%).`
          : `${stock.name} ne strict surveillance aur compounder fundamental gates pass kiye (${passCount}/8 checks, HD ${evalRes.hdRating}/10, Fair Value ${fmtCurrency(valuation.fairValue, m.currency)}, 3M ${m.ret3M >= 0 ? '+' : ''}${m.ret3M}% vs Nifty ${benchRet3M}%).`
        : isEn
          ? `${stock.name} passed strict picks swing filter (${passCount}/8 checks, HD ${evalRes.hdRating}/10, RSI ${m.rsi14}, above 20/50/200 EMA, R:R ${risk.riskReward}).`
          : `${stock.name} ne strict picks swing filter pass kiya (${passCount}/8 checks, HD ${evalRes.hdRating}/10, RSI ${m.rsi14}, 20/50/200 EMA ke upar, R:R ${risk.riskReward}).`;

    const accuracyScore = computeCallAccuracyScore({
      hdRating: evalRes.hdRating,
      passCount,
      totalChecks: evalRes.parameters.length,
      rrValue: rrNum,
      volumeRatio: m.volumeRatio,
    });

    // Lock entryPriceRef to actual call-time market CMP (fallback to entryMid only if outside SL..T1)
    const lockedEntryRef =
      m.currentPrice > risk.stopLoss && m.currentPrice < risk.target1
        ? round2(m.currentPrice)
        : entryMid;

    return {
      id: `lock_${section}_${stock.stockMarket}_${stock.symbol}_${now.getTime()}`,
      section,
      market: stock.stockMarket,
      symbol: stock.symbol,
      companyName: m.companyName || stock.name,
      exchange: m.exchange,
      sector: stock.sector,
      currency: m.currency,
      calledAt: nowIso,
      callDateLabel: formatShortDate(nowIso, true),
      expiryAt: section === 'long_term' ? '' : expiryDate.toISOString(),
      callExpiryLabel: section === 'long_term' ? '' : formatShortDate(expiryDate, true),
      expiryDays: section === 'long_term' ? 0 : risk.expiryDays,
      holdingWindow: section === 'long_term' ? 'Long Term (1Y+)' : risk.holdingWindow,
      entryPriceRef: lockedEntryRef,
      entryMin: risk.entryMin,
      entryMax: risk.entryMax,
      stopLoss: risk.stopLoss,
      target1: risk.target1,
      target2: risk.target2,
      riskReward: risk.riskReward,
      slLogic: risk.slLogic,
      targetLogic: risk.targetLogic,
      expiryLogic: section === 'long_term' ? '' : risk.expiryLogic,
      hdRating: evalRes.hdRating,
      accuracyScore,
      passCount,
      totalChecks: evalRes.parameters.length,
      setupType:
        section === 'long_term'
          ? 'Strict A+ Compounder (1Y+)'
          : `Strict A+ Swing (~${risk.expiryDays}d)`,
      entryRule,
      exitRule,
      rationale,
      parameters: evalRes.parameters,
      sources: [
        {
          index: 1,
          title: `${stock.symbol} Live Exchange Chart`,
          uri: m.chartUrl,
          domain: 'finance.yahoo.com',
        },
      ],
      status: 'ACTIVE',
      isClosed: false,
      currentPrice: m.currentPrice,
      dayChangePct: m.dayChangePct,
      liveReturnPct:
        lockedEntryRef > 0 ? round2(((m.currentPrice - lockedEntryRef) / lockedEntryRef) * 100) : 0,
      highestPriceSinceCall: Math.max(lockedEntryRef, m.currentPrice),
      lowestPriceSinceCall: Math.min(lockedEntryRef, m.currentPrice),
      daysHeld: 0,
      lastCheckedAt: nowIso,
      retentionUntil: new Date(
        now.getTime() +
          (section === 'long_term' ? cfg.RETENTION_DAYS_LONG_TERM : cfg.RETENTION_DAYS_SWING) *
            24 *
            60 *
            60 *
            1000
      ).toISOString(),
      healthStatus: 'INTACT',
      healthWeakStreakDays: 0,
      rawHealthStatus: 'INTACT',
      ...(section === 'long_term'
        ? {
            longTermPolicyVersion: 'v2' as const,
            thesisStatus: 'INTACT' as const,
            cfoToPatRatio,
            cfoMissingFlag,
            valuationStretchedFlag,
            complianceDisclaimer: cfg.LONG_TERM_COMPLIANCE_DISCLAIMER,
          }
        : {
            swingPolicyVersion: 'v2' as const,
            nextEarningsDateIso,
            earningsDateMissingFlag,
            complianceDisclaimer: cfg.SWING_COMPLIANCE_DISCLAIMER,
          }),
      reportMetaV2: {
        fairValue: valuation.fairValue > 0 ? valuation.fairValue : null,
        ema200: m.ema200 > 0 ? m.ema200 : null,
        ema200SlopePct: Number.isFinite(m.ema200SlopePct) ? m.ema200SlopePct : null,
        ret3Y: Number.isFinite(m.ret3Y) ? m.ret3Y : null,
        ret1Y: Number.isFinite(m.ret1Y) ? m.ret1Y : null,
        ret3M: Number.isFinite(m.ret3M) ? m.ret3M : null,
        fundamentals: fund
          ? {
              roePct: fund.roePct,
              trailingPe: fund.trailingPe,
              debtToEquityRatio: fund.debtToEquityRatio,
              revenueGrowthPct: fund.revenueGrowthPct,
              profitMarginPct: fund.profitMarginPct,
              marketCapCr: fund.marketCapCr,
              operatingCashflowCr: fund.operatingCashflowCr ?? null,
              netIncomeToCommonCr: fund.netIncomeToCommonCr ?? null,
              cfoToPatRatio: cfoToPatRatio ?? fund.cfoToPatRatio ?? null,
            }
          : undefined,
      },
    };
  });

  const dailyIssuedSoFar = existingOpenCallsAllSections.filter(
    (c) => !c.isClosed && toIstDateKeyStrict(c.calledAt) === todayIst
  ).length;

  const funnel = buildStrictPicksFunnelSummaryV2({
    universeCount: universe.length,
    liquidityPassedCount,
    qualityPassedCount,
    selectedCount: calls.length,
    dailyNewCap: selection.effectiveDailyCap,
    dailyIssuedSoFar: dailyIssuedSoFar + calls.length,
    niftyBelow50Ema,
    totalOpenCombined: selection.totalOpenAfter,
    skipLogs,
    config: cfg,
    evaluatedAt: nowIso,
  });

  logStrictPicksFunnelV2(section, funnel);
  return { calls, funnel };
}

async function discoverNewHighConvictionCalls(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  slotsAvailable: number;
  excludedSymbols: Set<string>;
  benchRet1M: number;
  benchRet3M: number;
  openLongTermCalls?: LockedSystemCall[];
  openSwingCalls?: LockedSystemCall[];
}): Promise<LockedSystemCall[]> {
  const {
    section,
    language,
    slotsAvailable,
    excludedSymbols,
    benchRet1M,
    benchRet3M,
    openLongTermCalls = [],
    openSwingCalls = [],
  } = params;
  if (slotsAvailable <= 0) return [];
  const cfg = getLockedCallsConfig();

  // P0 Safety: Fetch NSE ASM/GSM surveillance list unconditionally for Long Term (and Swing) discovery
  const asmGsm = await fetchNseAsmGsmSymbols();

  // Unified India (NSE + BSE) universe: NSE primary for dual-listed stocks + BSE-exclusive liquid stocks
  type TaggedStock = (typeof NIFTY_500_UNIVERSE)[number] & { stockMarket: SwingMarket };
  const unifiedUniverse: TaggedStock[] = [];
  const seenSyms = new Set<string>();
  for (const s of NIFTY_500_UNIVERSE) {
    const u = normalizeLockedSymbol(s.symbol);
    if (u && !seenSyms.has(u) && !excludedSymbols.has(u)) {
      seenSyms.add(u);
      unifiedUniverse.push({ ...s, symbol: u, stockMarket: 'NSE' });
    }
  }
  for (const s of BSE_LIQUID_UNIVERSE) {
    const u = normalizeLockedSymbol(s.symbol);
    if (u && !seenSyms.has(u) && !excludedSymbols.has(u)) {
      seenSyms.add(u);
      unifiedUniverse.push({ ...s, symbol: u, stockMarket: 'BSE' });
    }
  }

  // Stage 1: Fetch chart metrics across the full official Nifty 500 + BSE liquid universe (strict single-exchange feed per stock!)
  const chartResults = await mapWithConcurrency(unifiedUniverse, 24, async (stock) => {
    const m = await fetchChartMetrics(stock.symbol, stock.stockMarket, false);
    if (!m || m.currentPrice <= 0) return null;
    if (m.isMultiYearWeak) return null;

    // P0 Unified Surveillance Safety (ASM/GSM + Circuit-Lock) across BOTH Swing & Long Term
    const stage1Surv = evaluateLongTermSurveillanceV2({
      symbol: stock.symbol,
      dayChangePct: m.dayChangePct,
      dayHigh: m.dayHigh,
      dayLow: m.dayLow,
      asmGsmSymbols: asmGsm.symbols,
      currentPrice: m.currentPrice,
      config: cfg,
    });
    if (!stage1Surv.passed) return null;

    if (section === 'swing') {
      const minLiq =
        stock.stockMarket === 'BSE' ? cfg.SWING_BSE_MIN_TURNOVER_CR : cfg.SWING_NSE_MIN_TURNOVER_CR;
      if (m.avgTurnoverCr < minLiq) return null;

      const above20 = m.currentPrice >= m.ema20;
      const above50 = m.currentPrice >= m.ema50;
      const above200 = m.currentPrice >= m.ema200;

      // Ultra-strict Swing (1W–2M) pre-filter: clean bullish EMA stack, near 52W high (<=15% DD), RSI 45–65, above 20 EMA, no red breakdown
      if (!above20 || !above50 || !above200) return null;
      if (m.ema20 < m.ema50 * 0.995 || m.ema50 < m.ema200 * 0.995) return null;
      if (m.ema200SlopePct <= 0) return null;
      if (m.drawdownFromHighPct < -15) return null;
      if (m.rsi14 < 45 || m.rsi14 > 65) return null;
      if (m.macdHist <= 0) return null;
      if (m.atrPct < 1.0 || m.atrPct > 4.6) return null;
      if (m.ret1M < benchRet1M || m.ret3M < benchRet3M - 2) return null;
      if (m.dayChangePct < -0.4 || m.volumeRatio < 0.85) return null;
      const dist20 = m.ema20 > 0 ? ((m.currentPrice - m.ema20) / m.ema20) * 100 : 100;
      if (dist20 < -0.5 || dist20 > 3.0) return null;
    } else {
      // P1 Relaxed Long-Term Compounder Stage 1
      const stage1Lt = evaluateLongTermStage1FilterV2({
        market: stock.stockMarket,
        m,
        config: cfg,
      });
      if (!stage1Lt.passed) return null;
    }

    const ltMomentumTieBreaker =
      section === 'long_term'
        ? (m.macdHist > 0 ? 4 : 0) + (m.dayChangePct >= -0.6 ? 2 : 0)
        : 0;
    const preScore =
      (m.ret1M - benchRet1M) * 0.4 +
      (m.ret3M - benchRet3M) * 0.35 +
      (m.volumeRatio >= 1.1 ? 8 : 0) +
      (section === 'long_term'
        ? Math.min(30, m.ret3Y * 0.2) + ltMomentumTieBreaker
        : Math.min(12, m.ret1W * 1.2));

    return { stock, m, preScore };
  });

  const topShortlist = chartResults
    .filter((x): x is { stock: TaggedStock; m: ChartMetrics; preScore: number } => x !== null)
    .sort((a, b) => b.preScore - a.preScore)
    .slice(0, 14);

  if (topShortlist.length === 0) return [];

  // Stage 2: Deep Fundamental + Surveillance (T2T) + 8-Point Audit on top deterministic shortlist
  const audited = await mapWithConcurrency(topShortlist, 5, async ({ stock, m }) => {
    const [fund, t2tInfo] = await Promise.all([
      fetchLiveFundamentals(stock.symbol, stock.stockMarket),
      stock.stockMarket === 'NSE'
        ? fetchNseSeriesAndCircuitBand(stock.symbol).catch(() => null)
        : Promise.resolve(null),
    ]);

    // P0 Unified Surveillance Safety (ASM/GSM + T2T BE/BZ/T/Z + Circuit-Lock) across BOTH Swing & Long Term
    const stage2Surv = evaluateLongTermSurveillanceV2({
      symbol: stock.symbol,
      dayChangePct: m.dayChangePct,
      dayHigh: m.dayHigh,
      dayLow: m.dayLow,
      asmGsmSymbols: asmGsm.symbols,
      t2tSeriesInfo: t2tInfo,
      currentPrice: m.currentPrice,
      config: cfg,
    });
    if (!stage2Surv.passed) return null;

    const isFin = isFinancialSector(stock.sector, stock.name);
    const evalRes = evaluateCandidate(stock, m, benchRet1M, benchRet3M, section, stock.stockMarket, 'nifty500', fund);
    const risk = buildSectionRiskLevels(m, section, 'nifty500');
    const valuation = computeFundamentalFairValue(m, fund, stock.sector, stock.name);

    const passCount = evalRes.parameters.filter((p) => p.status === 'pass').length;
    const failCount = evalRes.parameters.filter((p) => p.status === 'fail').length;
    const rrNum = parseRrRatio(risk.riskReward);
    const entryMidPreview = risk.entryMid ?? round2((risk.entryMin + risk.entryMax) / 2);

    // Zero-Fail High-Accuracy Gate + Step 2/5 Strict RSI & Level Validation
    if (failCount > 0) return null;
    if (!risk.levelsValid || !risk.buySignalAllowed) return null;

    let finalTarget2 = risk.target2;
    let finalRiskReward = risk.riskReward;
    let finalRrNum = rrNum;
    let valuationStretchedFlag = false;
    let cfoToPatRatio: number | null = fund?.cfoToPatRatio ?? null;
    let cfoMissingFlag = false;
    let nextEarningsDateIso: string | null = fund?.nextEarningsDateIso ?? null;
    let earningsDateMissingFlag = false;

    if (section === 'swing') {
      // P0/P1 Fail-Closed Swing Fundamental, MCap >= ₹1,000 Cr & 5-Day Pre-Earnings Blackout Gate
      const swingGate = evaluateSwingStrictFundamentalsAndEarningsV2({
        isFinancial: isFin,
        fund,
        hdRating: evalRes.hdRating,
        passCount,
        failCount,
        rrValue: rrNum,
        config: cfg,
      });
      if (!swingGate.passed) return null;
      nextEarningsDateIso = swingGate.nextEarningsDateIso;
      earningsDateMissingFlag = swingGate.earningsDateMissingFlag;
    } else {
      // P0/P1 Fail-Closed Long Term Compounder Fundamental Gate
      const strictFund = evaluateLongTermStrictFundamentalsV2({
        isFinancial: isFin,
        fund,
        valuation,
        hdRating: evalRes.hdRating,
        passCount,
        failCount,
        entryMid: entryMidPreview,
        stopLoss: risk.stopLoss,
        target1: risk.target1,
        target2: risk.target2,
        config: cfg,
      });
      if (!strictFund.passed) return null;
      finalTarget2 = strictFund.adjustedTarget2;
      finalRiskReward = strictFund.adjustedRiskReward;
      finalRrNum = strictFund.adjustedRrValue;
      valuationStretchedFlag = strictFund.valuationStretchedFlag;
      cfoToPatRatio = strictFund.cfoToPatRatio;
      cfoMissingFlag = strictFund.cfoMissingFlag;
    }

    // Feature-flagged V2 New-Call Creation Guard: block age 0d call if live health is WARNING/EXIT or flags fail
    if (isLockedHealthGuardV2Enabled()) {
      const healthGate = shouldBlockNewCallByHealthV2({
        scope: section === 'long_term' ? 'long_term' : 'swing',
        currentPrice: m.currentPrice,
        entryPriceRef: entryMidPreview,
        stopLoss: risk.stopLoss,
        ema20: m.ema20,
        ema50: m.ema50,
        ema200: m.ema200,
        rsi14: m.rsi14,
        macdHist: m.macdHist,
        dayChangePct: m.dayChangePct,
        isMarketOpen: getIndianMarketSessionState().isOpen,
        flagEnabled: true,
      });
      if (healthGate.blocked) return null;
    }

    // PART 6 (flag HEALTH_LABEL_ENABLED, default ON): New call (0d) par WARNING/EXIT aaye to call bane hi nahi!
    if (isHealthLabelEnabled()) {
      const negNewsSet = getVerifiedNegativeNewsSymbolsRecent();
      const hlGate = shouldBlockNewCallByHealthLabelV2({
        close: m.currentPrice,
        entryPriceRef: entryMidPreview,
        stopLoss: risk.stopLoss,
        ema20: m.ema20,
        ema50: m.ema50,
        rsi14: m.rsi14,
        macdHist: m.macdHist,
        hasVerifiedNegativeNews: negNewsSet.has(normalizeLockedSymbol(stock.symbol)),
        niftyVixGuardBad: false,
      });
      if (hlGate.blocked) return null;
    }

    // Deterministic final conviction score (no randomness!)
    const convictionScore =
      evalRes.hdRating * 10 +
      passCount * 3 +
      finalRrNum * 2.5 +
      (fund?.roePct ? Math.min(fund.roePct, 30) * 0.25 : 0) +
      (section === 'long_term' ? Math.max(-5, Math.min(15, valuation.upsidePct * 0.35)) : 0);

    return {
      stock,
      m,
      fund,
      evalRes,
      risk: {
        ...risk,
        target2: finalTarget2,
        riskReward: finalRiskReward,
      },
      valuation,
      passCount,
      convictionScore,
      valuationStretchedFlag,
      cfoToPatRatio,
      cfoMissingFlag,
      nextEarningsDateIso,
      earningsDateMissingFlag,
    };
  });

  // Portfolio-wide Sector Cap (max 2 OPEN per section/sector AND max 3 combined OPEN Swing+LT/sector)
  const ranked = audited
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.convictionScore - a.convictionScore || a.stock.symbol.localeCompare(b.stock.symbol));

  const picked: typeof ranked = [];
  const usedSymbols = new Set<string>();
  const simulatedOpenLt: Array<{ sector: string; isClosed: boolean }> = openLongTermCalls
    .filter((c) => !c.isClosed)
    .map((c) => ({ sector: c.sector, isClosed: false }));
  const simulatedOpenSwing: Array<{ sector: string; isClosed: boolean }> = openSwingCalls
    .filter((c) => !c.isClosed)
    .map((c) => ({ sector: c.sector, isClosed: false }));

  for (const item of ranked) {
    if (picked.length >= slotsAvailable) break;
    const baseSym = normalizeLockedSymbol(item.stock.symbol);
    if (!baseSym || usedSymbols.has(baseSym) || excludedSymbols.has(baseSym)) continue;

    if (section === 'long_term') {
      const cap = canAcceptSectorUnderPortfolioCapV2({
        sector: item.stock.sector,
        openLongTermCalls: simulatedOpenLt,
        openSwingCalls: simulatedOpenSwing,
        config: cfg,
      });
      if (!cap.allowed) continue;
      simulatedOpenLt.push({ sector: item.stock.sector, isClosed: false });
    } else {
      const cap = canAcceptSwingSectorUnderPortfolioCapV2({
        sector: item.stock.sector,
        openSwingCalls: simulatedOpenSwing,
        openLongTermCalls: simulatedOpenLt,
        config: cfg,
      });
      if (!cap.allowed) continue;
      simulatedOpenSwing.push({ sector: item.stock.sector, isClosed: false });
    }

    usedSymbols.add(baseSym);
    picked.push(item);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const isEn = language === 'en';

  return picked.map(
    ({
      stock,
      m,
      fund,
      evalRes,
      risk,
      valuation,
      passCount,
      valuationStretchedFlag,
      cfoToPatRatio,
      cfoMissingFlag,
      nextEarningsDateIso,
      earningsDateMissingFlag,
    }) => {
      const expiryDate = new Date(now.getTime() + risk.expiryDays * 24 * 60 * 60 * 1000);
      const entryMid = risk.entryMid ?? round2((risk.entryMin + risk.entryMax) / 2);

      const entryRule =
        section === 'long_term'
          ? isEn
            ? `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, 50–20 EMA accumulation zone: 20E ${fmtCurrency(m.ema20, m.currency)}, 50E ${fmtCurrency(m.ema50, m.currency)}).`
            : `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, 50–20 EMA accumulation zone: 20E ${fmtCurrency(m.ema20, m.currency)}, 50E ${fmtCurrency(m.ema50, m.currency)}).`
          : isEn
            ? `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, within 3% of 20 EMA ${fmtCurrency(m.ema20, m.currency)}).`
            : `${risk.actionLabel}: Entry Zone ${fmtCurrency(risk.entryMin, m.currency)}–${fmtCurrency(risk.entryMax, m.currency)} (RSI ${m.rsi14}, 20 EMA ${fmtCurrency(m.ema20, m.currency)} ke 3% ke andar).`;

      const exitRule =
        section === 'long_term'
          ? `Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). ${LONG_TERM_EXIT_RULE_EXACT} Target 1: ${fmtCurrency(risk.target1, m.currency)} · Trailed SL: ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} · Target 2: ${fmtCurrency(risk.target2, m.currency)}.`
          : `Strict SL ${fmtCurrency(risk.stopLoss, m.currency)} (${risk.slLogic}). ${SWING_EXIT_RULE_EXACT} Target 1: ${fmtCurrency(risk.target1, m.currency)} · Trailed SL: ${fmtCurrency(risk.trailedSlAfterT1 ?? risk.stopLoss, m.currency)} · Target 2: ${fmtCurrency(risk.target2, m.currency)}.`;

      const rationale =
        section === 'long_term'
          ? isEn
            ? `${stock.name} passed ${passCount}/8 strict compounder & surveillance checks (HD Rating ${evalRes.hdRating}/10, Fair Value ${fmtCurrency(valuation.fairValue, m.currency)} [${valuation.upsidePct >= 0 ? '+' : ''}${valuation.upsidePct}%], 3Y ${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}%) with rising 200 DMA structure.`
            : `${stock.name} ne ${passCount}/8 strict compounder aur surveillance checks pass kiye hain (HD Rating ${evalRes.hdRating}/10, Fair Value ${fmtCurrency(valuation.fairValue, m.currency)} [${valuation.upsidePct >= 0 ? '+' : ''}${valuation.upsidePct}%], 3Y ${m.ret3Y >= 0 ? '+' : ''}${m.ret3Y}%) aur rising 200 DMA ke upar strong hai.`
          : isEn
            ? `${stock.name} passed ${passCount}/8 high-conviction swing checks (HD Rating ${evalRes.hdRating}/10, RSI ${m.rsi14}, above 20/50/200 EMA, R:R ${risk.riskReward}).`
            : `${stock.name} ne ${passCount}/8 high-conviction swing checks pass kiye hain (HD Rating ${evalRes.hdRating}/10, RSI ${m.rsi14}, 20/50/200 EMA ke upar, R:R ${risk.riskReward}).`;

      const rrNum = parseRrRatio(risk.riskReward);
      const accuracyScore = computeCallAccuracyScore({
        hdRating: evalRes.hdRating,
        passCount,
        totalChecks: evalRes.parameters.length,
        rrValue: rrNum,
        volumeRatio: m.volumeRatio,
      });

      // Lock entryPriceRef to actual call-time market CMP (fallback to entryMid only if outside SL..T1)
      const lockedEntryRef =
        m.currentPrice > risk.stopLoss && m.currentPrice < risk.target1
          ? round2(m.currentPrice)
          : entryMid;

      return {
        id: `lock_${section}_${stock.stockMarket}_${stock.symbol}_${now.getTime()}`,
        section,
        market: stock.stockMarket,
        symbol: stock.symbol,
        companyName: m.companyName || stock.name,
        exchange: m.exchange,
        sector: stock.sector,
        currency: m.currency,
        calledAt: nowIso,
        callDateLabel: formatShortDate(nowIso, true),
        expiryAt: section === 'long_term' ? '' : expiryDate.toISOString(),
        callExpiryLabel: section === 'long_term' ? '' : formatShortDate(expiryDate, true),
        expiryDays: section === 'long_term' ? 0 : risk.expiryDays,
        holdingWindow: section === 'long_term' ? 'Long Term (1Y+)' : risk.holdingWindow,
        entryPriceRef: lockedEntryRef,
        entryMin: risk.entryMin,
        entryMax: risk.entryMax,
        stopLoss: risk.stopLoss,
        target1: risk.target1,
        target2: risk.target2,
        riskReward: risk.riskReward,
        slLogic: risk.slLogic,
        targetLogic: risk.targetLogic,
        expiryLogic: section === 'long_term' ? '' : risk.expiryLogic,
        hdRating: evalRes.hdRating,
        accuracyScore,
        passCount,
        totalChecks: evalRes.parameters.length,
        setupType:
          section === 'long_term'
            ? 'A+ Compounder (1Y+)'
            : `A+ High-Conviction Swing (~${risk.expiryDays}d)`,
        entryRule,
        exitRule,
        rationale,
        parameters: evalRes.parameters,
        sources: [
          {
            index: 1,
            title: `${stock.symbol} Live Exchange Chart`,
            uri: m.chartUrl,
            domain: 'finance.yahoo.com',
          },
        ],
        status: 'ACTIVE',
        isClosed: false,
        currentPrice: m.currentPrice,
        dayChangePct: m.dayChangePct,
        liveReturnPct:
          lockedEntryRef > 0 ? round2(((m.currentPrice - lockedEntryRef) / lockedEntryRef) * 100) : 0,
        highestPriceSinceCall: Math.max(lockedEntryRef, m.currentPrice),
        lowestPriceSinceCall: Math.min(lockedEntryRef, m.currentPrice),
        daysHeld: 0,
        lastCheckedAt: nowIso,
        retentionUntil: new Date(
          now.getTime() + (section === 'long_term' ? 365 : 90) * 24 * 60 * 60 * 1000
        ).toISOString(),
        healthStatus: 'INTACT',
        healthWeakStreakDays: 0,
        rawHealthStatus: 'INTACT',
        ...(section === 'long_term'
          ? {
              longTermPolicyVersion: 'v2' as const,
              thesisStatus: 'INTACT' as const,
              cfoToPatRatio,
              cfoMissingFlag,
              valuationStretchedFlag,
              complianceDisclaimer: cfg.LONG_TERM_COMPLIANCE_DISCLAIMER,
            }
          : {
              swingPolicyVersion: 'v2' as const,
              nextEarningsDateIso,
              earningsDateMissingFlag,
              complianceDisclaimer: cfg.SWING_COMPLIANCE_DISCLAIMER,
            }),
        reportMetaV2: {
          fairValue: valuation.fairValue > 0 ? valuation.fairValue : null,
          ema200: m.ema200 > 0 ? m.ema200 : null,
          ema200SlopePct: Number.isFinite(m.ema200SlopePct) ? m.ema200SlopePct : null,
          ret3Y: Number.isFinite(m.ret3Y) ? m.ret3Y : null,
          ret1Y: Number.isFinite(m.ret1Y) ? m.ret1Y : null,
          ret3M: Number.isFinite(m.ret3M) ? m.ret3M : null,
          fundamentals: fund
            ? {
                roePct: fund.roePct,
                trailingPe: fund.trailingPe,
                debtToEquityRatio: fund.debtToEquityRatio,
                revenueGrowthPct: fund.revenueGrowthPct,
                profitMarginPct: fund.profitMarginPct,
                marketCapCr: fund.marketCapCr,
                operatingCashflowCr: fund.operatingCashflowCr ?? null,
                netIncomeToCommonCr: fund.netIncomeToCommonCr ?? null,
                cfoToPatRatio: cfoToPatRatio ?? fund.cfoToPatRatio ?? null,
              }
            : undefined,
        },
      };
    }
  );
}

async function runLockedDeskCore(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  evaluateNew: boolean;
  triggerSource?: LockedDeskTriggerSource;
}): Promise<LockedDeskResponse> {
  const { section, market, language, evaluateNew } = params;
  const triggerSource: LockedDeskTriggerSource =
    params.triggerSource || (evaluateNew ? 'manual' : 'sync');
  const store = readLockedStore();
  const stickyMode = isStickyLiveCallsEnabled();
  const strictPicksMode = isStrictPicksEnabled();
  const lockedCfg = getLockedCallsConfig();

  // Ranked High-Accuracy Slots:
  // - Flag OFF (legacy): Long Term up to 12 (base 8), Swing up to 8 (base 4).
  // - Flag ON (PART 4 Sticky): single config-driven MAX_OPEN_CALLS (default 12); append-only.
  // - Flag ON (PART 5 Strict Picks): combined Long+Swing max OPEN cap (default 10) enforced without evicting old OPEN.
  const baseLiveSlots = strictPicksMode
    ? lockedCfg.STRICT_MAX_TOTAL_OPEN_COMBINED
    : stickyMode
      ? lockedCfg.MAX_OPEN_CALLS
      : section === 'long_term'
        ? lockedCfg.LEGACY_BASE_LIVE_SLOTS_LONG_TERM
        : lockedCfg.LEGACY_BASE_LIVE_SLOTS_SWING;
  const maxLiveSlots = strictPicksMode
    ? lockedCfg.STRICT_MAX_TOTAL_OPEN_COMBINED
    : stickyMode
      ? lockedCfg.MAX_OPEN_CALLS
      : section === 'long_term'
        ? lockedCfg.LEGACY_MAX_LIVE_SLOTS_LONG_TERM
        : lockedCfg.LEGACY_MAX_LIVE_SLOTS_SWING;
  const retentionDays =
    section === 'swing' ? lockedCfg.RETENTION_DAYS_SWING : lockedCfg.RETENTION_DAYS_LONG_TERM;
  const cadenceDays = 0; // Never artificially block a genuine A+ ranked call

  // Unified India (NSE + BSE) partition for this section — strictly deduplicated by (section, canonicalSymbol)
  const rawBucketCalls = dedupeLockedCalls(
    store.calls.filter((c) => c.section === section)
  );
  const activeBucket = rawBucketCalls.filter((c) => !c.isClosed);
  const alreadyClosedBucket = rawBucketCalls.filter((c) => c.isClosed);

  const healthLabelMode = isHealthLabelEnabled();
  const [marketFilterSnap, negativeNewsSymbols] = healthLabelMode
    ? await Promise.all([
        fetchLiveMarketFilterSnapshot().catch(() => null),
        Promise.resolve(getVerifiedNegativeNewsSymbolsRecent()),
      ])
    : [null, undefined];
  const niftyVixGuardBad = Boolean(marketFilterSnap && marketFilterSnap.blocked);

  const refreshedActive = await mapWithConcurrency(activeBucket, 4, (c) =>
    refreshActiveCallStatus(
      c,
      healthLabelMode ? { niftyVixGuardBad, negativeNewsSymbols } : undefined
    )
  );

  // Check shadow rule-completion (SL / Target / Expiry) on any MANUAL_EXIT calls still locked from re-entry
  const refreshedClosedBucket = await mapWithConcurrency(alreadyClosedBucket, 3, (c) =>
    isManualCloseReentryLocked(c) ? refreshManualExitRuleCooldown(c) : Promise.resolve(c)
  );

  // 2. Strict 90d (Swing) / 365d (Long Term) never-disappear retention — NEVER drop any live call!
  const nowMs = Date.now();
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  const allBucketAfterRefresh = [...refreshedActive, ...refreshedClosedBucket].filter((c) => {
    if (!c.isClosed) return true;
    // Never expire a MANUAL_EXIT record while its shadow rule lock is still active
    if (isManualCloseReentryLocked(c)) return true;
    const retentionMs = c.retentionUntil ? Date.parse(c.retentionUntil) : NaN;
    if (!Number.isNaN(retentionMs) && nowMs < retentionMs) return true;
    const closedMs = Date.parse(c.closedAt || c.calledAt);
    return Number.isNaN(closedMs) ? true : closedMs >= cutoffMs;
  });

  let liveCalls = allBucketAfterRefresh.filter((c) => !c.isClosed);
  const closedCalls = allBucketAfterRefresh.filter((c) => c.isClosed);

  // 3. Check Market Regime (NIFTY 50 unified Indian market benchmark)
  const regimeInfo = await evaluateMarketRegime('NSE');
  let newCallIssuedMessage = '';
  let strictPicksFunnel: StrictPicksFunnelSummary | undefined = strictPicksMode
    ? lastStrictFunnelBySection.get(section)
    : undefined;

  // 4. Deterministic New Call Issuance:
  //    - Plain sync (evaluateNew: false) NEVER spawns surprise new calls.
  //    - Background auto-scan ('auto') only fills open base slots during live market hours (never auto-stuffs bonus slots).
  //    - Manual "Check New Call" ('manual') may also fill stronger A+ bonus slots up to maxLiveSlots.
  const otherSectionOpenCalls = store.calls.filter((c) => !c.isClosed && c.section !== section);
  const combinedOpenCount = liveCalls.length + otherSectionOpenCalls.length;
  const shouldAttemptNew = evaluateNew;
  const baseSlotsOpen = strictPicksMode
    ? Math.max(0, lockedCfg.STRICT_MAX_TOTAL_OPEN_COMBINED - combinedOpenCount)
    : Math.max(0, baseLiveSlots - liveCalls.length);
  const bonusSlotsOpen =
    !strictPicksMode &&
    baseSlotsOpen === 0 &&
    evaluateNew &&
    triggerSource === 'manual' &&
    liveCalls.length < maxLiveSlots
      ? maxLiveSlots - liveCalls.length
      : 0;
  const slotsAvailable = baseSlotsOpen > 0 ? baseSlotsOpen : bonusSlotsOpen;

  if (shouldAttemptNew && slotsAvailable > 0) {
    // Check 15-day cadence for Long Term if at least 1 call was already issued recently (bonus A+ can bypass only if >= 8.6)
    let cadenceBlocked = false;
    let nextCadenceDaysLeft = 0;
    if (cadenceDays > 0 && allBucketAfterRefresh.length > 0 && liveCalls.length > 0 && bonusSlotsOpen === 0) {
      const mostRecentCallMs = Math.max(
        ...allBucketAfterRefresh.map((c) => Date.parse(c.calledAt) || 0)
      );
      const daysSinceLast = (Date.now() - mostRecentCallMs) / (24 * 60 * 60 * 1000);
      if (daysSinceLast < cadenceDays) {
        cadenceBlocked = true;
        nextCadenceDaysLeft = Math.ceil(cadenceDays - daysSinceLast);
      }
    }

    if (regimeInfo.regime === 'WEAK') {
      newCallIssuedMessage =
        language === 'en'
          ? 'Market regime is weak — 0 new calls issued to protect capital.'
          : 'Market weak zone me hai — naya call issue nahi kiya gaya (capital protection).';
    } else if (regimeInfo.regime === 'REGIME_UNKNOWN') {
      const sectionLabel = section === 'long_term' ? 'Long Term' : 'Swing';
      newCallIssuedMessage =
        language === 'en'
          ? `Benchmark feed unavailable (REGIME_UNKNOWN) — new ${sectionLabel} discovery paused (fail-closed safety).`
          : `Nifty/Sensex benchmark feed unavailable (REGIME_UNKNOWN) — fail-closed safety ke tahat naya ${sectionLabel} call block hai.`;
    } else if (cadenceBlocked) {
      newCallIssuedMessage =
        language === 'en'
          ? `Long Term cadence active: top compounders every 15–30 days. Next review slot in ~${nextCadenceDaysLeft}d.`
          : `Long Term rule: 15–30 din me top compounders. Agla review ~${nextCadenceDaysLeft} din me khulega.`;
    } else {
      // Exclude currently active symbols in THIS section, active symbols in the OTHER section (Swing <-> Long Term mutual exclusion),
      // AND anything closed in this section in the last 14 days (normalized across NSE/BSE)
      const recentCooldownMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
      const excluded = new Set<string>();
      for (const c of liveCalls) excluded.add(normalizeLockedSymbol(c.symbol));
      for (const c of store.calls) {
        if (!c.isClosed && c.section !== section) {
          const sym = normalizeLockedSymbol(c.symbol);
          if (sym) excluded.add(sym);
        }
      }
      for (const c of closedCalls) {
        const sym = normalizeLockedSymbol(c.symbol);
        if (!sym) continue;
        if (c.status === 'MANUAL_EXIT') {
          // User-closed stock stays blocked until original SL / Target / Expiry completes; once completed, immediately unlocked!
          if (isManualCloseReentryLocked(c)) excluded.add(sym);
          continue;
        }
        const cms = Date.parse(c.closedAt || c.calledAt) || 0;
        if (cms >= recentCooldownMs) excluded.add(sym);
      }

      let newlyLocked: LockedSystemCall[] = [];
      if (strictPicksMode) {
        const strictRes = await discoverStrictPicksCallsV2({
          section,
          language,
          excludedSymbols: excluded,
          existingOpenCallsAllSections: [...liveCalls, ...otherSectionOpenCalls],
          benchRet1M: regimeInfo.benchRet1M,
          benchRet3M: regimeInfo.benchRet3M,
          niftyBelow50Ema: regimeInfo.niftyBelow50Ema,
        });
        newlyLocked = strictRes.calls;
        strictPicksFunnel = strictRes.funnel;
        lastStrictFunnelBySection.set(section, strictRes.funnel);
      } else {
        newlyLocked = await discoverNewHighConvictionCalls({
          section,
          market,
          language,
          slotsAvailable,
          excludedSymbols: excluded,
          benchRet1M: regimeInfo.benchRet1M,
          benchRet3M: regimeInfo.benchRet3M,
          openLongTermCalls: section === 'long_term' ? liveCalls : otherSectionOpenCalls,
          openSwingCalls: section === 'swing' ? liveCalls : otherSectionOpenCalls,
        });
      }

      // Bonus slots (above base) accept strong A+ calls (hdRating >= 8.2) — no longer blocked just because #1 is 8.9!
      if (!strictPicksMode && bonusSlotsOpen > 0) {
        newlyLocked = newlyLocked.filter((c) => c.hdRating >= 8.2);
      }

      // Re-check latest disk state right before committing so overlapping/concurrent runs NEVER duplicate a symbol (within OR across Swing/Long Term) or exceed maxLiveSlots
      if (newlyLocked.length > 0) {
        const latestDisk = readLockedStore();
        const latestSectionCalls = dedupeLockedCalls(
          latestDisk.calls.filter((c) => c.section === section)
        );
        const latestExcluded = new Set<string>(excluded);
        for (const c of latestDisk.calls) {
          if (!c.isClosed && c.section !== section) {
            const sym = normalizeLockedSymbol(c.symbol);
            if (sym) latestExcluded.add(sym);
          }
        }
        let latestLiveCount = 0;
        for (const c of latestSectionCalls) {
          const sym = normalizeLockedSymbol(c.symbol);
          if (!c.isClosed) {
            latestLiveCount += 1;
            latestExcluded.add(sym);
          } else if (c.status === 'MANUAL_EXIT') {
            if (isManualCloseReentryLocked(c)) latestExcluded.add(sym);
          } else {
            const cms = Date.parse(c.closedAt || c.calledAt) || 0;
            if (cms >= recentCooldownMs) latestExcluded.add(sym);
          }
        }
        const remainingSlots = Math.max(0, maxLiveSlots - Math.max(liveCalls.length, latestLiveCount));
        const seenNew = new Set<string>();
        newlyLocked = newlyLocked
          .filter((c) => {
            const sym = normalizeLockedSymbol(c.symbol);
            if (!sym || latestExcluded.has(sym) || seenNew.has(sym)) return false;
            seenNew.add(sym);
            return true;
          })
          .slice(0, remainingSlots);
      }

      if (newlyLocked.length > 0) {
        if (stickyMode) {
          const otherOpenSyms = store.calls
            .filter((c) => !c.isClosed && c.section !== section)
            .map((c) => normalizeLockedSymbol(c.symbol));
          const mergedSticky = applyStickyScanMergeV2({
            section,
            existingSectionCalls: [...liveCalls, ...closedCalls],
            otherSectionOpenSymbols: otherOpenSyms,
            proposedNewCalls: newlyLocked,
            config: lockedCfg,
          });
          liveCalls = mergedSticky.openCalls;
          newlyLocked = mergedSticky.addedCalls;
        } else {
          liveCalls = [...newlyLocked, ...liveCalls];
        }
      }

      if (newlyLocked.length > 0) {
        newCallIssuedMessage =
          bonusSlotsOpen > 0
            ? language === 'en'
              ? `Found stronger A+ opportunity (${newlyLocked.map((c) => `${c.symbol} ${c.hdRating}/10`).join(', ')}) — added via flexible A+ slot!`
              : `Chalu calls se bhi stronger A+ opportunity mili (${newlyLocked.map((c) => `${c.symbol} ${c.hdRating}/10`).join(', ')}) — flexible slot me add kiya gaya!`
            : language === 'en'
              ? `System locked ${newlyLocked.length} new A+ ${section === 'swing' ? 'Swing' : 'Long Term'} call${newlyLocked.length > 1 ? 's' : ''}: ${newlyLocked.map((c) => c.symbol).join(', ')}.`
              : `System ne ${newlyLocked.length} naya A+ ${section === 'swing' ? 'Swing' : 'Long Term'} call lock kiya hai: ${newlyLocked.map((c) => c.symbol).join(', ')}.`;
      } else if (evaluateNew) {
        newCallIssuedMessage =
          bonusSlotsOpen > 0
            ? language === 'en'
              ? 'Checked entire market — no stock currently beats your active A+ calls (need Rating >= 8.4 and strictly stronger).'
              : 'Poora market check kiya — abhi koi stock aapke active calls se stronger (8.4+ A+) nahi mila.'
            : language === 'en'
              ? 'No stock passed all strict A+ high-accuracy gates right now — waiting in cash is better than a weak trade.'
              : 'Abhi koi naya stock sabhi strict A+ high-accuracy rules pass nahi kar raha — galat entry se behtar wait karna hai.';
      }
    }
  } else if (evaluateNew && slotsAvailable === 0) {
    newCallIssuedMessage =
      language === 'en'
        ? `Max ${maxLiveSlots} high-conviction calls are already active. New calls open automatically once an active call closes.`
        : `Abhi max ${maxLiveSlots} A+ calls active hain — naya call tabhi aayega jab koi active call T2 ya SL par close ho.`;
  }

  // Backfill accuracyScore & rank live calls highest-accuracy-first (#1 Top Pick -> #2 -> #3...)
  const withAccuracy = (c: LockedSystemCall): LockedSystemCall => ({
    ...c,
    accuracyScore:
      typeof c.accuracyScore === 'number' && Number.isFinite(c.accuracyScore) && c.accuracyScore > 0
        ? Math.round(c.accuracyScore)
        : computeCallAccuracyScore({
            hdRating: c.hdRating,
            passCount: c.passCount,
            totalChecks: c.totalChecks,
            rrValue: parseRrRatio(c.riskReward),
          }),
  });

  liveCalls = liveCalls
    .map(withAccuracy)
    .sort((a, b) => {
      const accDiff = (b.accuracyScore ?? 0) - (a.accuracyScore ?? 0);
      if (accDiff !== 0) return accDiff;
      const ratingDiff = b.hdRating - a.hdRating;
      if (ratingDiff !== 0) return ratingDiff;
      return Date.parse(a.calledAt) - Date.parse(b.calledAt);
    })
    .map((c, idx) => ({ ...c, rank: idx + 1 }));

  const rankedClosedCalls = closedCalls
    .map((c) => ({ ...withAccuracy(c), rank: undefined }))
    .sort(
      (a, b) => Date.parse(b.closedAt || b.calledAt) - Date.parse(a.closedAt || a.calledAt)
    );

  const nowIso = new Date().toISOString();
  const nextLastSwing =
    section === 'swing' && (evaluateNew || !store.lastAutoScanAtSwing)
      ? nowIso
      : store.lastAutoScanAtSwing;
  const nextLastLongTerm =
    section === 'long_term' && (evaluateNew || !store.lastAutoScanAtLongTerm)
      ? nowIso
      : store.lastAutoScanAtLongTerm;
  const sectionLastScan = section === 'swing' ? nextLastSwing : nextLastLongTerm;
  const sectionNextScan = sectionLastScan
    ? new Date(Date.parse(sectionLastScan) + LOCKED_AUTO_SCAN_INTERVAL_MINUTES * 60 * 1000).toISOString()
    : new Date(Date.now() + LOCKED_AUTO_SCAN_INTERVAL_MINUTES * 60 * 1000).toISOString();

  // Race-safe persist: re-read latest disk state before saving so concurrent scans NEVER lose or duplicate any locked call!
  const persistedSectionCalls = mergeAndWriteSectionCalls({
    section,
    updatedSectionCalls: [...liveCalls, ...rankedClosedCalls],
    lastAutoScanAtSwing: nextLastSwing,
    lastAutoScanAtLongTerm: nextLastLongTerm,
    nowIso,
  });

  // Always return the exact deduplicated calls persisted on disk so UI count & disk stay 100% consistent
  liveCalls = persistedSectionCalls
    .filter((c) => !c.isClosed)
    .map((c) => (stickyMode ? { ...withAccuracy(c), stickyState: 'OPEN' as const } : withAccuracy(c)))
    .sort((a, b) => {
      const accDiff = (b.accuracyScore ?? 0) - (a.accuracyScore ?? 0);
      if (accDiff !== 0) return accDiff;
      const ratingDiff = b.hdRating - a.hdRating;
      if (ratingDiff !== 0) return ratingDiff;
      return Date.parse(a.calledAt) - Date.parse(b.calledAt);
    })
    .map((c, idx) => ({ ...c, rank: idx + 1 }));

  const finalClosedCalls = persistedSectionCalls
    .filter((c) => c.isClosed)
    .map((c) => ({
      ...withAccuracy(c),
      rank: undefined,
      ...(stickyMode ? { stickyState: getStickyCallStateV2(c) } : {}),
    }))
    .sort(
      (a, b) => Date.parse(b.closedAt || b.calledAt) - Date.parse(a.closedAt || a.calledAt)
    );
  rankedClosedCalls.length = 0;
  rankedClosedCalls.push(...finalClosedCalls);

  // Compute transparent 3-month track record summary (MANUAL_EXIT strictly excluded from accuracy!)
  const accStats = computeAccuracyExcludingManualExitV2(rankedClosedCalls);
  const winsCount = accStats.winsCount;
  const lossesCount = accStats.lossesCount;
  const winRatePct = accStats.winRatePct;
  const nonManualClosed = rankedClosedCalls.filter((c) => c.status !== 'MANUAL_EXIT');
  const avgClosedReturnPct =
    nonManualClosed.length > 0
      ? round2(
          nonManualClosed.reduce((sum, c) => sum + (c.netReturnPct ?? c.liveReturnPct), 0) /
            nonManualClosed.length
        )
      : null;
  const sectionDeliveryCostPct =
    section === 'long_term'
      ? lockedCfg.LONG_TERM_DELIVERY_COST_PCT
      : lockedCfg.SWING_DELIVERY_COST_PCT;
  const avgNetReturnPct =
    nonManualClosed.length > 0
      ? round2(
          nonManualClosed.reduce((sum, c) => {
            const net =
              typeof c.netReturnPct === 'number'
                ? c.netReturnPct
                : round2(c.liveReturnPct - sectionDeliveryCostPct);
            return sum + net;
          }, 0) / nonManualClosed.length
        )
      : avgClosedReturnPct;
  const closedNetRs = nonManualClosed
    .map((c) => {
      if (typeof c.netR === 'number' && Number.isFinite(c.netR)) return c.netR;
      const riskPct =
        c.entryPriceRef > 0 && c.stopLoss > 0 && c.entryPriceRef > c.stopLoss
          ? ((c.entryPriceRef - c.stopLoss) / c.entryPriceRef) * 100
          : 0;
      if (riskPct <= 0) return null;
      const netPct =
        typeof c.netReturnPct === 'number'
          ? c.netReturnPct
          : round2(c.liveReturnPct - sectionDeliveryCostPct);
      return round2(netPct / riskPct);
    })
    .filter((v): v is number => v !== null);
  const expectancyR =
    closedNetRs.length > 0
      ? round2(closedNetRs.reduce((sum, r) => sum + r, 0) / closedNetRs.length)
      : null;
  const deterioratedCount = liveCalls.filter(
    (c) =>
      c.healthStatus === 'DETERIORATED_WARN' ||
      c.healthStatus === 'CAUTION_WATCH' ||
      c.thesisStatus === 'FUNDAMENTAL_BREAK'
  ).length;

  const summary: LockedDeskSummary = {
    liveCount: stickyMode ? computeStickyLiveCountV2(liveCalls) : liveCalls.length,
    closedCount: rankedClosedCalls.length,
    winsCount,
    lossesCount,
    t2HitCount: rankedClosedCalls.filter((c) => c.status === 'TARGET_2_HIT').length,
    t1BookedCount: rankedClosedCalls.filter((c) => c.status === 'T1_CLOSED_PROFIT').length,
    slHitCount: rankedClosedCalls.filter((c) => c.status === 'SL_HIT').length,
    winRatePct,
    avgClosedReturnPct,
    avgNetReturnPct,
    expectancyR,
    deliveryCostPct: sectionDeliveryCostPct,
    maxLiveSlots,
    cadenceLabel:
      section === 'swing'
        ? 'Nifty 500 (NSE + BSE) · Max 2 Months (10–48d) · Auto-Scan Active'
        : 'Nifty 500 (NSE + BSE) · A+ Compounders (1Y+) · Auto-Scan Active',
    retentionDays,
    deterioratedCount,
  };

  if (strictPicksMode && !strictPicksFunnel) {
    const todayIstNow = toIstDateKeyStrict(Date.now());
    const allOpenNow = [...liveCalls, ...otherSectionOpenCalls];
    const dailyIssuedNow = allOpenNow.filter(
      (c) => toIstDateKeyStrict(c.calledAt) === todayIstNow
    ).length;
    strictPicksFunnel = buildStrictPicksFunnelSummaryV2({
      universeCount: NIFTY_500_UNIVERSE.length,
      liquidityPassedCount: 0,
      qualityPassedCount: 0,
      selectedCount: 0,
      dailyNewCap: computeStrictDailyNewCapV2(regimeInfo.niftyBelow50Ema, lockedCfg),
      dailyIssuedSoFar: dailyIssuedNow,
      niftyBelow50Ema: regimeInfo.niftyBelow50Ema,
      totalOpenCombined: allOpenNow.length,
      skipLogs: [],
      config: lockedCfg,
      evaluatedAt: nowIso,
    });
  }

  const reportV2Mode = isReportV2ServerFlagEnabled();
  const sectionComplianceDisclaimer =
    section === 'long_term'
      ? lockedCfg.LONG_TERM_COMPLIANCE_DISCLAIMER
      : lockedCfg.SWING_COMPLIANCE_DISCLAIMER;

  return {
    section,
    market,
    language,
    syncedAt: nowIso,
    lastAutoScanAt: sectionLastScan,
    nextAutoScanAt: sectionNextScan,
    autoScanIntervalMinutes: LOCKED_AUTO_SCAN_INTERVAL_MINUTES,
    marketRegime: regimeInfo.regime,
    marketNote: regimeInfo.note,
    marketSession: getIndianMarketSessionState(),
    newCallIssuedMessage: newCallIssuedMessage || undefined,
    summary,
    liveCalls: liveCalls.map((c) => ({
      ...c,
      complianceDisclaimer: c.complianceDisclaimer || sectionComplianceDisclaimer,
    })),
    closedCalls: rankedClosedCalls,
    ...(stickyMode ? { stickyModeEnabled: true } : {}),
    ...(strictPicksMode && strictPicksFunnel ? { strictPicksFunnel } : {}),
    ...(regimeInfo.hasBenchData ? { benchRet1M: regimeInfo.benchRet1M } : {}),
    ...(reportV2Mode ? { reportV2Enabled: true } : {}),
    complianceDisclaimer: sectionComplianceDisclaimer,
    dataSourceNote: `Yahoo Finance Live NSE/BSE Feed & NSE Surveillance · Synced ${formatShortDate(nowIso, true)}`,
  };
}

let lockedAutoSchedulerStarted = false;
let lockedAutoScanRunning = false;
let lockedAutoScanStartedAtMs: number | null = null;
const LOCKED_SCAN_STALE_LOCK_MS = 180_000;

function releaseStaleLockedAutoScanLockIfNeeded(nowMs = Date.now()): void {
  if (
    lockedAutoScanRunning &&
    lockedAutoScanStartedAtMs !== null &&
    nowMs - lockedAutoScanStartedAtMs >= LOCKED_SCAN_STALE_LOCK_MS
  ) {
    console.warn('[LockedDeskAutoScanner] Auto-healing stale lockedAutoScanRunning lock (>180s).');
    lockedAutoScanRunning = false;
    lockedAutoScanStartedAtMs = null;
  }
}

export function getLockedAutoScanScheduleSnapshot(): {
  lastAutoScanAtSwing?: string;
  lastAutoScanAtLongTerm?: string;
  intervalMinutes: number;
} {
  const store = readLockedStore();
  return {
    lastAutoScanAtSwing: store.lastAutoScanAtSwing,
    lastAutoScanAtLongTerm: store.lastAutoScanAtLongTerm,
    intervalMinutes: LOCKED_AUTO_SCAN_INTERVAL_MINUTES,
  };
}

export function startLockedDeskAutoScheduler(): void {
  if (lockedAutoSchedulerStarted) return;
  lockedAutoSchedulerStarted = true;

  try {
    const healed = healLockedCallsStoreOnDisk();
    if (healed.removedCount > 0) {
      console.log(
        `[LockedDeskAutoScanner] Healed ${healed.removedCount} duplicate locked call(s) on boot (${healed.beforeCount} -> ${healed.afterCount}).`
      );
    }
  } catch (err) {
    console.error('[LockedDeskAutoScanner] Startup store heal error:', err);
  }

  const runTick = async (allowNewDiscovery: boolean) => {
    releaseStaleLockedAutoScanLockIfNeeded();
    if (lockedAutoScanRunning) return;
    const runStart = Date.now();
    lockedAutoScanRunning = true;
    lockedAutoScanStartedAtMs = runStart;
    try {
      maybeRefreshOfficialNifty500InBackground().catch(() => undefined);
      const marketSession = getIndianMarketSessionState();
      const store = readLockedStore();
      const evalSwing =
        allowNewDiscovery &&
        shouldAutoScanIssueNewCalls({
          isMarketOpen: marketSession.isOpen,
          lastAutoScanAt: store.lastAutoScanAtSwing,
        });
      const evalLongTerm =
        allowNewDiscovery &&
        shouldAutoScanIssueNewCalls({
          isMarketOpen: marketSession.isOpen,
          lastAutoScanAt: store.lastAutoScanAtLongTerm,
        });

      await getLockedDeskCalls({
        section: 'swing',
        market: 'NSE',
        language: 'hinglish',
        evaluateNew: evalSwing,
        triggerSource: evalSwing ? 'auto' : 'sync',
      });
      await getLockedDeskCalls({
        section: 'long_term',
        market: 'NSE',
        language: 'hinglish',
        evaluateNew: evalLongTerm,
        triggerSource: evalLongTerm ? 'auto' : 'sync',
      });
    } catch (err) {
      console.error('[LockedDeskAutoScanner] Background scan error:', err);
    } finally {
      if (lockedAutoScanStartedAtMs === runStart) {
        lockedAutoScanRunning = false;
        lockedAutoScanStartedAtMs = null;
      }
    }
  };

  // Gentle status-only warm-up 60s after startup (NEVER spawns surprise new calls on container boot/restart!)
  const warmup = setTimeout(() => {
    void runTick(false);
  }, 60_000);
  warmup.unref();

  const timer = setInterval(() => {
    void runTick(true);
  }, LOCKED_AUTO_SCAN_INTERVAL_MINUTES * 60 * 1000);
  timer.unref();

  // Independent 10-minute self-healing & live-price sync watchdog so Swing & Long-Term open calls
  // stay updated automatically during market hours and after EOD close even without client pings.
  const priceSyncWatchdog = setInterval(() => {
    try {
      healLockedCallsStoreOnDisk();
    } catch {
      // non-fatal store self-heal
    }
    try {
      triggerWakeUpLockedDeskRefreshIfDue();
    } catch {
      // non-fatal background sync
    }
  }, LOCKED_WAKEUP_PRICE_SYNC_MS);
  priceSyncWatchdog.unref();
}

const LOCKED_WAKEUP_PRICE_SYNC_MS = 10 * 60 * 1000;

/**
 * Wake-up helper invoked by /api/keepalive and the 10m background watchdog.
 * - Runs Swing & Long Term new-call discovery at most once per 6h during live market hours.
 * - ALSO keeps existing OPEN calls' live prices, high/low, SL, and Target fresh every ~10 min
 *   during market hours (and captures post-close EOD prices once after 15:30 IST).
 * Non-blocking so /api/keepalive always responds immediately.
 */
export function triggerWakeUpLockedDeskRefreshIfDue(): boolean {
  const nowMs = Date.now();
  releaseStaleLockedAutoScanLockIfNeeded(nowMs);
  if (lockedAutoScanRunning) return false;
  const marketSession = getIndianMarketSessionState(nowMs);
  const store = readLockedStore();
  const hasOpenCalls = store.calls.some((c) => !c.isClosed);

  const evalSwing = shouldAutoScanIssueNewCalls({
    isMarketOpen: marketSession.isOpen,
    lastAutoScanAt: store.lastAutoScanAtSwing,
  });
  const evalLongTerm = shouldAutoScanIssueNewCalls({
    isMarketOpen: marketSession.isOpen,
    lastAutoScanAt: store.lastAutoScanAtLongTerm,
  });

  const lastUpdatedMs = store.updatedAt ? Date.parse(store.updatedAt) : NaN;
  const isPriceSyncStale =
    Number.isNaN(lastUpdatedMs) || nowMs - lastUpdatedMs >= LOCKED_WAKEUP_PRICE_SYNC_MS;

  // Also capture one EOD sync after market close if store wasn't updated after last trading day close
  const lastUpdatedIstDate = !Number.isNaN(lastUpdatedMs) ? toIstDateKey(lastUpdatedMs) : '';
  const needsEodCloseSync =
    !marketSession.isOpen &&
    hasOpenCalls &&
    isPriceSyncStale &&
    Boolean(marketSession.lastTradingDate) &&
    (lastUpdatedIstDate < marketSession.lastTradingDate ||
      (lastUpdatedIstDate === marketSession.lastTradingDate &&
        !Number.isNaN(lastUpdatedMs) &&
        ((new Date(lastUpdatedMs + 5.5 * 60 * 60 * 1000).getUTCHours() * 60 +
          new Date(lastUpdatedMs + 5.5 * 60 * 60 * 1000).getUTCMinutes()) <
          15 * 60 + 30)));

  const needsLivePriceSync = marketSession.isOpen && hasOpenCalls && isPriceSyncStale;

  if (!evalSwing && !evalLongTerm && !needsLivePriceSync && !needsEodCloseSync) {
    return false;
  }

  const runStart = nowMs;
  lockedAutoScanRunning = true;
  lockedAutoScanStartedAtMs = runStart;
  void (async () => {
    try {
      maybeRefreshOfficialNifty500InBackground().catch(() => undefined);
      if (evalSwing || needsLivePriceSync || needsEodCloseSync) {
        await getLockedDeskCalls({
          section: 'swing',
          market: 'NSE',
          language: 'hinglish',
          evaluateNew: evalSwing,
          triggerSource: evalSwing ? 'auto' : 'sync',
        });
      }
      if (evalLongTerm || needsLivePriceSync || needsEodCloseSync) {
        await getLockedDeskCalls({
          section: 'long_term',
          market: 'NSE',
          language: 'hinglish',
          evaluateNew: evalLongTerm,
          triggerSource: evalLongTerm ? 'auto' : 'sync',
        });
      }
    } catch (err) {
      console.error('[LockedDeskAutoScanner] Keepalive wake-up scan error:', err);
    } finally {
      if (lockedAutoScanStartedAtMs === runStart) {
        lockedAutoScanRunning = false;
        lockedAutoScanStartedAtMs = null;
      }
    }
  })();

  return true;
}

export function validateReconcileCandidateCall(
  raw: unknown,
  expectedSection: LockedCallSection
): LockedSystemCall | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Partial<LockedSystemCall>;
  if (c.section !== expectedSection) return null;
  if (c.isClosed === true) return null;

  const id = typeof c.id === 'string' ? c.id.trim() : '';
  if (!id || id.length < 5 || id.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(id)) return null;

  const symbol = normalizeLockedSymbol(typeof c.symbol === 'string' ? c.symbol : '');
  if (!symbol || symbol.length > 30 || !/^[A-Z0-9&-]+$/.test(symbol)) return null;

  const calledAt = typeof c.calledAt === 'string' ? c.calledAt.trim() : '';
  const calledMs = Date.parse(calledAt);
  if (!Number.isFinite(calledMs) || calledMs <= 0 || calledMs > Date.now() + 24 * 60 * 60 * 1000) {
    return null;
  }

  const entryPriceRef = Number(c.entryPriceRef);
  const stopLoss = Number(c.stopLoss);
  const target1 = Number(c.target1);
  const target2 = Number(c.target2);
  if (
    !Number.isFinite(entryPriceRef) ||
    !Number.isFinite(stopLoss) ||
    !Number.isFinite(target1) ||
    !Number.isFinite(target2) ||
    entryPriceRef <= 0 ||
    stopLoss <= 0 ||
    !(stopLoss < entryPriceRef && target1 > entryPriceRef && target2 >= target1)
  ) {
    return null;
  }

  const entryMin =
    Number.isFinite(Number(c.entryMin)) && Number(c.entryMin) > 0
      ? round2(Number(c.entryMin))
      : round2(entryPriceRef * 0.99);
  const entryMax =
    Number.isFinite(Number(c.entryMax)) && Number(c.entryMax) >= entryMin
      ? round2(Number(c.entryMax))
      : round2(entryPriceRef * 1.01);

  const market: SwingMarket = c.market === 'BSE' ? 'BSE' : 'NSE';
  const currency: '₹' = '₹';
  const status = c.status === 'TARGET_1_HIT' ? 'TARGET_1_HIT' : 'ACTIVE';
  const nowIso = new Date().toISOString();
  const retentionDays = expectedSection === 'long_term' ? 365 : 90;
  const expiryDays =
    expectedSection === 'long_term'
      ? 0
      : Math.max(7, Math.min(90, Math.round(Number(c.expiryDays) || 35)));
  const expiryAt =
    expectedSection === 'long_term'
      ? ''
      : typeof c.expiryAt === 'string' && Number.isFinite(Date.parse(c.expiryAt))
        ? c.expiryAt
        : new Date(calledMs + expiryDays * 24 * 60 * 60 * 1000).toISOString();

  const hdRating = Math.max(1, Math.min(10, round2(Number(c.hdRating) || 8.0)));
  const totalChecks = Math.max(1, Math.min(20, Math.round(Number(c.totalChecks) || 10)));
  const passCount = Math.max(0, Math.min(totalChecks, Math.round(Number(c.passCount) || 8)));
  const currentPrice =
    Number.isFinite(Number(c.currentPrice)) && Number(c.currentPrice) > 0
      ? round2(Number(c.currentPrice))
      : round2(entryPriceRef);

  return {
    id,
    section: expectedSection,
    market,
    symbol,
    companyName:
      typeof c.companyName === 'string' && c.companyName.trim()
        ? c.companyName.trim().slice(0, 120)
        : symbol,
    exchange: market,
    sector:
      typeof c.sector === 'string' && c.sector.trim()
        ? c.sector.trim().slice(0, 60)
        : 'Equity',
    currency,
    calledAt,
    callDateLabel:
      typeof c.callDateLabel === 'string' && c.callDateLabel.trim()
        ? c.callDateLabel.trim().slice(0, 24)
        : formatShortDate(calledAt, true),
    expiryAt,
    callExpiryLabel:
      expectedSection === 'long_term'
        ? ''
        : typeof c.callExpiryLabel === 'string' && c.callExpiryLabel.trim()
          ? c.callExpiryLabel.trim().slice(0, 24)
          : formatShortDate(expiryAt, true),
    expiryDays,
    holdingWindow:
      typeof c.holdingWindow === 'string' && c.holdingWindow.trim()
        ? c.holdingWindow.trim().slice(0, 60)
        : expectedSection === 'long_term'
          ? 'Long Term (1Y+)'
          : `~${expiryDays} Days (Swing 1W–2M)`,
    entryPriceRef: round2(entryPriceRef),
    entryMin,
    entryMax,
    stopLoss: round2(stopLoss),
    target1: round2(target1),
    target2: round2(target2),
    riskReward:
      typeof c.riskReward === 'string' && c.riskReward.trim()
        ? c.riskReward.trim().slice(0, 24)
        : `1 : ${round2((target2 - entryPriceRef) / Math.max(0.01, entryPriceRef - stopLoss))}`,
    slLogic:
      typeof c.slLogic === 'string' && c.slLogic.trim()
        ? c.slLogic.trim().slice(0, 160)
        : 'Locked Swing Structure SL',
    targetLogic:
      typeof c.targetLogic === 'string' && c.targetLogic.trim()
        ? c.targetLogic.trim().slice(0, 160)
        : 'Locked T1/T2 Measured Move',
    expiryLogic:
      expectedSection === 'long_term'
        ? ''
        : typeof c.expiryLogic === 'string'
          ? c.expiryLogic.trim().slice(0, 160)
          : '',
    hdRating,
    accuracyScore:
      typeof c.accuracyScore === 'number' && Number.isFinite(c.accuracyScore) && c.accuracyScore > 0
        ? Math.min(100, Math.round(c.accuracyScore))
        : computeCallAccuracyScore({
            hdRating,
            passCount,
            totalChecks,
            rrValue: parseRrRatio(typeof c.riskReward === 'string' ? c.riskReward : '1:2'),
          }),
    passCount,
    totalChecks,
    setupType:
      typeof c.setupType === 'string' && c.setupType.trim()
        ? c.setupType.trim().slice(0, 80)
        : expectedSection === 'long_term'
          ? 'A+ Compounder (1Y+)'
          : `A+ High-Conviction Swing (~${expiryDays}d)`,
    entryRule:
      typeof c.entryRule === 'string' && c.entryRule.trim()
        ? c.entryRule.trim().slice(0, 280)
        : `Entry zone ${fmtCurrency(entryMin, currency)} – ${fmtCurrency(entryMax, currency)}.`,
    exitRule:
      typeof c.exitRule === 'string' && c.exitRule.trim()
        ? c.exitRule.trim().slice(0, 280)
        : KAB_EXIT_RULE_EXACT,
    rationale:
      typeof c.rationale === 'string' && c.rationale.trim()
        ? c.rationale.trim().slice(0, 400)
        : 'Restored from locked ledger vault — verified against live NSE/BSE prices.',
    parameters: Array.isArray(c.parameters) ? c.parameters.slice(0, 16) : [],
    sources: Array.isArray(c.sources) ? c.sources.slice(0, 6) : [],
    status,
    isClosed: false,
    t1HitAt: typeof c.t1HitAt === 'string' && c.t1HitAt.trim() ? c.t1HitAt.trim().slice(0, 40) : undefined,
    t1HitDateLabel:
      typeof c.t1HitDateLabel === 'string' && c.t1HitDateLabel.trim()
        ? c.t1HitDateLabel.trim().slice(0, 24)
        : undefined,
    currentPrice,
    dayChangePct: Number.isFinite(Number(c.dayChangePct)) ? round2(Number(c.dayChangePct)) : 0,
    liveReturnPct:
      entryPriceRef > 0 ? round2(((currentPrice - entryPriceRef) / entryPriceRef) * 100) : 0,
    highestPriceSinceCall: Math.max(
      entryPriceRef,
      currentPrice,
      Number.isFinite(Number(c.highestPriceSinceCall)) ? Number(c.highestPriceSinceCall) : entryPriceRef
    ),
    lowestPriceSinceCall: Math.min(
      entryPriceRef,
      currentPrice,
      Number.isFinite(Number(c.lowestPriceSinceCall)) ? Number(c.lowestPriceSinceCall) : entryPriceRef
    ),
    daysHeld: Math.max(0, Math.floor((Date.now() - calledMs) / (24 * 60 * 60 * 1000))),
    lastCheckedAt: nowIso,
    retentionUntil:
      typeof c.retentionUntil === 'string' && Number.isFinite(Date.parse(c.retentionUntil))
        ? c.retentionUntil
        : new Date(calledMs + retentionDays * 24 * 60 * 60 * 1000).toISOString(),
    healthStatus:
      c.healthStatus === 'CAUTION_WATCH' || c.healthStatus === 'DETERIORATED_WARN'
        ? c.healthStatus
        : 'INTACT',
    healthWeakStreakDays:
      typeof c.healthWeakStreakDays === 'number' && Number.isFinite(c.healthWeakStreakDays)
        ? Math.max(0, Math.min(365, Math.round(c.healthWeakStreakDays)))
        : 0,
    healthWeakLastDate:
      typeof c.healthWeakLastDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.healthWeakLastDate)
        ? c.healthWeakLastDate
        : undefined,
    rawHealthStatus:
      c.rawHealthStatus === 'CAUTION_WATCH' || c.rawHealthStatus === 'DETERIORATED_WARN'
        ? c.rawHealthStatus
        : 'INTACT',
  };
}

/**
 * Monotonically restores locked active calls lost after a stateless container restart
 * without ever overwriting existing active calls or resurrecting already-closed calls.
 */
export function reconcileMissingCallsIntoStore(params: {
  section: LockedCallSection;
  incomingCalls: unknown[];
  filePath?: string;
}): { added: LockedSystemCall[]; skippedCount: number } {
  const filePath = params.filePath || LOCKED_CALLS_FILE;
  const store = readLockedStoreFromPath(filePath);
  const sectionCalls = dedupeLockedCalls(store.calls.filter((c) => c.section === params.section));
  const otherCalls = store.calls.filter((c) => c.section !== params.section);

  const existingSectionSymbols = new Set<string>();
  const existingSectionIds = new Set<string>();
  for (const c of sectionCalls) {
    existingSectionSymbols.add(normalizeLockedSymbol(c.symbol));
    existingSectionIds.add(c.id);
  }
  const activeOtherSymbols = new Set<string>();
  for (const c of otherCalls) {
    if (!c.isClosed) {
      activeOtherSymbols.add(normalizeLockedSymbol(c.symbol));
    }
  }

  const stickyModeReconcile = isStickyLiveCallsEnabled();
  const cfgReconcile = getLockedCallsConfig();
  const maxLiveSlots = stickyModeReconcile
    ? cfgReconcile.MAX_OPEN_CALLS
    : params.section === 'long_term'
      ? cfgReconcile.LEGACY_MAX_LIVE_SLOTS_LONG_TERM
      : cfgReconcile.LEGACY_MAX_LIVE_SLOTS_SWING;
  let currentActiveCount = sectionCalls.filter((c) => !c.isClosed).length;
  const added: LockedSystemCall[] = [];
  let skippedCount = 0;

  for (const raw of params.incomingCalls.slice(0, cfgReconcile.RECONCILE_MAX_BATCH)) {
    const valid = validateReconcileCandidateCall(raw, params.section);
    if (!valid) {
      skippedCount += 1;
      continue;
    }
    const sym = normalizeLockedSymbol(valid.symbol);
    if (
      existingSectionSymbols.has(sym) ||
      existingSectionIds.has(valid.id) ||
      activeOtherSymbols.has(sym) ||
      currentActiveCount >= maxLiveSlots
    ) {
      skippedCount += 1;
      continue;
    }
    existingSectionSymbols.add(sym);
    existingSectionIds.add(valid.id);
    currentActiveCount += 1;
    added.push(valid);
  }

  if (added.length > 0) {
    const nowIso = new Date().toISOString();
    const mergedSection = dedupeLockedCalls([...sectionCalls, ...added]);
    writeLockedStoreToPath(
      {
        version: Math.max(2, store.version || 2),
        updatedAt: nowIso,
        lastAutoScanAtSwing: store.lastAutoScanAtSwing,
        lastAutoScanAtLongTerm: store.lastAutoScanAtLongTerm,
        calls: dedupeLockedCalls([...otherCalls, ...mergedSection]),
      },
      filePath
    );
  }

  return { added, skippedCount };
}

export async function reconcileLockedCallsOnServer(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  calls: unknown[];
}): Promise<{ reconciledCount: number; desk: LockedDeskResponse }> {
  const sectionKey = `${params.section}:INDIA`;
  const prevTail = sectionSerialQueue.get(sectionKey) || Promise.resolve();

  const job = prevTail
    .catch(() => undefined)
    .then(async () => {
      const { added } = reconcileMissingCallsIntoStore({
        section: params.section,
        incomingCalls: params.calls,
      });
      const desk = await runLockedDeskCore({
        section: params.section,
        market: params.market,
        language: params.language,
        evaluateNew: false,
        triggerSource: 'sync',
      });
      return { reconciledCount: added.length, desk };
    });

  sectionSerialQueue.set(sectionKey, job);
  return job;
}

/**
 * Returns true when a user-closed (MANUAL_EXIT) call is still locked from re-entry
 * because its original SL, Target, or Expiry has NOT completed yet.
 */
export function isManualCloseReentryLocked(call: Pick<LockedSystemCall, 'status' | 'manualCloseRuleLockActive' | 'manualCloseRuleResolvedAt'>): boolean {
  if (call.status !== 'MANUAL_EXIT') return false;
  if (call.manualCloseRuleResolvedAt) return false;
  if (call.manualCloseRuleLockActive === false) return false;
  return true;
}

/**
 * Pure shadow evaluator for a manually closed call: checks whether the original call's
 * SL, Target 1, Target 2, or Expiry has now completed on real daily candles / time.
 * Once any original rule completes, `manualCloseRuleLockActive` flips to `false` so
 * the stock becomes eligible for future scans again.
 */
export function evaluateManualExitRuleCooldown(params: {
  call: LockedSystemCall;
  candles: Array<{ dateIso: string; high: number; low: number; close: number }>;
  currentPrice?: number;
  splits?: PriceSplitEvent[];
  nowMs?: number;
}): LockedSystemCall {
  let { call } = params;
  if (!isManualCloseReentryLocked(call)) return call;

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (
    typeof params.currentPrice === 'number' &&
    params.currentPrice > 0 &&
    params.splits &&
    params.splits.length > 0
  ) {
    const splitRes = adjustLockedCallLevelsForSplits(call, params.currentPrice, params.splits);
    if (splitRes.adjusted) {
      call = splitRes.call;
    }
  }

  let resolvedOutcome: 'SL_HIT' | 'TARGET_1_HIT' | 'TARGET_2_HIT' | 'EXPIRED' | undefined;
  let resolvedAt: string | undefined;

  for (const bar of params.candles) {
    if (bar.low <= call.stopLoss) {
      resolvedOutcome = 'SL_HIT';
      resolvedAt = `${bar.dateIso}T15:30:00.000Z`;
      break;
    }
    if (bar.high >= call.target2) {
      resolvedOutcome = 'TARGET_2_HIT';
      resolvedAt = `${bar.dateIso}T15:30:00.000Z`;
      break;
    }
    if (bar.high >= call.target1) {
      resolvedOutcome = 'TARGET_1_HIT';
      resolvedAt = `${bar.dateIso}T15:30:00.000Z`;
      break;
    }
  }

  if (!resolvedOutcome && typeof params.currentPrice === 'number' && params.currentPrice > 0) {
    if (params.currentPrice <= call.stopLoss) {
      resolvedOutcome = 'SL_HIT';
      resolvedAt = nowIso;
    } else if (params.currentPrice >= call.target2) {
      resolvedOutcome = 'TARGET_2_HIT';
      resolvedAt = nowIso;
    } else if (params.currentPrice >= call.target1) {
      resolvedOutcome = 'TARGET_1_HIT';
      resolvedAt = nowIso;
    }
  }

  if (!resolvedOutcome) {
    const expiryMs = Date.parse(call.expiryAt);
    if (!Number.isNaN(expiryMs) && nowMs >= expiryMs) {
      resolvedOutcome = 'EXPIRED';
      resolvedAt = nowIso;
    }
  }

  if (!resolvedOutcome) {
    return {
      ...call,
      manualCloseRuleLockActive: true,
      lastCheckedAt: nowIso,
    };
  }

  const labelMap: Record<NonNullable<typeof resolvedOutcome>, string> = {
    SL_HIT: 'Original SL hit',
    TARGET_1_HIT: 'Original Target 1 hit',
    TARGET_2_HIT: 'Original Target 2 hit',
    EXPIRED: 'Original Expiry complete',
  };

  return {
    ...call,
    manualCloseRuleLockActive: false,
    manualCloseRuleResolvedAt: resolvedAt || nowIso,
    manualCloseRuleOutcome: resolvedOutcome,
    closedReason: `Aapne manually close kiya tha · ${labelMap[resolvedOutcome]} (${formatShortDate(resolvedAt || nowIso)}) — ab yeh stock naye setup par dobara list me aa sakta hai.`,
    lastCheckedAt: nowIso,
  };
}

async function refreshManualExitRuleCooldown(call: LockedSystemCall): Promise<LockedSystemCall> {
  if (!isManualCloseReentryLocked(call)) return call;
  const nowMs = Date.now();
  // Fast-path expiry check without network call if already expired
  const expiryMs = Date.parse(call.expiryAt);
  if (!Number.isNaN(expiryMs) && nowMs >= expiryMs) {
    return evaluateManualExitRuleCooldown({ call, candles: [], nowMs });
  }
  const calledDateIso = call.calledAt.slice(0, 10);
  const feed = await fetchDailyCandlesSince(call.symbol, call.market, calledDateIso).catch(() => null);
  return evaluateManualExitRuleCooldown({
    call,
    candles: feed?.candles || [],
    currentPrice: feed?.currentPrice,
    splits: feed?.splits,
    nowMs,
  });
}

/**
 * PART 6: Persists a user-initiated MANUAL_EXIT on an OPEN call without touching any other call
 * or counting toward system accuracy win-rate.
 */
export function manualExitLockedCallInStore(params: {
  section: LockedCallSection;
  callId: string;
  exitPrice?: number;
  nowIso?: string;
  filePath?: string;
}): { updated: LockedSystemCall | null; alreadyClosed: boolean } {
  const filePath = params.filePath || LOCKED_CALLS_FILE;
  const store = readLockedStoreFromPath(filePath);
  const idx = store.calls.findIndex(
    (c) => c.section === params.section && c.id === params.callId
  );
  if (idx === -1) {
    return { updated: null, alreadyClosed: false };
  }
  const existing = store.calls[idx];
  if (existing.isClosed) {
    return { updated: existing, alreadyClosed: true };
  }
  const nowIso = params.nowIso || new Date().toISOString();
  const closed = applyManualExitToCallV2({
    call: existing,
    exitPrice: params.exitPrice,
    nowIso,
  });
  const nextCalls = [...store.calls];
  nextCalls[idx] = closed;
  writeLockedStoreToPath(
    {
      ...store,
      updatedAt: nowIso,
      calls: nextCalls,
    },
    filePath
  );
  return { updated: closed, alreadyClosed: false };
}

export async function manualExitLockedCallOnServer(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  callId: string;
  exitPrice?: number;
}): Promise<{ exitedCall: LockedSystemCall | null; desk: LockedDeskResponse }> {
  const sectionKey = `${params.section}:INDIA`;
  const prevTail = sectionSerialQueue.get(sectionKey) || Promise.resolve();

  const job = prevTail
    .catch(() => undefined)
    .then(async () => {
      const { updated } = manualExitLockedCallInStore({
        section: params.section,
        callId: params.callId,
        exitPrice: params.exitPrice,
      });
      const desk = await runLockedDeskCore({
        section: params.section,
        market: params.market,
        language: params.language,
        evaluateNew: false,
        triggerSource: 'sync',
      });
      return { exitedCall: updated, desk };
    });

  sectionSerialQueue.set(sectionKey, job);
  return job;
}

export async function getLockedDeskCalls(params: {
  section: LockedCallSection;
  market: SwingMarket;
  language: ResearchLanguage;
  evaluateNew?: boolean;
  triggerSource?: LockedDeskTriggerSource;
}): Promise<LockedDeskResponse> {
  const evaluateNew = Boolean(params.evaluateNew);
  const triggerSource: LockedDeskTriggerSource =
    params.triggerSource || (evaluateNew ? 'manual' : 'sync');
  const modeKey = `${params.section}:INDIA:${evaluateNew ? triggerSource : 'sync'}`;
  const existingSameMode = activeMutex.get(modeKey);
  if (existingSameMode) {
    return existingSameMode;
  }

  // Serialize sync vs evaluateNew jobs per section so two runs for the same section never race
  const sectionKey = `${params.section}:INDIA`;
  const prevTail = sectionSerialQueue.get(sectionKey) || Promise.resolve();

  const job = prevTail
    .catch(() => undefined)
    .then(() =>
      runLockedDeskCore({
        section: params.section,
        market: params.market,
        language: params.language,
        evaluateNew,
        triggerSource,
      })
    )
    .finally(() => {
      if (activeMutex.get(modeKey) === job) {
        activeMutex.delete(modeKey);
      }
    });

  activeMutex.set(modeKey, job);
  sectionSerialQueue.set(sectionKey, job);
  return job;
}

// ============================================================================
// CORPORATE ACTIONS (BONUS / SPLIT / DIVIDEND) + PRICE-MATCH BUY DATE ENGINE
// ============================================================================
interface HistoricalBar {
  dateIso: string;
  high: number;
  low: number;
  close: number;
}

interface CorporateDividendEvent {
  dateIso: string;
  amount: number;
}

interface CorporateSplitEvent {
  dateIso: string;
  numerator: number;
  denominator: number;
  ratioLabel: string;
}

interface CorporateActionsHistory {
  bars: HistoricalBar[];
  dividends: CorporateDividendEvent[];
  splits: CorporateSplitEvent[];
  fetchedAt: number;
}

const corporateActionsCache = new Map<string, CorporateActionsHistory>();
const CORP_ACTIONS_TTL_MS = 6 * 60 * 60 * 1000;

async function fetchCorporateActionsHistory(
  symbol: string,
  market: SwingMarket
): Promise<CorporateActionsHistory | null> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  const primaryYahoo = market === 'BSE' ? `${cleanSym}.BO` : `${cleanSym}.NS`;
  const altYahoo = market === 'BSE' ? `${cleanSym}.NS` : `${cleanSym}.BO`;
  const cacheKey = `${market}:${cleanSym}`;
  const cached = corporateActionsCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CORP_ACTIONS_TTL_MS) {
    return cached;
  }

  type CorpChartResult = {
    timestamp?: number[];
    indicators?: {
      quote?: Array<{
        open?: Array<number | null>;
        high?: Array<number | null>;
        low?: Array<number | null>;
        close?: Array<number | null>;
        volume?: Array<number | null>;
      }>;
    };
    events?: {
      dividends?: Record<string, { date?: number; amount?: number }>;
      splits?: Record<
        string,
        { date?: number; numerator?: number; denominator?: number; splitRatio?: string }
      >;
    };
  };

  const loadRaw = async (sym: string): Promise<CorpChartResult | null> => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      sym
    )}?range=10y&interval=1d&events=div,split`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { chart?: { result?: CorpChartResult[] } };
      return json.chart?.result?.[0] || null;
    } catch {
      return null;
    }
  };

  try {
    let r = await loadRaw(primaryYahoo);
    if (!r || (r.timestamp?.length || 0) < 30) {
      const altR = await loadRaw(altYahoo);
      if (altR && (altR.timestamp?.length || 0) >= 30) {
        r = altR;
      }
    }
    if (!r) return null;

    const tsList = r.timestamp || [];
    const q = r.indicators?.quote?.[0] || {};
    const opens = q.open || [];
    const highs = q.high || [];
    const lows = q.low || [];
    const closes = q.close || [];
    const vols = q.volume || [];

    const rawBars: Array<HistoricalBar & { open?: number | null; volume?: number | null }> = [];
    for (let i = 0; i < tsList.length; i++) {
      const ts = tsList[i];
      const close = closes[i];
      if (!ts || close === null || close === undefined || !Number.isFinite(close) || close <= 0) {
        continue;
      }
      const open = opens[i] && Number.isFinite(opens[i]) ? Number(opens[i]) : null;
      const high = highs[i] && Number.isFinite(highs[i]) ? Number(highs[i]) : close;
      const low = lows[i] && Number.isFinite(lows[i]) ? Number(lows[i]) : close;
      const volume = vols[i] !== null && vols[i] !== undefined && Number.isFinite(vols[i]) ? Number(vols[i]) : null;
      rawBars.push({
        dateIso: new Date(ts * 1000).toISOString().slice(0, 10),
        open,
        high,
        low,
        close,
        volume,
      });
    }
    // Strip pre-IRP suspended flat zero-volume cliffs so Portfolio price-match never picks stale pre-IRP prices
    const { startIdx: corpStartIdx } = findStructuralRegimeStartIndex(rawBars);
    const bars: HistoricalBar[] = (corpStartIdx > 0 ? rawBars.slice(corpStartIdx) : rawBars).map((b) => ({
      dateIso: b.dateIso,
      high: b.high,
      low: b.low,
      close: b.close,
    }));

    const dividends: CorporateDividendEvent[] = Object.values(r.events?.dividends || {})
      .filter((d) => d && typeof d.date === 'number' && typeof d.amount === 'number' && d.amount > 0)
      .map((d) => ({
        dateIso: new Date(Number(d.date) * 1000).toISOString().slice(0, 10),
        amount: Number(d.amount),
      }))
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso));

    const splits: CorporateSplitEvent[] = Object.values(r.events?.splits || {})
      .filter(
        (s) =>
          s &&
          typeof s.date === 'number' &&
          typeof s.numerator === 'number' &&
          typeof s.denominator === 'number' &&
          s.numerator > 0 &&
          s.denominator > 0
      )
      .map((s) => ({
        dateIso: new Date(Number(s.date) * 1000).toISOString().slice(0, 10),
        numerator: Number(s.numerator),
        denominator: Number(s.denominator),
        ratioLabel: s.splitRatio || `${s.numerator}:${s.denominator}`,
      }))
      .sort((a, b) => a.dateIso.localeCompare(b.dateIso));

    const result: CorporateActionsHistory = {
      bars,
      dividends,
      splits,
      fetchedAt: Date.now(),
    };
    corporateActionsCache.set(cacheKey, result);
    return result;
  } catch {
    return null;
  }
}

function sanitizeBuyDate(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return undefined;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms) || ms > Date.now() + 24 * 60 * 60 * 1000) return undefined;
  return trimmed;
}

function findMostRecentPriceMatchDate(
  bars: HistoricalBar[],
  targetPrice: number
): string | undefined {
  if (!bars.length || targetPrice <= 0) return undefined;
  // Walk backwards from most recent trading day for exact range hit or <= 3% close match
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i];
    if (b.low <= targetPrice && targetPrice <= b.high) {
      return b.dateIso;
    }
    if (b.close > 0 && Math.abs(b.close - targetPrice) / targetPrice <= 0.03) {
      return b.dateIso;
    }
  }
  // Fallback: wider 6% band if stock moved quickly past the exact print
  for (let i = bars.length - 1; i >= 0; i--) {
    const b = bars[i];
    if (b.close > 0 && Math.abs(b.close - targetPrice) / targetPrice <= 0.06) {
      return b.dateIso;
    }
  }
  return undefined;
}

// ============================================================================
// PURPOSE-AWARE PERSONAL PORTFOLIO ADVISOR (SWING VS LONG TERM)
// ============================================================================
export async function analyzePortfolioHoldings(
  holdings: PortfolioHolding[],
  language: ResearchLanguage
): Promise<PortfolioAnalyzeResponse> {
  const checkedAt = new Date().toISOString();
  const isEn = language === 'en';

  const items = await mapWithConcurrency(holdings.slice(0, 40), 5, async (h) => {
    const resolved = await resolveSymbolQuery(h.symbol, h.market);
    const symbol = resolved?.symbol || h.symbol.trim().toUpperCase();
    const market = resolved?.market || h.market;
    const cleanBuyDate = sanitizeBuyDate(h.buyDate);

    const [m, fund, corp] = await Promise.all([
      fetchChartMetrics(symbol, market, true),
      fetchLiveFundamentals(symbol, market),
      fetchCorporateActionsHistory(symbol, market),
    ]);

    const currency: '₹' = '₹';
    const entryPrice = Number(h.entryPrice) > 0 ? Number(h.entryPrice) : m?.currentPrice || 0;
    const quantity = Number(h.quantity) > 0 ? Number(h.quantity) : 1;

    if (!m || m.currentPrice <= 0) {
      const investedValue = round2(entryPrice * quantity);
      return {
        id: h.id,
        symbol,
        companyName: h.companyName || resolved?.companyName || symbol,
        exchange: market === 'BSE' ? 'BSE' : 'NSE',
        sector: resolved?.sector || 'Equities',
        market,
        currency,
        purpose: h.purpose,
        buyDate: cleanBuyDate,
        buyDateSource: cleanBuyDate ? ('user' as const) : ('none' as const),
        entryPrice,
        quantity,
        effectiveEntryPrice: entryPrice,
        effectiveQuantity: quantity,
        splitBonusMultiplier: 1,
        dividendsPerShare: 0,
        dividendsEarned: 0,
        dividendCount: 0,
        totalReturnWithDivValue: 0,
        totalReturnWithDivPct: 0,
        currentPrice: entryPrice,
        dayChangePct: 0,
        asOfDate: checkedAt.slice(0, 10),
        investedValue,
        currentValue: investedValue,
        pnlValue: 0,
        pnlPct: 0,
        action: 'HOLD' as PortfolioAction,
        actionLabel: 'Live Price Unavailable',
        shortReason: isEn
          ? 'Could not fetch live quote right now — retry in a moment.'
          : 'Live price abhi fetch nahi hua — thodi der baad refresh karein.',
        qtyAdvice: 'Verify live LTP on broker',
        supportSl: round2(entryPrice * 0.92),
        targetOrFairValue: round2(entryPrice * 1.15),
        targetLabel: h.purpose === 'long_term' ? 'Fair Value' : 'Target',
        hdRating: 5.0,
        rsi14: 50,
        ema50: entryPrice,
        ema200: entryPrice,
        roePct: null,
        peRatio: null,
        fairValue: null,
        fairValueUpsidePct: null,
        checkedAt,
      };
    }

    // ---- Corporate Actions (Bonus / Split / Dividend + Price-Match Date) ----
    let buyDateSource: 'user' | 'price_match' | 'none' = 'none';
    let matchedBuyDate: string | undefined;
    let referenceDateIso: string | undefined;
    let effectiveEntryPrice = entryPrice;
    let effectiveQuantity = quantity;
    let splitBonusMultiplier = 1;
    let splitBonusNote: string | undefined;
    let dividendsPerShare = 0;
    let dividendsEarned = 0;
    let dividendCount = 0;

    if (cleanBuyDate) {
      buyDateSource = 'user';
      referenceDateIso = cleanBuyDate;

      if (corp) {
        const splitsSince = corp.splits.filter((s) => s.dateIso > cleanBuyDate);
        if (splitsSince.length > 0) {
          const rawMult = splitsSince.reduce(
            (acc, s) => acc * (s.numerator / s.denominator),
            1
          );
          if (Number.isFinite(rawMult) && Math.abs(rawMult - 1) > 0.005) {
            splitBonusMultiplier = Math.round(rawMult * 1000) / 1000;
            const ratiosText = splitsSince.map((s) => s.ratioLabel).join(', ');

            // Find Yahoo's split-adjusted close on/near buyDate to avoid double-adjusting broker averages
            const refBar =
              corp.bars.find((b) => b.dateIso >= cleanBuyDate) ||
              corp.bars[corp.bars.length - 1];
            const histClose = refBar?.close || 0;
            const ratioVsAdjHist = histClose > 0 ? entryPrice / histClose : 1;

            if (
              splitBonusMultiplier > 1 &&
              histClose > 0 &&
              ratioVsAdjHist >= splitBonusMultiplier * 0.72
            ) {
              effectiveEntryPrice = round2(entryPrice / splitBonusMultiplier);
              effectiveQuantity = round2(quantity * splitBonusMultiplier);
              splitBonusNote = `Split/Bonus (${ratiosText}, ${round2(
                splitBonusMultiplier
              )}x): Qty ${quantity} → ${effectiveQuantity}`;
            } else {
              splitBonusNote = `Split/Bonus (${ratiosText}) since ${formatShortDate(
                cleanBuyDate
              )} · Avg already adjusted`;
            }
          }
        }
      }
    } else if (corp && corp.bars.length > 0) {
      const matched = findMostRecentPriceMatchDate(corp.bars, entryPrice);
      if (matched) {
        buyDateSource = 'price_match';
        matchedBuyDate = matched;
        referenceDateIso = matched;
      }
    }

    if (corp && referenceDateIso) {
      const divsSince = corp.dividends.filter((d) => d.dateIso > referenceDateIso);
      if (divsSince.length > 0) {
        dividendCount = divsSince.length;
        dividendsPerShare = round2(divsSince.reduce((sum, d) => sum + d.amount, 0));
        dividendsEarned = round2(dividendsPerShare * effectiveQuantity);
      }
    }

    const companyName = m.companyName || resolved?.companyName || h.companyName || symbol;
    const sector = resolved?.sector || 'Equities';
    const isFin = isFinancialSector(sector, companyName);
    const valuation = computeFundamentalFairValue(m, fund, sector, companyName);
    const risk = buildSectionRiskLevels(m, h.purpose === 'long_term' ? 'long_term' : 'swing', 'nifty500');
    const stockStub = {
      symbol,
      name: companyName,
      sector,
      mtf: false,
      roeHint: '',
      growthHint: '',
    };
    const evalRes = evaluateCandidate(
      stockStub,
      m,
      0,
      0,
      h.purpose === 'long_term' ? 'long_term' : 'swing',
      market,
      'nifty500',
      fund
    );

    const p = m.currentPrice;
    const investedValue = round2(effectiveEntryPrice * effectiveQuantity);
    const currentValue = round2(p * effectiveQuantity);
    const pnlValue = round2(currentValue - investedValue);
    const pnlPct = investedValue > 0 ? round2((pnlValue / investedValue) * 100) : 0;
    const totalReturnWithDivValue = round2(pnlValue + dividendsEarned);
    const totalReturnWithDivPct =
      investedValue > 0 ? round2((totalReturnWithDivValue / investedValue) * 100) : 0;

    const above20 = p >= m.ema20;
    const above50 = p >= m.ema50;
    const above200 = p >= m.ema200;
    const dist20Pct = m.ema20 > 0 ? ((p - m.ema20) / m.ema20) * 100 : 0;

    const roe = fund?.roePct ?? null;
    const pe = fund?.trailingPe ?? null;
    const patG = fund?.earningsGrowthPct ?? null;
    const revG = fund?.revenueGrowthPct ?? null;
    const dte = fund?.debtToEquityRatio ?? null;
    const highDebt = !isFin && dte !== null && dte > 1.5;
    const isChronicLaggard = m.isMultiYearWeak && m.ret3Y <= -10;

    const fundStrong =
      !isChronicLaggard &&
      !highDebt &&
      (roe === null ? m.ret3Y >= 15 : roe >= (isFin ? 12 : 14)) &&
      ((patG !== null && patG >= 5) || (revG !== null && revG >= 8) || (patG === null && m.ret1Y >= 5));

    let action: PortfolioAction = 'HOLD';
    let actionLabel = 'HOLD';
    let shortReason = '';
    let qtyAdvice = '';
    let supportSl = risk.stopLoss;
    let targetOrFairValue = h.purpose === 'long_term' ? valuation.fairValue : risk.target1;
    const targetLabel = h.purpose === 'long_term' ? 'Fair Value' : 'Swing Target';
    let dipBuyZone: string | undefined;

    if (h.purpose === 'swing') {
      // ============================================================
      // SWING (1W–2M) PURPOSE LOGIC — Strict Technical & Capital Protection
      // ============================================================
      const swingTrailSl = round2(
        Math.max(effectiveEntryPrice * 1.005, Math.min(m.ema20 * 0.99, p - m.atr14 * 1.4))
      );
      const rawHardSwingSl = round2(
        Math.min(effectiveEntryPrice * 0.94, Math.max(effectiveEntryPrice * 0.9, m.ema50 * 0.985))
      );
      const hardSwingSl = round2(Math.min(rawHardSwingSl, p * 0.97));
      supportSl = pnlPct >= 5 ? round2(Math.min(swingTrailSl, p * 0.99)) : hardSwingSl;

      if (
        pnlPct <= -7.5 ||
        (!above50 && pnlPct <= -3.5) ||
        (!above20 && !above50 && m.macdHist < 0 && pnlPct <= -2) ||
        (m.isMultiYearWeak && !above50)
      ) {
        action = 'SELL_EXIT';
        actionLabel = isEn ? 'SELL / EXIT NOW' : 'SELL / EXIT KAREIN';
        shortReason = isEn
          ? `Swing structure broken (${pnlPct}%, below 50 EMA ${fmtCurrency(m.ema50, currency)}). Do NOT average a losing swing trade.`
          : `Swing trend toot chuka hai (${pnlPct}%, 50 EMA ${fmtCurrency(m.ema50, currency)} ke neeche). Swing me loss par average mat karein — exit best hai.`;
        qtyAdvice = isEn ? 'Exit 100% quantity' : '100% Qty Exit karein';
      } else if (
        pnlPct >= 20 ||
        (pnlPct >= 12 && (m.rsi14 >= 70 || dist20Pct >= 9))
      ) {
        action = 'TRIM_QTY';
        actionLabel = isEn ? 'BOOK PARTIAL / TRIM QTY' : 'QTY KAM KAREIN (PROFIT BOOK)';
        shortReason = isEn
          ? `Strong +${pnlPct}% swing gain (RSI ${m.rsi14}). Lock profit now before pullback.`
          : `Achha +${pnlPct}% swing profit aa chuka hai (RSI ${m.rsi14}). Pullback se pehle partial book karein.`;
        qtyAdvice = isEn
          ? `Sell 40–50% qty · Trail SL ${fmtCurrency(swingTrailSl, currency)}`
          : `40–50% Qty book karein · Baaki SL ${fmtCurrency(swingTrailSl, currency)}`;
      } else if (pnlPct >= 6 && above20 && above50) {
        action = 'TRAIL_SL';
        actionLabel = isEn ? 'HOLD & TRAIL SL' : 'HOLD + SL TRAIL KAREIN';
        shortReason = isEn
          ? `Up +${pnlPct}% in clean uptrend above 20 EMA (${fmtCurrency(m.ema20, currency)}). Protect profit.`
          : `+${pnlPct}% profit me hai aur 20 EMA (${fmtCurrency(m.ema20, currency)}) ke upar strong hai. Profit lock karne ko SL upar shift karein.`;
        qtyAdvice = isEn
          ? `Hold 100% · Move SL to ${fmtCurrency(swingTrailSl, currency)}`
          : `100% Hold · SL ${fmtCurrency(swingTrailSl, currency)} par rakhein`;
      } else if (
        above50 &&
        above200 &&
        !m.isMultiYearWeak &&
        m.macdHist > 0 &&
        m.rsi14 >= 46 &&
        m.rsi14 <= 60 &&
        pnlPct >= -2.5 &&
        pnlPct <= 3 &&
        Math.abs(dist20Pct) <= 3.5
      ) {
        action = 'DIP_BUY';
        actionLabel = isEn ? 'ADD ON SUPPORT DIP' : 'SUPPORT PAR ADD KAR SAKTE HAIN';
        dipBuyZone = `${fmtCurrency(round2(m.ema20 * 0.99), currency)} – ${fmtCurrency(round2(p * 1.005), currency)}`;
        shortReason = isEn
          ? `Strong uptrend resting near 20 EMA (${fmtCurrency(m.ema20, currency)}) with healthy RSI ${m.rsi14}.`
          : `Clean uptrend me 20 EMA (${fmtCurrency(m.ema20, currency)}) support ke paas hai (RSI ${m.rsi14}).`;
        qtyAdvice = isEn
          ? `Optional 20–25% add · Strict SL ${fmtCurrency(supportSl, currency)}`
          : `Chaho to 20–25% Qty add karein · SL ${fmtCurrency(supportSl, currency)}`;
      } else {
        action = 'HOLD';
        actionLabel = isEn ? 'HOLD (SWING INTACT)' : 'HOLD RAKHEIN';
        shortReason = isEn
          ? `Price holding above key support (${above50 ? `50 EMA ${fmtCurrency(m.ema50, currency)}` : 'support zone'}). Keep strict SL.`
          : `Trend abhi intact hai (RSI ${m.rsi14}, 50 EMA ${fmtCurrency(m.ema50, currency)}). Strict SL ke saath hold karein.`;
        qtyAdvice = isEn
          ? `Hold 100% · Strict SL ${fmtCurrency(supportSl, currency)}`
          : `100% Hold · Strict SL ${fmtCurrency(supportSl, currency)}`;
      }
    } else {
      // ============================================================
      // LONG TERM (1Y+) PURPOSE LOGIC — Fundamentals + Valuation + 200 DMA
      // ============================================================
      const ema200Floor = m.ema200 > 0 ? m.ema200 * 0.96 : risk.stopLoss;
      supportSl = round2(Math.min(ema200Floor, risk.stopLoss, p * 0.97));
      targetOrFairValue = valuation.fairValue;

      const fundamentalsBroken =
        (roe !== null && roe < 8 && (patG === null || patG < 0)) ||
        (highDebt && roe !== null && roe < 10);

      if (isChronicLaggard || (fundamentalsBroken && !above200 && m.ema200SlopePct < 0)) {
        action = 'SELL_EXIT';
        actionLabel = isEn ? 'EXIT / SWITCH (WEAK)' : 'EXIT / SWITCH KAREIN (TRAP)';
        shortReason = isChronicLaggard
          ? isEn
            ? `Multi-year wealth destroyer (${m.ret3YLabel} ${m.ret3Y}%, ${m.drawdownFromHighPct}% off peak). Do NOT average.`
            : `${m.ret3YLabel} me ${m.ret3Y}% down hai (peak se ${m.drawdownFromHighPct}%). Isme average mat karein — bounce par exit / strong stock me switch karein.`
          : isEn
            ? `Weak fundamentals (ROE ${roe?.toFixed(1) ?? 'low'}%, below falling 200 DMA). Protect long-term capital.`
            : `Fundamentals weak hain (ROE ${roe?.toFixed(1) ?? 'low'}%) aur 200 DMA ke neeche hai — average mat karein, exit plan karein.`;
        qtyAdvice = isEn ? 'Avoid averaging · Exit on bounce' : 'Average NA karein · Exit/Switch karein';
      } else if (
        pnlPct >= 35 &&
        (valuation.upsidePct <= -20 || m.rsi14 >= 76 || (pe !== null && pe > 65))
      ) {
        action = 'TRIM_QTY';
        actionLabel = isEn ? 'TRIM QTY (OVERVALUED)' : 'QTY KAM KAREIN (MEHENGA)';
        shortReason = isEn
          ? `Up +${pnlPct}% and trading well above Fair Value (${fmtCurrency(valuation.fairValue, currency)}, RSI ${m.rsi14}). Trim partial qty.`
          : `+${pnlPct}% profit me hai aur Fair Value (${fmtCurrency(valuation.fairValue, currency)}) se kaafi upar (RSI ${m.rsi14}) hai — thodi quantity kam karke profit lock karein.`;
        qtyAdvice = isEn ? 'Trim 25–30% qty · Hold core 70%' : '25–30% Qty kam karein · 70% Core Hold';
      } else if (
        fundStrong &&
        (valuation.upsidePct >= 6 ||
          (m.drawdownFromHighPct <= -8 && m.drawdownFromHighPct >= -28) ||
          m.rsi14 <= 48 ||
          (pnlPct <= -6 && pnlPct >= -25))
      ) {
        action = 'DIP_BUY';
        actionLabel =
          pnlPct < -3
            ? isEn
              ? 'AVERAGE / DIP BUY'
              : 'DIP BUY / AVERAGE KAREIN'
            : isEn
              ? 'ACCUMULATE ON DIP'
              : 'DIP BUY KAR SAKTE HAIN';
        const dipLow = round2(Math.min(p * 0.96, m.ema200 > 0 && m.ema200 < p ? m.ema200 : p * 0.94));
        dipBuyZone = `${fmtCurrency(dipLow, currency)} – ${fmtCurrency(round2(p * 1.01), currency)}`;
        shortReason = isEn
          ? `Quality compounder (${roe !== null ? `ROE ${roe.toFixed(1)}%, ` : ''}FV ${fmtCurrency(valuation.fairValue, currency)}) available on healthy pullback.`
          : `Strong fundamental company (${roe !== null ? `ROE ${roe.toFixed(1)}%, ` : ''}Fair Value ${fmtCurrency(valuation.fairValue, currency)}) achhe dip par mil rahi hai — staggered average/add kar sakte hain.`;
        qtyAdvice = isEn
          ? `Add in 2–3 tranches in ${dipBuyZone}`
          : `2–3 hisso me Dip Buy karein (${dipBuyZone})`;
      } else {
        action = 'HOLD';
        actionLabel = isEn ? 'HOLD (LONG TERM)' : 'HOLD RAKHEIN (COMPOUNDER)';
        shortReason = isEn
          ? `Business & long-term trend intact (${above200 ? 'above 200 DMA' : 'near 200 DMA'}${roe !== null ? `, ROE ${roe.toFixed(1)}%` : ''}). Stay invested.`
          : `Long-term business aur trend strong hai (${above200 ? '200 DMA ke upar' : '200 DMA zone'}${roe !== null ? `, ROE ${roe.toFixed(1)}%` : ''}) — patience se hold rakhein.`;
        qtyAdvice = isEn
          ? `Hold 100% · Review only if below ${fmtCurrency(m.ema200, currency)}`
          : `100% Hold · 200 DMA (${fmtCurrency(m.ema200, currency)}) thesis watch`;
      }
    }

    return {
      id: h.id,
      symbol,
      companyName,
      exchange: m.exchange,
      sector,
      market,
      currency,
      purpose: h.purpose,
      buyDate: cleanBuyDate,
      matchedBuyDate,
      buyDateSource,
      entryPrice,
      quantity,
      effectiveEntryPrice,
      effectiveQuantity,
      splitBonusMultiplier,
      splitBonusNote,
      dividendsPerShare,
      dividendsEarned,
      dividendCount,
      totalReturnWithDivValue,
      totalReturnWithDivPct,
      currentPrice: p,
      dayChangePct: m.dayChangePct,
      asOfDate: m.asOfDate,
      investedValue,
      currentValue,
      pnlValue,
      pnlPct,
      action,
      actionLabel,
      shortReason,
      qtyAdvice,
      supportSl,
      targetOrFairValue,
      targetLabel,
      dipBuyZone,
      hdRating: evalRes.hdRating,
      rsi14: m.rsi14,
      ema50: m.ema50,
      ema200: m.ema200,
      roePct: roe,
      peRatio: pe,
      fairValue: valuation.fairValue,
      fairValueUpsidePct: valuation.upsidePct,
      checkedAt,
    } satisfies PortfolioHoldingAdvice;
  });

  return {
    checkedAt,
    language,
    items,
  };
}
