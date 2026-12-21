import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  SqglpBacktestResponse,
  SqglpBacktestResultRow,
  SqglpBacktestStatus,
  SqglpFilterParams,
  SqglpFutureCandidateRow,
  SqglpFutureCheckItem,
  SqglpFutureGuardTag,
  SqglpFuturePassDateSource,
  SqglpFutureScanResponse,
} from '../src/types.ts';
import {
  canAttemptSourceRequest,
  recordSourceFailure,
  recordSourceSuccess,
} from './sourceHealthTracker.ts';
import {
  maybeRefreshSqglpUniverseInBackground,
  mergeSqglpUniverseWithLiveCache,
} from './sqglpLiveSync.ts';

export const MAX_SQGLP_LIVE_PE_RATIO = 35;
export const MAX_SQGLP_LATE_ENTRY_MOVE_PCT = 200;
export const HARD_MIN_CFO_TO_PAT_3YR = 0.8;

export const DEFAULT_SQGLP_FILTERS: SqglpFilterParams = {
  minMarketCapCr: 500,
  maxMarketCapCr: 15000,
  minAvgRoce3Yr: 20,
  minAvgRoe3Yr: 15,
  maxDebtToEquity: 0.5,
  minPromoterHoldingPct: 50,
  maxPledgedPct: 5,
  minSalesCagr3Yr: 15,
  minPatCagr3Yr: 20,
  minCumCfoToPat3Yr: 0.8,
  minProfitableYears5Yr: 4,
  maxPegRatio: 1.2,
};

export interface SqglpAnnualSnapshot {
  period: string;
  fiscalYear: number;
  filingDate: string; // YYYY-MM-DD (point-in-time disclosure date)
  tradingDate: string | null; // First NSE trading bar >= filingDate
  adjClose: number | null; // Split/Bonus-adjusted close price (INR)
  marketCapCr: number | null; // Point-in-time Market Cap (INR Cr)
  salesCr: number;
  patCr: number;
  netWorthCr: number;
  debtCr: number;
  cfoCr: number;
  rocePct: number;
  roePct: number;
  debtToEquity: number;
  promoterHoldingPct: number;
  pledgedPct: number;
}

export interface SqglpStockHistory {
  symbol: string;
  companyName: string;
  exchange: 'NSE' | 'BSE';
  sector: string;
  currentMcapCr: number;
  snapshotLivePrice: number;
  snapshotAsOf: string;
  annuals: SqglpAnnualSnapshot[];
}

interface SqglpDatasetFile {
  generatedAt: string;
  stockCount: number;
  stocks: SqglpStockHistory[];
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATASET_PATH = path.resolve(__dirname, 'data', 'sqglp-pit-snapshots.json');

const LIVE_PRICE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const livePriceCache = new Map<string, { price: number; asOfIso: string; fetchedAtMs: number }>();

let cachedBundledDataset: SqglpStockHistory[] | null = null;
let cachedDataset: SqglpStockHistory[] | null = null;

export function invalidateSqglpDatasetCache(): void {
  cachedDataset = null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clampFinite(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' && typeof raw !== 'string') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function sanitizeSqglpFilters(input: unknown): SqglpFilterParams {
  const obj =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};

  let minMarketCapCr = clampFinite(
    obj.minMarketCapCr,
    DEFAULT_SQGLP_FILTERS.minMarketCapCr,
    50,
    500000
  );
  let maxMarketCapCr = clampFinite(
    obj.maxMarketCapCr,
    DEFAULT_SQGLP_FILTERS.maxMarketCapCr,
    100,
    1000000
  );
  if (minMarketCapCr > maxMarketCapCr) {
    const tmp = minMarketCapCr;
    minMarketCapCr = maxMarketCapCr;
    maxMarketCapCr = tmp;
  }

  return {
    minMarketCapCr: Math.round(minMarketCapCr),
    maxMarketCapCr: Math.round(maxMarketCapCr),
    minAvgRoce3Yr: round1(clampFinite(obj.minAvgRoce3Yr, DEFAULT_SQGLP_FILTERS.minAvgRoce3Yr, 0, 100)),
    minAvgRoe3Yr: round1(clampFinite(obj.minAvgRoe3Yr, DEFAULT_SQGLP_FILTERS.minAvgRoe3Yr, 0, 100)),
    maxDebtToEquity: round2(clampFinite(obj.maxDebtToEquity, DEFAULT_SQGLP_FILTERS.maxDebtToEquity, 0, 10)),
    minPromoterHoldingPct: round1(
      clampFinite(obj.minPromoterHoldingPct, DEFAULT_SQGLP_FILTERS.minPromoterHoldingPct, 0, 95)
    ),
    maxPledgedPct: round1(clampFinite(obj.maxPledgedPct, DEFAULT_SQGLP_FILTERS.maxPledgedPct, 0, 100)),
    minSalesCagr3Yr: round1(
      clampFinite(obj.minSalesCagr3Yr, DEFAULT_SQGLP_FILTERS.minSalesCagr3Yr, -20, 100)
    ),
    minPatCagr3Yr: round1(
      clampFinite(obj.minPatCagr3Yr, DEFAULT_SQGLP_FILTERS.minPatCagr3Yr, -20, 150)
    ),
    minCumCfoToPat3Yr: round2(
      clampFinite(obj.minCumCfoToPat3Yr, DEFAULT_SQGLP_FILTERS.minCumCfoToPat3Yr, 0, 5)
    ),
    minProfitableYears5Yr: Math.round(
      clampFinite(obj.minProfitableYears5Yr, DEFAULT_SQGLP_FILTERS.minProfitableYears5Yr, 1, 5)
    ),
    maxPegRatio: round2(clampFinite(obj.maxPegRatio, DEFAULT_SQGLP_FILTERS.maxPegRatio, 0.1, 15)),
  };
}

function loadBundledSqglpUniverse(): SqglpStockHistory[] {
  if (cachedBundledDataset) return cachedBundledDataset;
  try {
    const raw = fs.readFileSync(DATASET_PATH, 'utf8');
    const parsed = JSON.parse(raw) as SqglpDatasetFile;
    if (Array.isArray(parsed.stocks)) {
      cachedBundledDataset = parsed.stocks;
      return cachedBundledDataset;
    }
  } catch (err) {
    console.error('[SQGLP] Failed to read historical PIT dataset:', err);
  }
  return [];
}

export function loadSqglpHistoricalUniverse(): SqglpStockHistory[] {
  if (cachedDataset) return cachedDataset;
  const bundled = loadBundledSqglpUniverse();
  cachedDataset = mergeSqglpUniverseWithLiveCache(bundled);
  return cachedDataset;
}

function getTodayIstIso(now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function subtractYearsIso(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return '2016-01-01';
  const targetYear = y - years;
  const clampedDay = m === 2 && d === 29 ? 28 : d;
  return `${String(targetYear).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(
    clampedDay
  ).padStart(2, '0')}`;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / (24 * 60 * 60 * 1000)));
}

function classifySqglpStatus(totalReturnPct: number): SqglpBacktestStatus {
  if (totalReturnPct >= 100) return 'Active Multibagger 2x+';
  if (totalReturnPct > 0) return 'Outperformer';
  return 'Underperformer';
}

async function fetchLiveYahooQuote(
  symbol: string,
  exchange: 'NSE' | 'BSE'
): Promise<{ price: number; asOfIso: string } | null> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  if (!/^[A-Z0-9&-]{1,20}$/.test(cleanSym)) return null;

  const cached = livePriceCache.get(cleanSym);
  if (cached && Date.now() - cached.fetchedAtMs < LIVE_PRICE_CACHE_TTL_MS) {
    return { price: cached.price, asOfIso: cached.asOfIso };
  }

  if (!canAttemptSourceRequest('yahoo')) return null;

  const suffix = exchange === 'BSE' ? '.BO' : '.NS';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    `${cleanSym}${suffix}`
  )}?interval=1d&range=5d`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2400);
  const startedMs = Date.now();
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
    });
    const latencyMs = Date.now() - startedMs;

    if (res.status === 401 || res.status === 403 || res.status === 429) {
      recordSourceFailure('yahoo', res.status, `HTTP ${res.status}`, latencyMs);
      return null;
    }
    if (!res.ok) {
      if (res.status === 404 || res.status === 400) {
        recordSourceSuccess('yahoo', res.status, latencyMs);
      } else {
        recordSourceFailure('yahoo', res.status, `HTTP ${res.status}`, latencyMs);
      }
      return null;
    }

    recordSourceSuccess('yahoo', res.status, latencyMs);
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          meta?: { regularMarketPrice?: number; regularMarketTime?: number };
          timestamp?: number[];
          indicators?: { quote?: Array<{ close?: Array<number | null> }> };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    if (!r) return null;
    let price = Number(r.meta?.regularMarketPrice);
    if (!Number.isFinite(price) || price <= 0) {
      const closes = r.indicators?.quote?.[0]?.close || [];
      for (let i = closes.length - 1; i >= 0; i -= 1) {
        const c = closes[i];
        if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
          price = c;
          break;
        }
      }
    }
    if (!Number.isFinite(price) || price <= 0) return null;
    const mktTs = Number(r.meta?.regularMarketTime);
    const asOfIso =
      Number.isFinite(mktTs) && mktTs > 0
        ? getTodayIstIso(new Date(mktTs * 1000))
        : getTodayIstIso();
    const rounded = round2(price);
    livePriceCache.set(cleanSym, { price: rounded, asOfIso, fetchedAtMs: Date.now() });
    return { price: rounded, asOfIso };
  } catch (err) {
    const latencyMs = Date.now() - startedMs;
    recordSourceFailure(
      'yahoo',
      null,
      err instanceof Error ? err.message : 'Network/Timeout error',
      latencyMs
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLivePricesBatch(
  stocks: Array<{ symbol: string; exchange: 'NSE' | 'BSE' }>,
  maxTotalBudgetMs = 6500
): Promise<Map<string, { price: number; asOfIso: string }>> {
  const out = new Map<string, { price: number; asOfIso: string }>();
  const targetStocks = stocks.slice(0, 80);
  const CONCURRENCY = 8;
  const deadlineMs = Date.now() + maxTotalBudgetMs;

  for (let i = 0; i < targetStocks.length; i += CONCURRENCY) {
    if (!canAttemptSourceRequest('yahoo')) break;
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 180) break;

    const batch = targetStocks.slice(i, i + CONCURRENCY);
    let batchTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const results = await Promise.race([
        Promise.all(
          batch.map(async (s) => {
            const q = await fetchLiveYahooQuote(s.symbol, s.exchange);
            return q ? ([s.symbol, q] as const) : null;
          })
        ),
        new Promise<null>((resolve) => {
          batchTimer = setTimeout(() => resolve(null), remainingMs);
        }),
      ]);
      if (!results) break;
      for (const r of results) {
        if (r) out.set(r[0], r[1]);
      }
    } finally {
      if (batchTimer) clearTimeout(batchTimer);
    }

    if (i + CONCURRENCY < targetStocks.length && deadlineMs - Date.now() > 350) {
      await new Promise((resolve) => setTimeout(resolve, 130));
    }
  }
  return out;
}

/**
 * Pure, deterministic, point-in-time chronological SQGLP backtest evaluator.
 * Strictly avoids look-ahead bias: at each filingDate, only trailing financial
 * snapshots already filed on or before that date are inspected.
 * Tracks ONLY the first qualification date per stock over the 10-year window.
 */
export function evaluateSqglpPointInTime(
  stocks: SqglpStockHistory[],
  filters: SqglpFilterParams,
  options?: {
    todayIso?: string;
    livePrices?: Map<string, { price: number; asOfIso: string }>;
  }
): SqglpBacktestResponse {
  const todayIso = options?.todayIso || getTodayIstIso();
  const lookbackStartDate = subtractYearsIso(todayIso, 10);
  const livePrices = options?.livePrices;

  const rows: SqglpBacktestResultRow[] = [];
  let liveQuotesRefreshed = 0;

  for (const stock of stocks) {
    // Strictly sort annual snapshots chronologically by filing/announcement date
    const sorted = stock.annuals
      .slice()
      .sort((a, b) => a.filingDate.localeCompare(b.filingDate));

    for (let i = 3; i < sorted.length; i += 1) {
      const cur = sorted[i];
      const prev3 = sorted[i - 3];

      // Enforce 10-year lookback window and disallow future filings beyond todayIso
      if (cur.filingDate < lookbackStartDate || cur.filingDate > todayIso) continue;
      if (!cur.tradingDate || cur.tradingDate > todayIso) continue;
      if (typeof cur.adjClose !== 'number' || !Number.isFinite(cur.adjClose) || cur.adjClose <= 0) {
        continue;
      }
      if (
        typeof cur.marketCapCr !== 'number' ||
        !Number.isFinite(cur.marketCapCr) ||
        cur.marketCapCr <= 0
      ) {
        continue;
      }

      // 1. SIZE: Market Cap within [minMarketCapCr, maxMarketCapCr] on Passed Date
      if (cur.marketCapCr < filters.minMarketCapCr || cur.marketCapCr > filters.maxMarketCapCr) {
        continue;
      }

      // 2. QUALITY (strictly trailing 3 fiscal years [i-2, i-1, i] known on filingDate)
      const trailing3 = sorted.slice(i - 2, i + 1);
      const avgRoce3Yr =
        trailing3.reduce((sum, snap) => sum + snap.rocePct, 0) / trailing3.length;
      const avgRoe3Yr =
        trailing3.reduce((sum, snap) => sum + snap.roePct, 0) / trailing3.length;

      if (avgRoce3Yr <= filters.minAvgRoce3Yr) continue;
      if (avgRoe3Yr <= filters.minAvgRoe3Yr) continue;
      if (cur.debtToEquity >= filters.maxDebtToEquity) continue;
      if (cur.promoterHoldingPct <= filters.minPromoterHoldingPct) continue;
      if (cur.pledgedPct >= filters.maxPledgedPct) continue;

      // 3. GROWTH (strictly trailing 3-year Sales CAGR & PAT CAGR)
      if (prev3.salesCr <= 0 || cur.salesCr <= 0) continue;
      if (prev3.patCr <= 0 || cur.patCr <= 0) continue;
      const salesCagr3Yr = (Math.pow(cur.salesCr / prev3.salesCr, 1 / 3) - 1) * 100;
      const patCagr3Yr = (Math.pow(cur.patCr / prev3.patCr, 1 / 3) - 1) * 100;

      if (salesCagr3Yr <= filters.minSalesCagr3Yr) continue;
      if (patCagr3Yr <= filters.minPatCagr3Yr) continue;

      // 4. LONGEVITY (strictly trailing 3-year Cumulative CFO / PAT & profitable years in last 5)
      const cumCfo3Yr = trailing3.reduce((sum, snap) => sum + snap.cfoCr, 0);
      const cumPat3Yr = trailing3.reduce((sum, snap) => sum + snap.patCr, 0);
      if (cumPat3Yr <= 0) continue;
      const cumCfoToPat3Yr = cumCfo3Yr / cumPat3Yr;
      if (cumCfoToPat3Yr < filters.minCumCfoToPat3Yr) continue;

      const trailing5 = sorted.slice(Math.max(0, i - 4), i + 1);
      const profitableYears5Yr = trailing5.filter((snap) => snap.patCr > 0).length;
      if (trailing5.length < filters.minProfitableYears5Yr) continue;
      if (profitableYears5Yr < filters.minProfitableYears5Yr) continue;

      // 5. PRICE (Point-in-time Trailing P/E divided by 3Yr PAT CAGR)
      const peAtEntry = cur.marketCapCr / cur.patCr;
      if (!Number.isFinite(peAtEntry) || peAtEntry <= 0 || patCagr3Yr <= 0) continue;
      const pegAtEntry = peAtEntry / patCagr3Yr;
      if (!Number.isFinite(pegAtEntry) || pegAtEntry <= 0 || pegAtEntry >= filters.maxPegRatio) {
        continue;
      }

      // First qualification date found for this stock — lock entry & avoid duplicate quarterly/annual re-entries
      const liveQuote = livePrices?.get(stock.symbol);
      const currentPrice =
        liveQuote && liveQuote.price > 0 ? liveQuote.price : stock.snapshotLivePrice;
      if (liveQuote && liveQuote.price > 0) liveQuotesRefreshed += 1;
      if (!Number.isFinite(currentPrice) || currentPrice <= 0) break;

      const entryPrice = cur.adjClose;
      const totalReturnPct = ((currentPrice - entryPrice) / entryPrice) * 100;
      const daysHeld = daysBetweenIso(cur.tradingDate, todayIso);
      const holdingYears = Math.max(daysHeld / 365.25, 1 / 12);
      const multipleX = currentPrice / entryPrice;
      // Annualized CAGR (for short holdings < 90 days, use non-annualized return to avoid mathematical distortion)
      const cagrPct =
        daysHeld >= 90 && multipleX > 0
          ? (Math.pow(multipleX, 365.25 / daysHeld) - 1) * 100
          : totalReturnPct;

      rows.push({
        symbol: stock.symbol,
        companyName: stock.companyName,
        exchange: stock.exchange,
        sector: stock.sector,
        passedDate: cur.tradingDate,
        filingDate: cur.filingDate,
        fiscalPeriod: cur.period,
        entryPrice: round2(entryPrice),
        entryMarketCapCr: Math.round(cur.marketCapCr),
        entryRoce3YrPct: round1(avgRoce3Yr),
        entryRoe3YrPct: round1(avgRoe3Yr),
        entryDebtToEquity: round2(cur.debtToEquity),
        entryPromoterHoldingPct: round1(cur.promoterHoldingPct),
        entryPledgedPct: round1(cur.pledgedPct),
        entrySalesCagr3YrPct: round1(salesCagr3Yr),
        entryPatCagr3YrPct: round1(patCagr3Yr),
        entryCumCfoToPat3Yr: round2(cumCfoToPat3Yr),
        entryProfitableYears5Yr: profitableYears5Yr,
        entryPeRatio: round1(peAtEntry),
        entryPegRatio: round2(pegAtEntry),
        currentPrice: round2(currentPrice),
        totalReturnPct: round1(totalReturnPct),
        cagrPct: round1(cagrPct),
        holdingYears: round2(holdingYears),
        multipleX: round2(multipleX),
        status: classifySqglpStatus(totalReturnPct),
      });

      // Strictly record ONLY the first qualification date per stock for this 10-year run
      break;
    }
  }

  // Default sort: highest Total Return % first
  rows.sort((a, b) => b.totalReturnPct - a.totalReturnPct);

  const totalStocksPassed = rows.length;
  const activeMultibaggersCount = rows.filter(
    (r) => r.status === 'Active Multibagger 2x+'
  ).length;
  const activeMultibaggersPct =
    totalStocksPassed > 0 ? round1((activeMultibaggersCount / totalStocksPassed) * 100) : 0;
  const winnersCount = rows.filter((r) => r.currentPrice > r.entryPrice).length;
  const overallWinRatePct =
    totalStocksPassed > 0 ? round1((winnersCount / totalStocksPassed) * 100) : 0;
  const averageCagrPct =
    totalStocksPassed > 0
      ? round1(rows.reduce((sum, r) => sum + r.cagrPct, 0) / totalStocksPassed)
      : 0;
  const averageTotalReturnPct =
    totalStocksPassed > 0
      ? round1(rows.reduce((sum, r) => sum + r.totalReturnPct, 0) / totalStocksPassed)
      : 0;

  const sortedCagrs = rows.map((r) => r.cagrPct).sort((a, b) => a - b);
  const medianCagrPct =
    sortedCagrs.length === 0
      ? 0
      : sortedCagrs.length % 2 === 1
        ? sortedCagrs[Math.floor(sortedCagrs.length / 2)]
        : round1(
            (sortedCagrs[sortedCagrs.length / 2 - 1] + sortedCagrs[sortedCagrs.length / 2]) / 2
          );

  return {
    appliedFilters: filters,
    summary: {
      totalStocksPassed,
      universeScanned: stocks.length,
      activeMultibaggersCount,
      activeMultibaggersPct,
      overallWinRatePct,
      averageCagrPct,
      averageTotalReturnPct,
      medianCagrPct,
      lookbackStartDate,
      asOfDate: todayIso,
      liveQuotesRefreshed,
    },
    results: rows,
    methodologyNote:
      'Point-in-time chronological evaluation using audited annual exchange filings (no look-ahead bias). Only the first qualification date per stock is tracked, with split/bonus-adjusted entry prices and live NSE/BSE market prices.',
    generatedAt: new Date().toISOString(),
  };
}

export async function runSqglpBacktestLive(
  rawInput?: unknown,
  options?: { refreshLiveQuotes?: boolean }
): Promise<SqglpBacktestResponse> {
  const filters = sanitizeSqglpFilters(rawInput);
  const universe = loadSqglpHistoricalUniverse();
  maybeRefreshSqglpUniverseInBackground(loadBundledSqglpUniverse(), invalidateSqglpDatasetCache);

  // First pass without network to find qualified symbols so we only fetch live CMP for qualified stocks (ultra-fast!)
  const prelim = evaluateSqglpPointInTime(universe, filters);

  if (options?.refreshLiveQuotes === false || prelim.results.length === 0) {
    return prelim;
  }

  const livePrices = await fetchLivePricesBatch(
    prelim.results.map((r) => ({ symbol: r.symbol, exchange: r.exchange }))
  );

  return evaluateSqglpPointInTime(universe, filters, { livePrices });
}

/**
 * Dynamically calculates the minimum fresh fiscal year from the current IST date so
 * Future Picks automatically advance year-over-year (FY25 -> FY26 -> FY27...) with zero code edits.
 */
export function getDynamicMinFreshFiscalYear(todayIso: string): number {
  const [yRaw, mRaw] = todayIso.split('-').map(Number);
  const y = Number.isFinite(yRaw) && yRaw >= 2020 ? yRaw : new Date().getUTCFullYear();
  const m = Number.isFinite(mRaw) && mRaw >= 1 && mRaw <= 12 ? mRaw : 1;
  return m >= 6 ? y - 1 : y - 2;
}

interface FutureEvaluationInternal {
  response: SqglpFutureScanResponse;
  liveRefreshSymbols: Array<{ symbol: string; exchange: 'NSE' | 'BSE' }>;
}

function evaluateSqglpFuturePicksInternal(
  stocks: SqglpStockHistory[],
  filters: SqglpFilterParams,
  options?: {
    todayIso?: string;
    livePrices?: Map<string, { price: number; asOfIso: string }>;
    minFreshFiscalYear?: number;
  }
): FutureEvaluationInternal {
  const todayIso = options?.todayIso || getTodayIstIso();
  const livePrices = options?.livePrices;
  const minFreshFy = options?.minFreshFiscalYear ?? getDynamicMinFreshFiscalYear(todayIso);

  const findFirstHistoricalPass = (
    sorted: SqglpAnnualSnapshot[]
  ): { passedDate: string; entryPrice: number | null } | null => {
    for (let k = 3; k < sorted.length; k++) {
      const snap = sorted[k];
      const prev = sorted[k - 3];
      if (snap.filingDate > todayIso) continue;
      if (snap.marketCapCr === null || snap.adjClose === null || snap.adjClose <= 0) continue;

      if (snap.marketCapCr < filters.minMarketCapCr || snap.marketCapCr > filters.maxMarketCapCr) {
        continue;
      }

      const t3 = sorted.slice(k - 2, k + 1);
      const r3 = t3.reduce((sum, s) => sum + s.rocePct, 0) / t3.length;
      const e3 = t3.reduce((sum, s) => sum + s.roePct, 0) / t3.length;
      if (r3 <= filters.minAvgRoce3Yr || e3 <= filters.minAvgRoe3Yr) continue;
      if (snap.debtToEquity >= filters.maxDebtToEquity) continue;
      if (snap.promoterHoldingPct <= filters.minPromoterHoldingPct) continue;
      if (snap.pledgedPct >= filters.maxPledgedPct) continue;

      if (prev.salesCr <= 0 || snap.salesCr <= 0) continue;
      if (prev.patCr <= 0 || snap.patCr <= 0) continue;
      const sCagr = (Math.pow(snap.salesCr / prev.salesCr, 1 / 3) - 1) * 100;
      const pCagr = (Math.pow(snap.patCr / prev.patCr, 1 / 3) - 1) * 100;
      if (sCagr <= filters.minSalesCagr3Yr || pCagr <= filters.minPatCagr3Yr) continue;

      const cfo3 = t3.reduce((sum, s) => sum + s.cfoCr, 0);
      const pat3 = t3.reduce((sum, s) => sum + s.patCr, 0);
      if (pat3 <= 0 || cfo3 / pat3 < Math.max(filters.minCumCfoToPat3Yr, HARD_MIN_CFO_TO_PAT_3YR)) {
        continue;
      }

      const t5 = sorted.slice(Math.max(0, k - 4), k + 1);
      if (t5.length < filters.minProfitableYears5Yr) continue;
      const prof5 = t5.filter((s) => s.patCr > 0).length;
      if (prof5 < filters.minProfitableYears5Yr) continue;

      const pe = snap.marketCapCr / snap.patCr;
      const peg = pe / pCagr;
      if (!Number.isFinite(peg) || peg <= 0 || peg >= filters.maxPegRatio) continue;

      return {
        passedDate: snap.tradingDate || snap.filingDate,
        entryPrice: round2(snap.adjClose),
      };
    }
    return null;
  };

  const strongPicks: SqglpFutureCandidateRow[] = [];
  const watchlist: SqglpFutureCandidateRow[] = [];
  const liveRefreshSymbols: Array<{ symbol: string; exchange: 'NSE' | 'BSE' }> = [];
  let freshFinancialsCount = 0;
  let liveQuotesRefreshed = 0;

  for (const stock of stocks) {
    const sorted = stock.annuals
      .slice()
      .sort((a, b) => a.filingDate.localeCompare(b.filingDate));
    if (sorted.length < 4) continue;

    const i = sorted.length - 1;
    const cur = sorted[i];
    const prev3 = sorted[i - 3];

    // Strict freshness guard: never surface stale audited financials as live Future Picks
    if (cur.fiscalYear < minFreshFy) continue;
    if (cur.filingDate > todayIso) continue;
    freshFinancialsCount += 1;

    const liveQuote = livePrices?.get(stock.symbol);
    const currentPrice =
      liveQuote && liveQuote.price > 0 ? liveQuote.price : stock.snapshotLivePrice;
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) continue;
    if (liveQuote && liveQuote.price > 0) liveQuotesRefreshed += 1;

    // Scale live Market Cap accurately with live Yahoo CMP relative to snapshot price
    const basePrice = stock.snapshotLivePrice > 0 ? stock.snapshotLivePrice : currentPrice;
    const liveMarketCapCr = Math.round(stock.currentMcapCr * (currentPrice / basePrice));
    if (!Number.isFinite(liveMarketCapCr) || liveMarketCapCr <= 0) continue;

    const trailing3 = sorted.slice(i - 2, i + 1);
    const avgRoce3Yr =
      trailing3.reduce((sum, snap) => sum + snap.rocePct, 0) / trailing3.length;
    const avgRoe3Yr =
      trailing3.reduce((sum, snap) => sum + snap.roePct, 0) / trailing3.length;

    const salesCagr3Yr =
      prev3.salesCr > 0 && cur.salesCr > 0
        ? (Math.pow(cur.salesCr / prev3.salesCr, 1 / 3) - 1) * 100
        : null;
    const patCagr3Yr =
      prev3.patCr > 0 && cur.patCr > 0
        ? (Math.pow(cur.patCr / prev3.patCr, 1 / 3) - 1) * 100
        : null;

    const cumCfo3Yr = trailing3.reduce((sum, snap) => sum + snap.cfoCr, 0);
    const cumPat3Yr = trailing3.reduce((sum, snap) => sum + snap.patCr, 0);
    const cumCfoToPat3Yr = cumPat3Yr > 0 ? cumCfo3Yr / cumPat3Yr : null;

    const trailing5 = sorted.slice(Math.max(0, i - 4), i + 1);
    const profitableYears5Yr = trailing5.filter((snap) => snap.patCr > 0).length;

    const livePeRatio = cur.patCr > 0 ? liveMarketCapCr / cur.patCr : null;
    const livePegRatio =
      livePeRatio !== null && patCagr3Yr !== null && patCagr3Yr > 0
        ? livePeRatio / patCagr3Yr
        : null;

    const effectiveMinCfoToPat = Math.max(filters.minCumCfoToPat3Yr, HARD_MIN_CFO_TO_PAT_3YR);

    const sizePassed =
      liveMarketCapCr >= filters.minMarketCapCr && liveMarketCapCr <= filters.maxMarketCapCr;
    const rocePassed = avgRoce3Yr > filters.minAvgRoce3Yr;
    const roePassed = avgRoe3Yr > filters.minAvgRoe3Yr;
    const dePassed = cur.debtToEquity < filters.maxDebtToEquity;
    const promoterPassed = cur.promoterHoldingPct > filters.minPromoterHoldingPct;
    const pledgePassed = cur.pledgedPct < filters.maxPledgedPct;
    const salesPassed = salesCagr3Yr !== null && salesCagr3Yr > filters.minSalesCagr3Yr;
    const patPassed = patCagr3Yr !== null && patCagr3Yr > filters.minPatCagr3Yr;
    const cfoPassed = cumCfoToPat3Yr !== null && cumCfoToPat3Yr >= effectiveMinCfoToPat;
    const profYrsPassed =
      trailing5.length >= filters.minProfitableYears5Yr &&
      profitableYears5Yr >= filters.minProfitableYears5Yr;
    const pegPassed =
      livePegRatio !== null &&
      Number.isFinite(livePegRatio) &&
      livePegRatio > 0 &&
      livePegRatio < filters.maxPegRatio;

    const checks: SqglpFutureCheckItem[] = [
      {
        key: 'size',
        label: 'Market Cap',
        actualText: `₹${liveMarketCapCr.toLocaleString('en-IN')} Cr`,
        targetText: `₹${filters.minMarketCapCr.toLocaleString('en-IN')}–₹${filters.maxMarketCapCr.toLocaleString('en-IN')} Cr`,
        passed: sizePassed,
      },
      {
        key: 'roce',
        label: '3Y Avg ROCE',
        actualText: `${round1(avgRoce3Yr).toFixed(1)}%`,
        targetText: `> ${filters.minAvgRoce3Yr}%`,
        passed: rocePassed,
      },
      {
        key: 'roe',
        label: '3Y Avg ROE',
        actualText: `${round1(avgRoe3Yr).toFixed(1)}%`,
        targetText: `> ${filters.minAvgRoe3Yr}%`,
        passed: roePassed,
      },
      {
        key: 'debtToEquity',
        label: 'Debt / Equity',
        actualText: `${round2(cur.debtToEquity).toFixed(2)}x`,
        targetText: `< ${filters.maxDebtToEquity}x`,
        passed: dePassed,
      },
      {
        key: 'promoter',
        label: 'Promoter Holding',
        actualText: `${round1(cur.promoterHoldingPct).toFixed(1)}%`,
        targetText: `> ${filters.minPromoterHoldingPct}%`,
        passed: promoterPassed,
      },
      {
        key: 'pledge',
        label: 'Pledged Shares',
        actualText: `${round1(cur.pledgedPct).toFixed(1)}%`,
        targetText: `< ${filters.maxPledgedPct}%`,
        passed: pledgePassed,
      },
      {
        key: 'salesCagr',
        label: '3Y Sales CAGR',
        actualText: salesCagr3Yr !== null ? `${round1(salesCagr3Yr).toFixed(1)}%` : 'N/A',
        targetText: `> ${filters.minSalesCagr3Yr}%`,
        passed: salesPassed,
      },
      {
        key: 'patCagr',
        label: '3Y PAT CAGR',
        actualText: patCagr3Yr !== null ? `${round1(patCagr3Yr).toFixed(1)}%` : 'N/A',
        targetText: `> ${filters.minPatCagr3Yr}%`,
        passed: patPassed,
      },
      {
        key: 'cfoToPat',
        label: '3Y Cum CFO / PAT',
        actualText: cumCfoToPat3Yr !== null ? `${round2(cumCfoToPat3Yr).toFixed(2)}x` : 'N/A',
        targetText: `≥ ${effectiveMinCfoToPat}x`,
        passed: cfoPassed,
      },
      {
        key: 'profitableYears',
        label: 'Profitable Years',
        actualText: `${profitableYears5Yr} / ${trailing5.length} yrs`,
        targetText: `≥ ${filters.minProfitableYears5Yr} / 5 yrs`,
        passed: profYrsPassed,
      },
      {
        key: 'peg',
        label: 'Live PEG Ratio',
        actualText: livePegRatio !== null ? `${round2(livePegRatio).toFixed(2)}x` : 'N/A',
        targetText: `< ${filters.maxPegRatio}x`,
        passed: pegPassed,
      },
    ];

    const checksPassedCount = checks.filter((c) => c.passed).length;

    // Collect symbols within reasonable proximity (>=8/11) for polite live quote refresh
    if (checksPassedCount >= 8) {
      liveRefreshSymbols.push({ symbol: stock.symbol, exchange: stock.exchange });
    }

    const historicalPass = findFirstHistoricalPass(sorted);
    const moveSinceFirstPassPct =
      historicalPass && historicalPass.entryPrice !== null && historicalPass.entryPrice > 0
        ? round1(((currentPrice - historicalPass.entryPrice) / historicalPass.entryPrice) * 100)
        : null;

    // Guard 1 (Late-Entry): Move since Historical 1st Pass Date > +200% (3x+)
    const alreadyRun3x =
      moveSinceFirstPassPct !== null && moveSinceFirstPassPct > MAX_SQGLP_LATE_ENTRY_MOVE_PCT;
    // Guard 2 (Hard CFO/PAT): 3Y Cum CFO / PAT must be >= 0.8x (and >= filter threshold)
    const hardCfoRisk = cumCfoToPat3Yr === null || cumCfoToPat3Yr < effectiveMinCfoToPat;
    // Guard 3 (Valuation P/E Cap): Live P/E must be strictly < 35x
    const peCapPassed =
      livePeRatio !== null && Number.isFinite(livePeRatio) && livePeRatio > 0 && livePeRatio < MAX_SQGLP_LIVE_PE_RATIO;
    const highPeBlocked = livePeRatio !== null && Number.isFinite(livePeRatio) && livePeRatio >= MAX_SQGLP_LIVE_PE_RATIO;

    const guardTags: SqglpFutureGuardTag[] = [];
    if (alreadyRun3x) guardTags.push('WAIT / LATE ENTRY (Already Run 3x+)');
    if (hardCfoRisk) guardTags.push('CASH FLOW RISK');
    if (highPeBlocked) guardTags.push('HIGH P/E (Wait for Dip)');

    const isStrongPick =
      checksPassedCount === checks.length && !alreadyRun3x && !hardCfoRisk && peCapPassed;
    const isWatchlist = !isStrongPick && sizePassed && checksPassedCount >= 9;
    if (!isStrongPick && !isWatchlist) continue;

    // Deterministic 0-100 conviction score blending pass count, quality, growth, and PEG cushion
    let score = (checksPassedCount / checks.length) * 55;
    if (avgRoce3Yr >= 30) score += 10;
    else if (avgRoce3Yr >= 22) score += 6;
    if (cur.debtToEquity <= 0.15) score += 5;
    if (patCagr3Yr !== null && patCagr3Yr >= 30) score += 10;
    else if (patCagr3Yr !== null && patCagr3Yr >= 20) score += 6;
    if (salesCagr3Yr !== null && salesCagr3Yr >= 20) score += 5;
    if (livePegRatio !== null && livePegRatio > 0) {
      if (livePegRatio <= 0.8) score += 15;
      else if (livePegRatio <= filters.maxPegRatio) score += 10;
      else if (livePegRatio <= filters.maxPegRatio * 1.4) score += 5;
    }
    const convictionScore = Math.min(100, Math.round(score));

    const failedCheckLabels = checks
      .filter((c) => !c.passed)
      .map((c) => `${c.label}: ${c.actualText} (need ${c.targetText})`);
    if (highPeBlocked && livePeRatio !== null) {
      failedCheckLabels.push(`Live P/E: ${round1(livePeRatio).toFixed(1)}x (need < ${MAX_SQGLP_LIVE_PE_RATIO}x)`);
    }
    if (alreadyRun3x && moveSinceFirstPassPct !== null) {
      failedCheckLabels.push(
        `Move Since 1st Pass: +${moveSinceFirstPassPct.toFixed(1)}% (need ≤ +${MAX_SQGLP_LATE_ENTRY_MOVE_PCT}%)`
      );
    }

    let passedDate: string | null = null;
    let passedDateSource: SqglpFuturePassDateSource = 'not_passed';
    let passedEntryPrice: number | null = null;

    if (isStrongPick) {
      if (historicalPass) {
        passedDate = historicalPass.passedDate;
        passedDateSource = 'historical';
        passedEntryPrice = historicalPass.entryPrice;
      } else {
        passedDate = todayIso;
        passedDateSource = 'live';
        passedEntryPrice = round2(currentPrice);
      }
    } else if (historicalPass) {
      passedDate = historicalPass.passedDate;
      passedDateSource = 'previous';
      passedEntryPrice = historicalPass.entryPrice;
    }

    const row: SqglpFutureCandidateRow = {
      symbol: stock.symbol,
      companyName: stock.companyName,
      exchange: stock.exchange,
      sector: stock.sector,
      latestPeriod: cur.period,
      latestFilingDate: cur.filingDate,
      passedDate,
      passedDateSource,
      passedEntryPrice,
      moveSinceFirstPassPct,
      currentPrice: round2(currentPrice),
      liveMarketCapCr,
      latestSalesCr: round1(cur.salesCr),
      latestPatCr: round1(cur.patCr),
      avgRoce3YrPct: round1(avgRoce3Yr),
      avgRoe3YrPct: round1(avgRoe3Yr),
      debtToEquity: round2(cur.debtToEquity),
      promoterHoldingPct: round1(cur.promoterHoldingPct),
      pledgedPct: round1(cur.pledgedPct),
      salesCagr3YrPct: salesCagr3Yr !== null ? round1(salesCagr3Yr) : null,
      patCagr3YrPct: patCagr3Yr !== null ? round1(patCagr3Yr) : null,
      cumCfoToPat3Yr: cumCfoToPat3Yr !== null ? round2(cumCfoToPat3Yr) : null,
      profitableYears5Yr,
      livePeRatio: livePeRatio !== null ? round1(livePeRatio) : null,
      livePegRatio: livePegRatio !== null ? round2(livePegRatio) : null,
      checksPassedCount,
      totalChecks: checks.length,
      checks,
      failedCheckLabels,
      guardTags,
      isStrongPick,
      tier: isStrongPick
        ? 'Strong Future Pick (11/11)'
        : checksPassedCount === checks.length
          ? 'Watchlist (Guard)'
          : 'Watchlist (9-10/11)',
      convictionScore,
      targetHorizonLabel: '3–5 Yrs Compounding',
    };

    if (isStrongPick) {
      strongPicks.push(row);
    } else {
      watchlist.push(row);
    }
  }

  strongPicks.sort((a, b) => {
    if (b.convictionScore !== a.convictionScore) return b.convictionScore - a.convictionScore;
    return (a.livePegRatio ?? 99) - (b.livePegRatio ?? 99);
  });

  watchlist.sort((a, b) => {
    if (b.checksPassedCount !== a.checksPassedCount) {
      return b.checksPassedCount - a.checksPassedCount;
    }
    if (b.convictionScore !== a.convictionScore) return b.convictionScore - a.convictionScore;
    return b.avgRoce3YrPct - a.avgRoce3YrPct;
  });

  const strongCount = strongPicks.length;
  const avgRoceStrongPct =
    strongCount > 0
      ? round1(strongPicks.reduce((sum, r) => sum + r.avgRoce3YrPct, 0) / strongCount)
      : 0;
  const strongWithPat = strongPicks.filter((r) => r.patCagr3YrPct !== null);
  const avgPatCagrStrongPct =
    strongWithPat.length > 0
      ? round1(
          strongWithPat.reduce((sum, r) => sum + (r.patCagr3YrPct || 0), 0) / strongWithPat.length
        )
      : 0;
  const strongWithPeg = strongPicks.filter((r) => r.livePegRatio !== null);
  const avgPegStrong =
    strongWithPeg.length > 0
      ? round2(
          strongWithPeg.reduce((sum, r) => sum + (r.livePegRatio || 0), 0) / strongWithPeg.length
        )
      : 0;

  return {
    liveRefreshSymbols,
    response: {
      appliedFilters: filters,
      summary: {
        universeScanned: stocks.length,
        freshFinancialsCount,
        strongPicksCount: strongCount,
        watchlistCount: watchlist.length,
        avgRoceStrongPct,
        avgPatCagrStrongPct,
        avgPegStrong,
        asOfDate: todayIso,
        liveQuotesRefreshed,
      },
      strongPicks,
      watchlist,
      methodologyNote:
        'Live forward SQGLP screen across Nifty Smallcap 250 + Microcap 250 (~500 NSE equities) with CFO/PAT ≥ 0.8x, Live P/E < 35x, and Late-Entry (>+200% since 1st pass) guards.',
      generatedAt: new Date().toISOString(),
    },
  };
}

export function evaluateSqglpFuturePicks(
  stocks: SqglpStockHistory[],
  filters: SqglpFilterParams,
  options?: {
    todayIso?: string;
    livePrices?: Map<string, { price: number; asOfIso: string }>;
    minFreshFiscalYear?: number;
  }
): SqglpFutureScanResponse {
  return evaluateSqglpFuturePicksInternal(stocks, filters, options).response;
}

export async function runSqglpFutureScanLive(
  rawInput?: unknown,
  options?: { refreshLiveQuotes?: boolean }
): Promise<SqglpFutureScanResponse> {
  const filters = sanitizeSqglpFilters(rawInput);
  const universe = loadSqglpHistoricalUniverse();
  maybeRefreshSqglpUniverseInBackground(loadBundledSqglpUniverse(), invalidateSqglpDatasetCache);

  const prelim = evaluateSqglpFuturePicksInternal(universe, filters);
  if (options?.refreshLiveQuotes === false || prelim.liveRefreshSymbols.length === 0) {
    return prelim.response;
  }

  const livePrices = await fetchLivePricesBatch(prelim.liveRefreshSymbols);
  return evaluateSqglpFuturePicksInternal(universe, filters, { livePrices }).response;
}

