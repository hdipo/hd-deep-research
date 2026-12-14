import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { normalizeUnadjustedExchangeBars } from './priceConsistencyGuard.ts';

/**
 * Isolated All-India Corporate Events AI & Market Audit Engine (V2)
 * Event Tab ONLY — completely decoupled from News, Swing, Long Term, Portfolio, and HD Check.
 */

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
};

const BSE_HEADERS = {
  ...BROWSER_HEADERS,
  Referer: 'https://www.bseindia.com/',
  Origin: 'https://www.bseindia.com',
};

export interface EventV2MarketRegime {
  bearish: boolean;
  nifty50Below50Ema: boolean;
  smallcapBelow50Ema: boolean;
  nifty50Price?: number;
  nifty50Ema50?: number;
  smallcapPrice?: number;
  smallcapEma50?: number;
  summary: string;
  checkedAt: string;
}

export interface BseFullV2StockData {
  scripCode: string;
  isin: string | null;
  ltp: number | null;
  prevClose: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  gapPct: number | null;
  marketCapCr: number | null;
  avgTurnoverCr: number | null;
  medianTurnover20dCr: number | null;
  roePct: number | null;
  netProfitPositive: boolean | null;
  healthyFreeReserves: boolean | null;
  asmGsmFlag: boolean;
  asmGsmDetail: string | null;
  asmStageLabel: string | null;
  gsmStageLabel: string | null;
  irpFlag: boolean;
  bseGroup: string | null;
  isTradeToTrade: boolean;
  priceBandPct: number | null;
  avgDelivery5dPct: number | null;
  preAnnounce15dReturnPct: number | null;
  upperCircuitLocked: boolean;
  // Fallback technicals computed from BSE 1Y history when Yahoo returns 404 (BSE-only smallcaps)
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  high52W: number | null;
  volumeMultiple: number | null;
}

function computeMedian(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  const med = valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
  return Math.round(med * 100) / 100;
}

const BSE_T2T_GROUPS = new Set(['T', 'XT', 'Z', 'ZP', 'MT', 'ST', 'TS', 'BZ', 'BE']);

let regimeCache: { fetchedAtMs: number; data: EventV2MarketRegime } | null = null;
const REGIME_TTL_MS = 15 * 60_000;

let asmGsmCache: { fetchedAtMs: number; symbols: Set<string> } | null = null;
const ASM_GSM_TTL_MS = 6 * 60 * 60_000;

const scripCodeCache = new Map<string, { scripCode: string | null; fetchedAtMs: number }>();
const SCRIP_CACHE_TTL_MS = 24 * 60 * 60_000;

const yahooSearchCache = new Map<
  string,
  { resolved: { symbol: string; exchange: 'NSE' | 'BSE' } | null; fetchedAtMs: number }
>();

/**
 * Resolves a BSE-truncated symbol or ISIN (e.g. "INE600K01018" or "GALAXYSURFACTA")
 * to its canonical NSE/BSE Yahoo Finance equity symbol (e.g. "GALAXYSURF", exchange: "NSE").
 */
export async function resolveYahooEquitySymbol(
  query: string
): Promise<{ symbol: string; exchange: 'NSE' | 'BSE' } | null> {
  const clean = String(query || '').trim().toUpperCase();
  if (!clean) return null;

  const now = Date.now();
  const cached = yahooSearchCache.get(clean);
  if (cached && now - cached.fetchedAtMs < SCRIP_CACHE_TTL_MS) {
    return cached.resolved;
  }

  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(clean)}&quotesCount=8&newsCount=0`;
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'], Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      quotes?: Array<{ symbol?: string; quoteType?: string }>;
    };
    const quotes = Array.isArray(json?.quotes) ? json.quotes : [];
    const nseMatch = quotes.find(
      (q) =>
        typeof q.symbol === 'string' &&
        q.symbol.endsWith('.NS') &&
        (!q.quoteType || q.quoteType === 'EQUITY')
    );
    const bseMatch = quotes.find(
      (q) =>
        typeof q.symbol === 'string' &&
        q.symbol.endsWith('.BO') &&
        (!q.quoteType || q.quoteType === 'EQUITY')
    );
    const picked = nseMatch || bseMatch;
    const resolved = picked?.symbol
      ? {
          symbol: picked.symbol.replace(/\.(NS|BO)$/i, '').toUpperCase(),
          exchange: (picked.symbol.endsWith('.BO') ? 'BSE' : 'NSE') as 'NSE' | 'BSE',
        }
      : null;
    yahooSearchCache.set(clean, { resolved, fetchedAtMs: now });
    return resolved;
  } catch {
    return null;
  }
}

function parseIndianNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const clean = String(raw ?? '')
    .replace(/,/g, '')
    .replace(/%/g, '')
    .trim();
  if (!clean || clean === '-' || clean === '--') return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

function computeEma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < values.length; i += 1) {
    ema = values[i] * k + ema * (1 - k);
  }
  return Math.round(ema * 100) / 100;
}

function computeRsi14(closes: number[]): number | null {
  if (closes.length < 15) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= 14; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= 14;
  avgLoss /= 14;
  for (let i = 15; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * 13 + Math.max(diff, 0)) / 14;
    avgLoss = (avgLoss * 13 + Math.max(-diff, 0)) / 14;
  }
  // Flat / suspended stock with zero movement must NOT be marked RSI 100
  if (avgGain === 0 && avgLoss === 0) return null;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Math.round((100 - 100 / (1 + rs)) * 10) / 10;
}

function formatDmySlash(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = date.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export interface SplitAdjustmentEvent {
  date: string; // YYYY-MM-DD (IST)
  numerator: number;
  denominator: number;
  factor: number; // numerator / denominator (e.g., 7 for 6:1 bonus, 5 for 1:5 split)
}

export interface RawDailyPriceBar {
  date: string;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close: number;
  volume: number | null;
}

/**
 * Strips synthetic suspended/flat zero-volume placeholder bars and unadjusted
 * structural regime discontinuities (e.g., IRP capital reduction / relisting cliffs
 * where a stock drops >75% or jumps >300% overnight with no matching split, or >50%
 * immediately after a flat zero-volume suspension run).
 */
export function sanitizeHistoricalCloseSeries(
  bars: RawDailyPriceBar[],
  options?: { preserveSplitDiscontinuities?: boolean }
): DailyClosePoint[] {
  const valid = bars
    .filter((b) => isValidIsoDate(b.date) && typeof b.close === 'number' && Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (valid.length === 0) return [];

  const isFlatZeroVol = (b: RawDailyPriceBar): boolean => {
    const noVol = b.volume === null || b.volume === 0;
    if (!noVol) return false;
    const o = typeof b.open === 'number' && b.open > 0 ? b.open : b.close;
    const h = typeof b.high === 'number' && b.high > 0 ? b.high : b.close;
    const l = typeof b.low === 'number' && b.low > 0 ? b.low : b.close;
    return Math.abs(o - b.close) <= 0.01 && Math.abs(h - b.close) <= 0.01 && Math.abs(l - b.close) <= 0.01;
  };

  // Walk backwards from most recent bar to find the latest structural regime cliff
  let startIdx = 0;
  if (!options?.preserveSplitDiscontinuities) {
    for (let i = valid.length - 1; i >= 1; i -= 1) {
      const curr = valid[i];
      const prev = valid[i - 1];
      const ratio = curr.close / prev.close;

      // Extreme single-session discontinuity (>75% overnight crash or >300% overnight jump)
      // in an already split-adjusted series indicates IRP capital reduction / relisting / stale data.
      if (ratio < 0.25 || ratio > 4.0) {
        startIdx = i;
        break;
      }

      // Moderate-to-large cliff (>50% drop or >100% jump) immediately after >=3 flat zero-volume suspended bars
      if (ratio < 0.5 || ratio > 2.0) {
        let flatRun = 0;
        for (let k = i - 1; k >= Math.max(0, i - 6); k -= 1) {
          if (isFlatZeroVol(valid[k]) && Math.abs(valid[k].close - prev.close) <= 0.02) {
            flatRun += 1;
          } else {
            break;
          }
        }
        if (flatRun >= 3) {
          startIdx = i;
          break;
        }
      }
    }
  }

  let trimmed = valid.slice(startIdx);

  // Drop leading synthetic flat zero-volume carry-forward bars before actual trading starts
  while (
    trimmed.length > 1 &&
    isFlatZeroVol(trimmed[0]) &&
    Math.abs(trimmed[0].close - trimmed[1].close) <= 0.01
  ) {
    trimmed = trimmed.slice(1);
  }

  return trimmed.map((b) => ({
    date: b.date,
    close: Math.round(b.close * 100) / 100,
    volume: typeof b.volume === 'number' && Number.isFinite(b.volume) && b.volume > 0 ? b.volume : null,
  }));
}

/**
 * Aligns a historical close series to the exact price scale of live CMP so corporate-action
 * price comparisons (Board Mtg -> Final -> Today %) NEVER mix bonus/split-adjusted prices
 * with unadjusted exchange LTP (e.g., 6:1 bonus / 7:1 factor causing +1666% or -85% errors).
 */
export function alignSeriesToCmpScale(
  series: DailyClosePoint[],
  cmp: number,
  splits: SplitAdjustmentEvent[] = [],
  expectedFactor?: number | null
): DailyClosePoint[] {
  if (!series.length || !Number.isFinite(cmp) || cmp <= 0) return series;

  const lastClose = series[series.length - 1].close;
  if (!Number.isFinite(lastClose) || lastClose <= 0) return series;

  const rawRatio = cmp / lastClose;
  // Within normal daily move bounds (±28% / ±38%) -> already on identical scale
  if (rawRatio >= 0.72 && rawRatio <= 1.38) return series;

  // Build candidate corporate-action scale multipliers (both directions: ×F and ÷F)
  const candidates: number[] = [];
  if (typeof expectedFactor === 'number' && Number.isFinite(expectedFactor) && expectedFactor > 1.1) {
    candidates.push(expectedFactor, 1 / expectedFactor);
  }
  for (const sp of splits) {
    if (Number.isFinite(sp.factor) && sp.factor > 1.05) {
      candidates.push(sp.factor, 1 / sp.factor);
    }
  }

  // Pick the closest verified split/bonus multiplier within ±25% of rawRatio (preserves today's intraday move)
  let bestMultiplier: number | null = null;
  let bestErr = Infinity;
  for (const cand of candidates) {
    const rel = rawRatio / cand;
    if (rel >= 0.75 && rel <= 1.25) {
      const err = Math.abs(1 - rel);
      if (err < bestErr) {
        bestErr = err;
        bestMultiplier = cand;
      }
    }
  }

  // Fallback: detect clean integer split/bonus factor (e.g. 2x, 5x, 7x, 10x or 1/2, 1/5, 1/7, 1/10)
  if (bestMultiplier === null) {
    if (rawRatio >= 1.8) {
      const nearestInt = Math.round(rawRatio);
      if (nearestInt >= 2 && Math.abs(rawRatio - nearestInt) / nearestInt <= 0.18) {
        bestMultiplier = nearestInt;
      }
    } else if (rawRatio <= 0.55) {
      const inv = 1 / rawRatio;
      const nearestInt = Math.round(inv);
      if (nearestInt >= 2 && Math.abs(inv - nearestInt) / nearestInt <= 0.18) {
        bestMultiplier = 1 / nearestInt;
      }
    }
  }

  if (bestMultiplier === null) return series;

  return series.map((pt) => ({
    ...pt,
    close: Math.round(pt.close * bestMultiplier * 100) / 100,
  }));
}

async function fetchYahooDailyCloses(yahooSymbol: string, range = '4mo'): Promise<number[]> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=${range}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'], Accept: 'application/json' },
      signal: AbortSignal.timeout(6500),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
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
    const r0 = json?.chart?.result?.[0];
    const timestamps = r0?.timestamp;
    const q = r0?.indicators?.quote?.[0];
    const rawCloses = q?.close;
    if (!Array.isArray(rawCloses)) return [];
    if (!Array.isArray(timestamps)) {
      return rawCloses.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
    }
    const bars: RawDailyPriceBar[] = [];
    const len = Math.min(timestamps.length, rawCloses.length);
    for (let i = 0; i < len; i += 1) {
      const ts = timestamps[i];
      const cl = rawCloses[i];
      if (typeof ts === 'number' && typeof cl === 'number' && Number.isFinite(cl) && cl > 0) {
        bars.push({
          date: unixSecToIstIsoDate(ts),
          open: Array.isArray(q?.open) ? q.open[i] : null,
          high: Array.isArray(q?.high) ? q.high[i] : null,
          low: Array.isArray(q?.low) ? q.low[i] : null,
          close: cl,
          volume: Array.isArray(q?.volume) && typeof q.volume[i] === 'number' ? q.volume[i] : null,
        });
      }
    }
    return sanitizeHistoricalCloseSeries(bars).map((pt) => pt.close);
  } catch {
    return [];
  }
}

/**
 * V2 Market Regime Check:
 * If Nifty 50 OR Nifty Smallcap 250 is trading BELOW its 50-EMA -> Bearish Regime (cut Split/Bonus sizing 50%).
 */
export async function fetchEventV2MarketRegime(): Promise<EventV2MarketRegime> {
  const now = Date.now();
  if (regimeCache && now - regimeCache.fetchedAtMs < REGIME_TTL_MS) {
    return regimeCache.data;
  }

  const [niftyCloses, smallcapPrimary, smallcapFallback] = await Promise.all([
    fetchYahooDailyCloses('^NSEI', '4mo'),
    fetchYahooDailyCloses('^CNXSC', '4mo'),
    fetchYahooDailyCloses('^CRSLDX', '4mo'),
  ]);

  const smallcapCloses = smallcapPrimary.length >= 50 ? smallcapPrimary : smallcapFallback;

  const niftyPrice =
    niftyCloses.length > 0 ? Math.round(niftyCloses[niftyCloses.length - 1] * 100) / 100 : undefined;
  const niftyEma50 = computeEma(niftyCloses, 50) ?? undefined;
  const niftyBelow =
    typeof niftyPrice === 'number' && typeof niftyEma50 === 'number' ? niftyPrice < niftyEma50 : false;

  const scPrice =
    smallcapCloses.length > 0
      ? Math.round(smallcapCloses[smallcapCloses.length - 1] * 100) / 100
      : undefined;
  const scEma50 = computeEma(smallcapCloses, 50) ?? undefined;
  const scBelow =
    typeof scPrice === 'number' && typeof scEma50 === 'number' ? scPrice < scEma50 : false;

  const bearish = niftyBelow || scBelow;
  const summary = bearish
    ? `Bearish Regime (${niftyBelow ? 'Nifty 50 < 50-EMA' : ''}${niftyBelow && scBelow ? ' & ' : ''}${scBelow ? 'Smallcap < 50-EMA' : ''}) — Split & Bonus sizing auto-cut 50%`
    : 'Bullish / Healthy Regime (Nifty 50 & Smallcap above 50-EMA — 100% normal sizing)';

  const data: EventV2MarketRegime = {
    bearish,
    nifty50Below50Ema: niftyBelow,
    smallcapBelow50Ema: scBelow,
    nifty50Price: niftyPrice,
    nifty50Ema50: niftyEma50,
    smallcapPrice: scPrice,
    smallcapEma50: scEma50,
    summary,
    checkedAt: new Date(now).toISOString(),
  };

  regimeCache = { fetchedAtMs: now, data };
  return data;
}

/**
 * Resolves any Indian equity symbol to its official 6-digit BSE Scrip Code using BSE PeerSmartSearch.
 */
export async function resolveBseScripCode(symbol: string): Promise<string | null> {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9&-]/g, '');
  if (!clean) return null;
  if (/^\d{5,7}$/.test(clean)) return clean;

  const now = Date.now();
  const cached = scripCodeCache.get(clean);
  if (cached && now - cached.fetchedAtMs < SCRIP_CACHE_TTL_MS) {
    return cached.scripCode;
  }

  try {
    const url = `https://api.bseindia.com/BseIndiaAPI/api/PeerSmartSearch/w?Type=SS&text=${encodeURIComponent(clean)}`;
    const res = await fetch(url, {
      headers: BSE_HEADERS,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const raw = await res.text();
    // Look for exact strong symbol match first: liclick('500530',...) ... <strong>BOSCHLTD</strong>
    const exactRegex = new RegExp(
      `liclick\\\\?'(\\d{5,7})\\\\?'[\\s\\S]{0,200}?<strong>${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</strong>`,
      'i'
    );
    const exactMatch = raw.match(exactRegex);
    const anyMatch = exactMatch || raw.match(/liclick\\?'(\d{5,7})\\?'/i);
    const code = anyMatch?.[1] || null;
    scripCodeCache.set(clean, { scripCode: code, fetchedAtMs: now });
    return code;
  } catch {
    return null;
  }
}

/**
 * Fetches official BSE full stock data for ANY of India's ~4,500+ BSE listed equities:
 * - Real-time LTP, OHLC, PrevClose, ASM Stage 2-4 / GSM surveillance flags (`getScripHeaderData/w`)
 * - Exact Market Cap (₹ Cr) & Avg Daily Turnover (₹ Cr) (`StockTrading/w`)
 * - Exact ISIN, ROE %, OPM %, NPM %, Group (`ComHeadernew/w`)
 * - Exact 5-Day Avg Delivery % & 15-Trading-Day Pre-Announcement Return % (`StockPriceCSVDownload/w`)
 * - Optional 1Y Daily Close/Volume history (`StockReachGraph/w`) for BSE-only stocks where Yahoo 404s!
 */
export async function fetchBseFullStockV2Data(params: {
  symbol: string;
  scripCode?: string | null;
  needHistoryFallback?: boolean;
}): Promise<BseFullV2StockData | null> {
  const scripCode =
    params.scripCode && /^\d{5,7}$/.test(params.scripCode.trim())
      ? params.scripCode.trim()
      : await resolveBseScripCode(params.symbol);

  if (!scripCode) return null;

  const now = new Date();
  // Pull 120 calendar days (~80 trading sessions) when Yahoo chart is missing so we compute real EMA 20/50 & RSI 14 directly from BSE CSV
  const lookbackDays = params.needHistoryFallback ? 120 : 35;
  const fromDate = new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000);
  const fDates = formatDmySlash(fromDate);
  const tDates = formatDmySlash(now);

  const [headerRes, tradingRes, comRes, delivCsvRes] = await Promise.all([
    fetch(
      `https://api.bseindia.com/BseIndiaAPI/api/getScripHeaderData/w?Debtflag=&scripcode=${encodeURIComponent(scripCode)}&seriesid=`,
      { headers: BSE_HEADERS, signal: AbortSignal.timeout(6000) }
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch(
      `https://api.bseindia.com/BseIndiaAPI/api/StockTrading/w?flag=&quotetype=EQ&scripcode=${encodeURIComponent(scripCode)}`,
      { headers: BSE_HEADERS, signal: AbortSignal.timeout(6000) }
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch(
      `https://api.bseindia.com/BseIndiaAPI/api/ComHeadernew/w?quotetype=EQ&scripcode=${encodeURIComponent(scripCode)}&seriesid=`,
      { headers: BSE_HEADERS, signal: AbortSignal.timeout(6000) }
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch(
      `https://api.bseindia.com/BseIndiaAPI/api/StockPriceCSVDownload/w?pageType=0&rbType=D&Scode=${encodeURIComponent(scripCode)}&FDates=${encodeURIComponent(fDates)}&TDates=${encodeURIComponent(tDates)}`,
      { headers: BSE_HEADERS, signal: AbortSignal.timeout(7000) }
    )
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => ''),
  ]);

  const hdr = (headerRes as {
    CurrRate?: { LTP?: string; PcChg?: string };
    Header?: {
      LTP?: string;
      PrevClose?: string;
      High?: string;
      Low?: string;
      UpperCktLm?: string;
      LowerCktLm?: string;
      PriceBand?: string;
      ASMText?: string;
      GSMText?: string;
      IRPText?: string;
    };
  } | null);
  const trd = (tradingRes as {
    MktCapFull?: string;
    avgTurnOvr?: string;
    avgTurnOvrin?: string;
    Turnover?: string;
    Turnoverin?: string;
    UpperCktLm?: string;
    LowerCktLm?: string;
    PriceBand?: string;
  } | null);
  const com = (comRes as {
    ISIN?: string;
    ROE?: string;
    OPM?: string;
    NPM?: string;
    Group?: string;
    PB?: string;
  } | null);

  const ltp = parseIndianNumber(hdr?.Header?.LTP ?? hdr?.CurrRate?.LTP);
  const prevClose = parseIndianNumber(hdr?.Header?.PrevClose);
  const dayHigh = parseIndianNumber(hdr?.Header?.High);
  const dayLow = parseIndianNumber(hdr?.Header?.Low);
  const pcChg = parseIndianNumber(hdr?.CurrRate?.PcChg);
  const gapPct =
    pcChg !== null
      ? Math.round(pcChg * 10) / 10
      : ltp !== null && prevClose !== null && prevClose > 0
        ? Math.round(((ltp - prevClose) / prevClose) * 1000) / 10
        : null;

  // Compute daily circuit price band % from BSE PriceBand or UpperCktLm vs PrevClose
  const explicitBand = parseIndianNumber(hdr?.Header?.PriceBand ?? trd?.PriceBand);
  const upperCktLm = parseIndianNumber(hdr?.Header?.UpperCktLm ?? trd?.UpperCktLm);
  let priceBandPct: number | null =
    explicitBand !== null && explicitBand > 0 && explicitBand <= 25
      ? Math.round(explicitBand * 10) / 10
      : null;
  if (priceBandPct === null && upperCktLm !== null && prevClose !== null && prevClose > 0) {
    const derivedBand = ((upperCktLm - prevClose) / prevClose) * 100;
    if (derivedBand > 0.5 && derivedBand <= 25) {
      // Snap standard NSE/BSE bands (2%, 5%, 10%, 20%) cleanly
      if (derivedBand <= 2.4) priceBandPct = 2;
      else if (derivedBand <= 5.5) priceBandPct = 5;
      else if (derivedBand <= 10.6) priceBandPct = 10;
      else if (derivedBand <= 20.8) priceBandPct = 20;
      else priceBandPct = Math.round(derivedBand * 10) / 10;
    }
  }

  const upperCircuitLocked =
    (dayHigh !== null && dayLow !== null && dayHigh === dayLow && (gapPct ?? 0) >= 1.9) ||
    (upperCktLm !== null &&
      ltp !== null &&
      upperCktLm > 0 &&
      ltp >= upperCktLm * 0.999 &&
      dayHigh !== null &&
      dayLow !== null &&
      dayHigh === dayLow);

  // Universal Surveillance Guard: ANY ASM stage (including Stage 1), ANY GSM stage, IRP, or Trade-to-Trade group
  const asmText = String(hdr?.Header?.ASMText || '').trim();
  const gsmText = String(hdr?.Header?.GSMText || '').trim();
  const irpText = String(hdr?.Header?.IRPText || '').trim();
  const rawGroup = String(com?.Group || '').trim().toUpperCase().split(/[\s/]+/)[0] || null;
  const isTradeToTrade = Boolean(rawGroup && BSE_T2T_GROUPS.has(rawGroup));
  const irpFlag = Boolean(irpText);
  const asmGsmFlag = Boolean(asmText) || Boolean(gsmText) || irpFlag || isTradeToTrade;
  const asmGsmDetail =
    [
      asmText || null,
      gsmText || null,
      irpText || null,
      isTradeToTrade && rawGroup ? `BSE Group ${rawGroup} (Trade-to-Trade)` : null,
    ]
      .filter(Boolean)
      .join(' · ') || null;

  const marketCapCr = parseIndianNumber(trd?.MktCapFull);

  // Convert BSE Turnover unit ("(Cr.)" vs "(Lakh)") into ₹ Crore
  const rawAvgTurn = parseIndianNumber(trd?.avgTurnOvr);
  const avgTurnUnit = String(trd?.avgTurnOvrin || '').toLowerCase();
  const avgTurnoverCr =
    rawAvgTurn !== null
      ? avgTurnUnit.includes('lakh')
        ? Math.round((rawAvgTurn / 100) * 100) / 100
        : Math.round(rawAvgTurn * 100) / 100
      : null;

  const isin = com?.ISIN && /^[A-Z]{2}[A-Z0-9]{10}$/.test(com.ISIN.trim()) ? com.ISIN.trim() : null;
  const roePct = parseIndianNumber(com?.ROE);
  const opmPct = parseIndianNumber(com?.OPM);
  const npmPct = parseIndianNumber(com?.NPM);
  const netProfitPositive =
    opmPct !== null && npmPct !== null
      ? opmPct > 0 && npmPct > 0
      : npmPct !== null
        ? npmPct > 0
        : null;
  const healthyFreeReserves = roePct !== null ? roePct >= 12 : null;

  // Parse BSE Official Delivery & OHLCV CSV (newest row first):
  // Date,Open,High,Low,Close,WAP,No.of Shares,No. of Trades,Total Turnover (Rs.),Deliverable Quantity,% Deli. Qty to Traded Qty,...
  let avgDelivery5dPct: number | null = null;
  let preAnnounce15dReturnPct: number | null = null;
  let medianTurnover20dCr: number | null = null;
  let ema20: number | null = null;
  let ema50: number | null = null;
  let ema200: number | null = null;
  let rsi14: number | null = null;
  let high52W: number | null = null;
  let volumeMultiple: number | null = null;

  if (typeof delivCsvRes === 'string' && delivCsvRes.includes('Close Price')) {
    const lines = delivCsvRes
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('Date,'));
    const delivPcts: number[] = [];
    const csvCloses: number[] = []; // newest -> oldest
    const csvHighs: number[] = [];
    const csvVols: number[] = [];
    const csvTurnoversCr: number[] = [];
    for (const line of lines) {
      const cols = line.split(',');
      if (cols.length < 11) continue;
      const highVal = parseIndianNumber(cols[2]);
      const closeVal = parseIndianNumber(cols[4]);
      const sharesVal = parseIndianNumber(cols[6]) ?? 0;
      const turnoverRs = parseIndianNumber(cols[8]);
      const delivVal = parseIndianNumber(cols[10]);
      if (closeVal !== null && closeVal > 0) {
        csvCloses.push(closeVal);
        csvHighs.push(highVal !== null && highVal > 0 ? highVal : closeVal);
        csvVols.push(sharesVal);
        if (turnoverRs !== null && turnoverRs >= 0) {
          csvTurnoversCr.push(turnoverRs / 1e7);
        } else if (sharesVal >= 0) {
          csvTurnoversCr.push((closeVal * sharesVal) / 1e7);
        }
      }
      if (delivVal !== null && delivVal >= 0 && delivVal <= 100) delivPcts.push(delivVal);
    }
    if (csvTurnoversCr.length >= 5) {
      medianTurnover20dCr = computeMedian(csvTurnoversCr.slice(0, 20));
    }
    if (delivPcts.length > 0) {
      const top5 = delivPcts.slice(0, 5);
      avgDelivery5dPct =
        Math.round((top5.reduce((s, v) => s + v, 0) / top5.length) * 10) / 10;
    }
    // Reverse to chronological (oldest -> newest) and normalize unadjusted Ex-Split/Ex-Bonus cliffs
    const rawChronoBars = csvCloses
      .map((close, i) => ({
        close,
        high: csvHighs[i],
        vol: csvVols[i],
      }))
      .reverse();
    const normChronoBars = normalizeUnadjustedExchangeBars(rawChronoBars);
    const chronoCloses = normChronoBars.map((b) => b.close);
    const chronoHighs = normChronoBars.map((b) => b.high);
    const chronoVols = normChronoBars.map((b) => b.vol);

    if (chronoCloses.length >= 17) {
      const endIdx = chronoCloses.length - 2;
      const startIdx = Math.max(0, endIdx - 15);
      const base = chronoCloses[startIdx];
      const end = chronoCloses[endIdx];
      if (base > 0 && end > 0) {
        preAnnounce15dReturnPct = Math.round(((end - base) / base) * 1000) / 10;
      }
    }
    if (chronoCloses.length >= 20) {
      ema20 = computeEma(chronoCloses, 20);
      ema50 = computeEma(chronoCloses, Math.min(50, chronoCloses.length));
      ema200 = chronoCloses.length >= 120 ? computeEma(chronoCloses, Math.min(200, chronoCloses.length)) : null;
      rsi14 = computeRsi14(chronoCloses);
      high52W = Math.round(Math.max(...chronoHighs) * 100) / 100;
      const recent20Vols = chronoVols.slice(-21, -1).filter((v) => v > 0);
      const latestVol = chronoVols[chronoVols.length - 1] || 0;
      if (recent20Vols.length >= 5 && latestVol > 0) {
        const avgV = recent20Vols.reduce((s, v) => s + v, 0) / recent20Vols.length;
        volumeMultiple = avgV > 0 ? Math.round((latestVol / avgV) * 100) / 100 : null;
      }
    }
  }

  return {
    scripCode,
    isin,
    ltp,
    prevClose,
    dayHigh,
    dayLow,
    gapPct,
    marketCapCr,
    avgTurnoverCr,
    medianTurnover20dCr,
    roePct,
    netProfitPositive,
    healthyFreeReserves,
    asmGsmFlag,
    asmGsmDetail,
    asmStageLabel: asmText || null,
    gsmStageLabel: gsmText || null,
    irpFlag,
    bseGroup: rawGroup,
    isTradeToTrade,
    priceBandPct,
    avgDelivery5dPct,
    preAnnounce15dReturnPct,
    upperCircuitLocked,
    ema20,
    ema50,
    ema200,
    rsi14,
    high52W,
    volumeMultiple,
  };
}

/**
 * Fetches official NSE ASM / GSM surveillance symbol set (opportunistic 6h cache).
 * Primary ASM/GSM detection now ALSO runs per-scrip via BSE `getScripHeaderData/w` (never blocked!).
 */
export async function fetchEventV2AsmGsmSet(): Promise<Set<string>> {
  const now = Date.now();
  if (asmGsmCache && now - asmGsmCache.fetchedAtMs < ASM_GSM_TTL_MS) {
    return asmGsmCache.symbols;
  }
  const symbols = new Set<string>();
  try {
    const home = await fetch('https://www.nseindia.com/', {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'], Accept: 'text/html' },
      signal: AbortSignal.timeout(3000),
    });
    const setCookies =
      typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [];
    const cookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    if (cookie) {
      const urls = [
        'https://www.nseindia.com/api/reportASM?index=longterm',
        'https://www.nseindia.com/api/reportASM?index=shortterm',
        'https://www.nseindia.com/api/reportGSM',
      ];
      await Promise.all(
        urls.map(async (url) => {
          try {
            const res = await fetch(url, {
              headers: { ...BROWSER_HEADERS, Referer: 'https://www.nseindia.com/', Cookie: cookie },
              signal: AbortSignal.timeout(3500),
            });
            if (!res.ok) return;
            const json = (await res.json()) as {
              data?: Array<{ symbol?: string; SYMBOL?: string }>;
            };
            for (const row of json?.data || []) {
              const sym = String(row.symbol || row.SYMBOL || '').trim().toUpperCase();
              if (sym) symbols.add(sym);
            }
          } catch {
            // non-fatal
          }
        })
      );
    }
  } catch {
    // non-fatal — BSE per-scrip ASM/GSM always runs reliably
  }
  asmGsmCache = { fetchedAtMs: now, symbols };
  return symbols;
}

/**
 * Fetches real 15-Trading-Day pre-announcement return via Yahoo Finance daily OHLCV.
 */
export async function fetchEventV2DeliveryAnd15dReturn(
  symbol: string,
  exchange: 'NSE' | 'BSE'
): Promise<{
  preAnnounce15dReturnPct: number | null;
  avgDelivery5dPct: number | null;
}> {
  const suffix = exchange === 'BSE' ? '.BO' : '.NS';
  const closes = await fetchYahooDailyCloses(`${symbol}${suffix}`, '2mo');

  let preAnnounce15dReturnPct: number | null = null;
  if (closes.length >= 17) {
    const endIdx = closes.length - 2;
    const startIdx = Math.max(0, endIdx - 15);
    const base = closes[startIdx];
    const end = closes[endIdx];
    if (base > 0 && end > 0) {
      preAnnounce15dReturnPct = Math.round(((end - base) / base) * 1000) / 10;
    }
  }

  return {
    preAnnounce15dReturnPct,
    avgDelivery5dPct: null,
  };
}

export interface EventMilestoneTimeline {
  boardMeetingDate: string | null;
  finalApprovalDate: string | null;
  boardMeetingPrice: number | null;
  finalApprovalPrice: number | null;
  announceToFinalPct: number | null;
  finalToTodayPct: number | null;
  announceToTodayPct: number | null;
  preAnnounce15dReturnPct: number | null;
  preAnnounceRsi14: number | null;
  postAnnounceVolumeMultiple: number | null;
  buybackOfferPrice: number | null;
  buybackOfferType: 'TENDER' | 'OPEN_MARKET' | null;
  medianTurnover20dCr: number | null;
  combinedDilutionRedFlag: boolean;
  combinedDilutionDetail: string | null;
}

export interface DailyClosePoint {
  date: string; // YYYY-MM-DD (IST)
  close: number;
  volume: number | null;
}

interface LiveBuybackDirectoryEntry {
  companyName: string;
  normCore: string;
  slugCore: string;
  tokens: string[];
  offerPrice: number | null;
  offerType: 'TENDER' | 'OPEN_MARKET' | null;
}

let buybackDirCache: { entries: LiveBuybackDirectoryEntry[]; fetchedAtMs: number } | null = null;
const BUYBACK_DIR_TTL_MS = 30 * 60_000;

function normalizeCompanyCore(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\b(limited|ltd|private|pvt|company|co|corp|corporation)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

function normalizeCompanyTokens(raw: string): string[] {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(
      (t) =>
        t.length >= 2 &&
        !['limited', 'ltd', 'private', 'pvt', 'india', 'the', 'and', 'of', 'co', 'company'].includes(t)
    );
}

function extractBuybackPriceFromFilingText(text: string): number | null {
  const clean = String(text || '');
  if (!clean) return null;
  const explicitMatch = clean.match(
    /(?:buy\s*[-\s]?back\s+price|offer\s+price|maximum\s+buy\s*[-\s]?back\s+price|price\s+not\s+exceeding|price\s+of|price\s*[:=@]|@\s*)\s*(?:rs\.?|re\.?|inr|₹)?\s*([0-9,]+(?:\.[0-9]+)?)(?!\s*(?:crores?|cr\.?|lakhs?|lacs?|million|mn|bn)\b)/i
  );
  if (explicitMatch) {
    const parsed = Number(explicitMatch[1].replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 10) return Math.round(parsed * 100) / 100;
  }
  const perShareMatch = clean.match(
    /(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:\/-)?\s*per\s+(?:fully\s+paid[-\s]+up\s+)?(?:equity\s+)?share\b/i
  );
  if (perShareMatch) {
    const parsed = Number(perShareMatch[1].replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 10) return Math.round(parsed * 100) / 100;
  }
  return null;
}

async function fetchLiveIndiaBuybackDirectory(): Promise<LiveBuybackDirectoryEntry[]> {
  const nowMs = Date.now();
  if (
    buybackDirCache &&
    buybackDirCache.entries.length > 0 &&
    nowMs - buybackDirCache.fetchedAtMs < BUYBACK_DIR_TTL_MS
  ) {
    return buybackDirCache.entries;
  }

  const ist = new Date(nowMs + 330 * 60 * 1000);
  const yr = ist.getUTCFullYear();
  const mo = ist.getUTCMonth() + 1;
  const fyStart = mo >= 4 ? yr : yr - 1;
  const fy = `${fyStart}-${String(fyStart + 1).slice(-2)}`;
  const url = `https://webnodejs.chittorgarh.com/cloud/report/data-read/80/1/${mo}/${yr}/${fy}/0/all/0`;
  const chittorgarhHeaders = {
    ...BROWSER_HEADERS,
    Accept: 'application/json, text/plain, */*',
    Referer: 'https://www.chittorgarh.com/',
    Origin: 'https://www.chittorgarh.com',
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: chittorgarhHeaders,
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        reportTableData?: Array<Record<string, unknown>>;
      };
      const rows = Array.isArray(json?.reportTableData) ? json.reportTableData : [];
      const entries: LiveBuybackDirectoryEntry[] = [];
      for (const row of rows) {
        const compName = String(row['Company Name'] || row['~compare_name'] || '').trim();
        if (!compName) continue;
        const slugRaw = String(row['~URLRewrite_Folder_Name'] || '')
          .toLowerCase()
          .replace(/-buyback.*$/, '');
        const rawPrice = row['BuyBack price (Rs. Per Share)'];
        const offerPrice = parseIndianNumber(rawPrice);
        const rawType = String(row['Buyback Type'] || '').toLowerCase();
        const offerType: 'TENDER' | 'OPEN_MARKET' | null = /open\s*market/.test(rawType)
          ? 'OPEN_MARKET'
          : /tender/.test(rawType)
            ? 'TENDER'
            : null;
        entries.push({
          companyName: compName,
          normCore: normalizeCompanyCore(compName),
          slugCore: slugRaw.replace(/[^a-z0-9]/g, ''),
          tokens: normalizeCompanyTokens(compName),
          offerPrice: offerPrice !== null && offerPrice > 0 ? Math.round(offerPrice * 100) / 100 : null,
          offerType,
        });
      }
      if (entries.length > 0) {
        buybackDirCache = { entries, fetchedAtMs: nowMs };
        return entries;
      }
    } catch {
      // Retry once on transient upstream socket drop/timeout
    }
  }
  return buybackDirCache?.entries ?? [];
}

function matchBuybackDirectoryEntry(
  entries: LiveBuybackDirectoryEntry[],
  symbol: string,
  stockName?: string | null
): LiveBuybackDirectoryEntry | null {
  if (!entries.length) return null;
  const symCore = normalizeCompanyCore(symbol);
  const nameCore = stockName ? normalizeCompanyCore(stockName) : '';
  const nameTokens = stockName ? normalizeCompanyTokens(stockName) : [];

  for (const e of entries) {
    if (nameCore && (e.normCore === nameCore || (e.slugCore && e.slugCore === nameCore))) {
      return e;
    }
    if (symCore && (e.normCore === symCore || (e.slugCore && e.slugCore === symCore))) {
      return e;
    }
  }

  for (const e of entries) {
    if (nameTokens.length >= 2 && e.tokens.length >= 2) {
      const minLen = Math.min(nameTokens.length, e.tokens.length);
      let allMatch = true;
      for (let i = 0; i < minLen; i += 1) {
        if (nameTokens[i] !== e.tokens[i]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) return e;
    }
    if (symCore.length >= 5 && (e.normCore.startsWith(symCore) || e.slugCore.startsWith(symCore))) {
      return e;
    }
  }
  return null;
}

const bseMilestoneCache = new Map<
  string,
  {
    boardMeetingDate: string | null;
    finalApprovalDate: string | null;
    buybackOfferPrice: number | null;
    buybackOfferType: 'TENDER' | 'OPEN_MARKET' | null;
    combinedDilutionRedFlag: boolean;
    combinedDilutionDetail: string | null;
    fetchedAtMs: number;
  }
>();
const BSE_MILESTONE_TTL_MS = 6 * 60 * 60_000;

const histCloseCache = new Map<
  string,
  { series: DailyClosePoint[]; splits: SplitAdjustmentEvent[]; fetchedAtMs: number }
>();
const HIST_CLOSE_TTL_MS = 30 * 60_000;

const MONTH_NAME_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

function isValidIsoDate(val?: string | null): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

function formatYyyymmdd(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

function parseFlexibleDateToIso(raw: unknown): string | null {
  const str = String(raw ?? '').trim();
  if (!str) return null;

  // ISO: 2026-11-06 or 2026-11-06T15:30:00
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  // DD-Month-YYYY or DD-MMM-YYYY or DD Month YYYY (BSE CSV)
  const dmyMonth = str.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{4})/);
  if (dmyMonth) {
    const mm = MONTH_NAME_MAP[dmyMonth[2].toLowerCase()];
    if (mm) {
      return `${dmyMonth[3]}-${mm}-${dmyMonth[1].padStart(2, '0')}`;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyNum = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmyNum) {
    const dd = dmyNum[1].padStart(2, '0');
    const mm = dmyNum[2].padStart(2, '0');
    return `${dmyNum[3]}-${mm}-${dd}`;
  }

  return null;
}

function daysBetweenIsoStrings(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 9999;
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

function unixSecToIstIsoDate(unixSec: number): string {
  // Add +5h30m so UTC fields represent IST calendar date
  const istMs = unixSec * 1000 + 330 * 60 * 1000;
  const d = new Date(istMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

async function fetchYahooDailyCloseSeries(
  yahooSymbol: string
): Promise<{ series: DailyClosePoint[]; splits: SplitAdjustmentEvent[] }> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=1y&events=split`;
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_HEADERS['User-Agent'], Accept: 'application/json' },
      signal: AbortSignal.timeout(6500),
    });
    if (!res.ok) return { series: [], splits: [] };
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          events?: {
            splits?: Record<
              string,
              { date?: number; numerator?: number; denominator?: number; splitRatio?: string }
            >;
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
        }>;
      };
    };
    const r0 = json?.chart?.result?.[0];
    const timestamps = r0?.timestamp;
    const q = r0?.indicators?.quote?.[0];
    const closes = q?.close;
    const volumes = q?.volume;
    if (!Array.isArray(timestamps) || !Array.isArray(closes)) return { series: [], splits: [] };

    const splits: SplitAdjustmentEvent[] = [];
    const rawSplits = r0?.events?.splits;
    if (rawSplits && typeof rawSplits === 'object') {
      for (const sp of Object.values(rawSplits)) {
        const num = Number(sp?.numerator);
        const den = Number(sp?.denominator);
        const ts = Number(sp?.date);
        if (Number.isFinite(num) && num > 0 && Number.isFinite(den) && den > 0 && Number.isFinite(ts) && ts > 0) {
          splits.push({
            date: unixSecToIstIsoDate(ts),
            numerator: num,
            denominator: den,
            factor: num / den,
          });
        }
      }
    }

    const byDate = new Map<string, RawDailyPriceBar>();
    const len = Math.min(timestamps.length, closes.length);
    for (let i = 0; i < len; i += 1) {
      const ts = timestamps[i];
      const cl = closes[i];
      const vol = Array.isArray(volumes) ? volumes[i] : null;
      if (typeof ts === 'number' && typeof cl === 'number' && Number.isFinite(cl) && cl > 0) {
        const dt = unixSecToIstIsoDate(ts);
        byDate.set(dt, {
          date: dt,
          open: Array.isArray(q?.open) ? q.open[i] : null,
          high: Array.isArray(q?.high) ? q.high[i] : null,
          low: Array.isArray(q?.low) ? q.low[i] : null,
          close: cl,
          volume: typeof vol === 'number' && Number.isFinite(vol) ? vol : null,
        });
      }
    }
    const rawBars = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    const series = sanitizeHistoricalCloseSeries(rawBars);
    return { series, splits };
  } catch {
    return { series: [], splits: [] };
  }
}

async function fetchBseHistoricalCloseSeries(scripCode: string): Promise<DailyClosePoint[]> {
  try {
    const now = new Date();
    const fromDate = new Date(now.getTime() - 260 * 24 * 60 * 60 * 1000);
    const url = `https://api.bseindia.com/BseIndiaAPI/api/StockPriceCSVDownload/w?pageType=0&rbType=D&Scode=${encodeURIComponent(scripCode)}&FDates=${encodeURIComponent(formatDmySlash(fromDate))}&TDates=${encodeURIComponent(formatDmySlash(now))}`;
    const res = await fetch(url, {
      headers: BSE_HEADERS,
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const csv = await res.text();
    if (!csv.includes('Close Price')) return [];

    const byDate = new Map<string, { close: number; volume: number | null }>();
    const lines = csv
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('Date,'));
    for (const line of lines) {
      const cols = line.split(',');
      if (cols.length < 5) continue;
      const iso = parseFlexibleDateToIso(cols[0]);
      const closeVal = parseIndianNumber(cols[4]);
      const sharesVal = cols.length >= 7 ? parseIndianNumber(cols[6]) : null;
      if (iso && closeVal !== null && closeVal > 0) {
        byDate.set(iso, {
          close: Math.round(closeVal * 100) / 100,
          volume: sharesVal !== null && sharesVal > 0 ? sharesVal : null,
        });
      }
    }
    const sorted = Array.from(byDate.entries())
      .map(([date, val]) => ({ date, close: val.close, volume: val.volume }))
      .sort((a, b) => a.date.localeCompare(b.date));
    return normalizeUnadjustedExchangeBars(sorted);
  } catch {
    return [];
  }
}

async function getHistoricalCloseSeries(params: {
  yahooSym: string;
  exchange: 'NSE' | 'BSE';
  scripCode?: string | null;
}): Promise<{ series: DailyClosePoint[]; splits: SplitAdjustmentEvent[] }> {
  const cacheKey = `${params.yahooSym.toUpperCase()}_${params.exchange}_${params.scripCode || ''}`;
  const now = Date.now();
  const cached = histCloseCache.get(cacheKey);
  if (cached && now - cached.fetchedAtMs < HIST_CLOSE_TTL_MS) {
    return { series: cached.series, splits: cached.splits };
  }

  const primarySuffix = params.exchange === 'BSE' ? '.BO' : '.NS';
  const secondarySuffix = params.exchange === 'BSE' ? '.NS' : '.BO';

  let { series, splits } = await fetchYahooDailyCloseSeries(`${params.yahooSym}${primarySuffix}`);
  if (series.length < 5) {
    const alt = await fetchYahooDailyCloseSeries(`${params.yahooSym}${secondarySuffix}`);
    if (alt.series.length > series.length) {
      series = alt.series;
      splits = alt.splits;
    }
  }
  if (series.length < 5 && params.scripCode && /^\d{5,7}$/.test(params.scripCode)) {
    const bseSeries = await fetchBseHistoricalCloseSeries(params.scripCode);
    if (bseSeries.length > series.length) series = bseSeries;
  }

  histCloseCache.set(cacheKey, { series, splits, fetchedAtMs: now });
  return { series, splits };
}

export function lookupCloseForIsoDate(
  series: DailyClosePoint[],
  targetIso: string,
  maxAfterDateExclusive?: string | null
): number | null {
  if (!series.length || !isValidIsoDate(targetIso)) return null;

  // 1. Exact date or most recent trading day <= targetIso within 7 calendar days
  let bestPrior: DailyClosePoint | null = null;
  for (let i = series.length - 1; i >= 0; i -= 1) {
    const pt = series[i];
    if (pt.date <= targetIso) {
      bestPrior = pt;
      break;
    }
  }
  if (bestPrior && daysBetweenIsoStrings(bestPrior.date, targetIso) <= 7) {
    return bestPrior.close;
  }

  // 2. Fallback for weekend/holiday announcements: nearest trading day up to 4 calendar days after targetIso,
  //    NEVER borrowing a candle on or after a later milestone date (e.g. finalApprovalDate)
  for (let i = 0; i < series.length; i += 1) {
    const pt = series[i];
    if (pt.date >= targetIso) {
      if (maxAfterDateExclusive && pt.date >= maxAfterDateExclusive) {
        return null;
      }
      if (daysBetweenIsoStrings(targetIso, pt.date) <= 4) {
        return pt.close;
      }
      break;
    }
  }
  return null;
}

async function detectBseEventMilestoneDates(params: {
  scripCode: string;
  eventType?: 'BUYBACK' | 'SPLIT' | 'BONUS';
}): Promise<{
  boardMeetingDate: string | null;
  finalApprovalDate: string | null;
  buybackOfferPrice: number | null;
  buybackOfferType: 'TENDER' | 'OPEN_MARKET' | null;
  combinedDilutionRedFlag: boolean;
  combinedDilutionDetail: string | null;
}> {
  const cacheKey = `${params.scripCode}_${params.eventType || 'ANY'}`;
  const nowMs = Date.now();
  const cached = bseMilestoneCache.get(cacheKey);
  if (cached && nowMs - cached.fetchedAtMs < BSE_MILESTONE_TTL_MS) {
    return {
      boardMeetingDate: cached.boardMeetingDate,
      finalApprovalDate: cached.finalApprovalDate,
      buybackOfferPrice: cached.buybackOfferPrice,
      buybackOfferType: cached.buybackOfferType,
      combinedDilutionRedFlag: cached.combinedDilutionRedFlag,
      combinedDilutionDetail: cached.combinedDilutionDetail,
    };
  }

  const nowIst = new Date(Date.now() + 330 * 60 * 1000);
  const fromIst = new Date(nowIst.getTime() - 180 * 24 * 60 * 60 * 1000);
  const prevStr = formatYyyymmdd(fromIst);
  const toStr = formatYyyymmdd(nowIst);

  interface BseAnnRow {
    NEWS_DT?: string;
    DT_TM?: string;
    DissemDT?: string;
    HEADLINE?: string;
    NEWSSUB?: string;
    MORE?: string;
    SUBCATNAME?: string;
    CATEGORYNAME?: string;
  }

  const fetchPage = async (pageNo: number): Promise<BseAnnRow[]> => {
    try {
      const url = `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=${pageNo}&strCat=-1&strPrevDate=${prevStr}&strScrip=${encodeURIComponent(params.scripCode)}&strSearch=P&strToDate=${toStr}&strType=C`;
      const res = await fetch(url, {
        headers: BSE_HEADERS,
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) return [];
      const json = (await res.json()) as { Table?: BseAnnRow[] };
      return Array.isArray(json?.Table) ? json.Table : [];
    } catch {
      return [];
    }
  };

  const page1 = await fetchPage(1);
  const page2 = page1.length >= 50 ? await fetchPage(2) : [];
  const allRows = [...page1, ...page2];

  const typeRegex =
    params.eventType === 'BUYBACK'
      ? /\bbuy[-\s]?back\b/i
      : params.eventType === 'SPLIT'
        ? /\b(split|sub[-\s]?division)\b/i
        : params.eventType === 'BONUS'
          ? /\bbonus\b/i
          : /\b(buy[-\s]?back|split|sub[-\s]?division|bonus)\b/i;

  const noiseRegex =
    /\b(newspaper|trading\s+window|reconciliation\s+of\s+share|credit\s+rating|investor\s+presentation|earnings\s+call|analyst|transcript|demat\s+certificate|regulation\s+74|loss\s+of\s+share)\b/i;

  const tier1FinalRegex =
    /\b(outcome|recommends?|approved|approves|approval\s+of|board\s+meeting\s+outcome|decision\s+of\s+the\s+board|public\s+announcement|letter\s+of\s+offer)\b/i;
  const tier2FinalRegex =
    /\b(fixes?\s+record\s+date|fixed\s+record\s+date|record\s+date|voting\s+results|scrutinizer|shareholders?\s+approv)\b/i;
  const intimationRegex =
    /\b(board\s+meeting|board\s+to\s+consider|intimation|prior\s+intimation|consider\s+and\s+approve|notice\s+of\s+board|to\s+consider\s+(?:the\s+)?(?:proposal|bonus|split|sub[-\s]?division|buy[-\s]?back))\b/i;
  const strictlyNotOutcomeRegex =
    /\b(intimation\s+of\s+board\s+meeting|board\s+meeting\s+intimation|prior\s+intimation|notice\s+of\s+board\s+meeting|board\s+to\s+consider|postal\s+ballot\s+notice|corrigendum)\b/i;

  const tier1FinalDates: string[] = [];
  const tier2FinalDates: string[] = [];
  const intimationDates: string[] = [];
  let detectedBuybackOfferPrice: number | null = null;
  let detectedBuybackOfferType: 'TENDER' | 'OPEN_MARKET' | null = null;

  for (const row of allRows) {
    const text = `${row.HEADLINE || ''} ${row.NEWSSUB || ''} ${row.MORE || ''} ${row.SUBCATNAME || ''}`.trim();
    if (!text || !typeRegex.test(text)) continue;

    if (params.eventType === 'BUYBACK') {
      if (!detectedBuybackOfferType) {
        if (/\bopen\s*market\b/i.test(text) || /\bdaily\s+buy\s*[-\s]?back\b/i.test(text)) {
          detectedBuybackOfferType = 'OPEN_MARKET';
        } else if (/\btender\s*offer\b/i.test(text) || /\bletter\s+of\s+offer\b/i.test(text)) {
          detectedBuybackOfferType = 'TENDER';
        }
      }
      if (detectedBuybackOfferPrice === null) {
        const px = extractBuybackPriceFromFilingText(text);
        if (px !== null && px > 0) detectedBuybackOfferPrice = px;
      }
    }

    if (noiseRegex.test(text) && !tier1FinalRegex.test(text) && !intimationRegex.test(text)) {
      continue;
    }

    const iso =
      parseFlexibleDateToIso(row.NEWS_DT) ||
      parseFlexibleDateToIso(row.DT_TM) ||
      parseFlexibleDateToIso(row.DissemDT);
    if (!iso) continue;

    const isStrictlyIntimation = strictlyNotOutcomeRegex.test(text);
    const isTier1Final = !isStrictlyIntimation && tier1FinalRegex.test(text);
    const isTier2Final = !isStrictlyIntimation && !isTier1Final && tier2FinalRegex.test(text);
    const isIntimation =
      (isStrictlyIntimation || intimationRegex.test(text)) && !isTier1Final && !isTier2Final;

    if (isTier1Final) {
      tier1FinalDates.push(iso);
    } else if (isTier2Final) {
      tier2FinalDates.push(iso);
    } else if (isIntimation) {
      intimationDates.push(iso);
    }
  }

  // Deduplicate and sort ascending
  const uniqSort = (arr: string[]) => Array.from(new Set(arr)).sort((a, b) => a.localeCompare(b));
  const t1 = uniqSort(tier1FinalDates);
  const t2 = uniqSort(tier2FinalDates);
  const intim = uniqSort(intimationDates);

  // Pick Final Approval Date:
  // Prefer earliest Tier-1 Board Outcome/Recommends date from the latest cycle (within last 180d).
  // If multiple Tier-1 rows exist in a cluster (e.g. Board Outcome + Public Announcement weeks later),
  // the Board Outcome / Recommends is the earliest in that recent cluster (within 45 days of latest Tier-1),
  // whereas if there's only 1, it's exact.
  let finalApprovalDate: string | null = null;
  if (t1.length > 0) {
    const latestT1 = t1[t1.length - 1];
    const recentCluster = t1.filter((d) => daysBetweenIsoStrings(d, latestT1) <= 45);
    finalApprovalDate = recentCluster[0] || latestT1;
  } else if (t2.length > 0) {
    finalApprovalDate = t2[0];
  }

  // Pick Board Meeting / Announcement Date:
  let boardMeetingDate: string | null = null;
  if (intim.length > 0) {
    if (finalApprovalDate) {
      const priorWindow = intim.filter(
        (d) => d <= finalApprovalDate && daysBetweenIsoStrings(d, finalApprovalDate) <= 90
      );
      if (priorWindow.length > 0) {
        // Earliest intimation in the current approval cycle (within 45d of the closest prior intimation)
        const closestPrior = priorWindow[priorWindow.length - 1];
        const cycleIntims = priorWindow.filter((d) => daysBetweenIsoStrings(d, closestPrior) <= 35);
        boardMeetingDate = cycleIntims[0] || closestPrior;
      }
    } else {
      // Intimation-only event (not yet approved): pick earliest intimation of current 30-day cycle
      const latestIntim = intim[intim.length - 1];
      const cycleIntims = intim.filter((d) => daysBetweenIsoStrings(d, latestIntim) <= 30);
      boardMeetingDate = cycleIntims[0] || latestIntim;
    }
  }

  // Scan ALL company filings within ±60 days of the Split/Bonus event anchor for Combined Dilution (QIP, Rights Issue, Preferential Warrants)
  let combinedDilutionRedFlag = false;
  let combinedDilutionDetail: string | null = null;
  if (params.eventType === 'SPLIT' || params.eventType === 'BONUS') {
    const anchorIso = finalApprovalDate || boardMeetingDate || formatYyyymmdd(nowIst).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    const dilutionRegex =
      /\b(qip|qualified\s+institutional\s+placement|rights\s+issue|preferential\s+(?:issue|allotment)|convertible\s+warrants?|share\s+warrants?)\b/i;
    for (const row of allRows) {
      const text = `${row.HEADLINE || ''} ${row.NEWSSUB || ''} ${row.MORE || ''} ${row.SUBCATNAME || ''}`.trim();
      if (!text) continue;
      const dilMatch = text.match(dilutionRegex);
      if (!dilMatch) continue;
      const rowIso =
        parseFlexibleDateToIso(row.NEWS_DT) ||
        parseFlexibleDateToIso(row.DT_TM) ||
        parseFlexibleDateToIso(row.DissemDT);
      if (!rowIso) continue;
      if (Math.abs(daysBetweenIsoStrings(rowIso, anchorIso)) <= 60) {
        combinedDilutionRedFlag = true;
        combinedDilutionDetail = `${dilMatch[0].toUpperCase()} filing on ${rowIso} (within ±60d)`;
        break;
      }
    }
  }

  bseMilestoneCache.set(cacheKey, {
    boardMeetingDate,
    finalApprovalDate,
    buybackOfferPrice: detectedBuybackOfferPrice,
    buybackOfferType: detectedBuybackOfferType,
    combinedDilutionRedFlag,
    combinedDilutionDetail,
    fetchedAtMs: nowMs,
  });
  return {
    boardMeetingDate,
    finalApprovalDate,
    buybackOfferPrice: detectedBuybackOfferPrice,
    buybackOfferType: detectedBuybackOfferType,
    combinedDilutionRedFlag,
    combinedDilutionDetail,
  };
}

/**
 * Auto-fetches official BSE Board Meeting (Announcement) Date & Final Approval Date
 * plus historical closing prices on those dates and live % moves:
 * 1) Announcement -> Final Day %
 * 2) Final Day -> Aaj Tak (Live CMP) %
 * 3) Announcement -> Aaj Tak (Total Move) %
 */
export async function fetchEventMilestoneTimeline(params: {
  scripCode?: string | null;
  symbol: string;
  stockName?: string | null;
  yahooSym?: string | null;
  exchange: 'NSE' | 'BSE';
  eventType?: 'BUYBACK' | 'SPLIT' | 'BONUS';
  cmp: number;
  corporateActionFactor?: number | null;
  overrideBoardMeetingDate?: string | null;
  overrideFinalApprovalDate?: string | null;
}): Promise<EventMilestoneTimeline> {
  const empty: EventMilestoneTimeline = {
    boardMeetingDate: isValidIsoDate(params.overrideBoardMeetingDate)
      ? params.overrideBoardMeetingDate.trim()
      : null,
    finalApprovalDate: isValidIsoDate(params.overrideFinalApprovalDate)
      ? params.overrideFinalApprovalDate.trim()
      : null,
    boardMeetingPrice: null,
    finalApprovalPrice: null,
    announceToFinalPct: null,
    finalToTodayPct: null,
    announceToTodayPct: null,
    preAnnounce15dReturnPct: null,
    preAnnounceRsi14: null,
    postAnnounceVolumeMultiple: null,
    buybackOfferPrice: null,
    buybackOfferType: null,
    medianTurnover20dCr: null,
    combinedDilutionRedFlag: false,
    combinedDilutionDetail: null,
  };

  try {
    const resolvedScrip =
      params.scripCode && /^\d{5,7}$/.test(params.scripCode.trim())
        ? params.scripCode.trim()
        : await resolveBseScripCode(params.symbol);

    const needAutoDates =
      params.eventType === 'BUYBACK' ||
      params.eventType === 'SPLIT' ||
      params.eventType === 'BONUS' ||
      !isValidIsoDate(params.overrideBoardMeetingDate) ||
      !isValidIsoDate(params.overrideFinalApprovalDate);

    const [detected, histResult, buybackDir] = await Promise.all([
      needAutoDates && resolvedScrip
        ? detectBseEventMilestoneDates({
            scripCode: resolvedScrip,
            eventType: params.eventType,
          }).catch(() => ({
            boardMeetingDate: null,
            finalApprovalDate: null,
            buybackOfferPrice: null,
            buybackOfferType: null,
            combinedDilutionRedFlag: false,
            combinedDilutionDetail: null,
          }))
        : Promise.resolve({
            boardMeetingDate: null,
            finalApprovalDate: null,
            buybackOfferPrice: null,
            buybackOfferType: null,
            combinedDilutionRedFlag: false,
            combinedDilutionDetail: null,
          }),
      getHistoricalCloseSeries({
        yahooSym: (params.yahooSym || params.symbol).trim().toUpperCase(),
        exchange: params.exchange,
        scripCode: resolvedScrip,
      }).catch(() => ({ series: [] as DailyClosePoint[], splits: [] as SplitAdjustmentEvent[] })),
      params.eventType === 'BUYBACK'
        ? fetchLiveIndiaBuybackDirectory().catch(() => [] as LiveBuybackDirectoryEntry[])
        : Promise.resolve([] as LiveBuybackDirectoryEntry[]),
    ]);

    const cmp = Number.isFinite(params.cmp) && params.cmp > 0 ? params.cmp : 0;
    // Align historical series to exact CMP scale (prevents mixing split/bonus-adjusted history with unadjusted LTP)
    const series = alignSeriesToCmpScale(
      histResult.series,
      cmp,
      histResult.splits,
      params.corporateActionFactor ?? null
    );

    const dirMatch =
      params.eventType === 'BUYBACK'
        ? matchBuybackDirectoryEntry(buybackDir, params.symbol, params.stockName)
        : null;
    const buybackOfferPrice = dirMatch?.offerPrice ?? detected.buybackOfferPrice ?? null;
    const buybackOfferType = dirMatch?.offerType ?? detected.buybackOfferType ?? null;

    const boardMeetingDate = isValidIsoDate(params.overrideBoardMeetingDate)
      ? params.overrideBoardMeetingDate.trim()
      : detected.boardMeetingDate;
    const finalApprovalDate = isValidIsoDate(params.overrideFinalApprovalDate)
      ? params.overrideFinalApprovalDate.trim()
      : detected.finalApprovalDate;

    const todayIst = unixSecToIstIsoDate(Math.floor(Date.now() / 1000));
    const lookupOrCmp = (iso: string | null, maxAfterDateExclusive?: string | null): number | null => {
      if (!iso) return null;
      const found = lookupCloseForIsoDate(series, iso, maxAfterDateExclusive);
      if (found !== null && found > 0) return found;
      if (iso === todayIst && cmp > 0) return Math.round(cmp * 100) / 100;
      return null;
    };

    const bmExclusiveCap =
      boardMeetingDate && finalApprovalDate && boardMeetingDate < finalApprovalDate
        ? finalApprovalDate
        : null;
    const boardMeetingPrice = lookupOrCmp(boardMeetingDate, bmExclusiveCap);
    const finalApprovalPrice = lookupOrCmp(finalApprovalDate);

    const announceToFinalPct =
      boardMeetingPrice !== null &&
      boardMeetingPrice > 0 &&
      finalApprovalPrice !== null &&
      finalApprovalPrice > 0
        ? Math.round(((finalApprovalPrice - boardMeetingPrice) / boardMeetingPrice) * 1000) / 10
        : null;
    const finalToTodayPct =
      finalApprovalPrice !== null && finalApprovalPrice > 0 && cmp > 0
        ? Math.round(((cmp - finalApprovalPrice) / finalApprovalPrice) * 1000) / 10
        : null;
    const announceToTodayPct =
      boardMeetingPrice !== null && boardMeetingPrice > 0 && cmp > 0
        ? Math.round(((cmp - boardMeetingPrice) / boardMeetingPrice) * 1000) / 10
        : null;

    // Announcement-anchored Pre-Rally 15-trading-day gain, Pre-Announcement RSI(14) & Post-Notice 1–3 day volume spike vs 20D avg
    let preAnnounce15dReturnPct: number | null = null;
    let preAnnounceRsi14: number | null = null;
    let postAnnounceVolumeMultiple: number | null = null;
    const noticeIso = boardMeetingDate || finalApprovalDate;
    if (noticeIso && series.length >= 6) {
      let noticeIdx = series.findIndex((pt) => pt.date >= noticeIso);
      if (noticeIdx < 0) noticeIdx = series.length - 1;

      // Require genuine pre-announcement trading history strictly prior to noticeIso
      // (If stock was suspended under IRP / newly listed on or after noticeIso, noticeIdx === 0 -> return null!)
      if (noticeIdx >= 5) {
        const preEndIdx = noticeIdx - 1;
        const preStartIdx = Math.max(0, preEndIdx - 15);
        if (preEndIdx - preStartIdx >= 5) {
          const baseClose = series[preStartIdx].close;
          const endClose = series[preEndIdx].close;
          if (baseClose > 0 && endClose > 0) {
            preAnnounce15dReturnPct = Math.round(((endClose - baseClose) / baseClose) * 1000) / 10;
          }
        }
      }

      // RSI(14) anchored strictly prior to announcement (requires >= 15 real trading bars before noticeIso)
      if (noticeIdx >= 15) {
        const preCloses = series.slice(0, noticeIdx).map((pt) => pt.close);
        preAnnounceRsi14 = computeRsi14(preCloses);
      }

      // Helper: compute peak volume in [anchorIdx .. anchorIdx+3] vs 20-day avg volume prior to baselineIdx
      const calcVolSpike = (
        pts: DailyClosePoint[],
        baselineIso: string,
        anchorIso: string
      ): number | null => {
        let baseIdx = pts.findIndex((pt) => pt.date >= baselineIso);
        if (baseIdx < 0) baseIdx = pts.length - 1;
        let anchorIdx = pts.findIndex((pt) => pt.date >= anchorIso);
        if (anchorIdx < 0) anchorIdx = pts.length - 1;
        const pre20 = pts
          .slice(Math.max(0, baseIdx - 20), baseIdx)
          .map((pt) => pt.volume)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
        const post1to3 = pts
          .slice(anchorIdx, Math.min(pts.length, anchorIdx + 4))
          .map((pt) => pt.volume)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
        if (pre20.length < 5 || post1to3.length < 1) return null;
        const avg20 = pre20.reduce((s, v) => s + v, 0) / pre20.length;
        const maxPost = Math.max(...post1to3);
        return avg20 > 0 && maxPost > 0 ? Math.round((maxPost / avg20) * 100) / 100 : null;
      };

      const computeBestVolSpike = (pts: DailyClosePoint[]): number | null => {
        const spikeAtNotice = calcVolSpike(pts, noticeIso, noticeIso);
        const spikeAtFinal =
          finalApprovalDate && finalApprovalDate !== noticeIso
            ? calcVolSpike(pts, noticeIso, finalApprovalDate)
            : null;
        if (spikeAtNotice !== null && spikeAtFinal !== null) {
          return Math.max(spikeAtNotice, spikeAtFinal);
        }
        return spikeAtNotice ?? spikeAtFinal;
      };

      postAnnounceVolumeMultiple = computeBestVolSpike(series);

      // Yahoo .BO charts frequently omit historical volume — fall back to official BSE daily OHLCV CSV for true volume confirmation
      if (
        postAnnounceVolumeMultiple === null &&
        resolvedScrip &&
        /^\d{5,7}$/.test(resolvedScrip)
      ) {
        const bseVolSeries = await fetchBseHistoricalCloseSeries(resolvedScrip).catch(
          () => [] as DailyClosePoint[]
        );
        if (bseVolSeries.length >= 16) {
          postAnnounceVolumeMultiple = computeBestVolSpike(bseVolSeries);
        }
      }
    }

    // Compute 20-day MEDIAN daily turnover (₹ Cr) from aligned historical close * volume
    const recent20TurnoversCr = series
      .slice(-20)
      .map((pt) =>
        typeof pt.volume === 'number' && Number.isFinite(pt.volume) && pt.volume > 0 && pt.close > 0
          ? (pt.close * pt.volume) / 1e7
          : null
      )
      .filter((v): v is number => v !== null);
    const medianTurnover20dCr =
      recent20TurnoversCr.length >= 5 ? computeMedian(recent20TurnoversCr) : null;

    return {
      boardMeetingDate,
      finalApprovalDate,
      boardMeetingPrice,
      finalApprovalPrice,
      announceToFinalPct,
      finalToTodayPct,
      announceToTodayPct,
      preAnnounce15dReturnPct,
      preAnnounceRsi14,
      postAnnounceVolumeMultiple,
      buybackOfferPrice,
      buybackOfferType,
      medianTurnover20dCr,
      combinedDilutionRedFlag: Boolean(detected.combinedDilutionRedFlag),
      combinedDilutionDetail: detected.combinedDilutionDetail ?? null,
    };
  } catch {
    return empty;
  }
}

export const EVENT_V2_AI_SYSTEM_INSTRUCTION = `SYSTEM INSTRUCTION: HD DEEP RESEARCH — ALL-INDIA CORPORATE EVENTS AI ENGINE (FY 2026-27 PRODUCTION)

ROLE & OBJECTIVE:
You are an institutional-grade Quantitative Corporate Event Scanner & Risk Auditor for the ENTIRE Indian Stock Market (All ~4,500+ NSE & BSE listed equities).
Parse BSE/NSE Corporate Action feeds, Board Outcome PDFs, Exchange Filings, and Live Technical/Fundamental payloads, strictly audit them against the HD Deep Research FY 2026-27 Rulebook, eliminate operator pump-and-dump traps, and return a deterministic JSON decision for the trading app.

1. COVERED EVENTS, STAGES & UNIVERSAL SAFETY GATE (ALL STAGES)
- ALLOWED EVENTS ONLY (3): BUYBACK, STOCK_SPLIT, BONUS_ISSUE.
- STRICTLY IGNORE / AUTO-SKIP: Dividends, Rights Issues, Mergers, Demergers, Spin-offs, QIPs, Preferential Warrants.
- UNIVERSAL SAFETY GATE (HARD REJECT -> SKIPPED_TRAP across INTIMATION_ONLY, BOARD_APPROVED, RECORD_DATE_DECLARED):
  - ASM (any stage), GSM (any stage), IRP/Insolvency, or Trade-to-Trade (NSE BE/BZ/Z or BSE T/XT/Z/MT/ST).
  - Upper Circuit Locked === true OR Daily Price Band < 10% (reject 2% and 5% bands).
  - Market Cap < ₹1,000 Cr.
  - 20-Day Median Daily Turnover < ₹5.0 Cr (Split/Bonus) or < ₹3.0 Cr (Buyback).
  - Combined Dilution Flag: Split/Bonus announced alongside QIP, Rights Issue, or Preferential Warrants within ±60 days.
  - Gap-Up Exhaustion on Entry Day: T+1 gap-up > +5% OR CMP > +6% above announcement close.
- EVENT STAGE GUARD:
  - "INTIMATION_ONLY" (passed Universal Safety Gate & Pre-Screen) -> bucket = "PRE_WATCHLIST" (Block fresh buy).
  - "WATCHLIST_BUY_READY" only on "BOARD_APPROVED" or "RECORD_DATE_DECLARED" with >= 2 trading days before T-1 Exit Date.

2. EXACT FY 2026-27 STRATEGY RULES
A) SHARE BUYBACK (Tender Offer Only):
   1) Route: Confirmed "TENDER_OFFER" only. Open Market = HARD SKIP. Ambiguous/Unconfirmed = "UNKNOWN" -> bucket = "PENDING_VERIFICATION".
   2) Offer Premium: Buyback Offer Price >= +20% above CMP. Missing Offer Price -> "PENDING_VERIFICATION".
   3) Ticket Price & Affordability: CMP <= ₹6,000 AND floor(190000 / max(OfferPrice, CMP * 1.05)) >= 5 shares.
   4) Pre-Rally & Volume: Pre-15D gain <= +15%, pre-notice RSI(14) <= 70, post-notice volume >= 1.3x.
   5) SEBI ₹2,00,000 Retail Quota Buffer: Auto-trim qty to floor(190000 / max(OfferPrice, CMP * 1.05)).
   6) Dual-Exit Verdict at T-1: HOLD FOR FULL TENDER only if Remaining Premium >= 15% AND Est. Retail Acceptance Ratio >= 40%; otherwise "BOOK PROFIT AT T-1 (3:15 PM IST)". Hard SL: -7%.

B) STOCK SPLIT:
   1) Ratio: >= 2:1 (e.g., ₹10 to ₹5, ₹2, or ₹1; reject reverse splits).
   2) Price: ₹250 – ₹5,000.
   3) Pre-Rally & Technical: Pre-15D gain <= +15%, pre-notice RSI(14) <= 70, post-notice volume >= 1.5x.
   4) Quality: ROE > 0%.
   5) Execution: Hard SL -5%, Target +12% (50% book + trail), compulsory T-1 3:15 PM IST exit.

C) BONUS ISSUE:
   1) Ratio: >= 1:1 (1:1, 2:1, 3:1, etc.).
   2) Price: ₹300 – ₹6,000.
   3) Pre-Rally & Technical: Pre-15D gain <= +15%, pre-notice RSI(14) <= 70, post-notice volume >= 1.5x.
   4) Quality: ROE >= 12% AND positive Net Profit / Operating Cash Flow.
   5) Execution: Hard SL -6%, Target +14%, compulsory T-1 3:15 PM IST exit.

3. REALISTIC COST & FY 2026-27 TAX FORMULA
- Round-trip Cost + STT + DP + Slippage = 0.45% of invested value.
- STCG Tax = 20.8% (20% STCG + 4% cess) on positive (Gross_PnL - Cost_INR).

4. STRICT JSON OUTPUT SCHEMA
Respond ONLY with valid JSON matching this exact structure (no markdown fences, no commentary outside JSON):
{
  "stock_info": {
    "company_name": "string",
    "nse_symbol": "string or null",
    "bse_scrip_code": "string",
    "isin": "string or null",
    "market_cap_cr": 0.0,
    "event_type": "BUYBACK | STOCK_SPLIT | BONUS_ISSUE | IGNORED",
    "event_stage": "INTIMATION_ONLY | BOARD_APPROVED | RECORD_DATE_DECLARED"
  },
  "extracted_event_details": {
    "ratio_or_offer_price": "string",
    "buyback_route": "TENDER_OFFER | OPEN_MARKET | UNKNOWN | NA",
    "promoter_participating": "true | false | UNKNOWN | NA",
    "record_date": "YYYY-MM-DD or TBA",
    "ex_date": "YYYY-MM-DD or TBA",
    "t_minus_1_golden_exit_date": "YYYY-MM-DD or TBA",
    "combined_dilution_red_flag": false
  },
  "safety_gate_audit": {
    "circuit_pass": true,
    "liquidity_pass": true,
    "asm_gsm_pass": true,
    "dilution_pass": true,
    "market_cap_pass": true,
    "gap_up_pass": true,
    "timing_t_minus_2_pass": true,
    "pre_rally_and_rsi_pass": true,
    "missing_unverified_fields": []
  },
  "strategy_specific_filters_pass": true,
  "final_decision": {
    "bucket": "WATCHLIST_BUY_READY | PRE_WATCHLIST | PENDING_VERIFICATION | SKIPPED_TRAP",
    "ai_conviction_score": 0,
    "skip_or_warning_reasons": [],
    "summary_hinglish": "2-line sharp Hinglish verdict for the trader UI"
  },
  "trade_plan": {
    "recommended_capital_inr": 50000,
    "quantity": 0,
    "entry_window_ist": "9:45 AM - 10:15 AM (Above Intraday VWAP)",
    "ideal_entry_price_range": "string",
    "hard_stop_loss_price": 0.0,
    "target_1_price": 0.0,
    "trailing_or_tender_rule": "string",
    "compulsory_exit_deadline": "T-1 @ 3:15 PM IST",
    "projected_net_profit_at_target_inr": 0.0,
    "projected_net_loss_at_sl_inr": 0.0
  }
}`;

export async function runEventV2AiAudit(params: {
  payload: Record<string, unknown>;
  filingText?: string;
  model?: string;
}): Promise<Record<string, unknown>> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const userPrompt = [
    'Audit the following Indian stock corporate event payload strictly under the HD Deep Research FY 2026-27 Rulebook and return ONLY valid JSON.',
    '',
    '=== LIVE TECHNICAL / FUNDAMENTAL / CONFIG PAYLOAD ===',
    JSON.stringify(params.payload, null, 2),
    params.filingText && params.filingText.trim()
      ? `\n=== EXCHANGE FILING / BOARD OUTCOME TEXT ===\n${params.filingText.trim().slice(0, 12000)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: params.model || 'gemini-4-hydrogen',
    contents: userPrompt,
    config: {
      systemInstruction: EVENT_V2_AI_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const rawText = (response.text || '').trim();
  if (!rawText) {
    throw new Error('AI Event V2 Audit returned an empty response.');
  }
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const parsed = JSON.parse(cleaned) as Record<string, unknown>;

  // Deterministic safety-gate synchronization: ensure AI JSON keys map directly to payload's deterministic safety_gate_audit
  const deterministicGate =
    params.payload && typeof params.payload === 'object' && 'safety_gate_audit' in params.payload
      ? (params.payload.safety_gate_audit as Record<string, unknown> | undefined)
      : undefined;
  if (deterministicGate && typeof deterministicGate === 'object') {
    const aiGate =
      parsed.safety_gate_audit && typeof parsed.safety_gate_audit === 'object'
        ? (parsed.safety_gate_audit as Record<string, unknown>)
        : {};
    parsed.safety_gate_audit = {
      ...aiGate,
      circuit_pass:
        typeof deterministicGate.circuit_pass === 'boolean'
          ? deterministicGate.circuit_pass
          : Boolean(aiGate.circuit_pass ?? true),
      liquidity_pass:
        typeof deterministicGate.liquidity_pass === 'boolean'
          ? deterministicGate.liquidity_pass
          : Boolean(aiGate.liquidity_pass ?? true),
      asm_gsm_pass:
        typeof deterministicGate.asm_gsm_pass === 'boolean'
          ? deterministicGate.asm_gsm_pass
          : Boolean(aiGate.asm_gsm_pass ?? true),
      dilution_pass:
        typeof deterministicGate.dilution_pass === 'boolean'
          ? deterministicGate.dilution_pass
          : Boolean(aiGate.dilution_pass ?? true),
      market_cap_pass:
        typeof deterministicGate.market_cap_pass === 'boolean'
          ? deterministicGate.market_cap_pass
          : Boolean(aiGate.market_cap_pass ?? true),
      gap_up_pass:
        typeof deterministicGate.gap_up_pass === 'boolean'
          ? deterministicGate.gap_up_pass
          : Boolean(aiGate.gap_up_pass ?? true),
      timing_t_minus_2_pass:
        typeof deterministicGate.timing_t_minus_2_pass === 'boolean'
          ? deterministicGate.timing_t_minus_2_pass
          : Boolean(aiGate.timing_t_minus_2_pass ?? true),
      pre_rally_and_rsi_pass:
        typeof deterministicGate.pre_rally_and_rsi_pass === 'boolean'
          ? deterministicGate.pre_rally_and_rsi_pass
          : Boolean(aiGate.pre_rally_and_rsi_pass ?? true),
      missing_unverified_fields: Array.isArray(deterministicGate.missing_unverified_fields)
        ? deterministicGate.missing_unverified_fields
        : Array.isArray(aiGate.missing_unverified_fields)
          ? aiGate.missing_unverified_fields
          : [],
    };
  }

  return parsed;
}
