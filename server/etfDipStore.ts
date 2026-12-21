import crypto from 'node:crypto';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './safeJsonStore.ts';
import {
  canAttemptSourceRequest,
  recordSourceFailure,
  recordSourceSuccess,
} from './sourceHealthTracker.ts';
import {
  DEFAULT_ETF_DIP_CONFIG,
  DEFAULT_ETF_DIP_STATE,
  DEFAULT_ETF_WATCHLIST,
  type EtfDipConfig,
  type EtfDipLedgerState,
  type EtfLiveQuote,
  type EtfTradeEntry,
  type EtfTradeSide,
  type EtfWatchlistItem,
} from '../src/etfDip/etfDipTypes.ts';

const LEDGER_PATH = path.resolve(process.cwd(), 'data', 'etf-dip-ledger.json');
const LEDGER_BACKUP_PATH = path.resolve(process.cwd(), 'data', 'etf-dip-ledger.json.bak');
const QUOTE_CACHE_TTL_MS = 60_000;
const MAX_WATCHLIST_ITEMS = 50;
const MAX_TRADES = 2000;

let quotesCache: {
  fetchedAtMs: number;
  fetchedAtIso: string;
  quotes: Map<string, EtfLiveQuote>;
} = {
  fetchedAtMs: 0,
  fetchedAtIso: '',
  quotes: new Map(),
};

export function normalizeEtfTicker(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9.\-&]/g, '');
  if (!cleaned) return '';
  if (cleaned.endsWith('.NS') || cleaned.endsWith('.BO')) return cleaned;
  return `${cleaned}.NS`;
}

function sanitizeConfig(raw: unknown, fallback: EtfDipConfig): EtfDipConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const baseAmount = Number(obj.baseAmount);
  const dipIntervalPct = Number(obj.dipIntervalPct);
  const breakoutPct = Number(obj.breakoutPct);
  const maxStepsPerEtf = Number(obj.maxStepsPerEtf);
  const maxCapitalPerEtf = Number(obj.maxCapitalPerEtf);
  const trailingRunProfitPct = Number(obj.trailingRunProfitPct);
  const entryAnchorMode =
    obj.entryAnchorMode === 'ath_fixed'
      ? 'ath_fixed'
      : obj.entryAnchorMode === 'last_entry'
        ? 'last_entry'
        : fallback.entryAnchorMode;

  let multipliers = [...fallback.multipliers];
  if (Array.isArray(obj.multipliers) && obj.multipliers.length >= 1) {
    const cleaned = obj.multipliers
      .slice(0, 12)
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v) && v >= 0.25 && v <= 10);
    if (cleaned.length >= 1) {
      multipliers = cleaned.map((v) => Math.round(v * 100) / 100);
    }
  }

  return {
    baseAmount:
      Number.isFinite(baseAmount) && baseAmount >= 100 && baseAmount <= 10_000_000
        ? Math.round(baseAmount)
        : fallback.baseAmount,
    dipIntervalPct:
      Number.isFinite(dipIntervalPct) && dipIntervalPct >= 1 && dipIntervalPct <= 25
        ? Math.round(dipIntervalPct * 100) / 100
        : fallback.dipIntervalPct,
    breakoutPct:
      Number.isFinite(breakoutPct) && breakoutPct >= 1 && breakoutPct <= 50
        ? Math.round(breakoutPct * 100) / 100
        : fallback.breakoutPct,
    entryAnchorMode,
    maxStepsPerEtf:
      Number.isFinite(maxStepsPerEtf) && maxStepsPerEtf >= 1 && maxStepsPerEtf <= 12
        ? Math.floor(maxStepsPerEtf)
        : fallback.maxStepsPerEtf,
    maxCapitalPerEtf:
      Number.isFinite(maxCapitalPerEtf) && maxCapitalPerEtf >= 5000 && maxCapitalPerEtf <= 50_000_000
        ? Math.round(maxCapitalPerEtf)
        : fallback.maxCapitalPerEtf,
    trailingRunProfitPct:
      Number.isFinite(trailingRunProfitPct) &&
      trailingRunProfitPct >= 5 &&
      trailingRunProfitPct <= 100
        ? Math.round(trailingRunProfitPct * 100) / 100
        : fallback.trailingRunProfitPct,
    multipliers,
  };
}

function sanitizeWatchlistItem(raw: unknown): EtfWatchlistItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const ticker = normalizeEtfTicker(String(obj.ticker || ''));
  if (!ticker || ticker.length > 24) return null;

  const rawAth = obj.ath === null || obj.ath === undefined || obj.ath === '' ? null : Number(obj.ath);
  const rawManual =
    obj.manualPrice === null || obj.manualPrice === undefined || obj.manualPrice === ''
      ? null
      : Number(obj.manualPrice);
  const rawBreakoutAth =
    obj.breakoutSeenAth === null || obj.breakoutSeenAth === undefined || obj.breakoutSeenAth === ''
      ? null
      : Number(obj.breakoutSeenAth);

  return {
    ticker,
    name: String(obj.name || ticker.replace(/\.(NS|BO)$/i, '')).trim().slice(0, 60),
    theme: String(obj.theme || 'ETF').trim().slice(0, 60),
    ath: rawAth !== null && Number.isFinite(rawAth) && rawAth > 0 ? Math.round(rawAth * 100) / 100 : null,
    manualPrice:
      rawManual !== null && Number.isFinite(rawManual) && rawManual > 0
        ? Math.round(rawManual * 100) / 100
        : null,
    breakoutSeenAth:
      rawBreakoutAth !== null && Number.isFinite(rawBreakoutAth) && rawBreakoutAth > 0
        ? Math.round(rawBreakoutAth * 100) / 100
        : null,
  };
}

function sanitizeTrade(raw: unknown): EtfTradeEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const ticker = normalizeEtfTicker(String(obj.ticker || ''));
  const side: EtfTradeSide | null =
    obj.side === 'BUY' || obj.side === 'SELL' ? obj.side : null;
  const price = Number(obj.price);
  const qty = Number(obj.qty);
  if (!ticker || !side || !Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) {
    return null;
  }

  const rawDate = String(obj.date || '').trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate
    : new Date().toISOString().slice(0, 10);

  const rawStep = obj.step === null || obj.step === undefined || obj.step === '' ? null : Number(obj.step);
  const step =
    side === 'BUY' && rawStep !== null && Number.isFinite(rawStep) && rawStep >= 1 && rawStep <= 30
      ? Math.floor(rawStep)
      : null;

  const rawId = String(obj.id || '').trim();
  const id = rawId && rawId.length <= 80 ? rawId : `etf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const rawCreated = String(obj.createdAt || '').trim();
  const createdAt = rawCreated && !Number.isNaN(Date.parse(rawCreated)) ? rawCreated : new Date().toISOString();

  return {
    id,
    date,
    ticker,
    side,
    step,
    price: Math.round(price * 100) / 100,
    qty: Math.round(qty * 100) / 100,
    notes: String(obj.notes || '').trim().slice(0, 240),
    createdAt,
  };
}

export function readEtfDipLedger(): EtfDipLedgerState {
  const raw = readJsonSafe<Partial<EtfDipLedgerState> | null>(LEDGER_PATH, null);
  if (!raw || typeof raw !== 'object') {
    const bak = readJsonSafe<Partial<EtfDipLedgerState> | null>(LEDGER_BACKUP_PATH, null);
    if (!bak || typeof bak !== 'object') {
      return {
        ...DEFAULT_ETF_DIP_STATE,
        config: { ...DEFAULT_ETF_DIP_CONFIG, multipliers: [...DEFAULT_ETF_DIP_CONFIG.multipliers] },
        watchlist: DEFAULT_ETF_WATCHLIST.map((w) => ({ ...w })),
        trades: [],
        updatedAt: new Date().toISOString(),
      };
    }
    return normalizeState(bak);
  }
  return normalizeState(raw);
}

function normalizeState(raw: Partial<EtfDipLedgerState>): EtfDipLedgerState {
  const config = sanitizeConfig(raw.config, DEFAULT_ETF_DIP_CONFIG);
  const watchlistRaw = Array.isArray(raw.watchlist) ? raw.watchlist : DEFAULT_ETF_WATCHLIST;
  const seen = new Set<string>();
  const watchlist: EtfWatchlistItem[] = [];
  for (const item of watchlistRaw) {
    const clean = sanitizeWatchlistItem(item);
    if (clean && !seen.has(clean.ticker) && watchlist.length < MAX_WATCHLIST_ITEMS) {
      seen.add(clean.ticker);
      watchlist.push(clean);
    }
  }
  const finalWatchlist =
    watchlist.length > 0 ? watchlist : DEFAULT_ETF_WATCHLIST.map((w) => ({ ...w }));

  const tradesRaw = Array.isArray(raw.trades) ? raw.trades : [];
  const seenIds = new Set<string>();
  const trades: EtfTradeEntry[] = [];
  for (const t of tradesRaw) {
    const clean = sanitizeTrade(t);
    if (clean && !seenIds.has(clean.id) && trades.length < MAX_TRADES) {
      seenIds.add(clean.id);
      trades.push(clean);
    }
  }

  return {
    version: 1,
    config,
    watchlist: finalWatchlist,
    trades,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt
        ? raw.updatedAt
        : new Date().toISOString(),
  };
}

async function saveEtfDipLedger(state: EtfDipLedgerState): Promise<EtfDipLedgerState> {
  const next: EtfDipLedgerState = {
    ...state,
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(LEDGER_PATH, next);
  await writeJsonAtomic(LEDGER_BACKUP_PATH, next).catch(() => {});
  return next;
}

export async function updateEtfDipConfig(incoming: unknown): Promise<EtfDipLedgerState> {
  const current = readEtfDipLedger();
  const nextConfig = sanitizeConfig(incoming, current.config);
  return saveEtfDipLedger({ ...current, config: nextConfig });
}

export async function addEtfWatchlistItem(incoming: {
  ticker: string;
  name?: string;
  theme?: string;
  ath?: number | null;
}): Promise<EtfDipLedgerState> {
  const current = readEtfDipLedger();
  const clean = sanitizeWatchlistItem(incoming);
  if (!clean) {
    throw new Error('Valid NSE/BSE ETF ticker dalein (jaise NIFTYBEES.NS).');
  }
  if (current.watchlist.some((w) => w.ticker === clean.ticker)) {
    throw new Error(`${clean.ticker} pehle se watchlist me hai.`);
  }
  if (current.watchlist.length >= MAX_WATCHLIST_ITEMS) {
    throw new Error(`Maximum ${MAX_WATCHLIST_ITEMS} ETFs allowed hain.`);
  }
  const next = await saveEtfDipLedger({
    ...current,
    watchlist: [...current.watchlist, clean],
  });
  await fetchSingleEtfQuote(clean.ticker).then((q) => {
    quotesCache.quotes.set(clean.ticker, q);
  }).catch(() => {});
  return next;
}

export async function updateEtfWatchlistItem(
  tickerRaw: string,
  patch: {
    name?: string;
    theme?: string;
    ath?: number | null;
    manualPrice?: number | null;
    breakoutSeenAth?: number | null;
  }
): Promise<EtfDipLedgerState> {
  const current = readEtfDipLedger();
  const ticker = normalizeEtfTicker(tickerRaw);
  const idx = current.watchlist.findIndex((w) => w.ticker === ticker);
  if (idx === -1) {
    throw new Error(`ETF ${ticker} watchlist me nahi mila.`);
  }

  const existing = current.watchlist[idx];
  const merged = sanitizeWatchlistItem({
    ...existing,
    name: patch.name !== undefined ? patch.name : existing.name,
    theme: patch.theme !== undefined ? patch.theme : existing.theme,
    ath: patch.ath !== undefined ? patch.ath : existing.ath,
    manualPrice: patch.manualPrice !== undefined ? patch.manualPrice : existing.manualPrice,
    breakoutSeenAth:
      patch.breakoutSeenAth !== undefined ? patch.breakoutSeenAth : existing.breakoutSeenAth,
    ticker: existing.ticker,
  });
  if (!merged) {
    throw new Error('Invalid ETF update values.');
  }

  const nextList = [...current.watchlist];
  nextList[idx] = merged;
  return saveEtfDipLedger({ ...current, watchlist: nextList });
}

export async function removeEtfWatchlistItem(tickerRaw: string): Promise<EtfDipLedgerState> {
  const current = readEtfDipLedger();
  const ticker = normalizeEtfTicker(tickerRaw);
  const nextList = current.watchlist.filter((w) => w.ticker !== ticker);
  if (nextList.length === current.watchlist.length) {
    throw new Error(`ETF ${ticker} watchlist me nahi mila.`);
  }
  return saveEtfDipLedger({ ...current, watchlist: nextList });
}

export async function addEtfTradeEntry(incoming: unknown): Promise<{
  state: EtfDipLedgerState;
  trade: EtfTradeEntry;
}> {
  const current = readEtfDipLedger();
  const trade = sanitizeTrade(incoming);
  if (!trade) {
    throw new Error('Invalid trade details. Date, ETF, Price aur Qty check karein.');
  }
  if (current.trades.length >= MAX_TRADES) {
    throw new Error(`Maximum ${MAX_TRADES} trades limit reached.`);
  }
  const state = await saveEtfDipLedger({
    ...current,
    trades: [...current.trades, trade],
  });
  return { state, trade };
}

export async function deleteEtfTradeEntry(idRaw: string): Promise<EtfDipLedgerState> {
  const current = readEtfDipLedger();
  const id = String(idRaw || '').trim();
  if (!id) throw new Error('Missing trade ID.');
  const nextTrades = current.trades.filter((t) => t.id !== id);
  if (nextTrades.length === current.trades.length) {
    throw new Error('Trade entry nahi mila.');
  }
  return saveEtfDipLedger({ ...current, trades: nextTrades });
}

export async function importEtfDipBackup(payload: unknown): Promise<EtfDipLedgerState> {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid JSON backup file.');
  }
  const raw = payload as Partial<EtfDipLedgerState>;
  if (!raw.config && !Array.isArray(raw.watchlist) && !Array.isArray(raw.trades)) {
    throw new Error('Backup JSON me config, watchlist ya trades nahi mile.');
  }
  const clean = normalizeState(raw);
  return saveEtfDipLedger(clean);
}

interface YahooChartJson {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        currency?: string;
        fiftyTwoWeekHigh?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          high?: Array<number | null>;
          close?: Array<number | null>;
        }>;
      };
    }>;
    error?: { description?: string } | null;
  };
}

async function fetchSingleEtfQuote(ticker: string): Promise<EtfLiveQuote> {
  const nowIso = new Date().toISOString();
  const emptyQuote = (error: string): EtfLiveQuote => ({
    ticker,
    price: null,
    previousClose: null,
    dayChangePct: null,
    fetchedAth: null,
    recentHigh30d: null,
    currency: 'INR',
    source: 'unavailable',
    fetchedAt: nowIso,
    error,
  });

  if (!canAttemptSourceRequest('yahoo')) {
    return emptyQuote('Yahoo Finance temporarily cooling down. Manual price use kar sakte hain.');
  }

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker
  )}?interval=1d&range=5y`;

  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(7000),
    });
    const latency = Date.now() - started;

    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
        recordSourceFailure('yahoo', res.status, `HTTP ${res.status}`, latency);
      } else {
        recordSourceSuccess('yahoo', res.status, latency);
      }
      return emptyQuote(`Live price fetch failed (HTTP ${res.status}).`);
    }

    recordSourceSuccess('yahoo', res.status, latency);
    const json = (await res.json()) as YahooChartJson;
    const result = json.chart?.result?.[0];
    if (!result) {
      return emptyQuote(json.chart?.error?.description || 'Ticker data Yahoo par nahi mila.');
    }

    const meta = result.meta || {};
    const highs = result.indicators?.quote?.[0]?.high || [];
    const closes = result.indicators?.quote?.[0]?.close || [];
    const timestamps = result.timestamp || [];

    const validCloses = closes.filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
    const price =
      typeof meta.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice) && meta.regularMarketPrice > 0
        ? Math.round(meta.regularMarketPrice * 100) / 100
        : validCloses.length > 0
          ? Math.round(validCloses[validCloses.length - 1] * 100) / 100
          : null;

    const prevCloseRaw =
      typeof meta.previousClose === 'number' && Number.isFinite(meta.previousClose) && meta.previousClose > 0
        ? meta.previousClose
        : validCloses.length >= 2
          ? validCloses[validCloses.length - 2]
          : null;
    const previousClose = prevCloseRaw !== null ? Math.round(prevCloseRaw * 100) / 100 : null;
    const dayChangePct =
      price !== null && previousClose !== null && previousClose > 0
        ? Math.round(((price - previousClose) / previousClose) * 10000) / 100
        : null;

    let maxHigh =
      typeof meta.fiftyTwoWeekHigh === 'number' && Number.isFinite(meta.fiftyTwoWeekHigh)
        ? meta.fiftyTwoWeekHigh
        : 0;
    let recentHigh30d = 0;
    const cutoffSec = Math.floor(Date.now() / 1000) - 35 * 24 * 60 * 60;

    for (let i = 0; i < highs.length; i++) {
      const h = highs[i];
      if (typeof h === 'number' && Number.isFinite(h) && h > 0) {
        if (h > maxHigh) maxHigh = h;
        if ((timestamps[i] || 0) >= cutoffSec && h > recentHigh30d) {
          recentHigh30d = h;
        }
      }
    }
    if (price !== null && price > maxHigh) maxHigh = price;

    return {
      ticker,
      price,
      previousClose,
      dayChangePct,
      fetchedAth: maxHigh > 0 ? Math.round(maxHigh * 100) / 100 : null,
      recentHigh30d: recentHigh30d > 0 ? Math.round(recentHigh30d * 100) / 100 : null,
      currency: String(meta.currency || 'INR'),
      source: price !== null ? 'yahoo' : 'unavailable',
      fetchedAt: nowIso,
      error: price === null ? 'Yahoo response me price missing tha.' : null,
    };
  } catch (err) {
    const latency = Date.now() - started;
    const msg = err instanceof Error ? err.message : 'Network error';
    recordSourceFailure('yahoo', 0, msg, latency);
    return emptyQuote(`Live price fetch failed: ${msg}`);
  }
}

export async function fetchEtfQuotesLive(
  tickers: string[],
  options?: { forceRefresh?: boolean }
): Promise<{ quotes: Record<string, EtfLiveQuote>; fetchedAt: string }> {
  const unique = Array.from(new Set(tickers.map(normalizeEtfTicker).filter(Boolean)));
  const now = Date.now();
  const force = Boolean(options?.forceRefresh);
  const cacheFresh = now - quotesCache.fetchedAtMs < QUOTE_CACHE_TTL_MS;

  const missingOrStale = unique.filter((t) => force || !cacheFresh || !quotesCache.quotes.has(t));

  if (missingOrStale.length > 0) {
    const results = await Promise.all(missingOrStale.map((t) => fetchSingleEtfQuote(t)));
    for (const q of results) {
      quotesCache.quotes.set(q.ticker, q);
    }
    quotesCache.fetchedAtMs = now;
    quotesCache.fetchedAtIso = new Date(now).toISOString();
  }

  const out: Record<string, EtfLiveQuote> = {};
  for (const t of unique) {
    const found = quotesCache.quotes.get(t);
    if (found) out[t] = found;
  }

  return {
    quotes: out,
    fetchedAt: quotesCache.fetchedAtIso || new Date(now).toISOString(),
  };
}

/**
 * Persists breakoutSeenAth whenever a live price crosses >= ATH * (1 + breakoutPct/100)
 * so RETEST BOOK 50% continues to trigger accurately even after the initial spike cools off.
 */
export async function syncBreakoutFlags(
  state: EtfDipLedgerState,
  quotes: Record<string, EtfLiveQuote>
): Promise<EtfDipLedgerState> {
  const breakoutFactor = 1 + (state.config.breakoutPct || 5) / 100;
  let changed = false;

  const nextList = state.watchlist.map((item) => {
    const q = quotes[item.ticker];
    const effectiveAth =
      item.ath !== null && item.ath > 0
        ? item.ath
        : q?.fetchedAth !== null && q?.fetchedAth !== undefined && q.fetchedAth > 0
          ? q.fetchedAth
          : null;
    if (!effectiveAth || !q) return item;

    const alreadyRecorded =
      item.breakoutSeenAth !== null &&
      Math.abs(item.breakoutSeenAth - effectiveAth) / effectiveAth < 0.005;
    if (alreadyRecorded) return item;

    const crossedBreakout =
      (q.price !== null && q.price >= effectiveAth * breakoutFactor) ||
      (q.recentHigh30d !== null && q.recentHigh30d >= effectiveAth * breakoutFactor);

    // Only auto-record breakout against user-set custom ATH so auto 5y max isn't noisy
    if (item.ath !== null && crossedBreakout) {
      changed = true;
      return { ...item, breakoutSeenAth: effectiveAth };
    }
    return item;
  });

  if (!changed) return state;
  return saveEtfDipLedger({ ...state, watchlist: nextList });
}
