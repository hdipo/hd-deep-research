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
  extractYahooSplitEvents,
  findStructuralRegimeStartIndex,
  reconcilePrevCloseAndDayChange,
  type PriceSplitEvent,
} from './priceConsistencyGuard.ts';
import {
  SKIP_NEWS_STATUSES_V32,
  apply0920DayRiskCapsV32,
  buildStoryHash,
  classifyVerifiedNewsV3,
  computeLiveNewsLevelsV3,
  computeMorningIntradayLevelsV3,
  computeRankScoreV3,
  evaluateIntradayExecutionStepV3,
  evaluateSafetyAndPricedInGuardsV3,
  evaluateSingleShotEntry0920V32,
  isBlockedByMorningCrossTabGuard,
  normalizeNewsSymbol,
  scoreVerifiedNewsV3,
  validateSideEligibilityV3,
  type DayCapCandidateInputV32,
  type Intraday5mIntervalBar,
} from './newsIntradayEngine.ts';
import {
  computeExpiresAt90Days,
  getCallByIdV3,
  getMarketRegimeSnapshotV3,
  hasIngestedForTradeDateV3,
  listAllCallsV3,
  listCallsForTradeDateV3,
  logRejectV3,
  makeNewsCallDocId,
  moveUnlockedCallToRejectsV3,
  pruneExpiredNewsRecordsV3,
  recordDebugCounterDeltaV2,
  recordNewsPipelineTelemetryV1,
  recordNewsTickMetaV3,
  recordWaitItemV2,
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
import {
  isAiNewsFilterAvailable,
  reviewNewsCandidatesWithAi,
  type AiNewsCandidateInput,
} from './newsAiFilter.ts';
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
  ema20?: number | null;
  ema50?: number | null;
  ret5dPct?: number | null;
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
const TIER1_SITES_A =
  '(site:economictimes.indiatimes.com OR site:moneycontrol.com OR site:livemint.com OR site:business-standard.com)';
const TIER1_SITES_B =
  '(site:cnbctv18.com OR site:ndtvprofit.com OR site:financialexpress.com OR site:thehindubusinessline.com)';

const NIFTY500_MARKET_CATALYST_QUERIES: string[] = [
  `${TIER1_SITES_A} (USFDA OR "nil observations" OR "zero observations" OR "warning letter" OR "Form 483") when:1d`,
  `${TIER1_SITES_B} (USFDA OR "zero observations" OR "subsidy" OR "approval" OR "order win") when:1d`,
  `${TIER1_SITES_A} ("order win" OR "wins order" OR "bags order" OR "contract worth" OR "letter of award") when:1d`,
  `${TIER1_SITES_A} ("net profit" OR "quarterly results" OR "PAT" OR "EBITDA") (jumps OR surges OR falls OR beats OR misses) when:1d`,
  `${TIER1_SITES_B} ("net profit" OR "quarterly results" OR "acquisition" OR "demerger" OR "buyback") when:1d`,
  `${TIER1_SITES_A} (acquires OR "completes acquisition" OR "open offer" OR demerger OR buyback OR "special dividend") when:1d`,
  `${TIER1_SITES_A} ("bulk deal" OR "block deal" OR "offloads" OR "stake sale" OR "target price" OR upgrade OR downgrade) when:1d`,
  `${TIER1_SITES_A} (SEBI OR RBI OR DGCA OR NCLT OR "CCI approval" OR penalty OR "gets nod") India when:1d`,
  `${TIER1_SITES_A} ("approves" OR "to invest" OR "capex" OR "commissions" OR "greenfield" OR "joint venture" OR "signs MoU") crore India when:1d`,
  `${TIER1_SITES_B} ("approves" OR "to invest" OR "capex" OR "commissions" OR "completes acquisition" OR "NCLT" OR "bags order") crore India when:1d`,
  `${TIER1_SITES_A} ("plant fire" OR "factory fire" OR "plant shutdown" OR "tax demand" OR "GST demand" OR "raids") India when:1d`,
  `${TIER1_SITES_B} ("wins order" OR "bags order" OR "gets nod" OR "SEBI" OR "RBI" OR "penalty" OR "joint venture") India when:1d`,
];

const DIRECT_TIER1_RSS_FEEDS: Array<{ source: string; url: string }> = [
  { source: 'Economic Times', url: 'https://economictimes.indiatimes.com/markets/stocks/news/rssfeeds/2146842.cms' },
  { source: 'Economic Times', url: 'https://economictimes.indiatimes.com/markets/stocks/earnings/rssfeeds/13357270.cms' },
  { source: 'Economic Times', url: 'https://economictimes.indiatimes.com/markets/stocks/recos/rssfeeds/3053611.cms' },
  { source: 'Business Standard', url: 'https://www.business-standard.com/rss/companies-101.rss' },
  { source: 'Business Standard', url: 'https://www.business-standard.com/rss/markets-106.rss' },
  { source: 'Livemint', url: 'https://www.livemint.com/rss/companies' },
  { source: 'Livemint', url: 'https://www.livemint.com/rss/markets' },
  { source: 'CNBC TV18', url: 'https://www.cnbctv18.com/commonfeeds/v1/cne/rss/market.xml' },
  { source: 'CNBC TV18', url: 'https://www.cnbctv18.com/commonfeeds/v1/cne/rss/business.xml' },
  { source: 'Moneycontrol', url: 'https://www.moneycontrol.com/rss/latestnews.xml' },
  { source: 'Moneycontrol', url: 'https://www.moneycontrol.com/rss/buzzingstocks.xml' },
  { source: 'The Hindu BusinessLine', url: 'https://www.thehindubusinessline.com/companies/feeder/default.rss' },
  { source: 'The Hindu BusinessLine', url: 'https://www.thehindubusinessline.com/markets/feeder/default.rss' },
  { source: 'NDTV Profit', url: 'https://www.ndtvprofit.com/stories.rss' },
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

function stripHtmlSnippet(raw: string): string {
  return decodeXmlEntities(raw)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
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

function computeEmaFromCloses(closes: number[], period: number): number | null {
  if (closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((acc, v) => acc + v, 0) / period;
  for (let i = period; i < closes.length; i += 1) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return Number.isFinite(ema) && ema > 0 ? Number(ema.toFixed(2)) : null;
}

function resolveTrendAligned(
  side: 'BUY' | 'SELL',
  prevClose: number | null | undefined,
  ema20: number | null | undefined,
  ema50: number | null | undefined
): boolean | undefined {
  if (typeof prevClose !== 'number' || !Number.isFinite(prevClose) || prevClose <= 0) {
    return undefined;
  }
  if (typeof ema20 === 'number' && Number.isFinite(ema20) && ema20 > 0) {
    if (typeof ema50 === 'number' && Number.isFinite(ema50) && ema50 > 0) {
      return side === 'BUY'
        ? prevClose >= ema20 || ema20 >= ema50
        : prevClose <= ema20 || ema20 <= ema50;
    }
    return side === 'BUY' ? prevClose >= ema20 : prevClose <= ema20;
  }
  return undefined;
}

type YahooChartParsed = {
  meta?: Record<string, unknown>;
  timestamp?: number[];
  splits?: PriceSplitEvent[];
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

  const eventsParam = interval === '1d' ? '&events=split' : '';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    yahooSymbol
  )}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}${eventsParam}`;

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
            events?: { splits?: Record<string, unknown> };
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
        splits: extractYahooSplitEvents(r.events?.splits),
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

async function fetchNseLiveIndicesSnapshot(): Promise<{
  niftyGapPct: number | null;
  indiaVix: number | null;
}> {
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  try {
    let cookieHeader = '';
    try {
      const home = await fetch('https://www.nseindia.com', {
        headers: { 'User-Agent': ua, Accept: 'text/html' },
        signal: AbortSignal.timeout(3000),
      });
      if (home.ok) {
        const rawCookies =
          typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [];
        cookieHeader = rawCookies
          .map((c) => c.split(';')[0])
          .filter(Boolean)
          .join('; ');
      }
    } catch {
      // Proceed best-effort if NSE homepage timed out
    }

    const res = await fetch('https://www.nseindia.com/api/allIndices', {
      headers: {
        'User-Agent': ua,
        Accept: 'application/json,text/plain,*/*',
        'Accept-Language': 'en-IN,en;q=0.9',
        Referer: 'https://www.nseindia.com/',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return { niftyGapPct: null, indiaVix: null };
    const json = (await res.json()) as {
      data?: Array<{
        index?: string;
        percentChange?: number;
        last?: number;
        open?: number;
        previousClose?: number;
      }>;
    };
    let niftyGapPct: number | null = null;
    let indiaVix: number | null = null;

    const nifty = json.data?.find((row) => String(row.index || '').toUpperCase() === 'NIFTY 50');
    if (nifty) {
      const openVal = Number(nifty.open);
      const last = Number(nifty.last);
      const prev = Number(nifty.previousClose);
      const pct = Number(nifty.percentChange);
      if (Number.isFinite(openVal) && openVal > 0 && Number.isFinite(prev) && prev > 0) {
        niftyGapPct = Number((((openVal - prev) / prev) * 100).toFixed(3));
      } else if (Number.isFinite(pct)) {
        niftyGapPct = Number(pct.toFixed(3));
      } else if (Number.isFinite(last) && Number.isFinite(prev) && prev > 0) {
        niftyGapPct = Number((((last - prev) / prev) * 100).toFixed(3));
      }
    }

    const vix = json.data?.find((row) => String(row.index || '').toUpperCase() === 'INDIA VIX');
    if (vix) {
      const v = Number(vix.last);
      if (Number.isFinite(v) && v > 0) {
        indiaVix = Number(v.toFixed(2));
      }
    }

    return { niftyGapPct, indiaVix };
  } catch {
    return { niftyGapPct: null, indiaVix: null };
  }
}

async function fetchLiveMarketRegime(nowUtcMs = Date.now()): Promise<InjectedMarketRegime> {
  const [niftyChart, niftyIntraday, vixChart] = await Promise.all([
    fetchYahooChartRaw('^NSEI', '5d', '1d'),
    fetchYahooChartRaw('^NSEI', '1d', '5m'),
    fetchYahooChartRaw('^INDIAVIX', '5d', '1d'),
  ]);

  const todayIst = getIstClock(nowUtcMs).dateIso;
  let niftyGapPct: number | null = null;

  // 1. Prefer today's official 09:15 Nifty open vs previous close from Yahoo intraday/daily meta
  const extractTodayNiftyGap = (chart: YahooChartParsed | null): number | null => {
    if (!chart?.meta) return null;
    const prev = Number(chart.meta.chartPreviousClose ?? chart.meta.previousClose);
    if (!Number.isFinite(prev) || prev <= 0) return null;

    if (chart.timestamp && chart.quote?.open) {
      for (let i = 0; i < chart.timestamp.length; i += 1) {
        const tsMs = chart.timestamp[i] * 1000;
        const clock = getIstClock(tsMs);
        if (clock.dateIso !== todayIst) continue;
        const op = chart.quote.open[i];
        if (typeof op === 'number' && Number.isFinite(op) && op > 0) {
          return Number((((op - prev) / prev) * 100).toFixed(3));
        }
      }
    }

    const marketTimeSec = Number(chart.meta.regularMarketTime);
    const isTodayQuote =
      Number.isFinite(marketTimeSec) &&
      marketTimeSec > 0 &&
      getIstClock(marketTimeSec * 1000).dateIso === todayIst;
    const openOrCur = Number(chart.meta.regularMarketOpen ?? chart.meta.regularMarketPrice);
    if (isTodayQuote && Number.isFinite(openOrCur) && openOrCur > 0) {
      return Number((((openOrCur - prev) / prev) * 100).toFixed(3));
    }
    return null;
  };

  niftyGapPct = extractTodayNiftyGap(niftyIntraday) ?? extractTodayNiftyGap(niftyChart);

  let indiaVix: number | null = null;
  if (vixChart?.meta) {
    const v = Number(vixChart.meta.regularMarketPrice);
    if (Number.isFinite(v) && v > 0) {
      indiaVix = Number(v.toFixed(2));
    }
  }

  // 2. Cookie-authenticated NSE allIndices fallback (covers 09:12–09:15 pre-open before Yahoo updates!)
  if (niftyGapPct === null || indiaVix === null) {
    const nseSnap = await fetchNseLiveIndicesSnapshot();
    if (niftyGapPct === null && nseSnap.niftyGapPct !== null) {
      niftyGapPct = nseSnap.niftyGapPct;
    }
    if (indiaVix === null && nseSnap.indiaVix !== null) {
      indiaVix = nseSnap.indiaVix;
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

  const opens = daily.quote.open || [];
  const closes = daily.quote.close;
  const highs = daily.quote.high;
  const lows = daily.quote.low;
  const vols = daily.quote.volume || [];
  const timestamps = daily.timestamp || [];

  const validDays: Array<{ dateIst: string; o: number | null; h: number; l: number; c: number; v: number }> = [];
  for (let i = 0; i < closes.length; i += 1) {
    const o = opens[i];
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
        o: typeof o === 'number' && Number.isFinite(o) && o > 0 ? o : null,
        h,
        l,
        c,
        v: typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0,
      });
    }
  }
  const { startIdx: regimeStart } = findStructuralRegimeStartIndex(
    validDays.map((d) => ({
      dateIso: d.dateIst,
      open: d.o,
      high: d.h,
      low: d.l,
      close: d.c,
      volume: d.v,
    }))
  );
  const cleanDays = regimeStart > 0 ? validDays.slice(regimeStart) : validDays;
  if (cleanDays.length < 16) return null;

  // Correctly distinguish pre-open (last bar = yesterday) vs live session (last bar = today)
  const prevDayIdx = resolveCompletedPrevDayIndex(
    cleanDays.map((d) => d.dateIst),
    todayIst
  );
  // CRITICAL IMMUTABILITY FIX: Compute ATR14 strictly from COMPLETED prior trading days ONLY
  // (exclude today's still-forming live intraday candle so SL/Target NEVER drift mid-session!)
  const completedDaysForAtr = cleanDays.slice(0, prevDayIdx + 1);
  const atr14 = computeAtr14FromDaily(
    completedDaysForAtr.map((d) => d.h),
    completedDaysForAtr.map((d) => d.l),
    completedDaysForAtr.map((d) => d.c)
  );
  const lastDay = cleanDays[cleanDays.length - 1];
  const prevDay = cleanDays[Math.max(0, prevDayIdx)];
  const tenDayIdx = Math.max(0, prevDayIdx - 10);
  const tenDayAgoClose = cleanDays[tenDayIdx]?.c ?? null;

  const turnovers = cleanDays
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

  // NEVER fall back to daily.meta.chartPreviousClose (which is 2 MONTHS ago, not yesterday!)
  const safeMetaPrevClose =
    intraday?.meta && Number.isFinite(Number(intraday.meta.chartPreviousClose)) && Number(intraday.meta.chartPreviousClose) > 0
      ? Number(intraday.meta.chartPreviousClose)
      : Number.isFinite(Number(meta.previousClose)) && Number(meta.previousClose) > 0
        ? Number(meta.previousClose)
        : null;
  const reconciled = reconcilePrevCloseAndDayChange({
    currentPrice: ltp ?? prevDay.c,
    todayIst,
    metaPreviousClose: safeMetaPrevClose,
    validBars: cleanDays.map((d) => ({ dateIso: d.dateIst, close: d.c })),
    splits: daily.splits || [],
  });
  const prevClose =
    preOpenRes?.prevClose && preOpenRes.prevClose > 0
      ? preOpenRes.prevClose
      : reconciled.prevClose > 0
        ? reconciled.prevClose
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
  // Immutable fallback if 5m 09:15 bar wasn't returned: use today's fixed official daily open (NEVER live LTP!)
  if (open0915Price === null) {
    if (lastDay.dateIst === todayIst && typeof lastDay.o === 'number' && lastDay.o > 0) {
      open0915Price = lastDay.o;
    } else {
      const metaOpen = Number(meta.regularMarketOpen);
      const marketTimeSec = Number(meta.regularMarketTime);
      const isTodayMeta =
        Number.isFinite(marketTimeSec) &&
        marketTimeSec > 0 &&
        getIstClock(marketTimeSec * 1000).dateIso === todayIst;
      if (isTodayMeta && Number.isFinite(metaOpen) && metaOpen > 0) {
        open0915Price = metaOpen;
      }
    }
  }

  const avgVolSlice = cleanDays.slice(Math.max(0, prevDayIdx - 20), prevDayIdx);
  const avgVol20 =
    avgVolSlice.reduce((acc, d) => acc + d.v, 0) / Math.max(1, avgVolSlice.length);
  const volumeSurgeRatio =
    avgVol20 > 0 && lastDay.v > 0 ? Number((lastDay.v / avgVol20).toFixed(2)) : null;

  const dayHigh = Number(meta.regularMarketDayHigh);
  const dayLow = Number(meta.regularMarketDayLow);
  const asmSet = options?.asmGsmSymbols ?? asmRes?.symbols ?? new Set<string>();

  // Real Yahoo technical trend & 5-day momentum (zero extra API calls — uses existing 2mo daily bars)
  const completedCloses = cleanDays.slice(0, prevDayIdx + 1).map((d) => d.c);
  const ema20 = computeEmaFromCloses(completedCloses, 20);
  const ema50 = computeEmaFromCloses(completedCloses, Math.min(50, completedCloses.length >= 30 ? 30 : 50));
  const fiveDayAgoClose =
    prevDayIdx >= 5 ? cleanDays[prevDayIdx - 5]?.c ?? null : null;
  const ret5dPct =
    typeof fiveDayAgoClose === 'number' && fiveDayAgoClose > 0 && prevDay.c > 0
      ? Number((((prevDay.c - fiveDayAgoClose) / fiveDayAgoClose) * 100).toFixed(2))
      : null;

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
    ema20,
    ema50,
    ret5dPct,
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

/**
 * Fetches official real-time BSE corporate filings JSON (pages 1–2 for today's IST date)
 * and matches Nifty 500 constituents so breaking exchange filings enter immediately with zero lag.
 */
async function fetchOfficialBseCorporateFilings(nowUtcMs: number): Promise<InjectedNewsItem[]> {
  const out: InjectedNewsItem[] = [];
  const ist = getIstClock(nowUtcMs);
  const ymd = ist.dateIso.replace(/-/g, '');
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const pageResults = await Promise.all(
    [1, 2, 3, 4, 5].map(async (pageNo) => {
      try {
        const url = `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=${pageNo}&strCat=-1&strPrevDate=${ymd}&strScrip=&strSearch=P&strToDate=${ymd}&strType=C&subcategory=-1`;
        const res = await fetch(url, {
          headers: {
            'User-Agent': ua,
            Accept: 'application/json, text/plain, */*',
            Referer: 'https://www.bseindia.com/',
            Origin: 'https://www.bseindia.com',
          },
          signal: AbortSignal.timeout(5500),
        });
        if (!res.ok) return [];
        const text = await res.text();
        if (!text.trim().startsWith('{')) return [];
        const parsed = JSON.parse(text) as {
          Table?: Array<{
            SLONGNAME?: string;
            NEWSSUB?: string;
            HEADLINE?: string;
            MORE?: string;
            DT_TM?: string;
            ATTACHMENTNAME?: string;
          }>;
        };
        return Array.isArray(parsed.Table) ? parsed.Table : [];
      } catch {
        return [];
      }
    })
  );

  for (const rows of pageResults) {
    for (const row of rows) {
      const company = String(row.SLONGNAME || '').trim();
      if (company.length < 3) continue;
      // Match strictly on the filing company name (SLONGNAME) so "NOC from BSE" never falsely matches BSE Ltd
      const matchedStocks = matchNifty500StocksInHeadline(company, 1);
      if (matchedStocks.length === 0) continue;

      const subject = String(row.HEADLINE || row.NEWSSUB || '').trim();
      const detail = String(row.MORE || '').trim();
      const combinedTitle = !subject.toLowerCase().includes(company.toLowerCase())
        ? `${company}: ${subject}`
        : subject;
      if (combinedTitle.length < 10) continue;

      const dtRaw = String(row.DT_TM || '').trim();
      const parsedMs = dtRaw
        ? Date.parse(dtRaw.includes('+') || dtRaw.endsWith('Z') ? dtRaw : `${dtRaw}+05:30`)
        : NaN;
      const tsMs = Number.isFinite(parsedMs) ? parsedMs : nowUtcMs;
      if (tsMs > nowUtcMs + 60_000) continue;

      const stock = matchedStocks[0];
      const pdfUrl = row.ATTACHMENTNAME
        ? `https://www.bseindia.com/xml-data/corpfiling/AttachLive/${encodeURIComponent(row.ATTACHMENTNAME)}`
        : undefined;
      out.push({
        symbol: stock.symbol,
        companyName: stock.name,
        exchange: 'BSE',
        title: combinedTitle.slice(0, 280),
        summary: detail ? detail.slice(0, 280) : undefined,
        source: 'BSE Filing',
        url: pdfUrl,
        newsTimeIso: new Date(tsMs).toISOString(),
      });
    }
  }
  return out;
}

/**
 * Fetches direct official Tier-1 Indian financial RSS feeds (ET, Business Standard, LiveMint,
 * CNBC TV18, Moneycontrol, Hindu BusinessLine, NDTV Profit) for zero-lag real-time breaking news.
 */
async function fetchDirectTier1FinancialRss(nowUtcMs: number): Promise<InjectedNewsItem[]> {
  const out: InjectedNewsItem[] = [];
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const batchSize = 5;
  for (let i = 0; i < DIRECT_TIER1_RSS_FEEDS.length; i += batchSize) {
    const batch = DIRECT_TIER1_RSS_FEEDS.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (feedDef) => {
        try {
          const res = await fetch(feedDef.url, {
            headers: { 'User-Agent': ua, Accept: 'application/rss+xml, application/xml, text/xml, */*' },
            signal: AbortSignal.timeout(5500),
          });
          if (!res.ok) return;
          const xml = await res.text();
          let itemCount = 0;
          for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
            itemCount += 1;
            if (itemCount > 45) break;
            const block = m[1];
            const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
            const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '';
            const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
            const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
            const title = decodeXmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, '').trim();
            const snippet = stripHtmlSnippet(rawDesc);
            const parsedDate = rawDate ? Date.parse(rawDate) : NaN;
            if (!title || !Number.isFinite(parsedDate)) continue;
            if (parsedDate > nowUtcMs + 60_000) continue;

            const matchedStocks = matchNifty500StocksInHeadline(title, 2);
            for (const stock of matchedStocks) {
              out.push({
                symbol: stock.symbol,
                companyName: stock.name,
                exchange: 'NSE',
                title,
                summary: snippet || undefined,
                source: feedDef.source,
                url: decodeXmlEntities(rawLink) || undefined,
                newsTimeIso: new Date(parsedDate).toISOString(),
              });
            }
          }
        } catch {
          // Non-fatal direct RSS timeout
        }
      })
    );
  }
  return out;
}

async function fetchLiveVerifiedNewsFeed(nowUtcMs: number): Promise<InjectedNewsItem[]> {
  maybeRefreshOfficialNifty500InBackground().catch(() => undefined);
  const items: InjectedNewsItem[] = [];
  const seenKey = new Set<string>();
  const pushUnique = (item: InjectedNewsItem) => {
    const key = `${item.symbol}::${item.title.toLowerCase().slice(0, 80)}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    items.push(item);
  };

  // Layer 1: Official NSE + BSE Filings & Direct Real-Time Tier-1 Indian Financial RSS (zero Google lag!)
  const nseFilingsPromise = fetchOfficialNseCorporateFilings(nowUtcMs).catch(() => []);
  const bseFilingsPromise = fetchOfficialBseCorporateFilings(nowUtcMs).catch(() => []);
  const directRssPromise = fetchDirectTier1FinancialRss(nowUtcMs).catch(() => []);

  // Layer 2: Market-wide catalyst Google News RSS in lean batches of 3 (low RAM burst on Cloud Run)
  const catalystBatchSize = 3;
  for (let qi = 0; qi < NIFTY500_MARKET_CATALYST_QUERIES.length; qi += catalystBatchSize) {
    const qBatch = NIFTY500_MARKET_CATALYST_QUERIES.slice(qi, qi + catalystBatchSize);
    await Promise.all(
      qBatch.map(async (q) => {
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;
        try {
          const res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/3.1)' },
            signal: AbortSignal.timeout(7000),
          });
          if (!res.ok) return;
          const xml = await res.text();
          let itemCount = 0;
          for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
            itemCount += 1;
            if (itemCount > 35) break;
            const block = m[1];
            const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
            const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '';
            const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
            const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
            const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '';
            const title = decodeXmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, '');
            const snippet = stripHtmlSnippet(rawDesc);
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
                summary: snippet || undefined,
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
    );
  }

  const [nseFilings, bseFilings, directRssItems] = await Promise.all([
    nseFilingsPromise,
    bseFilingsPromise,
    directRssPromise,
  ]);
  for (const filing of [...nseFilings, ...bseFilings, ...directRssItems]) {
    pushUnique(filing);
  }

  // Layer 3: Rotating targeted per-stock RSS slice across ALL official Nifty 500 stocks
  // (12 stocks per tick in lean batches of 3 -> verified headline-to-symbol match prevents false tagging)
  const fullNifty500 = getOfficialNifty500Stocks();
  const sliceSize = 12;
  const slice: Array<{ symbol: string; name: string }> = [];
  if (fullNifty500.length > 0) {
    for (let i = 0; i < Math.min(sliceSize, fullNifty500.length); i += 1) {
      const idx = (nifty500NewsRotationCursor + i) % fullNifty500.length;
      slice.push(fullNifty500[idx]);
    }
    nifty500NewsRotationCursor = (nifty500NewsRotationCursor + sliceSize) % fullNifty500.length;
  }

  const batchSize = 3;
  for (let i = 0; i < slice.length; i += batchSize) {
    const batch = slice.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (entry) => {
        const cleanBrand = entry.name.replace(/\s+Ltd\.?$/i, '').trim();
        const q = `${TIER1_SITES_A} ("${entry.symbol}" OR "${cleanBrand}") (results OR order OR USFDA OR buyback OR demerger OR acquisition) when:1d`;
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;
        try {
          const res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/3.1)' },
            signal: AbortSignal.timeout(4500),
          });
          if (!res.ok) return;
          const xml = await res.text();
          let itemCount = 0;
          for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
            itemCount += 1;
            if (itemCount > 3) break;
            const block = m[1];
            const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
            const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '';
            const rawLink = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '';
            const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '';
            const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '';
            const title = decodeXmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, '');
            const snippet = stripHtmlSnippet(rawDesc);
            const source = decodeXmlEntities(rawSource);
            const parsedDate = rawDate ? Date.parse(rawDate) : NaN;
            if (!title || !source || !Number.isFinite(parsedDate)) continue;
            if (parsedDate > nowUtcMs + 60_000) continue;

            // Strict headline verification: never tag an unrelated article returned by Google search
            const headlineMatches = matchNifty500StocksInHeadline(title, 3);
            if (!headlineMatches.some((s) => s.symbol === entry.symbol)) continue;

            pushUnique({
              symbol: entry.symbol,
              companyName: entry.name,
              exchange: 'NSE',
              title,
              summary: snippet || undefined,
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

  // Pre-open window: 08:45–09:14 IST (Stage 1 08:45–09:10 -> Stage 2 09:12–09:14 Final Top-4 Lock)
  if (m >= NEWS_DESK_CONFIG.MORNING_NEWS_CUTOFF_MIN && m < NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN) {
    if (m <= NEWS_DESK_CONFIG.STAGE1_DRAFT_END_MIN) {
      return { mode: 'PRE_OPEN', stage: 'STAGE1_SHORTLIST' };
    }
    if (m < NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN) {
      return { mode: 'PRE_OPEN', stage: 'WAIT_STAGE2_0912' };
    }
    return { mode: 'PRE_OPEN', stage: 'STAGE2_LOCK_0912' };
  }

  // Live Market execution immediately at 09:15–15:29 IST (Zero 09:20 wait!)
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

  const trendAligned = resolveTrendAligned(call.side, quote.prevClose, quote.ema20, quote.ema50);
  const gapPctVal = typeof safety.preOpenGapPct === 'number' ? safety.preOpenGapPct : 0;
  const dirGapPct = call.side === 'BUY' ? gapPctVal : -gapPctVal;
  const tenDayAtrVal = typeof safety.tenDayMoveAtr === 'number' ? safety.tenDayMoveAtr : 0;
  const slRiskPct = levels.entry > 0 ? (levels.risk / levels.entry) * 100 : 0;

  // Anti-chase guard 1: Block buying stocks that ALREADY rallied >= 0.8x ATR over 10d AND gapped up >= 1.5% (exhaustion top trap)
  if (dirGapPct >= 1.5 && tenDayAtrVal >= 0.8) {
    return {
      passed: false,
      reason: `PRICED_IN: Exhaustion chase block (10D move ${tenDayAtrVal.toFixed(2)}×ATR + gap ${gapPctVal >= 0 ? '+' : ''}${gapPctVal.toFixed(2)}%)`,
    };
  }

  // Anti-whipsaw guard 2: Block ultra-tight SL (< 1.15%) on a meaningful gap (>= 1.2%) where opening 10-min pullback sweeps SL
  if (Math.abs(gapPctVal) >= 1.2 && slRiskPct < 1.15) {
    return {
      passed: false,
      reason: `SL_TOO_TIGHT: Gap ${gapPctVal >= 0 ? '+' : ''}${gapPctVal.toFixed(2)}% par SL sirf ${slRiskPct.toFixed(2)}% hai (opening noise whipsaw risk)`,
    };
  }

  // Anti-counter-trend guard 3: Avoid weak counter-trend gap-up spikes unless news conviction is top-tier (>= 8.0)
  if (trendAligned === false && dirGapPct >= 1.0 && call.score < 8.0) {
    return {
      passed: false,
      reason: `WEAK_TREND_TRAP: Downtrend stock me +${dirGapPct.toFixed(2)}% gap-up bounce par fade risk (score ${call.score.toFixed(1)} < 8.0)`,
    };
  }

  const rankScore = computeRankScoreV3({
    newsScore: call.score,
    volumeSurgeRatio: quote.volumeSurgeRatio ?? 0,
    side: call.side,
    preOpenGapPct: safety.preOpenGapPct ?? 0,
    realRR: levels.rr,
    sourceConfirmCount: call.sourceConfirmCount,
    aiConvictionScore: call.aiConvictionScore,
    aiReactionLabel: call.aiReactionLabel,
    trendAligned,
    ret5dPct: quote.ret5dPct ?? call.ret5dPct ?? null,
  });

  const rangeLabel =
    typeof levels.entryMin === 'number' && typeof levels.entryMax === 'number'
      ? `Entry Range ₹${levels.entryMin}–₹${levels.entryMax}`
      : `Entry ₹${levels.entry}`;

  return {
    passed: true,
    rankScore,
    lockedPatch: {
      status: 'PENDING',
      statusReason:
        params.stage === 'STAGE2'
          ? `09:14 Static Lock (${rangeLabel} · SL ₹${levels.sl} · Target ₹${levels.target})`
          : `09:16 Fallback Static Lock (${rangeLabel} · SL ₹${levels.sl} · Target ₹${levels.target})`,
      impactTag: safety.impactTag,
      tag: safety.liquidityTag,
      qtyMultiplier: safety.qtyMultiplier,
      entry: levels.entry,
      entryMin: levels.entryMin ?? levels.entry,
      entryMax: levels.entryMax ?? levels.entry,
      sl: levels.sl,
      target: levels.target,
      risk: levels.risk,
      rr: levels.rr,
      rankScore,
      ...(typeof trendAligned === 'boolean' ? { trendAligned } : {}),
      ...(typeof quote.ret5dPct === 'number' ? { ret5dPct: quote.ret5dPct } : {}),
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
    let funnelVerified = 0;
    let funnelScorePassed = 0;

    // On live runs, purge stale past-date unlocked WATCHLIST/DRAFT rows so old sessions never clutter the ledger
    if (!params.injectedNews) {
      const stalePastWatchlist = listAllCallsV3().filter(
        (c) =>
          c.source === 'MORNING' &&
          c.tradeDate < activeTradeDate &&
          (c.status === 'WATCHLIST' || c.status === 'DRAFT')
      );
      for (const stale of stalePastWatchlist) {
        moveUnlockedCallToRejectsV3(
          stale.id,
          'FALLBACK_0916',
          `Previous trade date (${stale.tradeDate}) unlocked watchlist auto-cleaned.`,
          nowUtcMs
        );
      }

      // Re-validate unlocked active-session WATCHLIST items against updated deterministic routine-filing filters
      const activeWatchlist = listAllCallsV3().filter(
        (c) =>
          c.source === 'MORNING' &&
          c.tradeDate === activeTradeDate &&
          (c.status === 'WATCHLIST' || c.status === 'DRAFT')
      );
      for (const existing of activeWatchlist) {
        const recheck = classifyVerifiedNewsV3({
          symbol: existing.symbol,
          headline: existing.newsTitle,
          summary: '',
          newsSource: existing.newsSource,
          newsUrl: existing.newsUrl,
          newsTime: existing.newsTime || nowIso,
        });
        if (!recheck.passed) {
          moveUnlockedCallToRejectsV3(
            existing.id,
            'NIGHT',
            recheck.rejectReason || 'Filtered out by updated routine/verified catalyst rule',
            nowUtcMs
          );
        }
      }
    }

    type NightQualifiedCandidate = {
      item: InjectedNewsItem;
      symbol: string;
      itemTradeDate: string;
      docId: string;
      storyHash: string;
      side: 'BUY' | 'SELL';
      category: NewsVerifiedCategory;
      breakdown: NewsScoreBreakdown;
      confirmedSources?: string[];
    };
    const qualifiedCandidates: NightQualifiedCandidate[] = [];
    const seenCandidateDocIds = new Set<string>();
    const seenCandidateHashes = new Set<string>();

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
      // On live RSS/filing ingestion, ignore older-date articles outside the active upcoming session window
      if (!params.injectedNews && itemTradeDate !== activeTradeDate) {
        continue;
      }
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

      funnelVerified += 1;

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

      funnelScorePassed += 1;

      const docId = makeNewsCallDocId(itemTradeDate, symbol, 'MORNING');
      const storyHash = buildStoryHash(symbol, item.title, cls.category);
      const existingCall = getCallByIdV3(docId);
      const isStorySeenBefore =
        seenCandidateHashes.has(storyHash) || listAllCallsV3().some((c) => c.storyHash === storyHash);

      // Multi-source confirmation: if another distinct trusted outlet reports the same WATCHLIST stock,
      // record the confirmation instead of losing the signal (boosts 09:14 Smart Reaction ranking).
      const cleanSourceName = item.source.trim().slice(0, 60);
      if (
        existingCall &&
        existingCall.status === 'WATCHLIST' &&
        existingCall.side === cls.side &&
        cleanSourceName
      ) {
        const existingSources =
          existingCall.confirmedSources && existingCall.confirmedSources.length > 0
            ? existingCall.confirmedSources
            : [existingCall.newsSource];
        const hasSameSource = existingSources.some(
          (s) => s.trim().toLowerCase() === cleanSourceName.toLowerCase()
        );
        if (!hasSameSource) {
          const nextSources = [...existingSources, cleanSourceName].slice(0, 6);
          const nextCount = nextSources.length;
          const boostedScore = Math.min(
            NEWS_DESK_CONFIG.SCORE_MAX_TOTAL,
            Number((existingCall.score + 0.3).toFixed(2))
          );
          upsertNewsCallV3({
            ...existingCall,
            score: boostedScore,
            sourceConfirmCount: nextCount,
            confirmedSources: nextSources,
            updatedAt: nowIso,
          });
        }
      }

      if (seenCandidateDocIds.has(docId) || existingCall || isStorySeenBefore) {
        // Also record multi-source confirmation on same-tick qualified candidate
        if (seenCandidateDocIds.has(docId) && cleanSourceName) {
          const prevQ = qualifiedCandidates.find((c) => c.docId === docId && c.side === cls.side);
          if (prevQ) {
            const list = prevQ.confirmedSources ?? [prevQ.item.source.trim().slice(0, 60)];
            if (!list.some((s) => s.toLowerCase() === cleanSourceName.toLowerCase())) {
              prevQ.confirmedSources = [...list, cleanSourceName].slice(0, 6);
            }
          }
        }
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

      seenCandidateDocIds.add(docId);
      seenCandidateHashes.add(storyHash);
      qualifiedCandidates.push({
        item,
        symbol,
        itemTradeDate,
        docId,
        storyHash,
        side: cls.side,
        category: cls.category,
        breakdown: scored.breakdown,
      });
    }

    // Batched Gemini AI reading & beneficiary verification (live runs only — unit tests remain deterministic)
    const existingUnverifiedWatchlist = !params.injectedNews
      ? listCallsForTradeDateV3(activeTradeDate).filter(
          (c) => c.status === 'WATCHLIST' && !c.aiVerified
        )
      : [];

    const aiBatchInputs: AiNewsCandidateInput[] = [];
    if (!params.injectedNews) {
      for (let idx = 0; idx < qualifiedCandidates.length; idx += 1) {
        const q = qualifiedCandidates[idx];
        aiBatchInputs.push({
          id: `new_${idx}`,
          symbol: q.symbol,
          companyName: q.item.companyName || q.symbol,
          title: q.item.title,
          summary: q.item.summary,
          source: q.item.source,
          ruleSide: q.side,
          ruleCategory: q.category,
        });
      }
      for (const ex of existingUnverifiedWatchlist) {
        aiBatchInputs.push({
          id: `existing_${ex.id}`,
          symbol: ex.symbol,
          companyName: ex.companyName || ex.symbol,
          title: ex.newsTitle,
          source: ex.newsSource,
          ruleSide: ex.side,
          ruleCategory: ex.category,
        });
      }
    }

    const aiReviews =
      aiBatchInputs.length > 0 ? await reviewNewsCandidatesWithAi(aiBatchInputs) : new Map();

    // Audit any existing unverified WATCHLIST calls (removes false beneficiaries like client-side mentions & upgrades Hinglish summary)
    for (const ex of existingUnverifiedWatchlist) {
      const rev = aiReviews.get(`existing_${ex.id}`);
      if (!rev) continue;
      if (!rev.keep || !rev.isCorrectBeneficiary || rev.direction === 'NEUTRAL') {
        moveUnlockedCallToRejectsV3(
          ex.id,
          'NIGHT',
          `AI_FILTER: ${rev.rejectReason}`,
          nowUtcMs
        );
        summary.rejected += 1;
        continue;
      }
      const nextSide = rev.direction === 'SELL' ? 'SELL' : 'BUY';
      const recheckSide = validateSideEligibilityV3(ex.symbol, nextSide);
      if (!recheckSide.passed) {
        moveUnlockedCallToRejectsV3(
          ex.id,
          'NIGHT',
          `AI_FILTER: ${recheckSide.rejectReason || 'SELL blocked on cash-only stock'}`,
          nowUtcMs
        );
        summary.rejected += 1;
        continue;
      }
      upsertNewsCallV3({
        ...ex,
        side: nextSide,
        aiVerified: true,
        aiSummaryHinglish: rev.hinglishSummary || ex.aiSummaryHinglish,
        aiReactionLabel: rev.expectedReaction,
        aiConvictionScore: rev.reactionConviction,
        ...(rev.reactionReasonHinglish ? { aiReactionNote: rev.reactionReasonHinglish } : {}),
        updatedAt: nowIso,
      });
    }

    for (let idx = 0; idx < qualifiedCandidates.length; idx += 1) {
      const q = qualifiedCandidates[idx];
      const { item, symbol, itemTradeDate, docId, storyHash, category, breakdown } = q;
      let finalSide = q.side;
      let aiSummaryHinglish: string | undefined;
      let aiVerified: boolean | undefined;
      let aiReactionLabel: NewsIntradayCall['aiReactionLabel'];
      let aiConvictionScore: number | undefined;
      let aiReactionNote: string | undefined;

      const rev = aiReviews.get(`new_${idx}`);
      if (rev) {
        if (!rev.keep || !rev.isCorrectBeneficiary || rev.direction === 'NEUTRAL') {
          logRejectV3({
            tradeDate: itemTradeDate,
            symbol,
            source: 'MORNING',
            stage: 'NIGHT',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: `AI_FILTER: ${rev.rejectReason}`,
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }
        finalSide = rev.direction === 'SELL' ? 'SELL' : 'BUY';
        const aiSideGate = validateSideEligibilityV3(symbol, finalSide);
        if (!aiSideGate.passed) {
          logRejectV3({
            tradeDate: itemTradeDate,
            symbol,
            source: 'MORNING',
            stage: 'NIGHT',
            newsTitle: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            reason: `AI_FILTER: ${aiSideGate.rejectReason || 'SELL blocked on cash-only stock'}`,
            nowUtcMs,
          });
          summary.rejected += 1;
          continue;
        }
        aiSummaryHinglish = rev.hinglishSummary || undefined;
        aiVerified = true;
        aiReactionLabel = rev.expectedReaction;
        aiConvictionScore = rev.reactionConviction;
        aiReactionNote = rev.reactionReasonHinglish || undefined;
      }

      // Populate real last-close / CMP stock price for WATCHLIST display (zero mock/fake values)
      let watchlistLtp: number | null = null;
      const injectedQuote = params.injectedQuotes?.[symbol];
      if (injectedQuote && typeof injectedQuote.ltp === 'number' && Number.isFinite(injectedQuote.ltp) && injectedQuote.ltp > 0) {
        watchlistLtp = injectedQuote.ltp;
      } else if (!params.injectedNews && !params.injectedQuotes) {
        try {
          const quickChart = await fetchYahooChartRaw(`${symbol}.NS`, '5d', '1d');
          const regPrice = Number(quickChart?.meta?.regularMarketPrice);
          if (Number.isFinite(regPrice) && regPrice > 0) {
            watchlistLtp = Math.round(regPrice * 100) / 100;
          } else if (quickChart?.quote?.close) {
            for (let ci = quickChart.quote.close.length - 1; ci >= 0; ci -= 1) {
              const cVal = quickChart.quote.close[ci];
              if (typeof cVal === 'number' && Number.isFinite(cVal) && cVal > 0) {
                watchlistLtp = Math.round(cVal * 100) / 100;
                break;
              }
            }
          }
        } catch {
          watchlistLtp = null;
        }
      }

      const confirmedSources =
        q.confirmedSources && q.confirmedSources.length > 0
          ? q.confirmedSources
          : [item.source.trim().slice(0, 60)];
      const sourceConfirmCount = confirmedSources.length;
      const adjustedScore =
        sourceConfirmCount > 1
          ? Math.min(
              NEWS_DESK_CONFIG.SCORE_MAX_TOTAL,
              Number((breakdown.total + (sourceConfirmCount - 1) * 0.3).toFixed(2))
            )
          : breakdown.total;

      const universeSector = getOfficialNifty500Map().get(symbol)?.sector;
      const watchlistCall: NewsIntradayCall = {
        id: docId,
        tradeDate: itemTradeDate,
        symbol,
        companyName: item.companyName || symbol,
        exchange: item.exchange || 'NSE',
        ...(universeSector ? { sector: universeSector } : {}),
        side: finalSide,
        category,
        newsTitle: item.title.trim().slice(0, 300),
        newsSource: item.source.trim().slice(0, 100),
        newsUrl: item.url || undefined,
        ...(aiSummaryHinglish ? { aiSummaryHinglish } : {}),
        ...(aiVerified ? { aiVerified } : {}),
        sourceConfirmCount,
        confirmedSources,
        ...(aiReactionLabel ? { aiReactionLabel } : {}),
        ...(typeof aiConvictionScore === 'number' ? { aiConvictionScore } : {}),
        ...(aiReactionNote ? { aiReactionNote } : {}),
        newsTime: item.newsTimeIso,
        filterTime: nowIso,
        score: adjustedScore,
        scoreBreakdown: breakdown,
        impactTag: 'PENDING_CHECK',
        entry: null,
        entryMin: null,
        entryMax: null,
        sl: null,
        target: null,
        risk: null,
        rr: null,
        prevClose: watchlistLtp,
        liveLtp: watchlistLtp,
        tag: 'LIQUID',
        qtyMultiplier: 1,
        status: 'WATCHLIST',
        statusReason: `Watchlist me added — 09:14 IST par Top ${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} Final Static List (Entry Range, SL, Target) lock hogi.`,
        rank: NEWS_DESK_CONFIG.WATCHLIST_RANK,
        rankScore: 0,
        source: 'MORNING',
        storyHash,
        createdAt: nowIso,
        expiresAt: computeExpiresAt90Days(nowUtcMs),
        updatedAt: nowIso,
      };

      upsertNewsCallV3(watchlistCall);
      summary.ingested += 1;
    }

    // Backfill real CMP on any existing WATCHLIST calls for activeTradeDate that still lack liveLtp
    if (!params.injectedNews && !params.injectedQuotes) {
      const existingWatchlistMissingLtp = listCallsForTradeDateV3(activeTradeDate).filter(
        (c) =>
          c.status === 'WATCHLIST' &&
          (typeof c.liveLtp !== 'number' || !Number.isFinite(c.liveLtp) || c.liveLtp <= 0)
      );
      await Promise.all(
        existingWatchlistMissingLtp.slice(0, 15).map(async (existing) => {
          try {
            const quickChart = await fetchYahooChartRaw(`${existing.symbol}.NS`, '5d', '1d');
            const regPrice = Number(quickChart?.meta?.regularMarketPrice);
            let livePrice: number | null =
              Number.isFinite(regPrice) && regPrice > 0 ? Math.round(regPrice * 100) / 100 : null;
            if (livePrice === null && quickChart?.quote?.close) {
              for (let ci = quickChart.quote.close.length - 1; ci >= 0; ci -= 1) {
                const cVal = quickChart.quote.close[ci];
                if (typeof cVal === 'number' && Number.isFinite(cVal) && cVal > 0) {
                  livePrice = Math.round(cVal * 100) / 100;
                  break;
                }
              }
            }
            if (livePrice !== null) {
              upsertNewsCallV3({
                ...existing,
                prevClose: existing.prevClose ?? livePrice,
                liveLtp: livePrice,
                updatedAt: nowIso,
              });
            }
          } catch {
            // Non-fatal quote refresh miss
          }
        })
      );
    }

    notes.push(`Night ingest completed: ${summary.ingested} WATCHLIST, ${summary.rejected} rejected.`);
    recordNewsPipelineTelemetryV1({
      tradeDate: activeTradeDate,
      nowUtcMs,
      isIngestRun: true,
      fetched: feed.length,
      verified: funnelVerified,
      scorePassed: funnelScorePassed,
    });
    recordDebugCounterDeltaV2({
      tradeDate: activeTradeDate,
      nowUtcMs,
      newsAayiDelta: feed.length,
      callBaniDelta: summary.ingested,
    });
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

    // Cold-start overnight backfill: if server slept through 15:30–08:45 IST and zero ingest ran
    // for today's tradeDate yet, run NIGHT_INGEST once (strictly bounded to prevDay 15:30 -> today 08:45 IST).
    if (!params.injectedNews && !params.injectedQuotes && !hasIngestedForTradeDateV3(tradeDate)) {
      const backfill = await runNewsTickV3({ mode: 'NIGHT_INGEST', nowUtcMs });
      summary.ingested += backfill.summary.ingested;
      summary.rejected += backfill.summary.rejected;
      notes.push(
        `Cold-start overnight backfill (PRE_OPEN): ingested ${backfill.summary.ingested} morning candidate(s) for ${tradeDate}.`
      );
    }

    const morningCalls = listCallsForTradeDateV3(tradeDate, 'MORNING');

    // Stage 1 (08:45–09:10): Shortlist top 15 -> DRAFT (UI hidden). Levels MUST stay null before 09:12!
    if (m <= NEWS_DESK_CONFIG.STAGE1_DRAFT_END_MIN) {
      // Final live AI verification sweep before 09:12 lock so zero unverified calls enter Stage 2
      if (!params.injectedNews && !params.injectedQuotes && isAiNewsFilterAvailable()) {
        const unverifiedStage1 = morningCalls.filter(
          (c) => (c.status === 'WATCHLIST' || c.status === 'DRAFT') && !c.aiVerified
        );
        if (unverifiedStage1.length > 0) {
          const s1Reviews = await reviewNewsCandidatesWithAi(
            unverifiedStage1.map((u) => ({
              id: u.id,
              symbol: u.symbol,
              companyName: u.companyName || u.symbol,
              title: u.newsTitle,
              source: u.newsSource,
              ruleSide: u.side,
              ruleCategory: u.category,
            }))
          );
          for (const u of unverifiedStage1) {
            const rev = s1Reviews.get(u.id);
            if (!rev) continue;
            if (!rev.keep || !rev.isCorrectBeneficiary || rev.direction === 'NEUTRAL') {
              moveUnlockedCallToRejectsV3(u.id, 'STAGE1', `AI_FILTER: ${rev.rejectReason}`, nowUtcMs);
              summary.rejected += 1;
              continue;
            }
            const nextSide = rev.direction === 'SELL' ? 'SELL' : 'BUY';
            const sideCheck = validateSideEligibilityV3(u.symbol, nextSide);
            if (!sideCheck.passed) {
              moveUnlockedCallToRejectsV3(
                u.id,
                'STAGE1',
                `AI_FILTER: ${sideCheck.rejectReason || 'SELL blocked on cash-only stock'}`,
                nowUtcMs
              );
              summary.rejected += 1;
              continue;
            }
            upsertNewsCallV3({
              ...u,
              side: nextSide,
              aiVerified: true,
              aiSummaryHinglish: rev.hinglishSummary || u.aiSummaryHinglish,
              aiReactionLabel: rev.expectedReaction,
              aiConvictionScore: rev.reactionConviction,
              ...(rev.reactionReasonHinglish ? { aiReactionNote: rev.reactionReasonHinglish } : {}),
              updatedAt: nowIso,
            });
          }
        }
      }

      const freshMorningStage1 = listCallsForTradeDateV3(tradeDate, 'MORNING');
      const smartStage1Priority = (c: NewsIntradayCall): number => {
        const srcBonus = Math.min(1.8, Math.max(0, ((c.sourceConfirmCount ?? 1) - 1) * 0.6));
        const convBonus =
          typeof c.aiConvictionScore === 'number' ? (c.aiConvictionScore - 6) * 0.45 : 0;
        const reactBonus = c.aiReactionLabel === 'STRONG_FOLLOW_THROUGH' ? 1.2 : 0;
        return c.score + srcBonus + convBonus + reactBonus;
      };
      const candidates = freshMorningStage1
        .filter((c) => c.status === 'WATCHLIST' || c.status === 'DRAFT')
        .sort((a, b) => {
          const pa = smartStage1Priority(a);
          const pb = smartStage1Priority(b);
          if (pb !== pa) return pb - pa;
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

      let stage2LiquidityPassed = 0;
      let stage2PricedInPassed = 0;

      // Strict Stage 2 AI safety gate on live runs: verify any still-unverified draft before 09:12 lock
      if (!params.injectedNews && !params.injectedQuotes && isAiNewsFilterAvailable()) {
        const unverifiedDrafts = drafts.filter((d) => !d.aiVerified);
        if (unverifiedDrafts.length > 0) {
          const s2Reviews = await reviewNewsCandidatesWithAi(
            unverifiedDrafts.map((u) => ({
              id: u.id,
              symbol: u.symbol,
              companyName: u.companyName || u.symbol,
              title: u.newsTitle,
              source: u.newsSource,
              ruleSide: u.side,
              ruleCategory: u.category,
            }))
          );
          for (const u of unverifiedDrafts) {
            const rev = s2Reviews.get(u.id);
            if (!rev) {
              // If Gemini AI is temporarily unavailable or rate-limited (429/503), continue with strict deterministic filters
              notes.push(`${u.symbol}: AI review unavailable (quota/network) — proceeding with deterministic 09:14 guards.`);
              continue;
            }
            if (!rev.keep || !rev.isCorrectBeneficiary || rev.direction === 'NEUTRAL') {
              moveUnlockedCallToRejectsV3(u.id, 'STAGE2', `AI_FILTER: ${rev.rejectReason}`, nowUtcMs);
              summary.rejected += 1;
              continue;
            }
            const nextSide = rev.direction === 'SELL' ? 'SELL' : 'BUY';
            const sideCheck = validateSideEligibilityV3(u.symbol, nextSide);
            if (!sideCheck.passed) {
              moveUnlockedCallToRejectsV3(
                u.id,
                'STAGE2',
                `AI_FILTER: ${sideCheck.rejectReason || 'SELL blocked on cash-only stock'}`,
                nowUtcMs
              );
              summary.rejected += 1;
              continue;
            }
            upsertNewsCallV3({
              ...u,
              side: nextSide,
              aiVerified: true,
              aiSummaryHinglish: rev.hinglishSummary || u.aiSummaryHinglish,
              aiReactionLabel: rev.expectedReaction,
              aiConvictionScore: rev.reactionConviction,
              ...(rev.reactionReasonHinglish ? { aiReactionNote: rev.reactionReasonHinglish } : {}),
              updatedAt: nowIso,
            });
          }
          drafts = listCallsForTradeDateV3(tradeDate, 'MORNING').filter((c) => c.status === 'DRAFT');
        }
      }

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
          if (
            typeof quote.dailyTurnoverCr === 'number' &&
            quote.dailyTurnoverCr >= NEWS_DESK_CONFIG.MIN_TURNOVER_SKIP_CR &&
            !/^DATA_MISSING:|^SKIP: Missing required|Daily turnover/i.test(evalRes.reason)
          ) {
            stage2LiquidityPassed += 1;
          }
          moveUnlockedCallToRejectsV3(draft.id, 'STAGE2', evalRes.reason, nowUtcMs);
          summary.rejected += 1;
          summary.cleanedToRejects += 1;
          continue;
        }
        stage2LiquidityPassed += 1;
        stage2PricedInPassed += 1;
        passing.push({
          call: draft,
          lockedPatch: evalRes.lockedPatch,
          rankScore: evalRes.rankScore,
        });
      }

      passing.sort((a, b) => b.rankScore - a.rankScore);

      // Enforce Final 09:14 Static Top-4 cap AND Max 2 per sector in strict Smart Rank order
      const universeMapStage2 = getOfficialNifty500Map();
      const sectorCountStage2 = new Map<string, number>();
      for (const existing of alreadyLocked) {
        const sec = (existing.sector || universeMapStage2.get(existing.symbol)?.sector || '').trim().toUpperCase();
        if (sec) sectorCountStage2.set(sec, (sectorCountStage2.get(sec) || 0) + 1);
      }

      const toLock: typeof passing = [];
      const overflow: Array<{ item: (typeof passing)[number]; reason: string }> = [];
      for (const item of passing) {
        if (toLock.length >= remainingSlots) {
          overflow.push({
            item,
            reason: `Ranked outside Final 09:14 Top-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} static list cap`,
          });
          continue;
        }
        const sec = (item.call.sector || universeMapStage2.get(item.call.symbol)?.sector || '').trim().toUpperCase();
        if (sec && (sectorCountStage2.get(sec) || 0) >= NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR) {
          overflow.push({
            item,
            reason: `Sector cap reached (${sec}: max ${NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR} in 09:14 Final Top-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED})`,
          });
          continue;
        }
        toLock.push(item);
        if (sec) sectorCountStage2.set(sec, (sectorCountStage2.get(sec) || 0) + 1);
      }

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
        moveUnlockedCallToRejectsV3(extra.item.call.id, 'STAGE2', extra.reason, nowUtcMs);
        summary.rejected += 1;
        summary.cleanedToRejects += 1;
      }

      notes.push(
        `Stage 2 (09:12–09:14): locked ${summary.locked} PENDING call(s), rejected ${summary.rejected}.`
      );
      recordNewsPipelineTelemetryV1({
        tradeDate,
        nowUtcMs,
        isIngestRun: true,
        pricedInPassed: stage2PricedInPassed,
        liquidityPassed: stage2LiquidityPassed,
      });
      if (summary.locked > 0) {
        recordDebugCounterDeltaV2({
          tradeDate,
          nowUtcMs,
          callBaniDelta: summary.locked,
        });
      }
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
      .filter((c) => c.status === 'DRAFT' || c.status === 'WATCHLIST')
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
      const universeMapFb = getOfficialNifty500Map();
      const sectorCountFb = new Map<string, number>();
      for (const existing of alreadyLocked) {
        const sec = (existing.sector || universeMapFb.get(existing.symbol)?.sector || '').trim().toUpperCase();
        if (sec) sectorCountFb.set(sec, (sectorCountFb.get(sec) || 0) + 1);
      }

      let fbLocked = 0;
      for (const item of fallbackCandidates) {
        const sec = (item.call.sector || universeMapFb.get(item.call.symbol)?.sector || '').trim().toUpperCase();
        if (fbLocked >= slotsLeft) {
          moveUnlockedCallToRejectsV3(
            item.call.id,
            'FALLBACK_0916',
            `Exceeded morning top-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} static lock cap at 09:16 fallback`,
            nowUtcMs
          );
          summary.rejected += 1;
          summary.cleanedToRejects += 1;
          continue;
        }
        if (sec && (sectorCountFb.get(sec) || 0) >= NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR) {
          moveUnlockedCallToRejectsV3(
            item.call.id,
            'FALLBACK_0916',
            `Sector cap reached (${sec}: max ${NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR}) at 09:16 fallback`,
            nowUtcMs
          );
          summary.rejected += 1;
          summary.cleanedToRejects += 1;
          continue;
        }
        upsertNewsCallV3({
          ...item.call,
          ...item.lockedPatch,
          rank: nextRank,
          updatedAt: nowIso,
        });
        if (sec) sectorCountFb.set(sec, (sectorCountFb.get(sec) || 0) + 1);
        nextRank += 1;
        fbLocked += 1;
        summary.fallbackLocked += 1;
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

    // Cold-start overnight backfill: if server slept through 15:30–09:14 IST and zero overnight ingest
    // ran for today's tradeDate yet, backfill the strict overnight window (prevDay 15:30 -> today 08:45 IST)
    // once before running the fixed-09:15-open recovery lock below.
    if (
      !params.injectedNews &&
      !params.injectedQuotes &&
      m < NEWS_DESK_CONFIG.HARD_EXIT_MIN - 5 &&
      !hasIngestedForTradeDateV3(tradeDate)
    ) {
      const backfill = await runNewsTickV3({ mode: 'NIGHT_INGEST', nowUtcMs });
      summary.ingested += backfill.summary.ingested;
      summary.rejected += backfill.summary.rejected;
      notes.push(
        `Cold-start overnight backfill (MARKET): ingested ${backfill.summary.ingested} morning candidate(s) for ${tradeDate}.`
      );
    }

    // Cold-start / 09:15 confirmed-open fallback recovery:
    // If any overnight/deferred WATCHLIST or DRAFT candidates remain during live market hours
    // (either because server slept through 09:12–09:14 OR because NSE pre-open feed was delayed
    // for a stock like APLAPOLLO) and Final Top-4 still has open slots, lock them cleanly using
    // today's fixed 09:15 NSE open (never live moving LTP).
    const alreadyLockedToday = listCallsForTradeDateV3(tradeDate, 'MORNING').filter(
      (c) => c.status !== 'WATCHLIST' && c.status !== 'DRAFT'
    );
    const todayUnlockedCandidates = listCallsForTradeDateV3(tradeDate, 'MORNING').filter(
      (c) => c.status === 'WATCHLIST' || c.status === 'DRAFT'
    );
    const remainingSlotsRec = Math.max(
      0,
      NEWS_DESK_CONFIG.MORNING_MAX_LOCKED - alreadyLockedToday.length
    );
    const canRecoverQuotes =
      !params.injectedQuotes ||
      todayUnlockedCandidates.some((c) => Boolean(params.injectedQuotes?.[c.symbol]));

    // During 09:15–09:19 IST on live runs, Yahoo/NSE 09:15 open & Nifty gap can take 15–90s to settle.
    // Never delete today's deferred candidates to rejects during this 5-minute grace window if their
    // 09:15 open quote or Nifty regime hasn't published yet — retry cleanly on the next 1m tick!
    const isLiveOpenGraceWindow =
      !params.injectedQuotes &&
      m >= NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN &&
      m < NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN + 5;
    let deferredForLiveOpenFeed = false;

    if (
      remainingSlotsRec > 0 &&
      todayUnlockedCandidates.length > 0 &&
      m < NEWS_DESK_CONFIG.HARD_EXIT_MIN - 5 &&
      canRecoverQuotes
    ) {
      const recoveryRegime = await resolveMarketRegime(params.injectedMarketRegime, nowUtcMs);
      setMarketRegimeSnapshotV3(buildMarketRegimeSnapshot(recoveryRegime, nowUtcMs));

      const regimeReady =
        recoveryRegime.niftyGapPct !== null && recoveryRegime.indiaVix !== null;

      if (!regimeReady && isLiveOpenGraceWindow) {
        deferredForLiveOpenFeed = true;
        notes.push(
          '09:15–09:19 grace: Nifty 09:15 open gap / India VIX still settling — keeping deferred morning candidates for 1m retry.'
        );
      } else {
        const asmGsmSymbols = params.injectedQuotes
          ? undefined
          : (await fetchNseAsmGsmSymbols()).symbols;

        let recoveryDrafts = [...todayUnlockedCandidates]
          .sort((a, b) => b.score - a.score)
          .slice(0, NEWS_DESK_CONFIG.STAGE1_MAX_DRAFTS);

        // AI verify any unverified candidates before recovery lock (live runs only)
        if (!params.injectedNews && !params.injectedQuotes && isAiNewsFilterAvailable()) {
          const unverified = recoveryDrafts.filter((d) => !d.aiVerified);
          if (unverified.length > 0) {
            const reviews = await reviewNewsCandidatesWithAi(
              unverified.map((u) => ({
                id: u.id,
                symbol: u.symbol,
                companyName: u.companyName || u.symbol,
                title: u.newsTitle,
                source: u.newsSource,
                ruleSide: u.side,
                ruleCategory: u.category,
              }))
            );
            for (const u of unverified) {
              const rev = reviews.get(u.id);
              if (!rev) continue;
              if (!rev.keep || !rev.isCorrectBeneficiary || rev.direction === 'NEUTRAL') {
                moveUnlockedCallToRejectsV3(u.id, 'STAGE2', `AI_FILTER: ${rev.rejectReason}`, nowUtcMs);
                summary.rejected += 1;
                continue;
              }
              const nextSide = rev.direction === 'SELL' ? 'SELL' : 'BUY';
              const sideCheck = validateSideEligibilityV3(u.symbol, nextSide);
              if (!sideCheck.passed) {
                moveUnlockedCallToRejectsV3(
                  u.id,
                  'STAGE2',
                  `AI_FILTER: ${sideCheck.rejectReason || 'SELL blocked on cash-only stock'}`,
                  nowUtcMs
                );
                summary.rejected += 1;
                continue;
              }
              upsertNewsCallV3({
                ...u,
                side: nextSide,
                aiVerified: true,
                aiSummaryHinglish: rev.hinglishSummary || u.aiSummaryHinglish,
                aiReactionLabel: rev.expectedReaction,
                aiConvictionScore: rev.reactionConviction,
                ...(rev.reactionReasonHinglish ? { aiReactionNote: rev.reactionReasonHinglish } : {}),
                updatedAt: nowIso,
              });
            }
            recoveryDrafts = listCallsForTradeDateV3(tradeDate, 'MORNING')
              .filter((c) => c.status === 'WATCHLIST' || c.status === 'DRAFT')
              .sort((a, b) => b.score - a.score)
              .slice(0, NEWS_DESK_CONFIG.STAGE1_MAX_DRAFTS);
          }
        }

        const recoveryPassing: Array<{
          call: NewsIntradayCall;
          lockedPatch: Partial<NewsIntradayCall>;
          rankScore: number;
        }> = [];

        for (const cand of recoveryDrafts) {
          const quote = await resolveQuoteForSymbol(cand.symbol, params.injectedQuotes, {
            nowUtcMs,
            isPreOpenWindow: false,
            asmGsmSymbols,
          });
          // Strictly use fixed 09:15 official open (NEVER fall back to live moving LTP during market hours!)
          const refPrice = quote?.open0915Price ?? null;
          if (!quote || refPrice === null || !Number.isFinite(refPrice) || refPrice <= 0) {
            if (isLiveOpenGraceWindow) {
              deferredForLiveOpenFeed = true;
              notes.push(
                `${cand.symbol}: 09:15 open price not published yet during 09:15–09:19 grace — retrying next minute.`
              );
            }
            continue;
          }
          const evalRes = tryLockSingleCandidate({
            call: cand,
            quote,
            referencePrice: refPrice,
            marketRegime: recoveryRegime,
            stage: 'STAGE2',
            nowUtcMs,
          });
          if (!evalRes.passed) {
            moveUnlockedCallToRejectsV3(cand.id, 'STAGE2', evalRes.reason, nowUtcMs);
            summary.rejected += 1;
            summary.cleanedToRejects += 1;
            continue;
          }
          recoveryPassing.push({
            call: cand,
            lockedPatch: evalRes.lockedPatch,
            rankScore: evalRes.rankScore,
          });
        }

        recoveryPassing.sort((a, b) => b.rankScore - a.rankScore);
        const universeMapRec = getOfficialNifty500Map();
        const sectorCountRec = new Map<string, number>();
        for (const existing of alreadyLockedToday) {
          const sec = (
            existing.sector ||
            universeMapRec.get(existing.symbol)?.sector ||
            ''
          )
            .trim()
            .toUpperCase();
          if (sec) sectorCountRec.set(sec, (sectorCountRec.get(sec) || 0) + 1);
        }
        let recRank = alreadyLockedToday.length + 1;
        for (const item of recoveryPassing) {
          if (recRank > NEWS_DESK_CONFIG.MORNING_MAX_LOCKED) {
            moveUnlockedCallToRejectsV3(
              item.call.id,
              'STAGE2',
              `Ranked outside Final 09:14 Top-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} static list cap`,
              nowUtcMs
            );
            summary.rejected += 1;
            summary.cleanedToRejects += 1;
            continue;
          }
          const sec = (
            item.call.sector ||
            universeMapRec.get(item.call.symbol)?.sector ||
            ''
          )
            .trim()
            .toUpperCase();
          if (sec && (sectorCountRec.get(sec) || 0) >= NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR) {
            moveUnlockedCallToRejectsV3(
              item.call.id,
              'STAGE2',
              `Sector cap reached (${sec}: max ${NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR} in 09:14 Final Top-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED})`,
              nowUtcMs
            );
            summary.rejected += 1;
            summary.cleanedToRejects += 1;
            continue;
          }
          upsertNewsCallV3({
            ...item.call,
            ...item.lockedPatch,
            rank: recRank,
            updatedAt: nowIso,
          });
          if (sec) sectorCountRec.set(sec, (sectorCountRec.get(sec) || 0) + 1);
          recRank += 1;
          summary.locked += 1;
        }

        if (summary.locked > 0) {
          notes.push(
            `Cold-start / 09:15 fallback recovery: locked ${summary.locked} Final Top-${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} static call(s) using today's 09:15 NSE open.`
          );
        }
      }
    }

    // Safeguard cleanup: move any leftover unlocked WATCHLIST/DRAFT calls to news_rejects so cards
    // never stay stuck showing Entry/SL/Target "Pending" all day — EXCEPT preserve today's candidates
    // during the 09:15–09:19 live open grace window while Yahoo/NSE 09:15 open quotes are settling!
    const lockedCountAfterRecovery = listCallsForTradeDateV3(tradeDate, 'MORNING').filter(
      (c) => c.status !== 'WATCHLIST' && c.status !== 'DRAFT'
    ).length;
    const preserveTodayForGrace =
      isLiveOpenGraceWindow &&
      deferredForLiveOpenFeed &&
      lockedCountAfterRecovery < NEWS_DESK_CONFIG.MORNING_MAX_LOCKED;

    const missedPreOpenStragglers = listAllCallsV3().filter(
      (c) =>
        c.source === 'MORNING' &&
        (preserveTodayForGrace ? c.tradeDate < tradeDate : c.tradeDate <= tradeDate) &&
        (c.status === 'WATCHLIST' || c.status === 'DRAFT')
    );
    for (const s of missedPreOpenStragglers) {
      const missedReason =
        s.tradeDate === tradeDate
          ? '09:12–09:16 pre-open lock window miss hui (server sleep tha) — late entry blocked (v3.2).'
          : `Previous trade date (${s.tradeDate}) unlocked watchlist auto-cleaned.`;
      moveUnlockedCallToRejectsV3(s.id, 'FALLBACK_0916', missedReason, nowUtcMs);
      summary.cleanedToRejects += 1;
      summary.rejected += 1;
    }
    if (missedPreOpenStragglers.length > 0) {
      notes.push(
        `Cleaned ${missedPreOpenStragglers.length} unlocked WATCHLIST/DRAFT call(s) whose 09:12–09:16 lock window elapsed.`
      );
    }

    // Refresh market regime snapshot during live market if 09:12 check never ran today
    const existingRegime = getMarketRegimeSnapshotV3();
    const regimeCheckedDate = existingRegime?.checkedAt
      ? getIstClock(Date.parse(existingRegime.checkedAt)).dateIso
      : '';
    if (
      regimeCheckedDate !== tradeDate &&
      (params.injectedMarketRegime || (!params.injectedQuotes && !params.injected5mBars))
    ) {
      const liveRegime = await resolveMarketRegime(params.injectedMarketRegime, nowUtcMs);
      if (liveRegime.niftyGapPct !== null || liveRegime.indiaVix !== null) {
        setMarketRegimeSnapshotV3(buildMarketRegimeSnapshot(liveRegime, nowUtcMs));
      }
    }

    // Step A (v3.2): Single-shot 09:20:00 IST entry check with rank-ordered day risk caps + post-fill monitoring
    const todayAllCalls = listCallsForTradeDateV3(tradeDate);
    const pendingCalls = todayAllCalls
      .filter((c) => c.status === 'PENDING')
      .sort((a, b) => a.rank - b.rank || b.score - a.score);
    const triggeredCalls = todayAllCalls.filter((c) => c.status === 'TRIGGERED');
    const alreadyFilledToday = todayAllCalls
      .filter(
        (c) =>
          c.status === 'TRIGGERED' ||
          c.status === 'TARGET_HIT' ||
          c.status === 'SL_HIT' ||
          c.status === 'CLOSED_1515'
      )
      .map((c) => ({
        sector: c.sector || getOfficialNifty500Map().get(c.symbol)?.sector || null,
        qtyMultiplier: c.qtyMultiplier,
      }));

    if (pendingCalls.length > 0) {
      const universeMap = getOfficialNifty500Map();
      const pendingCandidates: DayCapCandidateInputV32[] = [];
      const pendingLtpById = new Map<string, number>();
      const pendingBarsById = new Map<string, Intraday5mIntervalBar[]>();

      for (const call of pendingCalls) {
        const bars5m = await resolve5mBarsForSymbol(call.symbol, params.injected5mBars);
        pendingBarsById.set(call.id, bars5m);
        const quote = await resolveQuoteForSymbol(call.symbol, params.injectedQuotes, {
          nowUtcMs,
          isPreOpenWindow: false,
        });
        const ltp = quote?.ltp ?? (bars5m.length > 0 ? bars5m[bars5m.length - 1].close : null);
        if (typeof ltp === 'number' && Number.isFinite(ltp) && ltp > 0) {
          pendingLtpById.set(call.id, ltp);
        }

        const entryResult = evaluateSingleShotEntry0920V32({
          call,
          nowUtcMs,
          interval5mBars: bars5m,
          ltp,
          isCircuitLocked: quote?.isCircuitLocked,
          dayHigh: quote?.dayHigh ?? null,
          dayLow: quote?.dayLow ?? null,
          prevClose: quote?.prevClose ?? call.prevClose,
        });

        pendingCandidates.push({
          call,
          sector: call.sector || universeMap.get(call.symbol)?.sector || null,
          entryResult,
        });
      }

      const cappedResults = apply0920DayRiskCapsV32({
        candidates: pendingCandidates,
        alreadyFilledToday,
        nowUtcMs,
      });

      for (const { call, step } of cappedResults) {
        const ltp = pendingLtpById.get(call.id) ?? null;
        const bars5m = pendingBarsById.get(call.id) ?? [];
        const resolvedSector = call.sector || universeMap.get(call.symbol)?.sector;

        // If newly TRIGGERED inside Static Entry Range, immediately evaluate post-trigger bars on this tick
        // so same-bar/subsequent SL, Target, or 15:15 exit resolves without delay.
        let finalStep = step;
        if (step.status === 'TRIGGERED') {
          const triggeredCandidate: NewsIntradayCall = {
            ...call,
            ...(resolvedSector ? { sector: resolvedSector } : {}),
            status: 'TRIGGERED',
            statusReason: step.statusReason ?? call.statusReason,
            triggeredAt: step.triggeredAt ?? call.triggeredAt,
            triggerPrice: step.triggerPrice ?? call.triggerPrice,
            liveLtp: typeof ltp === 'number' && Number.isFinite(ltp) && ltp > 0 ? ltp : call.liveLtp,
          };
          const postStep = evaluateIntradayExecutionStepV3({
            call: triggeredCandidate,
            nowUtcMs,
            interval5mBars: bars5m,
            ltp,
          });
          if (postStep.status !== 'TRIGGERED') {
            finalStep = {
              ...step,
              ...postStep,
              triggeredAt: step.triggeredAt ?? postStep.triggeredAt,
              triggerPrice: step.triggerPrice ?? postStep.triggerPrice,
            };
          }
        }

        const changed =
          finalStep.status !== call.status ||
          finalStep.triggeredAt !== call.triggeredAt ||
          finalStep.exitTime !== call.exitTime;
        const ltpChanged =
          typeof ltp === 'number' &&
          Number.isFinite(ltp) &&
          ltp > 0 &&
          ltp !== call.liveLtp;

        if (changed || ltpChanged) {
          // Static 09:14 Lock Guarantee: preserve immutable entry/entryMin/entryMax/sl/target/risk/rr
          upsertNewsCallV3({
            ...call,
            ...(resolvedSector ? { sector: resolvedSector } : {}),
            status: finalStep.status,
            statusReason: finalStep.statusReason ?? call.statusReason,
            triggeredAt: finalStep.triggeredAt ?? call.triggeredAt,
            triggerPrice: finalStep.triggerPrice ?? call.triggerPrice,
            liveLtp: typeof ltp === 'number' && Number.isFinite(ltp) && ltp > 0 ? ltp : call.liveLtp,
            exitTime: finalStep.exitTime ?? call.exitTime,
            exitPrice: finalStep.exitPrice ?? call.exitPrice,
            grossR: finalStep.grossR ?? call.grossR,
            netR: finalStep.netR ?? call.netR,
            outcome: finalStep.outcome ?? call.outcome,
            updatedAt: nowIso,
          });
          if (changed) {
            summary.updatedExecution += 1;
            if (
              finalStep.status === 'TRIGGERED' ||
              finalStep.status === 'TARGET_HIT' ||
              finalStep.status === 'SL_HIT' ||
              finalStep.status === 'CLOSED_1515'
            ) {
              recordDebugCounterDeltaV2({ tradeDate, nowUtcMs, entryHuiDelta: 1 });
            } else if (SKIP_NEWS_STATUSES_V32.has(finalStep.status)) {
              recordWaitItemV2({
                tradeDate: call.tradeDate,
                symbol: call.symbol,
                companyName: call.companyName,
                side: call.side,
                news: call.newsTitle,
                newsSource: call.newsSource,
                newsTime: call.newsTime,
                filterTime: call.filterTime,
                stage: 'ENTRY_WINDOW',
                rawReason: finalStep.statusReason || finalStep.status,
                score: call.score,
                nowUtcMs,
              });
            }
          }
        }
      }
    }

    for (const call of triggeredCalls) {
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

    // Step B: Live News Scanner (v3.2: disabled via LIVE_NEWS_ENABLED=false)
    if (
      NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED &&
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
          recordWaitItemV2({
            tradeDate,
            symbol,
            companyName: item.companyName || symbol,
            side: cls.side,
            news: item.title,
            newsSource: item.source,
            newsTime: item.newsTimeIso,
            filterTime: nowIso,
            stage: 'LIVE',
            rawReason: liveLevels.rejectReason || 'MISSED_MOVE',
            score: scored.breakdown.total,
            nowUtcMs,
          });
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

        let liveAiSummary: string | undefined;
        let liveAiVerified: boolean | undefined;
        if (!params.injectedNews) {
          const liveAiMap = await reviewNewsCandidatesWithAi([
            {
              id: liveDocId,
              symbol,
              companyName: item.companyName || symbol,
              title: item.title,
              summary: item.summary,
              source: item.source,
              ruleSide: cls.side,
              ruleCategory: cls.category,
            },
          ]);
          const liveRev = liveAiMap.get(liveDocId);
          if (!liveRev && isAiNewsFilterAvailable()) {
            logRejectV3({
              tradeDate,
              symbol,
              source: 'LIVE',
              stage: 'LIVE',
              newsTitle: item.title,
              newsSource: item.source,
              newsTime: item.newsTimeIso,
              filterTime: nowIso,
              reason: 'AI_FILTER: AI verification unavailable — skipped unverified live lock',
              nowUtcMs,
            });
            summary.rejected += 1;
            continue;
          }
          if (liveRev) {
            if (!liveRev.keep || !liveRev.isCorrectBeneficiary || liveRev.direction === 'NEUTRAL') {
              logRejectV3({
                tradeDate,
                symbol,
                source: 'LIVE',
                stage: 'LIVE',
                newsTitle: item.title,
                newsSource: item.source,
                newsTime: item.newsTimeIso,
                filterTime: nowIso,
                reason: `AI_FILTER: ${liveRev.rejectReason}`,
                nowUtcMs,
              });
              summary.rejected += 1;
              continue;
            }
            if (liveRev.direction !== cls.side) {
              logRejectV3({
                tradeDate,
                symbol,
                source: 'LIVE',
                stage: 'LIVE',
                newsTitle: item.title,
                newsSource: item.source,
                newsTime: item.newsTimeIso,
                filterTime: nowIso,
                reason: `AI_FILTER: Direction mismatch (rule=${cls.side}, ai=${liveRev.direction}) — blocked unsafe live lock`,
                nowUtcMs,
              });
              summary.rejected += 1;
              continue;
            }
            liveAiSummary = liveRev.hinglishSummary || undefined;
            liveAiVerified = true;
          }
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
          ...(liveAiSummary ? { aiSummaryHinglish: liveAiSummary } : {}),
          ...(liveAiVerified ? { aiVerified: liveAiVerified } : {}),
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

  // Clean up any stale unlocked WATCHLIST/DRAFT calls for today or earlier dates
  const auditUnlockedStragglers = listAllCallsV3().filter(
    (c) =>
      c.source === 'MORNING' &&
      c.tradeDate <= tradeDate &&
      (c.status === 'WATCHLIST' || c.status === 'DRAFT')
  );
  for (const s of auditUnlockedStragglers) {
    moveUnlockedCallToRejectsV3(
      s.id,
      'FALLBACK_0916',
      'Audit 16:05: unlocked watchlist call cleaned after pre-open lock window elapsed.',
      nowUtcMs
    );
    summary.cleanedToRejects += 1;
  }

  const openCalls = listCallsForTradeDateV3(tradeDate).filter(
    (c) => c.status === 'PENDING' || c.status === 'TRIGGERED'
  );

  for (const call of openCalls) {
    if (call.status === 'PENDING') {
      upsertNewsCallV3({
        ...call,
        status: 'OUT_OF_RANGE',
        statusReason: 'Audit 16:05: Static Entry Range (09:15–15:15) poore session touch nahi hui.',
        exitTime: nowIso,
        outcome: null,
        updatedAt: nowIso,
      });
      recordWaitItemV2({
        tradeDate: call.tradeDate,
        symbol: call.symbol,
        companyName: call.companyName,
        side: call.side,
        news: call.newsTitle,
        newsSource: call.newsSource,
        newsTime: call.newsTime,
        filterTime: call.filterTime,
        stage: 'ENTRY_WINDOW',
        rawReason: 'Audit 16:05: Static Entry Range (09:15–15:15) poore session touch nahi hui.',
        score: call.score,
        nowUtcMs,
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
