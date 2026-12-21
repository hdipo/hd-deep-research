import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  IpoIssueType,
  IpoMultibaggerCandidate,
  IpoMultibaggerScanResponse,
  IpoSqglpGateCheck,
  IpoStabilizationBadge,
} from '../src/types.ts';
import {
  canAttemptSourceRequest,
  recordSourceFailure,
  recordSourceSuccess,
} from './sourceHealthTracker.ts';

export interface RawIpoListingMeta {
  symbol: string;
  companyName: string;
  exchange: 'NSE' | 'BSE';
  listingDate: string; // YYYY-MM-DD
  issuePrice: number;
  freshPct: number;
  ofsPct: number;
  issueType: IpoIssueType;
}

export interface IpoDailyBar {
  iso: string;
  close: number;
  high: number;
  low: number;
}

export interface IpoFundamentalMetrics {
  marketCapCr: number | null;
  cfoToPat: number | null;
  peRatio: number | null;
  rocePct: number | null;
  roePct: number | null;
  debtToEquity: number | null;
}

export interface IpoEvaluationInput {
  meta: RawIpoListingMeta;
  bars: IpoDailyBar[];
  currentPrice: number | null;
  fundamentals: IpoFundamentalMetrics;
}

interface CachedIpoScanFile {
  version: 1;
  cachedAtMs: number;
  fundamentalsBySym: Record<string, { fetchedAtMs: number; data: IpoFundamentalMetrics }>;
  lastResponse: IpoMultibaggerScanResponse | null;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IPO_CACHE_PATH = path.resolve(__dirname, '..', 'data', 'ipo-multibagger-cache.json');

const SCAN_RESPONSE_TTL_MS = 10 * 60 * 1000; // 10 min live scan cache
const FUNDAMENTALS_TTL_MS = 12 * 60 * 60 * 1000; // 12h fundamental cache per IPO
const CHITTORGARH_LIST_TTL_MS = 6 * 60 * 60 * 1000; // 6h mainboard IPO directory cache

let cachedDirectory: { fetchedAtMs: number; rows: RawIpoListingMeta[] } | null = null;
let cachedYahooCrumb: { cookie: string; crumb: string; fetchedAtMs: number } | null = null;
let yahooCrumbInFlight: Promise<{ cookie: string; crumb: string } | null> | null = null;
let inFlightScan: Promise<IpoMultibaggerScanResponse> | null = null;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function getTodayIstIsoForIpo(now = new Date()): string {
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

function subtractDaysIso(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '2025-01-01';
  return new Date(ms - days * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetweenIsoDates(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return -1;
  return Math.round((b - a) / 86_400_000);
}

export function classifyIpoIssueType(freshPct: number, ofsPct: number): IpoIssueType {
  if (ofsPct >= 99.5 || (freshPct <= 0.5 && ofsPct > 0)) return 'Pure OFS';
  if (freshPct >= 99.5 || (ofsPct <= 0.5 && freshPct > 0)) return 'Fresh Issue';
  return 'Fresh + OFS';
}

/**
 * Pure, deterministic evaluator implementing all 4 IPO Multibagger rules:
 * 1. 90-Day Stabilization Guard (<90 trading days => WAIT 90 DAYS; >=90 & >=-5% => IPO STABILIZED (PASS); <=-14% => BIG FAILURE RISK)
 * 2. Day-1 Hype + Pure OFS Trap Alert (D1 >= +40% OR (D1 >= +15% AND Pure OFS))
 * 3. Post-90D SQGLP Quality Gate (CFO/PAT >= 0.8x, P/E < 35x, ROCE/ROE >= 15%, D/E < 0.5x)
 * 4. Already-Run Flag for extended moves without a base
 */
export function evaluateIpoMultibaggerCandidate(
  input: IpoEvaluationInput,
  todayIso: string
): IpoMultibaggerCandidate {
  const { meta, bars, currentPrice, fundamentals } = input;
  const daysListed = Math.max(0, daysBetweenIsoDates(meta.listingDate, todayIso));
  const tradingDaysListed = bars.length;

  const d1Bar = bars.length > 0 ? bars[0] : null;
  const d1ClosePrice = d1Bar ? round2(d1Bar.close) : null;
  const d1GainPct =
    d1ClosePrice !== null && meta.issuePrice > 0
      ? round1(((d1ClosePrice - meta.issuePrice) / meta.issuePrice) * 100)
      : null;

  const day90Bar = bars.length >= 90 ? bars[89] : null;
  const day90ClosePrice = day90Bar ? round2(day90Bar.close) : null;
  const return90dVsD1ClosePct =
    day90ClosePrice !== null && d1ClosePrice !== null && d1ClosePrice > 0
      ? round1(((day90ClosePrice - d1ClosePrice) / d1ClosePrice) * 100)
      : null;

  const resolvedCurrentPrice =
    currentPrice !== null && Number.isFinite(currentPrice) && currentPrice > 0
      ? round2(currentPrice)
      : bars.length > 0
        ? round2(bars[bars.length - 1].close)
        : null;

  const cmpVsD1ClosePct =
    resolvedCurrentPrice !== null && d1ClosePrice !== null && d1ClosePrice > 0
      ? round1(((resolvedCurrentPrice - d1ClosePrice) / d1ClosePrice) * 100)
      : null;

  const cmpVs90dClosePct =
    resolvedCurrentPrice !== null && day90ClosePrice !== null && day90ClosePrice > 0
      ? round1(((resolvedCurrentPrice - day90ClosePrice) / day90ClosePrice) * 100)
      : null;

  // Rule 2: Strong Day-1 + Pure OFS Hype Trap Alert
  const hypeTrapRisk =
    d1GainPct !== null &&
    (d1GainPct >= 40 || (d1GainPct >= 15 && meta.issueType === 'Pure OFS'));
  const hypeTrapReason = hypeTrapRisk
    ? d1GainPct !== null && d1GainPct >= 40
      ? `D1 +${d1GainPct.toFixed(1)}% listing spike — Avoid chasing before 90-day stabilization.`
      : `Pure OFS + D1 +${d1GainPct?.toFixed(1)}% gain — Avoid chasing before 90-day stabilization.`
    : null;

  // Rule 1: 90-Day Stabilization Guard (requires both >= 90 calendar days and >= 90 trading days)
  let ipoBadge: IpoStabilizationBadge = 'WAIT 90 DAYS';
  let badgeHint =
    'Skip Day-1 hype (+40%+ listing gains). Wait for 90 trading days and the first post-listing quarterly result.';

  if (daysListed >= 90 && tradingDaysListed >= 90 && return90dVsD1ClosePct !== null) {
    if (return90dVsD1ClosePct >= -5) {
      ipoBadge = 'IPO STABILIZED (PASS)';
      badgeHint = 'Held ≥ -5% vs Day-1 close across the first 90 trading days.';
    } else if (return90dVsD1ClosePct <= -14) {
      ipoBadge = 'BIG FAILURE RISK';
      badgeHint = `90D return ${return90dVsD1ClosePct.toFixed(1)}% vs Day-1 close (≤ -14% failure zone).`;
    } else {
      ipoBadge = 'BELOW -5% BASE';
      badgeHint = `90D return ${return90dVsD1ClosePct.toFixed(1)}% vs Day-1 close (below -5% pass threshold).`;
    }
  }

  // Already-Run Flag: detect sharp rally without base consolidation
  let alreadyRunFlag = false;
  let alreadyRunReason: string | null = null;
  if (resolvedCurrentPrice !== null && bars.length >= 20) {
    const recent20 = bars.slice(-20);
    const recent50 = bars.slice(-Math.min(50, bars.length));
    const low20 = Math.min(...recent20.map((b) => b.low));
    const high20 = Math.max(...recent20.map((b) => b.high));
    const sma50 = recent50.reduce((sum, b) => sum + b.close, 0) / recent50.length;
    const distFromLow20Pct = low20 > 0 ? ((resolvedCurrentPrice - low20) / low20) * 100 : 0;
    const distAboveSma50Pct = sma50 > 0 ? ((resolvedCurrentPrice - sma50) / sma50) * 100 : 0;
    const range20Pct = low20 > 0 ? ((high20 - low20) / low20) * 100 : 0;

    const strongRally =
      (cmpVsD1ClosePct !== null && cmpVsD1ClosePct >= 80) ||
      (cmpVs90dClosePct !== null && cmpVs90dClosePct >= 60);

    if (
      strongRally &&
      (distFromLow20Pct >= 22 || distAboveSma50Pct >= 25 || range20Pct >= 30)
    ) {
      alreadyRunFlag = true;
      const moveLabel =
        cmpVs90dClosePct !== null && cmpVs90dClosePct >= 60
          ? `+${cmpVs90dClosePct.toFixed(1)}% vs 90D Close`
          : `+${(cmpVsD1ClosePct ?? 0).toFixed(1)}% vs D1 Close`;
      alreadyRunReason = `Already Run (${moveLabel}, +${round1(distAboveSma50Pct)}% above 50D avg without a tight base)`;
    }
  }

  // Rule 3: SQGLP Quality Gate (evaluated strictly ONLY after 90-day stabilization pass)
  const { cfoToPat, peRatio, rocePct, roePct, debtToEquity, marketCapCr } = fundamentals;

  const cfoPass = cfoToPat !== null ? cfoToPat >= 0.8 : null;
  const pePass = peRatio !== null ? peRatio > 0 && peRatio < 35 : null;
  const roceRoePass =
    rocePct !== null && roePct !== null
      ? rocePct >= 15 && roePct >= 15
      : rocePct !== null
        ? rocePct >= 15
        : roePct !== null
          ? roePct >= 15
          : null;
  const dePass = debtToEquity !== null ? debtToEquity < 0.5 : null;

  const sqglpChecks: IpoSqglpGateCheck[] = [
    {
      label: 'CFO / PAT',
      actualText: cfoToPat !== null ? `${cfoToPat.toFixed(2)}x` : 'N/A',
      targetText: '≥ 0.8x',
      passed: cfoPass,
    },
    {
      label: 'Live P/E',
      actualText: peRatio !== null ? `${peRatio.toFixed(1)}x` : 'N/A',
      targetText: '< 35x',
      passed: pePass,
    },
    {
      label: 'ROCE / ROE',
      actualText:
        rocePct !== null || roePct !== null
          ? `${rocePct !== null ? rocePct.toFixed(1) : '—'}% / ${roePct !== null ? roePct.toFixed(1) : '—'}%`
          : 'N/A',
      targetText: '≥ 15%',
      passed: roceRoePass,
    },
    {
      label: 'Debt / Equity',
      actualText: debtToEquity !== null ? `${debtToEquity.toFixed(2)}x` : 'N/A',
      targetText: '< 0.5x',
      passed: dePass,
    },
  ];

  const sqglpPassedCount = sqglpChecks.filter((c) => c.passed === true).length;
  const sqglpTotalChecks = sqglpChecks.length;
  const hasAnySqglpData = sqglpChecks.some((c) => c.passed !== null);

  let sqglpStatus = 'Pending (Wait 90D)';
  let isCandidate = false;

  if (ipoBadge === 'IPO STABILIZED (PASS)') {
    if (sqglpPassedCount === sqglpTotalChecks) {
      sqglpStatus = 'SQGLP PASS (4/4)';
      isCandidate = true;
    } else if (!hasAnySqglpData) {
      sqglpStatus = 'Pending Post-IPO Filings';
    } else {
      const misses = sqglpChecks.filter((c) => c.passed !== true).map((c) => c.label);
      sqglpStatus = `Watch (${sqglpPassedCount}/4 · Miss: ${misses.join(', ')})`;
    }
  } else if (ipoBadge === 'BIG FAILURE RISK') {
    sqglpStatus = 'Failed 90D Guard';
  } else if (ipoBadge === 'BELOW -5% BASE') {
    sqglpStatus = '90D Base Weak (< -5%)';
  }

  return {
    symbol: meta.symbol,
    companyName: meta.companyName,
    exchange: meta.exchange,
    listingDate: meta.listingDate,
    daysListed,
    tradingDaysListed,
    issueType: meta.issueType,
    issuePrice: round2(meta.issuePrice),
    freshPct: round1(meta.freshPct),
    ofsPct: round1(meta.ofsPct),
    d1ClosePrice,
    d1GainPct,
    day90ClosePrice,
    return90dVsD1ClosePct,
    currentPrice: resolvedCurrentPrice,
    cmpVsD1ClosePct,
    cmpVs90dClosePct,
    marketCapCr: marketCapCr !== null ? Math.round(marketCapCr) : null,
    cfoToPat: cfoToPat !== null ? round2(cfoToPat) : null,
    peRatio: peRatio !== null ? round1(peRatio) : null,
    rocePct: rocePct !== null ? round1(rocePct) : null,
    roePct: roePct !== null ? round1(roePct) : null,
    debtToEquity: debtToEquity !== null ? round2(debtToEquity) : null,
    ipoBadge,
    badgeHint,
    hypeTrapRisk,
    hypeTrapReason,
    alreadyRunFlag,
    alreadyRunReason,
    sqglpStatus,
    sqglpPassedCount,
    sqglpTotalChecks,
    sqglpChecks,
    isCandidate,
  };
}

function readDiskIpoCache(): CachedIpoScanFile {
  try {
    if (fs.existsSync(IPO_CACHE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(IPO_CACHE_PATH, 'utf8')) as CachedIpoScanFile;
      if (parsed && parsed.version === 1 && typeof parsed.fundamentalsBySym === 'object') {
        return parsed;
      }
    }
  } catch {
    // Ignore corrupt cache
  }
  return { version: 1, cachedAtMs: 0, fundamentalsBySym: {}, lastResponse: null };
}

function writeDiskIpoCache(cache: CachedIpoScanFile): void {
  try {
    const dir = path.dirname(IPO_CACHE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${IPO_CACHE_PATH}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
    fs.renameSync(tmp, IPO_CACHE_PATH);
  } catch (err) {
    console.warn(
      '[IPO-Multibagger] Failed to persist cache:',
      err instanceof Error ? err.message : String(err)
    );
  }
}

function parseNumberSafe(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[₹,%+\s,]/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === 'NA' || cleaned === 'N/A') return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

async function fetchMainboardIpoDirectory365d(todayIso: string): Promise<RawIpoListingMeta[]> {
  if (cachedDirectory && Date.now() - cachedDirectory.fetchedAtMs < CHITTORGARH_LIST_TTL_MS) {
    return cachedDirectory.rows;
  }

  const [yStr, mStr] = todayIso.split('-');
  const curYr = Number(yStr) || new Date().getUTCFullYear();
  const curMonth = Number(mStr) || 12;
  const prevYr = curYr - 1;
  const oneYrAgoIso = subtractDaysIso(todayIso, 364);

  const buildUrl = (yr: number, monthNum: number) => {
    const fy =
      monthNum >= 4
        ? `${yr}-${String((yr + 1) % 100).padStart(2, '0')}`
        : `${yr - 1}-${String(yr % 100).padStart(2, '0')}`;
    return `https://webnodejs.chittorgarh.com/cloud/report/data-read/82/1/${monthNum}/${yr}/${fy}/0/mainboard/0?search=&v=18-04`;
  };

  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
    Referer: 'https://www.chittorgarh.com/',
  };

  const responses = await Promise.all(
    [buildUrl(curYr, curMonth), buildUrl(prevYr, 12)].map((url) =>
      fetch(url, { headers, signal: AbortSignal.timeout(8000) })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    )
  );

  const rawRows: Array<Record<string, unknown>> = [];
  for (const r of responses) {
    const list = (r as { reportTableData?: Array<Record<string, unknown>> } | null)
      ?.reportTableData;
    if (Array.isArray(list)) rawRows.push(...list);
  }

  const bySym = new Map<string, RawIpoListingMeta>();
  for (const item of rawRows) {
    if (String(item['Issue Category'] || '').toLowerCase() !== 'mainboard') continue;
    const rawListingIso = String(item['~ListingDate'] || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawListingIso)) continue;
    if (rawListingIso < oneYrAgoIso || rawListingIso > todayIso) continue;

    const rawNse = String(item['~nse_symbol'] || '')
      .trim()
      .toUpperCase()
      .replace(/\.(NS|BO)$/i, '');
    const rawBse = String(item['~bse_script_code'] || '').trim();
    const symbol = /^[A-Z0-9&-]{1,20}$/.test(rawNse)
      ? rawNse
      : /^\d{5,6}$/.test(rawBse)
        ? rawBse
        : '';
    if (!symbol || bySym.has(symbol)) continue;

    const exchange: 'NSE' | 'BSE' = /^[A-Z0-9&-]{1,20}$/.test(rawNse) ? 'NSE' : 'BSE';
    const issuePrice = parseNumberSafe(item['Issue Price (Rs.)']);
    if (!issuePrice || issuePrice <= 0) continue;

    const freshPct = parseNumberSafe(item['Fresh Capital as % of Issue Amount']) ?? 0;
    const ofsPct = parseNumberSafe(item['Offer for sale as % of Issue Amount']) ?? 0;
    const companyName =
      String(item['~IPO'] || symbol)
        .replace(/\s+IPO$/i, '')
        .trim() || symbol;

    bySym.set(symbol, {
      symbol,
      companyName,
      exchange,
      listingDate: rawListingIso,
      issuePrice,
      freshPct,
      ofsPct,
      issueType: classifyIpoIssueType(freshPct, ofsPct),
    });
  }

  const rows = Array.from(bySym.values()).sort((a, b) =>
    b.listingDate.localeCompare(a.listingDate)
  );
  if (rows.length > 0) {
    cachedDirectory = { fetchedAtMs: Date.now(), rows };
  }
  return rows;
}

async function fetchYahooIpoChartBars(
  symbol: string,
  exchange: 'NSE' | 'BSE',
  listingDate: string
): Promise<{
  bars: IpoDailyBar[];
  currentPrice: number | null;
  marketCapFallbackCr: number | null;
  splitFactorSinceListing: number;
}> {
  if (!canAttemptSourceRequest('yahoo')) {
    return { bars: [], currentPrice: null, marketCapFallbackCr: null, splitFactorSinceListing: 1 };
  }

  const suffixes = exchange === 'BSE' ? ['.BO', '.NS'] : ['.NS', '.BO'];
  for (const suffix of suffixes) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      `${symbol}${suffix}`
    )}?interval=1d&range=2y&events=splits`;

    const started = Date.now();
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        signal: AbortSignal.timeout(4500),
      });
      const latency = Date.now() - started;

      if (res.status === 401 || res.status === 403 || res.status === 429) {
        recordSourceFailure('yahoo', res.status, `HTTP ${res.status}`, latency);
        return { bars: [], currentPrice: null, marketCapFallbackCr: null, splitFactorSinceListing: 1 };
      }
      if (res.status === 404 || res.status === 400) {
        recordSourceSuccess('yahoo', res.status, latency);
        continue;
      }
      if (!res.ok) {
        recordSourceFailure('yahoo', res.status, `HTTP ${res.status}`, latency);
        continue;
      }
      recordSourceSuccess('yahoo', res.status, latency);

      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: { regularMarketPrice?: number };
            timestamp?: number[];
            events?: {
              splits?: Record<string, { date?: number; numerator?: number; denominator?: number }>;
            };
            indicators?: {
              quote?: Array<{
                close?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
              }>;
            };
          }>;
        };
      };

      const r = json.chart?.result?.[0];
      if (!r || !Array.isArray(r.timestamp)) continue;

      let splitFactorSinceListing = 1;
      const splitsObj = r.events?.splits;
      if (splitsObj && typeof splitsObj === 'object') {
        for (const sp of Object.values(splitsObj)) {
          const spTs = Number(sp?.date);
          const num = Number(sp?.numerator);
          const den = Number(sp?.denominator);
          if (Number.isFinite(spTs) && Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
            const spIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
              new Date(spTs * 1000)
            );
            if (spIso >= listingDate) {
              splitFactorSinceListing *= num / den;
            }
          }
        }
      }

      const closes = r.indicators?.quote?.[0]?.close || [];
      const highs = r.indicators?.quote?.[0]?.high || [];
      const lows = r.indicators?.quote?.[0]?.low || [];

      const bars: IpoDailyBar[] = [];
      for (let i = 0; i < r.timestamp.length; i += 1) {
        const ts = r.timestamp[i];
        const c = closes[i];
        if (!Number.isFinite(ts) || typeof c !== 'number' || !Number.isFinite(c) || c <= 0) {
          continue;
        }
        const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
          new Date(ts * 1000)
        );
        if (iso < listingDate) continue;
        const h = typeof highs[i] === 'number' && Number.isFinite(highs[i]) ? highs[i]! : c;
        const l = typeof lows[i] === 'number' && Number.isFinite(lows[i]) ? lows[i]! : c;
        bars.push({ iso, close: round2(c), high: round2(h), low: round2(l) });
      }

      const rawPrice = Number(r.meta?.regularMarketPrice);
      const currentPrice =
        Number.isFinite(rawPrice) && rawPrice > 0
          ? round2(rawPrice)
          : bars.length > 0
            ? bars[bars.length - 1].close
            : null;

      return { bars, currentPrice, marketCapFallbackCr: null, splitFactorSinceListing };
    } catch (err) {
      recordSourceFailure(
        'yahoo',
        null,
        err instanceof Error ? err.message : 'Network/Timeout error',
        Date.now() - started
      );
    }
  }
  return { bars: [], currentPrice: null, marketCapFallbackCr: null, splitFactorSinceListing: 1 };
}

async function getYahooCrumbForIpo(): Promise<{ cookie: string; crumb: string } | null> {
  const now = Date.now();
  if (cachedYahooCrumb && now - cachedYahooCrumb.fetchedAtMs < 15 * 60 * 1000) {
    return { cookie: cachedYahooCrumb.cookie, crumb: cachedYahooCrumb.crumb };
  }
  if (yahooCrumbInFlight) return yahooCrumbInFlight;
  if (!canAttemptSourceRequest('yahoo', now)) return null;

  yahooCrumbInFlight = (async () => {
    try {
      const r1 = await fetch('https://fc.yahoo.com', {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        signal: AbortSignal.timeout(4500),
      });
      const cookie = (r1.headers.get('set-cookie') || '').split(';')[0]?.trim() || '';
      if (!cookie) return null;

      const r2 = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)', Cookie: cookie },
        signal: AbortSignal.timeout(4500),
      });
      if (!r2.ok) {
        if (r2.status === 401 || r2.status === 403 || r2.status === 429) {
          recordSourceFailure('yahoo', r2.status, `HTTP ${r2.status}`);
        }
        return null;
      }
      const crumb = (await r2.text()).trim();
      if (!crumb || crumb.includes('<')) return null;
      recordSourceSuccess('yahoo', 200);
      cachedYahooCrumb = { cookie, crumb, fetchedAtMs: Date.now() };
      return { cookie, crumb };
    } catch {
      return null;
    } finally {
      yahooCrumbInFlight = null;
    }
  })();

  return yahooCrumbInFlight;
}

async function fetchYahooIpoFundamentals(
  symbol: string,
  exchange: 'NSE' | 'BSE',
  livePrice: number | null
): Promise<IpoFundamentalMetrics> {
  const empty: IpoFundamentalMetrics = {
    marketCapCr: null,
    cfoToPat: null,
    peRatio: null,
    rocePct: null,
    roePct: null,
    debtToEquity: null,
  };
  if (!canAttemptSourceRequest('yahoo')) return empty;

  const suffix = exchange === 'BSE' ? '.BO' : '.NS';
  const yahooSym = `${symbol}${suffix}`;
  const session = await getYahooCrumbForIpo();

  const types = [
    'annualOperatingRevenue',
    'annualNetIncome',
    'annualStockholdersEquity',
    'annualTotalDebt',
    'annualOperatingCashFlow',
    'annualEBIT',
    'annualTotalAssets',
    'annualCurrentLiabilities',
    'quarterlyNetIncome',
    'quarterlyOperatingCashFlow',
  ].join(',');
  const tsUrl = `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(
    yahooSym
  )}?type=${types}&period1=1640995200&period2=${Math.floor(Date.now() / 1000)}`;

  let qs: Record<string, any> | null = null;
  let tsJson: any = null;

  try {
    const [qsRes, tsRes] = await Promise.all([
      session
        ? fetch(
            `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
              yahooSym
            )}?modules=price,summaryDetail,financialData,defaultKeyStatistics&crumb=${encodeURIComponent(
              session.crumb
            )}`,
            {
              headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)',
                Cookie: session.cookie,
              },
              signal: AbortSignal.timeout(4500),
            }
          ).catch(() => null)
        : Promise.resolve(null),
      fetch(tsUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        signal: AbortSignal.timeout(5000),
      }).catch(() => null),
    ]);

    if (qsRes && (qsRes.status === 401 || qsRes.status === 403 || qsRes.status === 429)) {
      recordSourceFailure('yahoo', qsRes.status, `HTTP ${qsRes.status}`);
      return empty;
    }
    if (tsRes && (tsRes.status === 403 || tsRes.status === 429)) {
      recordSourceFailure('yahoo', tsRes.status, `HTTP ${tsRes.status}`);
      return empty;
    }
    if (qsRes?.ok) {
      const qsJson = (await qsRes.json()) as { quoteSummary?: { result?: Array<Record<string, any>> } };
      qs = qsJson.quoteSummary?.result?.[0] ?? null;
    }
    if (tsRes?.ok) {
      tsJson = await tsRes.json();
      recordSourceSuccess('yahoo', 200);
    }
  } catch {
    return empty;
  }

  const latestByType = new Map<string, number>();
  const seriesByDate = new Map<string, Record<string, number>>();
  for (const item of tsJson?.timeseries?.result || []) {
    const k = item?.meta?.type?.[0];
    if (!k) continue;
    const pts = (item[k] || []).filter(
      (pt: any) => pt?.asOfDate && pt?.reportedValue?.raw !== undefined && Number.isFinite(pt.reportedValue.raw)
    );
    if (pts.length > 0) {
      const last = pts[pts.length - 1];
      latestByType.set(k, last.reportedValue.raw / 1e7);
    }
    for (const pt of pts) {
      const rec = seriesByDate.get(pt.asOfDate) ?? {};
      rec[k] = pt.reportedValue.raw / 1e7;
      seriesByDate.set(pt.asOfDate, rec);
    }
  }

  const sortedDates = Array.from(seriesByDate.keys()).sort();
  const latestRec = sortedDates.length > 0 ? seriesByDate.get(sortedDates[sortedDates.length - 1])! : {};

  // Market Cap (INR Cr)
  const mcapRaw = Number(qs?.price?.marketCap?.raw);
  const sharesRaw = Number(qs?.defaultKeyStatistics?.sharesOutstanding?.raw);
  const qsPrice = Number(qs?.price?.regularMarketPrice?.raw);
  const resolvedPx = Number.isFinite(qsPrice) && qsPrice > 0 ? qsPrice : livePrice;
  const marketCapCr =
    Number.isFinite(mcapRaw) && mcapRaw > 0
      ? round1(mcapRaw / 1e7)
      : Number.isFinite(sharesRaw) && sharesRaw > 0 && resolvedPx && resolvedPx > 0
        ? round1((sharesRaw * resolvedPx) / 1e7)
        : null;

  // PAT & CFO/PAT (prefer trailing 3Y annual if >=2 years exist, otherwise latest annual or FinancialData)
  const annualPatDates = sortedDates.filter((d) => seriesByDate.get(d)?.annualNetIncome !== undefined);
  let cfoToPat: number | null = null;
  let latestAnnualPat: number | null = null;
  if (annualPatDates.length > 0) {
    const recentPatDates = annualPatDates.slice(-3);
    let sumCfo = 0;
    let sumPat = 0;
    let hasCfo = false;
    for (const d of recentPatDates) {
      const rec = seriesByDate.get(d)!;
      if (rec.annualNetIncome !== undefined) sumPat += rec.annualNetIncome;
      if (rec.annualOperatingCashFlow !== undefined) {
        sumCfo += rec.annualOperatingCashFlow;
        hasCfo = true;
      }
    }
    const lastRec = seriesByDate.get(annualPatDates[annualPatDates.length - 1])!;
    latestAnnualPat = lastRec.annualNetIncome ?? null;
    if (hasCfo && sumPat > 0) {
      cfoToPat = round2(sumCfo / sumPat);
    }
  }
  if (cfoToPat === null) {
    const qsCfo = Number(qs?.financialData?.operatingCashflow?.raw);
    const qsPat = Number(qs?.defaultKeyStatistics?.netIncomeToCommon?.raw);
    if (Number.isFinite(qsCfo) && Number.isFinite(qsPat) && qsPat > 0) {
      cfoToPat = round2(qsCfo / qsPat);
    }
  }

  // P/E Ratio
  const qsTrailingPe = Number(qs?.summaryDetail?.trailingPE?.raw);
  let peRatio: number | null =
    Number.isFinite(qsTrailingPe) && qsTrailingPe > 0 ? round1(qsTrailingPe) : null;
  if (peRatio === null && marketCapCr !== null && latestAnnualPat !== null && latestAnnualPat > 0) {
    peRatio = round1(marketCapCr / latestAnnualPat);
  }

  // ROE & ROCE
  const qsRoe = Number(qs?.financialData?.returnOnEquity?.raw);
  const netWorthCr = latestRec.annualStockholdersEquity ?? latestByType.get('annualStockholdersEquity') ?? null;
  const debtCr = latestRec.annualTotalDebt ?? latestByType.get('annualTotalDebt') ?? null;
  const ebitCr = latestRec.annualEBIT ?? latestByType.get('annualEBIT') ?? null;
  const totalAssetsCr = latestRec.annualTotalAssets ?? null;
  const curLiabCr = latestRec.annualCurrentLiabilities ?? null;

  let roePct: number | null =
    Number.isFinite(qsRoe) ? round1(qsRoe * 100) : null;
  if (roePct === null && latestAnnualPat !== null && netWorthCr !== null && netWorthCr > 0) {
    roePct = round1((latestAnnualPat / netWorthCr) * 100);
  }

  let rocePct: number | null = null;
  const capEmp =
    totalAssetsCr !== null && curLiabCr !== null && totalAssetsCr > curLiabCr
      ? totalAssetsCr - curLiabCr
      : netWorthCr !== null
        ? netWorthCr + (debtCr ?? 0)
        : null;
  if (ebitCr !== null && capEmp !== null && capEmp > 0) {
    rocePct = round1((ebitCr / capEmp) * 100);
  }

  // Debt / Equity
  const qsDeRaw = Number(qs?.financialData?.debtToEquity?.raw);
  let debtToEquity: number | null =
    Number.isFinite(qsDeRaw) && qsDeRaw >= 0 ? round2(qsDeRaw / 100) : null;
  if (debtToEquity === null && netWorthCr !== null && netWorthCr > 0) {
    debtToEquity = round2(Math.max(0, debtCr ?? 0) / netWorthCr);
  }

  return {
    marketCapCr,
    cfoToPat,
    peRatio,
    rocePct,
    roePct,
    debtToEquity,
  };
}

export async function runIpoMultibaggerScanLive(options?: {
  forceRefresh?: boolean;
}): Promise<IpoMultibaggerScanResponse> {
  if (!options?.forceRefresh && inFlightScan) {
    return inFlightScan;
  }

  const diskCache = readDiskIpoCache();
  if (
    !options?.forceRefresh &&
    diskCache.lastResponse &&
    Date.now() - diskCache.cachedAtMs < SCAN_RESPONSE_TTL_MS
  ) {
    return diskCache.lastResponse;
  }

  inFlightScan = (async () => {
    const todayIso = getTodayIstIsoForIpo();
    const directory = await fetchMainboardIpoDirectory365d(todayIso);

    if (directory.length === 0 && diskCache.lastResponse) {
      return diskCache.lastResponse;
    }

    // Batch-fetch 2Y daily bars for each Mainboard IPO (<365d) politely (max concurrency 10)
    const chartBySym = new Map<
      string,
      { bars: IpoDailyBar[]; currentPrice: number | null; splitFactorSinceListing: number }
    >();
    const CHART_CONC = 10;
    for (let i = 0; i < directory.length; i += CHART_CONC) {
      if (!canAttemptSourceRequest('yahoo')) break;
      const batch = directory.slice(i, i + CHART_CONC);
      const res = await Promise.all(
        batch.map(async (m) => ({
          sym: m.symbol,
          chart: await fetchYahooIpoChartBars(m.symbol, m.exchange, m.listingDate),
        }))
      );
      for (const item of res) {
        chartBySym.set(item.sym, {
          bars: item.chart.bars,
          currentPrice: item.chart.currentPrice,
          splitFactorSinceListing: item.chart.splitFactorSinceListing,
        });
      }
      if (i + CHART_CONC < directory.length) {
        await new Promise((r) => setTimeout(r, 90));
      }
    }

    // Fetch SQGLP fundamental gates ONLY for IPOs that have >= 90 days & >= 90 trading bars & passed 90D stabilization (or >=90d overall)
    const nowMs = Date.now();
    const eligibleForSqglp: RawIpoListingMeta[] = [];
    for (const meta of directory) {
      const days = daysBetweenIsoDates(meta.listingDate, todayIso);
      const ch = chartBySym.get(meta.symbol);
      if (!ch || ch.bars.length < 90 || days < 90) continue;
      const d1 = ch.bars[0].close;
      const d90 = ch.bars[89].close;
      const ret90 = d1 > 0 ? ((d90 - d1) / d1) * 100 : -999;
      if (ret90 >= -5) {
        const cachedFund = diskCache.fundamentalsBySym[meta.symbol];
        if (!cachedFund || nowMs - cachedFund.fetchedAtMs > FUNDAMENTALS_TTL_MS) {
          eligibleForSqglp.push(meta);
        }
      }
    }

    const FUND_CONC = 8;
    for (let i = 0; i < eligibleForSqglp.length; i += FUND_CONC) {
      if (!canAttemptSourceRequest('yahoo')) break;
      const batch = eligibleForSqglp.slice(i, i + FUND_CONC);
      const res = await Promise.all(
        batch.map(async (m) => {
          const ch = chartBySym.get(m.symbol);
          const f = await fetchYahooIpoFundamentals(
            m.symbol,
            m.exchange,
            ch?.currentPrice ?? null
          );
          return { sym: m.symbol, data: f };
        })
      );
      for (const r of res) {
        diskCache.fundamentalsBySym[r.sym] = { fetchedAtMs: Date.now(), data: r.data };
      }
      if (i + FUND_CONC < eligibleForSqglp.length) {
        await new Promise((r) => setTimeout(r, 110));
      }
    }

    const emptyFund: IpoFundamentalMetrics = {
      marketCapCr: null,
      cfoToPat: null,
      peRatio: null,
      rocePct: null,
      roePct: null,
      debtToEquity: null,
    };

    const candidates: IpoMultibaggerCandidate[] = [];
    for (const meta of directory) {
      const ch = chartBySym.get(meta.symbol) ?? {
        bars: [],
        currentPrice: null,
        splitFactorSinceListing: 1,
      };
      const cachedFund = diskCache.fundamentalsBySym[meta.symbol]?.data ?? emptyFund;
      const adjMeta =
        ch.splitFactorSinceListing > 0 && ch.splitFactorSinceListing !== 1
          ? { ...meta, issuePrice: meta.issuePrice / ch.splitFactorSinceListing }
          : meta;
      const row = evaluateIpoMultibaggerCandidate(
        {
          meta: adjMeta,
          bars: ch.bars,
          currentPrice: ch.currentPrice,
          fundamentals: cachedFund,
        },
        todayIso
      );
      candidates.push(row);
    }

    const badgeOrder = (row: IpoMultibaggerCandidate): number => {
      if (row.isCandidate) return 0;
      if (row.ipoBadge === 'IPO STABILIZED (PASS)') return 1;
      if (row.ipoBadge === 'WAIT 90 DAYS') return 2;
      if (row.ipoBadge === 'BELOW -5% BASE') return 3;
      return 4;
    };

    candidates.sort((a, b) => {
      const oa = badgeOrder(a);
      const ob = badgeOrder(b);
      if (oa !== ob) return oa - ob;
      if (b.sqglpPassedCount !== a.sqglpPassedCount) {
        return b.sqglpPassedCount - a.sqglpPassedCount;
      }
      return b.listingDate.localeCompare(a.listingDate);
    });

    const response: IpoMultibaggerScanResponse = {
      summary: {
        universeScanned: candidates.length,
        candidatesCount: candidates.filter((c) => c.isCandidate).length,
        stabilizedCount: candidates.filter((c) => c.ipoBadge === 'IPO STABILIZED (PASS)').length,
        wait90DaysCount: candidates.filter((c) => c.ipoBadge === 'WAIT 90 DAYS').length,
        bigFailureRiskCount: candidates.filter((c) => c.ipoBadge === 'BIG FAILURE RISK').length,
        hypeTrapCount: candidates.filter((c) => c.hypeTrapRisk).length,
        asOfDate: todayIso,
      },
      candidates,
      executionNote:
        'Execution Rule: Calm entry via GTT Limit order or 3:00–3:15 PM IST | Hard Invalidation SL: -25% to -30%.',
      generatedAt: new Date().toISOString(),
    };

    diskCache.cachedAtMs = Date.now();
    diskCache.lastResponse = response;
    writeDiskIpoCache(diskCache);

    return response;
  })().finally(() => {
    inFlightScan = null;
  });

  return inFlightScan;
}
