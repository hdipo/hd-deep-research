import crypto from 'node:crypto';
import {
  NEWS_DESK_CONFIG,
  getIstClock,
  getMorningNewsWindowUtc,
  isNseTradingDay,
  parseIstDateTimeToUtcMs,
  resolveNewsTradeDate,
} from './newsDeskConfig.ts';
import {
  buildStoryHash,
  classifyVerifiedNewsV3,
  computeLiveNewsLevelsV3,
  computeMorningIntradayLevelsV3,
  computeRankScoreV3,
  evaluateIntradayExecutionStepV3,
  evaluateSafetyAndPricedInGuardsV3,
  isBlockedByMorningCrossTabGuard,
  normalizeNewsSymbol,
  scoreVerifiedNewsV3,
  validateSideEligibilityV3,
  type Intraday5mIntervalBar,
} from './newsIntradayEngine.ts';
import {
  computeExpiresAt90Days,
  getCallByIdV3,
  getMarketRegimeSnapshotV3,
  listAllCallsV3,
  listCallsForTradeDateV3,
  logRejectV3,
  makeNewsCallDocId,
  moveUnlockedCallToRejectsV3,
  pruneExpiredNewsRecordsV3,
  recordNewsTickMetaV3,
  setMarketRegimeSnapshotV3,
  upsertNewsCallV3,
} from './newsCallsStore.ts';
import {
  fetchNseAsmGsmSymbols,
  fetchNsePreOpenIndicativePrice,
} from './newsQuantEngine.ts';
import {
  getOfficialNifty500Map,
  getOfficialNifty500Stocks,
  matchNifty500StocksInHeadline,
  maybeRefreshOfficialNifty500InBackground,
} from './nifty500Universe.ts';
import type {
  NewsIntradayCall,
  NewsMarketRegimeSnapshot,
  NewsScoreBreakdown,
  NewsVerifiedCategory,
} from '../src/types.ts';

export function verifyCronSecretHeader(
  headerSecretRaw: string | string[] | undefined,
  configuredSecretRaw: string | undefined
): { ok: true } | { ok: false; status: 503 | 401; error: string } {
  const configuredSecret = String(configuredSecretRaw || '').trim();
  if (!configuredSecret) {
    return {
      ok: false,
      status: 503,
      error: 'CRON_SECRET is not configured on server.',
    };
  }

  const headerSecret = (
    Array.isArray(headerSecretRaw) ? headerSecretRaw[0] : String(headerSecretRaw || '')
  ).trim();
  if (!headerSecret) {
    return { ok: false, status: 401, error: 'Unauthorized tick request.' };
  }

  const expectedDigest = crypto.createHash('sha256').update(configuredSecret).digest();
  const suppliedDigest = crypto.createHash('sha256').update(headerSecret).digest();
  if (!crypto.timingSafeEqual(expectedDigest, suppliedDigest)) {
    return { ok: false, status: 401, error: 'Unauthorized tick request.' };
  }

  return { ok: true };
}

export type NewsTickMode = 'AUTO' | 'NIGHT_INGEST' | 'PRE_OPEN' | 'MARKET' | 'AUDIT';

export interface InjectedNewsItem {
  symbol: string;
  companyName?: string;
  exchange?: 'NSE' | 'BSE';
  title: string;
  summary?: string;
  source: string;
  url?: string;
  newsTimeIso: string;
  buybackType?: 'TENDER' | 'OPEN_MARKET' | 'UNKNOWN';
  buybackBoardApproved?: boolean;
  buybackPremiumPct?: number;
  isBoardApprovalDay?: boolean;
  isSpecialDividend?: boolean;
  dividendYieldPct?: number;
  bulkDealRole?: 'PROMOTER_FII_MF_BUY' | 'PROMOTER_LARGE_SELL' | 'MIXED_UNCLEAR';
  sectorTailwindScore?: number;
  earningsSurpriseBoost?: number;
  earningsImpactBoost?: number;
}

export interface InjectedQuoteSnapshot {
  symbol: string;
  prevClose?: number | null;
  preOpenPrice?: number | null;
  open0915Price?: number | null;
  ltp?: number | null;
  atr14?: number | null;
  dailyTurnoverCr?: number | null;
  prevDayHigh?: number | null;
  prevDayLow?: number | null;
  tenDayAgoClose?: number | null;
  priceAtNews?: number | null;
  volumeSurgeRatio?: number | null;
  dayHigh?: number | null;
  dayLow?: number | null;
  isAsmGsm?: boolean;
  isT2T?: boolean;
  isCircuitLocked?: boolean;
}

export interface InjectedMarketRegime {
  niftyGapPct: number | null;
  indiaVix: number | null;
}

export interface NewsTickParams {
  mode?: NewsTickMode;
  nowUtcMs?: number;
  injectedNews?: InjectedNewsItem[];
  injectedQuotes?: Record<string, InjectedQuoteSnapshot>;
  injected5mBars?: Record<string, Intraday5mIntervalBar[]>;
  injectedMarketRegime?: InjectedMarketRegime;
}

export interface NewsTickSummary {
  ingested: number;
  shortlisted: number;
  locked: number;
  fallbackLocked: number;
  cleanedToRejects: number;
  updatedExecution: number;
  liveCreated: number;
  auditClosed: number;
  prunedExpired: number;
  rejected: number;
}

export interface NewsTickResult {
  ok: true;
  modeRequested: NewsTickMode;
  modeExecuted: string;
  stage: string;
  tradeDate: string;
  istTime: string;
  skippedHoliday: boolean;
  summary: NewsTickSummary;
  notes: string[];
}

// Full Official NSE NIFTY 500 News Discovery Universe (~497+ active constituents)
// Broad market-wide catalyst RSS queries cover all 7 Master Spec v3.1.1 categories across all 500 Nifty 500 stocks
const NIFTY500_MARKET_CATALYST_QUERIES: string[] = [
  'NSE BSE "quarterly results" OR "Q1" OR "Q2" OR "Q3" OR "Q4" "net profit" OR "PAT" when:2d',
  'NSE BSE "bags order" OR "wins order" OR "order worth" OR "letter of award" OR "LoA" when:2d',
  'NSE BSE "contract worth" OR "secures order" OR "receives order" OR "work order" when:2d',
  'NSE BSE "acquisition" OR "demerger" OR "merger" OR "joint venture" OR "stake sale" when:2d',
  'NSE BSE "bulk deal" OR "block deal" shares crore when:2d',
  'NSE BSE "USFDA" OR "FDA approval" OR "US FDA" pharma when:2d',
  'NSE BSE "SEBI" OR "RBI" approval OR order OR penalty OR nod when:2d',
  'NSE BSE "brokerage" "upgrade" OR "downgrade" OR "initiates coverage" target price when:2d',
  'NSE BSE "buyback" OR "tender offer" OR "special dividend" OR "bonus issue" OR "stock split" when:2d',
  'NSE BSE "guidance" OR "margin expansion" OR "revenue growth" OR "capex plan" when:2d',
  'site:moneycontrol.com OR site:economictimes.indiatimes.com OR site:livemint.com NSE BSE order OR results OR USFDA OR buyback when:1d',
  'site:business-standard.com OR site:financialexpress.com NSE BSE results OR order OR acquisition OR dividend when:1d',
];

let nifty500NewsRotationCursor = 0;

export function getNewsDiscoveryUniverseCount(): number {
  return getOfficialNifty500Stocks().length;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function emptySummary(): NewsTickSummary {
  return {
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
  };
}

function formatIstString(nowUtcMs: number): string {
  const ist = getIstClock(nowUtcMs);
  return `${ist.dateIso} ${String(ist.hour).padStart(2, '0')}:${String(ist.minute).padStart(2, '0')} IST`;
}

function deriveScoreBreakdown(params: {
  newsTimeMs: number;
  nowUtcMs: number;
  category: NewsVerifiedCategory;
  title: string;
  sectorTailwindScore?: number;
  earningsSurpriseBoost?: number;
  earningsImpactBoost?: number;
}): { passed: boolean; breakdown: NewsScoreBreakdown; rejectReason?: string } {
  const ageHours = Math.max(0, (params.nowUtcMs - params.newsTimeMs) / (60 * 60 * 1000));
  const freshness = ageHours <= 2 ? 2.5 : ageHours <= 6 ? 2.2 : ageHours <= 14 ? 1.9 : 1.5;

  const hasStrongNumber =
    /\b(\d{2,3}\s*%|rs\.?\s*[\d,]+\s*(?:cr|crore)|₹\s*[\d,]+\s*(?:cr|crore)|beats?\s+estimates|usfda|final approval|tender offer)\b/i.test(
      params.title
    );

  const baseSurprise =
    params.category === 'RESULTS' || params.category === 'REGULATORY' || params.category === 'MA_DEMERGER'
      ? 2.1
      : params.category === 'ORDER_WIN' || params.category === 'CORPORATE_ACTION'
        ? 1.9
        : 1.6;
  const surprise = Math.min(2.5, baseSurprise + (hasStrongNumber ? 0.3 : 0) + (params.earningsSurpriseBoost ?? 0));

  const baseEarnings =
    params.category === 'RESULTS' || params.category === 'ORDER_WIN'
      ? 2.4
      : params.category === 'MA_DEMERGER' || params.category === 'REGULATORY'
        ? 2.2
        : 1.8;
  const earningsImpact = Math.min(3.0, baseEarnings + (hasStrongNumber ? 0.3 : 0) + (params.earningsImpactBoost ?? 0));

  const sectorTailwind =
    typeof params.sectorTailwindScore === 'number' && Number.isFinite(params.sectorTailwindScore)
      ? params.sectorTailwindScore
      : 1.2;

  return scoreVerifiedNewsV3({
    freshness,
    surprise,
    earningsImpact,
    sectorTailwind,
  });
}

function computeAtr14FromDaily(
  highs: Array<number | null>,
  lows: Array<number | null>,
  closes: Array<number | null>
): number | null {
  const trs: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    const h = highs[i];
    const l = lows[i];
    const pc = closes[i - 1];
    if (
      typeof h !== 'number' ||
      typeof l !== 'number' ||
      typeof pc !== 'number' ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(pc) ||
      h <= 0 ||
      l <= 0 ||
      pc <= 0
    ) {
      continue;
    }
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  if (trs.length < 14) return null;
  const last14 = trs.slice(-14);
  const avg = last14.reduce((a, b) => a + b, 0) / last14.length;
  return Number.isFinite(avg) && avg > 0 ? Number(avg.toFixed(4)) : null;
}

type YahooChartParsed = {
  meta?: Record<string, unknown>;
  timestamp?: number[];
  quote?: {
    open?: Array<number | null>;
    high?: Array<number | null>;
    low?: Array<number | null>;
    close?: Array<number | null>;
    volume?: Array<number | null>;
  };
};

const yahooChartCache = new Map<string, { expiresAtMs: number; data: YahooChartParsed }>();

async function fetchYahooChartRaw(
  yahooSymbol: string,
  range: string,
  interval: string
): Promise<YahooChartParsed | null> {
  const cacheKey = `${yahooSymbol}|${range}|${interval}`;
  const cached = yahooChartCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.data;
  }

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    yahooSymbol
  )}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/3.1)' },
        signal: AbortSignal.timeout(7000),
      });
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 450));
          continue;
        }
        return null;
      }
      if (!res.ok) return null;
      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: Record<string, unknown>;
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
          }>;
        };
      };
      const r = json.chart?.result?.[0];
      if (!r) return null;
      const parsed: YahooChartParsed = {
        meta: r.meta,
        timestamp: r.timestamp,
        quote: r.indicators?.quote?.[0],
      };
      yahooChartCache.set(cacheKey, { expiresAtMs: Date.now() + 30_000, data: parsed });
      if (yahooChartCache.size > 250) {
        const firstKey = yahooChartCache.keys().next().value;
        if (firstKey) yahooChartCache.delete(firstKey);
      }
      return parsed;
    } catch {
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        continue;
      }
      return null;
    }
  }
  return null;
}

async function fetchNseLiveIndexGapPct(): Promise<number | null> {
  try {
    const res = await fetch('https://www.nseindia.com/api/allIndices', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/json',
        Referer: 'https://www.nseindia.com/',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: Array<{ index?: string; percentChange?: number; last?: number; previousClose?: number }>;
    };
    const nifty = json.data?.find((row) => String(row.index || '').toUpperCase() === 'NIFTY 50');
    if (!nifty) return null;
    const pct = Number(nifty.percentChange);
    if (Number.isFinite(pct)) return Number(pct.toFixed(3));
    const last = Number(nifty.last);
    const prev = Number(nifty.previousClose);
    if (Number.isFinite(last) && Number.isFinite(prev) && prev > 0) {
      return Number((((last - prev) / prev) * 100).toFixed(3));
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchLiveMarketRegime(nowUtcMs = Date.now()): Promise<InjectedMarketRegime> {
  const [niftyChart, vixChart] = await Promise.all([
    fetchYahooChartRaw('^NSEI', '5d', '1d'),
    fetchYahooChartRaw('^INDIAVIX', '5d', '1d'),
  ]);

  const todayIst = getIstClock(nowUtcMs).dateIso;
  let niftyGapPct: number | null = null;
  if (niftyChart?.meta) {
    const cur = Number(niftyChart.meta.regularMarketPrice);
    const prev = Number(
      niftyChart.meta.chartPreviousClose ?? niftyChart.meta.previousClose
    );
    const marketTimeSec = Number(niftyChart.meta.regularMarketTime);
    const isTodayQuote =
      Number.isFinite(marketTimeSec) &&
      marketTimeSec > 0 &&
      getIstClock(marketTimeSec * 1000).dateIso === todayIst;
    // Never treat yesterday's close (gap=0%) as today's live/pre-open Nifty gap
    if (isTodayQuote && Number.isFinite(cur) && Number.isFinite(prev) && prev > 0) {
      niftyGapPct = Number((((cur - prev) / prev) * 100).toFixed(3));
    }
  }
  if (niftyGapPct === null) {
    niftyGapPct = await fetchNseLiveIndexGapPct();
  }

  let indiaVix: number | null = null;
  if (vixChart?.meta) {
    const v = Number(vixChart.meta.regularMarketPrice);
    if (Number.isFinite(v) && v > 0) {
      indiaVix = Number(v.toFixed(2));
    }
  }

  return { niftyGapPct, indiaVix };
}

export function resolveCompletedPrevDayIndex(
  validDayDatesIst: string[],
  todayIst: string
): number {
  if (validDayDatesIst.length === 0) return -1;
  const lastIdx = validDayDatesIst.length - 1;
  if (validDayDatesIst[lastIdx] === todayIst && lastIdx >= 1) {
    return lastIdx - 1;
  }
  return lastIdx;
}

async function fetchLiveQuoteSnapshot(
  symbol: string,
  options?: {
    nowUtcMs?: number;
    isPreOpenWindow?: boolean;
    newsTimeMs?: number;
    asmGsmSymbols?: Set<string>;
  }
): Promise<InjectedQuoteSnapshot | null> {
  const cleanSym = normalizeNewsSymbol(symbol);
  const yahooSym = `${cleanSym}.NS`;
  const nowUtcMs = options?.nowUtcMs ?? Date.now();
  const todayIst = getIstClock(nowUtcMs).dateIso;

  const [daily, intraday, preOpenRes, asmRes] = await Promise.all([
    fetchYahooChartRaw(yahooSym, '2mo', '1d'),
    fetchYahooChartRaw(yahooSym, '1d', '5m'),
    options?.isPreOpenWindow
      ? fetchNsePreOpenIndicativePrice(cleanSym, 'NSE')
      : Promise.resolve(null),
    options?.asmGsmSymbols ? Promise.resolve(null) : fetchNseAsmGsmSymbols(),
  ]);

  if (!daily?.quote?.close || !daily.quote.high || !daily.quote.low) return null;

  const closes = daily.quote.close;
  const highs = daily.quote.high;
  const lows = daily.quote.low;
  const vols = daily.quote.volume || [];
  const timestamps = daily.timestamp || [];

  const validDays: Array<{ dateIst: string; h: number; l: number; c: number; v: number }> = [];
  for (let i = 0; i < closes.length; i += 1) {
    const h = highs[i];
    const l = lows[i];
    const c = closes[i];
    const v = vols[i];
    if (
      typeof h === 'number' &&
      typeof l === 'number' &&
      typeof c === 'number' &&
      Number.isFinite(h) &&
      Number.isFinite(l) &&
      Number.isFinite(c) &&
      c > 0
    ) {
      const tsSec = timestamps[i];
      const dateIst =
        typeof tsSec === 'number' && Number.isFinite(tsSec)
          ? getIstClock(tsSec * 1000).dateIso
          : '';
      validDays.push({
        dateIst,
        h,
        l,
        c,
        v: typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0,
      });
    }
  }
  if (validDays.length < 16) return null;

  const atr14 = computeAtr14FromDaily(highs, lows, closes);
  const lastDay = validDays[validDays.length - 1];
  // Correctly distinguish pre-open (last bar = yesterday) vs live session (last bar = today)
  const prevDayIdx = resolveCompletedPrevDayIndex(
    validDays.map((d) => d.dateIst),
    todayIst
  );
  const prevDay = validDays[Math.max(0, prevDayIdx)];
  const tenDayIdx = Math.max(0, prevDayIdx - 10);
  const tenDayAgoClose = validDays[tenDayIdx]?.c ?? null;

  const turnovers = validDays
    .slice(Math.max(0, prevDayIdx - 19), prevDayIdx + 1)
    .map((d) => (d.c * d.v) / 1e7)
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => a - b);
  const dailyTurnoverCr =
    turnovers.length > 0
      ? Number(turnovers[Math.floor(turnovers.length / 2)].toFixed(2))
      : null;

  const meta = intraday?.meta || daily.meta || {};
  const regularPrice = Number(meta.regularMarketPrice);
  const ltp = Number.isFinite(regularPrice) && regularPrice > 0 ? regularPrice : null;

  const chartPrevClose = Number(meta.chartPreviousClose ?? meta.previousClose);
  const prevClose =
    preOpenRes?.prevClose && preOpenRes.prevClose > 0
      ? preOpenRes.prevClose
      : Number.isFinite(chartPrevClose) && chartPrevClose > 0
        ? chartPrevClose
        : prevDay.c;

  // NEVER fake NSE pre-open equilibrium price with yesterday's Yahoo close during 09:12-09:14!
  const preOpenPrice = options?.isPreOpenWindow
    ? preOpenRes?.preOpenPrice ?? null
    : ltp;

  let open0915Price: number | null = null;
  let priceAtNews: number | null = null;
  if (intraday?.timestamp && intraday.quote?.open) {
    for (let i = 0; i < intraday.timestamp.length; i += 1) {
      const tsMs = intraday.timestamp[i] * 1000;
      const clock = getIstClock(tsMs);
      if (clock.dateIso !== todayIst) continue;
      const op = intraday.quote.open[i];
      if (
        open0915Price === null &&
        clock.minutesOfDay >= 555 &&
        clock.minutesOfDay <= 560 &&
        typeof op === 'number' &&
        Number.isFinite(op) &&
        op > 0
      ) {
        open0915Price = op;
      }
      if (typeof options?.newsTimeMs === 'number' && tsMs <= options.newsTimeMs) {
        const cl = intraday.quote.close?.[i];
        if (typeof cl === 'number' && Number.isFinite(cl) && cl > 0) {
          priceAtNews = cl;
        }
      }
    }
  }

  const avgVolSlice = validDays.slice(Math.max(0, prevDayIdx - 20), prevDayIdx);
  const avgVol20 =
    avgVolSlice.reduce((acc, d) => acc + d.v, 0) / Math.max(1, avgVolSlice.length);
  const volumeSurgeRatio =
    avgVol20 > 0 && lastDay.v > 0 ? Number((lastDay.v / avgVol20).toFixed(2)) : null;

  const dayHigh = Number(meta.regularMarketDayHigh);
  const dayLow = Number(meta.regularMarketDayLow);
  const asmSet = options?.asmGsmSymbols ?? asmRes?.symbols ?? new Set<string>();

  return {
    symbol: cleanSym,
    prevClose,
    preOpenPrice,
    open0915Price,
    ltp,
    atr14,
    dailyTurnoverCr,
    prevDayHigh: prevDay.h,
    prevDayLow: prevDay.l,
    tenDayAgoClose,
    priceAtNews,
    volumeSurgeRatio,
    dayHigh: Number.isFinite(dayHigh) && dayHigh > 0 ? dayHigh : null,
    dayLow: Number.isFinite(dayLow) && dayLow > 0 ? dayLow : null,
    isAsmGsm: asmSet.has(cleanSym),
    isT2T: false,
    isCircuitLocked: Boolean(preOpenRes?.isCircuitLocked),
  };
}

async function fetchLive5mBars(symbol: string): Promise<Intraday5mIntervalBar[]> {
  const cleanSym = normalizeNewsSymbol(symbol);
  const intraday = await fetchYahooChartRaw(`${cleanSym}.NS`, '1d', '5m');
  if (!intraday?.timestamp || !intraday.quote) return [];

  const bars: Intraday5mIntervalBar[] = [];
  const { high = [], low = [], close = [] } = intraday.quote;
  for (let i = 0; i < intraday.timestamp.length; i += 1) {
    const h = high[i];
    const l = low[i];
    const c = close[i];
    if (
      typeof h !== 'number' ||
      typeof l !== 'number' ||
      typeof c !== 'number' ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c)
    ) {
      continue;
    }
    bars.push({
      startUtcMs: intraday.timestamp[i] * 1000,
      high: h,
      low: l,
      close: c,
    });
  }
  return bars;
}

async function fetchOfficialNseCorporateFilings(nowUtcMs: number): Promise<InjectedNewsItem[]> {
  const out: InjectedNewsItem[] = [];
  const nifty500Map = getOfficialNifty500Map();
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
  try {
    const home = await fetch('https://www.nseindia.com', {
      headers: { 'User-Agent': ua, Accept: 'text/html' },
      signal: AbortSignal.timeout(3500),
    });
    if (!home.ok) return out;
    const rawCookies = typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [];
    const cookieHeader = rawCookies.map((c) => c.split(';')[0]).join('; ');
    const res = await fetch('https://www.nseindia.com/api/corporate-announcements?index=equities', {
      headers: {
        'User-Agent': ua,
        Accept: 'application/json',
        Referer: 'https://www.nseindia.com/',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return out;
    const rows = (await res.json()) as Array<{
      symbol?: string;
      sm_name?: string;
      desc?: string;
      attchmntText?: string;
      attchmntFile?: string;
      an_dt?: string;
    }>;
    if (!Array.isArray(rows)) return out;
    for (const row of rows.slice(0, 150)) {
      const sym = normalizeNewsSymbol(String(row.symbol || ''));
      const constituent = nifty500Map.get(sym);
      if (!constituent) continue;
      const headline = String(row.attchmntText || row.desc || '').trim();
      if (headline.length < 8) continue;
      const parsedMs = row.an_dt ? Date.parse(`${row.an_dt} GMT+0530`) : NaN;
      const tsMs = Number.isFinite(parsedMs) ? parsedMs : nowUtcMs;
      if (tsMs > nowUtcMs + 60_000) continue;
      out.push({
        symbol: constituent.symbol,
        companyName: constituent.name,
        exchange: 'NSE',
        title: `${constituent.symbol}: ${headline}`.slice(0, 280),
        source: 'NSE Filing',
        url: row.attchmntFile && /^https?:\/\//i.test(row.attchmntFile) ? row.attchmntFile : undefined,
        newsTimeIso: new Date(tsMs).toISOString(),
      });
    }
  } catch {
    // Graceful no-op if NSE WAF blocks cloud IP
  }
  return out;
}

async function fetchLiveVerifiedNewsFeed(nowUtcMs: number): Promise<InjectedNewsItem[]> {
  void maybeRefreshOfficialNifty500InBackground();
  const items: InjectedNewsItem[] = [];
  const seenKey = new Set<string>();
  const pushUnique = (item: InjectedNewsItem) => {
    const key = `${item.symbol}::${item.title.toLowerCase().slice(0, 80)}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    items.push(item);
  };

  // Layer 1 & 2 (Parallel): Market-wide catalyst RSS matched against ALL ~500 Nifty 500 stocks + Official NSE Filings
  const [nseFilings] = await Promise.all([
    fetchOfficialNseCorporateFilings(nowUtcMs),
    Promise.all(
      NIFTY500_MARKET_CATALYST_QUERIES.map(async (q) => {
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;
        try {
          const res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/3.1)' },
            signal: AbortSignal.timeout(5000),
          });
          if (!res.ok) return;
          const xml = await res.text();
          const matches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 25);
          for (const m of matches) {
            const block = m[1];
            const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
            const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
            const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
            const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '';
            const title = decodeXmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, '');
            const source = decodeXmlEntities(rawSource);
            const parsedDate = rawDate ? Date.parse(rawDate) : NaN;
            if (!title || !source || !Number.isFinite(parsedDate)) continue;
            if (parsedDate > nowUtcMs + 60_000) continue;

            const matchedStocks = matchNifty500StocksInHeadline(title, 2);
            for (const stock of matchedStocks) {
              pushUnique({
                symbol: stock.symbol,
                companyName: stock.name,
                exchange: 'NSE',
                title,
                source,
                url: decodeXmlEntities(rawLink),
                newsTimeIso: new Date(parsedDate).toISOString(),
              });
            }
          }
        } catch {
          // Ignore transient RSS fetch failure
        }
      })
    ),
  ]);

  for (const filing of nseFilings) {
    pushUnique(filing);
  }

  // Layer 3: Rotating targeted per-stock RSS slice across ALL official Nifty 500 stocks
  // (30 stocks per tick in polite batches of 10 -> covers every Nifty 500 small/mid/large-cap over scheduled ticks)
  const fullNifty500 = getOfficialNifty500Stocks();
  const sliceSize = 30;
  const slice: Array<{ symbol: string; name: string }> = [];
  if (fullNifty500.length > 0) {
    for (let i = 0; i < Math.min(sliceSize, fullNifty500.length); i += 1) {
      const idx = (nifty500NewsRotationCursor + i) % fullNifty500.length;
      slice.push(fullNifty500[idx]);
    }
    nifty500NewsRotationCursor = (nifty500NewsRotationCursor + sliceSize) % fullNifty500.length;
  }

  const batchSize = 10;
  for (let i = 0; i < slice.length; i += batchSize) {
    const batch = slice.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (entry) => {
        const cleanBrand = entry.name.replace(/\s+Ltd\.?$/i, '').trim();
        const q = `"${entry.symbol}" OR "${cleanBrand}" NSE BSE results OR order OR USFDA OR buyback OR dividend OR demerger when:2d`;
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;
        try {
          const res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/3.1)' },
            signal: AbortSignal.timeout(4500),
          });
          if (!res.ok) return;
          const xml = await res.text();
          const matches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 3);
          for (const m of matches) {
            const block = m[1];
            const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
            const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
            const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
            const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '';
            const title = decodeXmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, '');
            const source = decodeXmlEntities(rawSource);
            const parsedDate = rawDate ? Date.parse(rawDate) : NaN;
            if (!title || !source || !Number.isFinite(parsedDate)) continue;
            if (parsedDate > nowUtcMs + 60_000) continue;

            pushUnique({
              symbol: entry.symbol,
              companyName: entry.name,
              exchange: 'NSE',
              title,
              source,
              url: decodeXmlEntities(rawLink),
              newsTimeIso: new Date(parsedDate).toISOString(),
            });
          }
        } catch {
          // Ignore transient per-symbol RSS failure
        }
      })
    );
  }

  return items;
}

export function resolveAutoTickMode(nowUtcMs: number): {
  mode: 'NIGHT_INGEST' | 'PRE_OPEN' | 'MARKET' | 'AUDIT' | 'SKIPPED_NON_TRADING_DAY';
  stage: string;
} {
  const ist = getIstClock(nowUtcMs);
  const m = ist.minutesOfDay;
  const tradingDay = isNseTradingDay(ist.dateIso);
  const auditMin =
    NEWS_DESK_CONFIG.NIGHTLY_CLOSER_IST_HOUR * 60 + NEWS_DESK_CONFIG.NIGHTLY_CLOSER_IST_MIN;

  // Trading-day 16:05 Audit window (16:05–16:09 IST) takes priority over Night Ingest
  if (tradingDay && m >= auditMin && m < auditMin + 5) {
    return { mode: 'AUDIT', stage: 'AUDIT_1605' };
  }

  // Night Ingest runs EVERY day (including weekends and holidays): 15:30–23:59 & 00:00–08:44 IST
  if (m >= NEWS_DESK_CONFIG.NIGHT_INGEST_START_MIN || m < NEWS_DESK_CONFIG.MORNING_NEWS_CUTOFF_MIN) {
    return { mode: 'NIGHT_INGEST', stage: 'NIGHT_WATCHLIST' };
  }

  // Daytime stages run on NSE trading days ONLY
  if (!tradingDay) {
    return { mode: 'SKIPPED_NON_TRADING_DAY', stage: 'HOLIDAY_OR_WEEKEND' };
  }

  // Pre-open window: 08:45–09:19 IST (Stage 1 08:45–09:10 -> Stage 2 09:12–09:14 -> 09:16 Fallback + Cleanup)
  if (m >= NEWS_DESK_CONFIG.MORNING_NEWS_CUTOFF_MIN && m < NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN) {
    if (m <= NEWS_DESK_CONFIG.STAGE1_DRAFT_END_MIN) {
      return { mode: 'PRE_OPEN', stage: 'STAGE1_SHORTLIST' };
    }
    if (m < NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN) {
      return { mode: 'PRE_OPEN', stage: 'WAIT_STAGE2_0912' };
    }
    if (m <= NEWS_DESK_CONFIG.STAGE2_LOCK_END_MIN) {
      return { mode: 'PRE_OPEN', stage: 'STAGE2_LOCK_0912' };
    }
    if (m < NEWS_DESK_CONFIG.FALLBACK_LOCK_MIN) {
      return { mode: 'PRE_OPEN', stage: 'WAIT_FALLBACK_0916' };
    }
    return { mode: 'PRE_OPEN', stage: 'FALLBACK_AND_CLEANUP_0916' };
  }

  // Live Market execution + Live News: 09:20–15:29 IST
  if (m >= NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN && m < NEWS_DESK_CONFIG.NIGHT_INGEST_START_MIN) {
    return { mode: 'MARKET', stage: 'MARKET_EXECUTION' };
  }

  return { mode: 'AUDIT', stage: 'AUDIT_1605' };
}

function buildMarketRegimeSnapshot(
  raw: InjectedMarketRegime,
  nowUtcMs: number
): NewsMarketRegimeSnapshot {
  const missing = raw.niftyGapPct === null || raw.indiaVix === null;
  const buyBlocked =
    !missing &&
    ((raw.niftyGapPct as number) < NEWS_DESK_CONFIG.MARKET_FILTER_MIN_NIFTY_GAP_PCT ||
      (raw.indiaVix as number) > NEWS_DESK_CONFIG.MARKET_FILTER_MAX_INDIA_VIX);
  const sellHalfQty =
    !missing && (raw.niftyGapPct as number) > NEWS_DESK_CONFIG.MARKET_FILTER_NIFTY_GAP_UP_PCT;

  let note = 'Market regime normal (BUY & SELL permitted).';
  if (missing) {
    note = 'Nifty gap or India VIX unavailable — skipping Stage 2 lock (NO-DEFAULT rule).';
  } else if (buyBlocked) {
    note = `Market Regime Guard: BUY skipped (Nifty gap ${raw.niftyGapPct}% / VIX ${raw.indiaVix}).`;
  } else if (sellHalfQty) {
    note = `Market Regime Guard: Nifty gap +${raw.niftyGapPct}% > +${NEWS_DESK_CONFIG.MARKET_FILTER_NIFTY_GAP_UP_PCT}% — SELL qty halved.`;
  }

  return {
    niftyGapPct: raw.niftyGapPct,
    indiaVix: raw.indiaVix,
    buyBlocked,
    sellHalfQty,
    note,
    checkedAt: new Date(nowUtcMs).toISOString(),
  };
}

async function resolveQuoteForSymbol(
  symbol: string,
  injectedQuotes?: Record<string, InjectedQuoteSnapshot>,
  options?: {
    nowUtcMs?: number;
    isPreOpenWindow?: boolean;
    newsTimeMs?: number;
    asmGsmSymbols?: Set<string>;
  }
): Promise<InjectedQuoteSnapshot | null> {
  const key = normalizeNewsSymbol(symbol);
  if (injectedQuotes) {
    return injectedQuotes[key] ?? null;
  }
  return fetchLiveQuoteSnapshot(key, options);
}

async function resolve5mBarsForSymbol(
  symbol: string,
  injected5mBars?: Record<string, Intraday5mIntervalBar[]>
): Promise<Intraday5mIntervalBar[]> {
  const key = normalizeNewsSymbol(symbol);
  if (injected5mBars) {
    return injected5mBars[key] ?? [];
  }
  return fetchLive5mBars(key);
}

async function resolveMarketRegime(
  injected?: InjectedMarketRegime,
  nowUtcMs = Date.now()
): Promise<InjectedMarketRegime> {
  if (injected) return injected;
  return fetchLiveMarketRegime(nowUtcMs);
}

function tryLockSingleCandidate(params: {
  call: NewsIntradayCall;
  quote: InjectedQuoteSnapshot | null;
  referencePrice: number | null;
  marketRegime: InjectedMarketRegime;
  stage: 'STAGE2' | 'FALLBACK_0916';
  nowUtcMs: number;
}):
  | {
      passed: true;
      lockedPatch: Partial<NewsIntradayCall>;
      rankScore: number;
    }
  | {
      passed: false;
      reason: string;
    } {
  const { call, quote, referencePrice, marketRegime } = params;
  if (!quote) {
    return { passed: false, reason: 'DATA_MISSING: Quote snapshot unavailable (NO-DEFAULT skip)' };
  }
  if (referencePrice === null || !Number.isFinite(referencePrice) || referencePrice <= 0) {
    return {
      passed: false,
      reason:
        params.stage === 'STAGE2'
          ? 'DATA_MISSING: Pre-open equilibrium price unavailable (NO-DEFAULT skip)'
          : 'DATA_MISSING: 09:15 confirmed open price unavailable (NO-DEFAULT skip)',
    };
  }

  const safety = evaluateSafetyAndPricedInGuardsV3({
    symbol: call.symbol,
    side: call.side,
    score: call.score,
    newsTime: call.newsTime,
    atr14: quote.atr14,
    preOpenPrice: referencePrice,
    prevClose: quote.prevClose,
    tenDayAgoClose: quote.tenDayAgoClose,
    preNewsClose: quote.priceAtNews ?? null,
    dailyTurnoverCr: quote.dailyTurnoverCr,
    niftyGapPct: marketRegime.niftyGapPct,
    indiaVix: marketRegime.indiaVix,
    isAsmGsm: quote.isAsmGsm,
    isT2t: quote.isT2T,
    isCircuitLocked: quote.isCircuitLocked,
    dayHigh: quote.dayHigh ?? null,
    dayLow: quote.dayLow ?? null,
  });

  if (!safety.passed || !safety.impactTag || !safety.liquidityTag) {
    return { passed: false, reason: safety.rejectReason || 'Failed safety/priced-in guard' };
  }

  const levels = computeMorningIntradayLevelsV3({
    side: call.side,
    preOpenPrice: referencePrice,
    atr14: quote.atr14,
    prevDayHigh: quote.prevDayHigh ?? null,
    prevDayLow: quote.prevDayLow ?? null,
  });

  if (
    !levels.passed ||
    levels.entry === undefined ||
    levels.sl === undefined ||
    levels.target === undefined ||
    levels.risk === undefined ||
    levels.rr === undefined
  ) {
    return { passed: false, reason: levels.rejectReason || 'Failed intraday levels/path-clear check' };
  }

  const rankScore = computeRankScoreV3({
    newsScore: call.score,
    volumeSurgeRatio: quote.volumeSurgeRatio ?? 0,
    side: call.side,
    preOpenGapPct: safety.preOpenGapPct ?? 0,
    realRR: levels.rr,
  });

  return {
    passed: true,
    rankScore,
    lockedPatch: {
      status: 'PENDING',
      statusReason:
        params.stage === 'STAGE2'
          ? 'Locked in 09:12–09:14 NSE pre-open equilibrium window.'
          : 'Locked in 09:16 fallback using 09:15 confirmed open price.',
      impactTag: safety.impactTag,
      tag: safety.liquidityTag,
      qtyMultiplier: safety.qtyMultiplier,
      entry: levels.entry,
      sl: levels.sl,
      target: levels.target,
      risk: levels.risk,
      rr: levels.rr,
      rankScore,
      atr14: quote.atr14 ?? null,
      prevClose: quote.prevClose ?? null,
      preOpenPrice: referencePrice,
      prevDayHigh: quote.prevDayHigh ?? null,
      prevDayLow: quote.prevDayLow ?? null,
      volumeSurgeRatio: quote.volumeSurgeRatio ?? null,
      gapPct: safety.preOpenGapPct ?? null,
      tenDayMoveAtr: safety.tenDayMoveAtr ?? null,
      dailyTurnoverCr: quote.dailyTurnoverCr ?? null,
      updatedAt: new Date(params.nowUtcMs).toISOString(),
    },
  };
}

export async function runNewsTickV3(params: NewsTickParams = {}): Promise<NewsTickResult> {
  const nowUtcMs = params.nowUtcMs ?? Date.now();
  const modeRequested: NewsTickMode = params.mode || 'AUTO';
  const ist = getIstClock(nowUtcMs);
  const summary = emptySummary();
  const notes: string[] = [];

  const autoResolved = resolveAutoTickMode(nowUtcMs);
  let effectiveMode: 'NIGHT_INGEST' | 'PRE_OPEN' | 'MARKET' | 'AUDIT' | 'SKIPPED_NON_TRADING_DAY';
  let stage: string;

  if (modeRequested === 'AUTO') {
    effectiveMode = autoResolved.mode;
    stage = autoResolved.stage;
  } else {
    if (modeRequested !== 'NIGHT_INGEST' && !isNseTradingDay(ist.dateIso)) {
      effectiveMode = 'SKIPPED_NON_TRADING_DAY';
      stage = 'HOLIDAY_OR_WEEKEND';
    } else {
      effectiveMode = modeRequested;
      if (modeRequested === 'NIGHT_INGEST') stage = 'NIGHT_WATCHLIST';
      else if (modeRequested === 'PRE_OPEN') {
        if (ist.minutesOfDay <= NEWS_DESK_CONFIG.STAGE1_DRAFT_END_MIN) stage = 'STAGE1_SHORTLIST';
        else if (ist.minutesOfDay < NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN) stage = 'WAIT_STAGE2_0912';
        else if (ist.minutesOfDay <= NEWS_DESK_CONFIG.STAGE2_LOCK_END_MIN) stage = 'STAGE2_LOCK_0912';
        else if (ist.minutesOfDay < NEWS_DESK_CONFIG.FALLBACK_LOCK_MIN) stage = 'WAIT_FALLBACK_0916';
        else stage = 'FALLBACK_AND_CLEANUP_0916';
      } else if (modeRequested === 'MARKET') stage = 'MARKET_EXECUTION';
      else stage = 'AUDIT_1605';
    }
  }

  const activeTradeDate = resolveNewsTradeDate(nowUtcMs);

  if (effectiveMode === 'SKIPPED_NON_TRADING_DAY') {
    notes.push(`Skipped daytime stage on NSE holiday/weekend (${ist.dateIso}).`);
    recordNewsTickMetaV3(stage, nowUtcMs);
    return {
      ok: true,
      modeRequested,
      modeExecuted: effectiveMode,
      stage,
      tradeDate: activeTradeDate,
      istTime: formatIstString(nowUtcMs),
      skippedHoliday: true,
      summary,
      notes,
    };
  }

  // ============================================================================
  // 1. NIGHT_INGEST (15:30–08:45 IST, every day incl. weekends & holidays)
  // ============================================================================
  if (effectiveMode === 'NIGHT_INGEST') {
    const feed = params.injectedNews ?? (await fetchLiveVerifiedNewsFeed(nowUtcMs));
    const nowIso = new Date(nowUtcMs).toISOString();

    for (const item of feed) {
      const symbol = normalizeNewsSymbol(item.symbol);
      const newsMs = Date.parse(item.newsTimeIso);
      if (!symbol || !Number.isFinite(newsMs)) {
        logRejectV3({
          tradeDate: activeTradeDate,
          symbol: symbol || 'UNKNOWN',
          source: 'MORNING',
          stage: 'NIGHT',
          newsTitle: item.title || 'Invalid news item',
          newsSource: item.source || 'Unknown',
          newsTime: item.newsTimeIso || null,
          filterTime: nowIso,
          reason: 'DATA_MISSING: Missing symbol or valid newsTime',
          nowUtcMs,
        });
        summary.rejected += 1;
        continue;
      }

      const itemTradeDate = resolveNewsTradeDate(newsMs);
      const windowBounds = getMorningNewsWindowUtc(itemTradeDate);
      if (newsMs < windowBounds.startUtcMs || newsMs > windowBounds.endUtcMs) {
        logRejectV3({
          tradeDate: itemTradeDate,
          symbol,
          source: 'MORNING',
          stage: 'NIGHT',
          newsTitle: item.title,
          newsSource: item.source,
          newsTime: item.newsTimeIso,
          filterTime: nowIso,
          reason: `Outside morning news window (${windowBounds.prevTradingDay} 15:30 -> ${itemTradeDate} 08:45 IST)`,
          nowUtcMs,
        });
        summary.rejected += 1;
        continue;
      }

      const cls = classifyVerifiedNewsV3({
        symbol,
        headline: item.title,
        summary: item.summary,
        newsSource: item.source,
        newsUrl: item.url,
        newsTime: item.newsTimeIso,
        buybackType: item.buybackType,
        buybackBoardApproved: item.buybackBoardApproved,
        buybackPremiumPct: item.buybackPremiumPct,
        isBoardApprovalDay: item.isBoardApprovalDay,
        isSpecialDividend: item.isSpecialDividend,
        dividendYieldPct: item.dividendYieldPct,
        bulkDealRole: item.bulkDealRole,
      });

      if (!cls.passed || !cls.side || !cls.category) {
        logRejectV3({
          tradeDate: itemTradeDate,
          symbol,
          source: 'MORNING',
          stage: 'NIGHT',
          newsTitle: item.title,
          newsSource: item.source,
          newsTime: item.newsTimeIso,
          filterTime: nowIso,
          reason: cls.rejectReason || 'Failed verified category filter',
          nowUtcMs,
        });
        summary.rejected += 1;
        continue;
      }

      const sideGate = validateSideEligibilityV3(symbol, cls.side);
      if (!sideGate.passed) {
        logRejectV3({
          tradeDate: itemTradeDate,
          symbol,
          source: 'MORNING',
          stage: 'NIGHT',
          newsTitle: item.title,
          newsSource: item.source,
          newsTime: item.newsTimeIso,
          filterTime: nowIso,
          reason: sideGate.rejectReason || 'SELL blocked on cash-only stock',
          nowUtcMs,
        });
        summary.rejected += 1;
        continue;
      }

      const scored = deriveScoreBreakdown({
        newsTimeMs: newsMs,
        nowUtcMs,
        category: cls.category,
        title: item.title,
        sectorTailwindScore: item.sectorTailwindScore,
        earningsSurpriseBoost: item.earningsSurpriseBoost,
        earningsImpactBoost: item.earningsImpactBoost,
      });

      if (!scored.passed) {
        logRejectV3({
          tradeDate: itemTradeDate,
          symbol,
          source: 'MORNING',
          stage: 'NIGHT',
          newsTitle: item.title,
          newsSource: item.source,
          newsTime: item.newsTimeIso,
          filterTime: nowIso,
          reason: scored.rejectReason || 'Score < 6.0 threshold',
          nowUtcMs,
        });
        summary.rejected += 1;
        continue;
      }

      const docId = makeNewsCallDocId(itemTradeDate, symbol, 'MORNING');
      const storyHash = buildStoryHash(symbol, item.title, cls.category);
      const isStorySeenBefore = listAllCallsV3().some((c) => c.storyHash === storyHash);
      if (getCallByIdV3(docId) || isStorySeenBefore) {
        logRejectV3({
          tradeDate: itemTradeDate,
          symbol,
          source: 'MORNING',
          stage: 'NIGHT',
          newsTitle: item.title,
          newsSource: item.source,
          newsTime: item.newsTimeIso,
          filterTime: nowIso,
          reason: isStorySeenBefore
            ? 'AUTO-REJECT: Duplicate news story already processed earlier'
            : 'Duplicate stock/story already present for tradeDate',
          nowUtcMs,
        });
        summary.rejected += 1;
        continue;
      }

      const watchlistCall: NewsIntradayCall = {
        id: docId,
        tradeDate: itemTradeDate,
        symbol,
        companyName: item.companyName || symbol,
        exchange: item.exchange || 'NSE',
        side: cls.side,
        category: cls.category,
        newsTitle: item.title.trim().slice(0, 300),
        newsSource: item.source.trim().slice(0, 100),
        newsUrl: item.url || undefined,
        newsTime: item.newsTimeIso,
        filterTime: nowIso,
        score: scored.breakdown.total,
        scoreBreakdown: scored.breakdown,
        impactTag: 'PENDING_CHECK',
        entry: null,
        sl: null,
        target: null,
        risk: null,
        rr: null,
        tag: 'LIQUID',
        qtyMultiplier: 1,
        status: 'WATCHLIST',
        statusReason: 'Pending 09:12 NSE pre-open equilibrium price & guards.',
        rank: NEWS_DESK_CONFIG.WATCHLIST_RANK,
        rankScore: 0,
        source: 'MORNING',
        storyHash: buildStoryHash(symbol, item.title, cls.category),
        createdAt: nowIso,
        expiresAt: computeExpiresAt90Days(nowUtcMs),
        updatedAt: nowIso,
      };

      upsertNewsCallV3(watchlistCall);
      summary.ingested += 1;
    }

    notes.push(`Night ingest completed: ${summary.ingested} WATCHLIST, ${summary.rejected} rejected.`);
    recordNewsTickMetaV3(stage, nowUtcMs);
    return {
      ok: true,
      modeRequested,
      modeExecuted: effectiveMode,
      stage,
      tradeDate: activeTradeDate,
      istTime: formatIstString(nowUtcMs),
      skippedHoliday: false,
      summary,
      notes,
    };
  }

  // ============================================================================
  // 2. PRE_OPEN (08:45–09:19 IST, trading days ONLY)
  // ============================================================================
  if (effectiveMode === 'PRE_OPEN') {
    const tradeDate = ist.dateIso;
    const nowIso = new Date(nowUtcMs).toISOString();
    const m = ist.minutesOfDay;
    const morningCalls = listCallsForTradeDateV3(tradeDate, 'MORNING');

    // Stage 1 (08:45–09:10): Shortlist top 15 -> DRAFT (UI hidden). Levels MUST stay null before 09:12!
    if (m <= NEWS_DESK_CONFIG.STAGE1_DRAFT_END_MIN) {
      const candidates = morningCalls
        .filter((c) => c.status === 'WATCHLIST' || c.status === 'DRAFT')
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return Date.parse(b.newsTime) - Date.parse(a.newsTime);
        });

      const keep = candidates.slice(0, NEWS_DESK_CONFIG.STAGE1_MAX_DRAFTS);
      const drop = candidates.slice(NEWS_DESK_CONFIG.STAGE1_MAX_DRAFTS);

      for (const c of keep) {
        if (c.status !== 'DRAFT') {
          upsertNewsCallV3({
            ...c,
            status: 'DRAFT',
            statusReason: 'Stage 1 shortlisted — awaiting 09:12 NSE pre-open equilibrium lock.',
            updatedAt: nowIso,
          });
          summary.shortlisted += 1;
        }
      }

      for (const c of drop) {
        moveUnlockedCallToRejectsV3(
          c.id,
          'STAGE1',
          `Outside Stage 1 top-${NEWS_DESK_CONFIG.STAGE1_MAX_DRAFTS} shortlist cap`,
          nowUtcMs
        );
        summary.rejected += 1;
        summary.cleanedToRejects += 1;
      }

      notes.push(
        `Stage 1 (08:45–09:10): ${keep.length} DRAFT shortlisted, ${drop.length} moved to news_rejects.`
      );
      recordNewsTickMetaV3(stage, nowUtcMs);
      return {
        ok: true,
        modeRequested,
        modeExecuted: effectiveMode,
        stage,
        tradeDate,
        istTime: formatIstString(nowUtcMs),
        skippedHoliday: false,
        summary,
        notes,
      };
    }

    // Wait minute 09:11 (NSE pre-open matching 09:10–09:12) or 09:15 (before 09:16 fallback): NEVER lock outside 09:12–09:14!
    if (
      m < NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN ||
      (m > NEWS_DESK_CONFIG.STAGE2_LOCK_END_MIN && m < NEWS_DESK_CONFIG.FALLBACK_LOCK_MIN)
    ) {
      notes.push(
        m < NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN
          ? 'Waiting for 09:12 IST (NSE pre-open matching finishes at 09:12 — no lock before 09:12).'
          : 'Stage 2 lock window closed at 09:14 — awaiting 09:16 fallback with 09:15 confirmed open.'
      );
      recordNewsTickMetaV3(stage, nowUtcMs);
      return {
        ok: true,
        modeRequested,
        modeExecuted: effectiveMode,
        stage,
        tradeDate,
        istTime: formatIstString(nowUtcMs),
        skippedHoliday: false,
        summary,
        notes,
      };
    }

    // Stage 2 (STRICTLY 09:12–09:14 IST): Lock using NSE pre-open equilibrium price
    if (m >= NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN && m <= NEWS_DESK_CONFIG.STAGE2_LOCK_END_MIN) {
      const rawRegime = await resolveMarketRegime(params.injectedMarketRegime, nowUtcMs);
      setMarketRegimeSnapshotV3(buildMarketRegimeSnapshot(rawRegime, nowUtcMs));

      if (rawRegime.niftyGapPct === null || rawRegime.indiaVix === null) {
        notes.push('Stage 2 skipped: Nifty pre-open gap or India VIX missing (NO-DEFAULT rule).');
        recordNewsTickMetaV3(stage, nowUtcMs);
        return {
          ok: true,
          modeRequested,
          modeExecuted: effectiveMode,
          stage,
          tradeDate,
          istTime: formatIstString(nowUtcMs),
          skippedHoliday: false,
          summary,
          notes,
        };
      }

      let drafts = morningCalls.filter((c) => c.status === 'DRAFT');
      if (drafts.length === 0) {
        const watchlists = morningCalls
          .filter((c) => c.status === 'WATCHLIST')
          .sort((a, b) => b.score - a.score)
          .slice(0, NEWS_DESK_CONFIG.STAGE1_MAX_DRAFTS);
        for (const w of watchlists) {
          upsertNewsCallV3({ ...w, status: 'DRAFT', updatedAt: nowIso });
        }
        drafts = listCallsForTradeDateV3(tradeDate, 'MORNING').filter((c) => c.status === 'DRAFT');
      }

      const alreadyLocked = listCallsForTradeDateV3(tradeDate, 'MORNING').filter(
        (c) => c.status === 'PENDING' || c.status === 'TRIGGERED'
      );
      const remainingSlots = Math.max(
        0,
        NEWS_DESK_CONFIG.MORNING_MAX_LOCKED - alreadyLocked.length
      );

      const passing: Array<{
        call: NewsIntradayCall;
        lockedPatch: Partial<NewsIntradayCall>;
        rankScore: number;
      }> = [];

      const asmGsmSymbols = params.injectedQuotes
        ? undefined
        : (await fetchNseAsmGsmSymbols()).symbols;

      for (const draft of drafts) {
        const quote = await resolveQuoteForSymbol(draft.symbol, params.injectedQuotes, {
          nowUtcMs,
          isPreOpenWindow: true,
          asmGsmSymbols,
        });
        // If preOpenPrice is explicitly missing at 09:12, defer DRAFT to 09:16 fallback
        if (!quote || quote.preOpenPrice === null || quote.preOpenPrice === undefined) {
          notes.push(`${draft.symbol}: pre-open price unavailable at 09:12 — deferred to 09:16 fallback.`);
          continue;
        }
        const evalRes = tryLockSingleCandidate({
          call: draft,
          quote,
          referencePrice: quote.preOpenPrice,
          marketRegime: rawRegime,
          stage: 'STAGE2',
          nowUtcMs,
        });
        if (!evalRes.passed) {
          moveUnlockedCallToRejectsV3(draft.id, 'STAGE2', evalRes.reason, nowUtcMs);
          summary.rejected += 1;
          summary.cleanedToRejects += 1;
          continue;
        }
        passing.push({
          call: draft,
          lockedPatch: evalRes.lockedPatch,
          rankScore: evalRes.rankScore,
        });
      }

      passing.sort((a, b) => b.rankScore - a.rankScore);
      const toLock = passing.slice(0, remainingSlots);
      const overflow = passing.slice(remainingSlots);

      let nextRank = alreadyLocked.length + 1;
      for (const item of toLock) {
        upsertNewsCallV3({
          ...item.call,
          ...item.lockedPatch,
          rank: nextRank,
          updatedAt: nowIso,
        });
        nextRank += 1;
        summary.locked += 1;
      }

      for (const extra of overflow) {
        moveUnlockedCallToRejectsV3(
          extra.call.id,
          'STAGE2',
          `Ranked outside top-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} morning lock cap`,
          nowUtcMs
        );
        summary.rejected += 1;
        summary.cleanedToRejects += 1;
      }

      notes.push(
        `Stage 2 (09:12–09:14): locked ${summary.locked} PENDING call(s), rejected ${summary.rejected}.`
      );
      recordNewsTickMetaV3(stage, nowUtcMs);
      return {
        ok: true,
        modeRequested,
        modeExecuted: effectiveMode,
        stage,
        tradeDate,
        istTime: formatIstString(nowUtcMs),
        skippedHoliday: false,
        summary,
        notes,
      };
    }

    // Fallback & 09:16 Cleanup (m >= 556)
    const rawRegime = await resolveMarketRegime(params.injectedMarketRegime, nowUtcMs);
    const prevRegime = getMarketRegimeSnapshotV3();
    const effectiveRegime: InjectedMarketRegime = {
      niftyGapPct: rawRegime.niftyGapPct ?? prevRegime.niftyGapPct,
      indiaVix: rawRegime.indiaVix ?? prevRegime.indiaVix,
    };
    setMarketRegimeSnapshotV3(buildMarketRegimeSnapshot(effectiveRegime, nowUtcMs));

    const currentMorning = listCallsForTradeDateV3(tradeDate, 'MORNING');
    const alreadyLocked = currentMorning.filter(
      (c) => c.status !== 'WATCHLIST' && c.status !== 'DRAFT'
    );
    let nextRank = alreadyLocked.length + 1;
    const remainingDrafts = currentMorning
      .filter((c) => c.status === 'DRAFT')
      .sort((a, b) => b.score - a.score);

    const fallbackCandidates: Array<{
      call: NewsIntradayCall;
      lockedPatch: Partial<NewsIntradayCall>;
      rankScore: number;
    }> = [];

    if (
      effectiveRegime.niftyGapPct !== null &&
      effectiveRegime.indiaVix !== null &&
      nextRank <= NEWS_DESK_CONFIG.MORNING_MAX_LOCKED
    ) {
      const asmGsmSymbols = params.injectedQuotes
        ? undefined
        : (await fetchNseAsmGsmSymbols()).symbols;
      for (const draft of remainingDrafts) {
        const quote = await resolveQuoteForSymbol(draft.symbol, params.injectedQuotes, {
          nowUtcMs,
          isPreOpenWindow: false,
          asmGsmSymbols,
        });
        const confirmedOpen = quote?.open0915Price ?? null;
        const evalRes = tryLockSingleCandidate({
          call: draft,
          quote,
          referencePrice: confirmedOpen,
          marketRegime: effectiveRegime,
          stage: 'FALLBACK_0916',
          nowUtcMs,
        });
        if (!evalRes.passed) {
          moveUnlockedCallToRejectsV3(draft.id, 'FALLBACK_0916', evalRes.reason, nowUtcMs);
          summary.rejected += 1;
          summary.cleanedToRejects += 1;
          continue;
        }
        fallbackCandidates.push({
          call: draft,
          lockedPatch: evalRes.lockedPatch,
          rankScore: evalRes.rankScore,
        });
      }

      fallbackCandidates.sort((a, b) => b.rankScore - a.rankScore);
      const slotsLeft = Math.max(0, NEWS_DESK_CONFIG.MORNING_MAX_LOCKED - alreadyLocked.length);
      for (const item of fallbackCandidates.slice(0, slotsLeft)) {
        upsertNewsCallV3({
          ...item.call,
          ...item.lockedPatch,
          rank: nextRank,
          updatedAt: nowIso,
        });
        nextRank += 1;
        summary.fallbackLocked += 1;
      }
      for (const extra of fallbackCandidates.slice(slotsLeft)) {
        moveUnlockedCallToRejectsV3(
          extra.call.id,
          'FALLBACK_0916',
          'Exceeded morning top-10 lock cap at 09:16 fallback',
          nowUtcMs
        );
        summary.rejected += 1;
        summary.cleanedToRejects += 1;
      }
    }

    // Mandatory 09:16 CLEANUP: move ALL remaining unlocked WATCHLIST/DRAFT to news_rejects & delete from news_intraday_calls
    const stragglers = listCallsForTradeDateV3(tradeDate, 'MORNING').filter(
      (c) => c.status === 'WATCHLIST' || c.status === 'DRAFT'
    );
    for (const s of stragglers) {
      moveUnlockedCallToRejectsV3(
        s.id,
        'FALLBACK_0916',
        '09:16 cleanup: call not locked in pre-open/fallback window',
        nowUtcMs
      );
      summary.cleanedToRejects += 1;
      summary.rejected += 1;
    }

    notes.push(
      `09:16 fallback + cleanup: locked ${summary.fallbackLocked}, cleaned ${summary.cleanedToRejects} unlocked calls to news_rejects.`
    );
    recordNewsTickMetaV3(stage, nowUtcMs);
    return {
      ok: true,
      modeRequested,
      modeExecuted: effectiveMode,
      stage,
      tradeDate,
      istTime: formatIstString(nowUtcMs),
      skippedHoliday: false,
      summary,
      notes,
    };
  }

  // ============================================================================
  // 3. MARKET (09:20–15:30 IST, trading days ONLY): Execution + Live News Tab
  // ============================================================================
  if (effectiveMode === 'MARKET') {
    const tradeDate = ist.dateIso;
    const nowIso = new Date(nowUtcMs).toISOString();
    const m = ist.minutesOfDay;

    // Step A: Update execution & exit state for all today's PENDING/TRIGGERED calls (Morning + Live)
    const activeCalls = listCallsForTradeDateV3(tradeDate).filter(
      (c) => c.status === 'PENDING' || c.status === 'TRIGGERED'
    );

    for (const call of activeCalls) {
      const bars5m = await resolve5mBarsForSymbol(call.symbol, params.injected5mBars);
      const quote = await resolveQuoteForSymbol(call.symbol, params.injectedQuotes, {
        nowUtcMs,
        isPreOpenWindow: false,
      });
      const ltp = quote?.ltp ?? (bars5m.length > 0 ? bars5m[bars5m.length - 1].close : null);

      const step = evaluateIntradayExecutionStepV3({
        call,
        nowUtcMs,
        interval5mBars: bars5m,
        ltp,
      });

      const changed =
        step.status !== call.status ||
        step.triggeredAt !== call.triggeredAt ||
        step.exitTime !== call.exitTime;
      const ltpChanged =
        typeof ltp === 'number' &&
        Number.isFinite(ltp) &&
        ltp > 0 &&
        ltp !== call.liveLtp;

      if (changed || ltpChanged) {
        upsertNewsCallV3({
          ...call,
          status: step.status,
          statusReason: step.statusReason ?? call.statusReason,
          triggeredAt: step.triggeredAt ?? call.triggeredAt,
          triggerPrice: step.triggerPrice ?? call.triggerPrice,
          liveLtp: typeof ltp === 'number' && Number.isFinite(ltp) && ltp > 0 ? ltp : call.liveLtp,
          exitTime: step.exitTime ?? call.exitTime,
          exitPrice: step.exitPrice ?? call.exitPrice,
          grossR: step.grossR ?? call.grossR,
          netR: step.netR ?? call.netR,
          outcome: step.outcome ?? call.outcome,
          updatedAt: nowIso,
        });
        if (changed) {
          summary.updatedExecution += 1;
        }
      }
    }

    // Step B: Live News Scanner (ingest from 08:45, entries 09:30–14:30, max 2/day, cross-tab guard)
    if (
      m >= NEWS_DESK_CONFIG.LIVE_ENTRY_START_MIN &&
      m <= NEWS_DESK_CONFIG.LIVE_ENTRY_END_MIN
    ) {
      const todayMorning = listCallsForTradeDateV3(tradeDate, 'MORNING');
      const todayLive = listCallsForTradeDateV3(tradeDate, 'LIVE');
      let liveCount = todayLive.filter((c) => c.status !== 'MISSED_MOVE').length;

      const liveFeed = params.injectedNews ?? (await fetchLiveVerifiedNewsFeed(nowUtcMs));
      const liveStartUtc = parseIstDateTimeToUtcMs(tradeDate, 8, 45);
      const rawRegime = params.injectedMarketRegime
        ? params.injectedMarketRegime
        : getMarketRegimeSnapshotV3().niftyGapPct !== null &&
            getMarketRegimeSnapshotV3().indiaVix !== null
          ? {
              niftyGapPct: getMarketRegimeSnapshotV3().niftyGapPct,
              indiaVix: getMarketRegimeSnapshotV3().indiaVix,
            }
          : await fetchLiveMarketRegime();

      for (const item of liveFeed) {
        if (liveCount >= NEWS_DESK_CONFIG.LIVE_MAX_DAILY_CALLS) break;

        const symbol = normalizeNewsSymbol(item.symbol);
        const newsMs = Date.parse(item.newsTimeIso);
        if (!symbol || !Number.isFinite(newsMs)) continue;

        if (newsMs < liveStartUtc || newsMs > nowUtcMs + 60_000) continue;

        if (isBlockedByMorningCrossTabGuard(symbol, todayMorning)) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: 'Cross-tab guard: symbol already active in today Morning list',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const liveDocId = makeNewsCallDocId(tradeDate, symbol, 'LIVE');
        if (getCallByIdV3(liveDocId)) continue;

        const cls = classifyVerifiedNewsV3({
          symbol,
          headline: item.title,
          summary: item.summary,
          newsSource: item.source,
          newsUrl: item.url,
          newsTime: item.newsTimeIso,
          buybackType: item.buybackType,
          buybackBoardApproved: item.buybackBoardApproved,
          buybackPremiumPct: item.buybackPremiumPct,
          isBoardApprovalDay: item.isBoardApprovalDay,
          isSpecialDividend: item.isSpecialDividend,
          dividendYieldPct: item.dividendYieldPct,
          bulkDealRole: item.bulkDealRole,
        });
        if (!cls.passed || !cls.side || !cls.category) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: cls.rejectReason || 'Failed verified category filter',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const liveStoryHash = buildStoryHash(symbol, item.title, cls.category);
        if (listAllCallsV3().some((c) => c.storyHash === liveStoryHash)) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: 'AUTO-REJECT: Duplicate news story already processed earlier',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const sideGate = validateSideEligibilityV3(symbol, cls.side);
        if (!sideGate.passed) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: sideGate.rejectReason || 'SELL blocked on cash-only stock',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const scored = deriveScoreBreakdown({
          newsTimeMs: newsMs,
          nowUtcMs,
          category: cls.category,
          title: item.title,
          sectorTailwindScore: item.sectorTailwindScore,
          earningsSurpriseBoost: item.earningsSurpriseBoost,
          earningsImpactBoost: item.earningsImpactBoost,
        });
        if (!scored.passed) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: scored.rejectReason || 'Live score < 6.0',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const quote = await resolveQuoteForSymbol(symbol, params.injectedQuotes, {
          nowUtcMs,
          isPreOpenWindow: false,
          newsTimeMs: newsMs,
        });
        const bars5m = await resolve5mBarsForSymbol(symbol, params.injected5mBars);
        const firstBarAfterNews = bars5m.find((b) => b.startUtcMs >= newsMs);

        if (
          !quote ||
          !firstBarAfterNews ||
          quote.ltp === null ||
          quote.ltp === undefined ||
          quote.atr14 === null ||
          quote.atr14 === undefined ||
          quote.prevClose === null ||
          quote.prevClose === undefined ||
          quote.dailyTurnoverCr === null ||
          quote.dailyTurnoverCr === undefined ||
          quote.tenDayAgoClose === null ||
          quote.tenDayAgoClose === undefined ||
          rawRegime.niftyGapPct === null ||
          rawRegime.indiaVix === null
        ) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: 'DATA_MISSING: Required live quote/ATR/5m candle/regime missing (NO-DEFAULT skip)',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const safety = evaluateSafetyAndPricedInGuardsV3({
          symbol,
          side: cls.side,
          score: scored.breakdown.total,
          newsTime: item.newsTimeIso,
          atr14: quote.atr14,
          preOpenPrice: quote.ltp,
          prevClose: quote.prevClose,
          tenDayAgoClose: quote.tenDayAgoClose,
          preNewsClose: quote.priceAtNews ?? null,
          dailyTurnoverCr: quote.dailyTurnoverCr,
          niftyGapPct: rawRegime.niftyGapPct,
          indiaVix: rawRegime.indiaVix,
          isAsmGsm: quote.isAsmGsm,
          isT2t: quote.isT2T,
          isCircuitLocked: quote.isCircuitLocked,
          dayHigh: quote.dayHigh ?? null,
          dayLow: quote.dayLow ?? null,
        });

        if (!safety.passed || !safety.impactTag || !safety.liquidityTag) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: safety.rejectReason || 'Live safety guard failed',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const liveLevels = computeLiveNewsLevelsV3({
          side: cls.side,
          first5mHigh: firstBarAfterNews.high,
          first5mLow: firstBarAfterNews.low,
          atr14: quote.atr14,
          ltp: quote.ltp,
          prevDayHigh: quote.prevDayHigh ?? null,
          prevDayLow: quote.prevDayLow ?? null,
        });

        if (!liveLevels.passed && liveLevels.missedMove) {
          const missedCall: NewsIntradayCall = {
            id: liveDocId,
            tradeDate,
            symbol,
            companyName: item.companyName || symbol,
            exchange: item.exchange || 'NSE',
            side: cls.side,
            category: cls.category,
            newsTitle: item.title.trim().slice(0, 300),
            newsSource: item.source.trim().slice(0, 100),
            newsUrl: item.url || undefined,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            score: scored.breakdown.total,
            scoreBreakdown: scored.breakdown,
            impactTag: safety.impactTag,
            entry: liveLevels.entry ?? null,
            sl: null,
            target: null,
            risk: null,
            rr: null,
            tag: safety.liquidityTag,
            qtyMultiplier: safety.qtyMultiplier,
            status: 'MISSED_MOVE',
            statusReason: liveLevels.rejectReason,
            rank: NEWS_DESK_CONFIG.WATCHLIST_RANK,
            rankScore: 0,
            source: 'LIVE',
            storyHash: buildStoryHash(symbol, item.title, cls.category),
            atr14: quote.atr14,
            prevClose: quote.prevClose,
            dailyTurnoverCr: quote.dailyTurnoverCr,
            exitTime: nowIso,
            exitPrice: quote.ltp,
            outcome: null,
            createdAt: nowIso,
            expiresAt: computeExpiresAt90Days(nowUtcMs),
            updatedAt: nowIso,
          };
          upsertNewsCallV3(missedCall);
          summary.rejected += 1;
          continue;
        }

        if (
          !liveLevels.passed ||
          liveLevels.entry === undefined ||
          liveLevels.sl === undefined ||
          liveLevels.target === undefined ||
          liveLevels.risk === undefined ||
          liveLevels.rr === undefined
        ) {
          logRejectV3({
            tradeDate,
            symbol,
            source: 'LIVE',
            stage: 'LIVE',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: liveLevels.rejectReason || 'Live levels/R:R check failed',
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }

        const nextLiveRank = liveCount + 1;
        const rankScore = computeRankScoreV3({
          newsScore: scored.breakdown.total,
          volumeSurgeRatio: quote.volumeSurgeRatio ?? 0,
          side: cls.side,
          preOpenGapPct: safety.preOpenGapPct ?? 0,
          realRR: liveLevels.rr,
        });

        const liveCall: NewsIntradayCall = {
          id: liveDocId,
          tradeDate,
          symbol,
          companyName: item.companyName || symbol,
          exchange: item.exchange || 'NSE',
          side: cls.side,
          category: cls.category,
          newsTitle: item.title.trim().slice(0, 300),
          newsSource: item.source.trim().slice(0, 100),
          newsUrl: item.url || undefined,
          newsTime: item.newsTimeIso,
          filterTime: nowIso,
          score: scored.breakdown.total,
          scoreBreakdown: scored.breakdown,
          impactTag: safety.impactTag,
          entry: liveLevels.entry,
          sl: liveLevels.sl,
          target: liveLevels.target,
          risk: liveLevels.risk,
          rr: liveLevels.rr,
          tag: safety.liquidityTag,
          qtyMultiplier: safety.qtyMultiplier,
          status: 'PENDING',
          statusReason: 'Live breakout level locked from first 5m candle (entry window 09:30–14:30).',
          rank: nextLiveRank,
          rankScore,
          source: 'LIVE',
          storyHash: buildStoryHash(symbol, item.title, cls.category),
          atr14: quote.atr14,
          prevClose: quote.prevClose,
          preOpenPrice: quote.ltp,
          prevDayHigh: quote.prevDayHigh ?? null,
          prevDayLow: quote.prevDayLow ?? null,
          volumeSurgeRatio: quote.volumeSurgeRatio ?? null,
          gapPct: safety.preOpenGapPct ?? null,
          tenDayMoveAtr: safety.tenDayMoveAtr ?? null,
          dailyTurnoverCr: quote.dailyTurnoverCr,
          createdAt: nowIso,
          expiresAt: computeExpiresAt90Days(nowUtcMs),
          updatedAt: nowIso,
        };

        upsertNewsCallV3(liveCall);
        liveCount += 1;
        summary.liveCreated += 1;
      }
    }

    notes.push(
      `Market tick: updated ${summary.updatedExecution} call(s), created ${summary.liveCreated} live call(s).`
    );
    recordNewsTickMetaV3(stage, nowUtcMs);
    return {
      ok: true,
      modeRequested,
      modeExecuted: effectiveMode,
      stage,
      tradeDate,
      istTime: formatIstString(nowUtcMs),
      skippedHoliday: false,
      summary,
      notes,
    };
  }

  // ============================================================================
  // 4. AUDIT (16:05 IST, trading days ONLY): Close remaining & prune 90d TTL
  // ============================================================================
  const tradeDate = ist.dateIso;
  const nowIso = new Date(nowUtcMs).toISOString();
  const openCalls = listCallsForTradeDateV3(tradeDate).filter(
    (c) => c.status === 'PENDING' || c.status === 'TRIGGERED'
  );

  for (const call of openCalls) {
    if (call.status === 'PENDING') {
      upsertNewsCallV3({
        ...call,
        status: 'NOT_TRIGGERED',
        statusReason: 'Audit 16:05: entry never triggered during session.',
        exitTime: nowIso,
        outcome: null,
        updatedAt: nowIso,
      });
      summary.auditClosed += 1;
    } else if (call.status === 'TRIGGERED') {
      const bars5m = await resolve5mBarsForSymbol(call.symbol, params.injected5mBars);
      const quote = await resolveQuoteForSymbol(call.symbol, params.injectedQuotes);
      const exitPrice =
        quote?.ltp ?? (bars5m.length > 0 ? bars5m[bars5m.length - 1].close : call.entry);
      const step = evaluateIntradayExecutionStepV3({
        call,
        nowUtcMs: parseIstDateTimeToUtcMs(tradeDate, 15, 16),
        interval5mBars: bars5m,
        ltp: exitPrice,
      });
      upsertNewsCallV3({
        ...call,
        status: step.status,
        statusReason: step.statusReason ?? call.statusReason,
        exitTime: step.exitTime ?? nowIso,
        exitPrice: step.exitPrice ?? exitPrice ?? null,
        grossR: step.grossR ?? call.grossR,
        netR: step.netR ?? call.netR,
        outcome: step.outcome ?? call.outcome,
        updatedAt: nowIso,
      });
      summary.auditClosed += 1;
    }
  }

  const pruned = pruneExpiredNewsRecordsV3(nowUtcMs);
  summary.prunedExpired = pruned.removedCalls + pruned.removedRejects;
  notes.push(
    `Audit 16:05: finalized ${summary.auditClosed} open call(s), pruned ${summary.prunedExpired} expired (>90d) records.`
  );
  recordNewsTickMetaV3(stage, nowUtcMs);

  return {
    ok: true,
    modeRequested,
    modeExecuted: effectiveMode,
    stage,
    tradeDate,
    istTime: formatIstString(nowUtcMs),
    skippedHoliday: false,
    summary,
    notes,
  };
}
