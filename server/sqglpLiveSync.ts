import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SqglpAnnualSnapshot, SqglpStockHistory } from './sqglpBacktestEngine.ts';
import {
  canAttemptSourceRequest,
  recordSourceFailure,
  recordSourceSuccess,
} from './sourceHealthTracker.ts';

export interface SmallcapMicrocapConstituent {
  symbol: string;
  name: string;
  sector: string;
  indexGroup: 'Smallcap 250' | 'Microcap 250';
}

interface SqglpLiveCacheEntry extends SqglpStockHistory {
  syncedAt: string;
}

interface SqglpLiveCacheFile {
  version: 1;
  updatedAt: string;
  entries: Record<string, SqglpLiveCacheEntry>;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LIVE_CACHE_PATH = path.resolve(__dirname, '..', 'data', 'sqglp-live-cache.json');
const UNIVERSE_LIST_CACHE_PATH = path.resolve(
  __dirname,
  '..',
  'data',
  'sqglp-smallcap-microcap500.json'
);

const SMALLCAP_250_CSV_URL =
  'https://www.niftyindices.com/IndexConstituent/ind_niftysmallcap250list.csv';
const MICROCAP_250_CSV_URL =
  'https://www.niftyindices.com/IndexConstituent/ind_niftymicrocap250_list.csv';

const SYNC_COOLDOWN_MS = 6 * 60 * 60 * 1000; // Check at most every 6h
const LIST_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Weekly constituent refresh
const ENTRY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Refresh each stock weekly
const FILING_SEASON_TTL_MS = 24 * 60 * 60 * 1000; // Daily check during May-Jul FY filing window if new FY missing
const MAX_STOCKS_PER_CYCLE = 40;

let syncPromise: Promise<number> | null = null;
let lastSyncAttemptMs = 0;
let screenerCooldownUntilMs = 0;
let cachedYahooCrumb: { cookie: string; crumb: string; fetchedAtMs: number } | null = null;
let yahooCrumbInFlight: Promise<{ cookie: string; crumb: string } | null> | null = null;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');
}

function stripTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIndianNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[₹,%+\s]/g, '').replace(/,/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === 'NA' || cleaned === 'N/A') return null;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : null;
}

function parseMarFiscalYear(header: string): number | null {
  const m = header.match(/Mar\s+(20\d{2})/i);
  if (!m) return null;
  const yr = Number(m[1]);
  return Number.isFinite(yr) && yr >= 2010 && yr <= 2100 ? yr : null;
}

interface ParsedScreenerSection {
  headers: string[];
  rows: Array<{ label: string; values: string[] }>;
}

function parseScreenerSection(html: string, sectionId: string): ParsedScreenerSection | null {
  const marker = `id="${sectionId}"`;
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const endIdx = html.indexOf('</section>', idx);
  const sectionHtml = endIdx === -1 ? html.slice(idx) : html.slice(idx, endIdx);

  const trMatches = [...sectionHtml.matchAll(/<tr[\s\S]*?<\/tr>/gi)];
  if (trMatches.length === 0) return null;

  const parsedRows: string[][] = [];
  for (const tr of trMatches) {
    const cells = [...tr[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) =>
      stripTags(c[1])
    );
    if (cells.length > 1) parsedRows.push(cells);
  }
  if (parsedRows.length < 2) return null;

  const headers = parsedRows[0].slice(1);
  const rows = parsedRows.slice(1).map((r) => ({
    label: r[0].replace(/\s*\+\s*$/, '').trim(),
    values: r.slice(1),
  }));
  return { headers, rows };
}

function findRowValuesByPrefix(
  section: ParsedScreenerSection | null,
  prefixes: string[]
): Map<number, number> {
  const out = new Map<number, number>();
  if (!section) return out;
  const row = section.rows.find((r) =>
    prefixes.some((p) => r.label.toLowerCase().startsWith(p.toLowerCase()))
  );
  if (!row) return out;

  for (let i = 0; i < section.headers.length && i < row.values.length; i += 1) {
    const fy = parseMarFiscalYear(section.headers[i]);
    if (fy === null) continue;
    const val = parseIndianNumber(row.values[i]);
    if (val !== null) out.set(fy, val);
  }
  return out;
}

function findShareholdingMap(
  section: ParsedScreenerSection | null,
  prefixes: string[]
): Map<number, number> {
  const out = new Map<number, number>();
  if (!section) return out;
  const row = section.rows.find((r) =>
    prefixes.some((p) => r.label.toLowerCase().startsWith(p.toLowerCase()))
  );
  if (!row) return out;

  for (let i = 0; i < section.headers.length && i < row.values.length; i += 1) {
    const hdr = section.headers[i];
    const yrMatch = hdr.match(/(20\d{2})/);
    if (!yrMatch) continue;
    const yr = Number(yrMatch[1]);
    const val = parseIndianNumber(row.values[i]);
    if (val === null) continue;
    // Prefer Mar column for that fiscal year, otherwise keep latest seen for that year
    if (/Mar\s+20\d{2}/i.test(hdr) || !out.has(yr)) {
      out.set(yr, val);
    }
  }
  return out;
}

async function fetchYahooWeeklyBars(
  symbol: string,
  exchange: 'NSE' | 'BSE'
): Promise<Array<{ iso: string; close: number }>> {
  const suffix = exchange === 'BSE' ? '.BO' : '.NS';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    `${symbol}${suffix}`
  )}?interval=1wk&range=10y`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            adjclose?: Array<{ adjclose?: Array<number | null> }>;
            quote?: Array<{ close?: Array<number | null> }>;
          };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    if (!r || !Array.isArray(r.timestamp)) return [];
    const adj = r.indicators?.adjclose?.[0]?.adjclose;
    const close = r.indicators?.quote?.[0]?.close;
    const bars: Array<{ iso: string; close: number }> = [];
    for (let i = 0; i < r.timestamp.length; i += 1) {
      const ts = r.timestamp[i];
      const rawPx = adj?.[i] ?? close?.[i];
      if (!Number.isFinite(ts) || typeof rawPx !== 'number' || !Number.isFinite(rawPx) || rawPx <= 0) {
        continue;
      }
      const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        new Date(ts * 1000)
      );
      bars.push({ iso, close: round2(rawPx) });
    }
    return bars;
  } catch {
    return [];
  }
}

export async function fetchScreenerStockHistory(
  symbol: string,
  existing?: SqglpStockHistory,
  fallbackMeta?: { companyName?: string; sector?: string; exchange?: 'NSE' | 'BSE' }
): Promise<SqglpStockHistory | null> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  if (!/^[A-Z0-9&-]{1,20}$/.test(cleanSym)) return null;
  if (Date.now() < screenerCooldownUntilMs) return null;

  let html = '';
  for (const pathSuffix of ['/consolidated/', '/']) {
    try {
      const url = `https://www.screener.in/company/${encodeURIComponent(cleanSym)}${pathSuffix}`;
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
          Accept: 'text/html',
        },
        signal: AbortSignal.timeout(6500),
      });
      if (res.status === 403 || res.status === 429) {
        screenerCooldownUntilMs = Date.now() + 10 * 60 * 1000;
        return null;
      }
      if (!res.ok) continue;
      const body = await res.text();
      if (body.includes('id="profit-loss"') && body.includes('id="balance-sheet"')) {
        html = body;
        break;
      }
    } catch {
      // Try standalone fallback
    }
  }
  if (!html) return null;

  const topRatios = html.split('id="top-ratios"')[1]?.split('</ul>')[0] || '';
  const liTexts = [...topRatios.matchAll(/<li[\s\S]*?<\/li>/gi)].map((m) => stripTags(m[0]));
  const mcapLi = liTexts.find((t) => /Market Cap/i.test(t));
  const priceLi = liTexts.find((t) => /Current Price/i.test(t));
  const currentMcapCr = parseIndianNumber(mcapLi?.replace(/Market Cap/i, '').replace(/Cr\.?/i, ''));
  const livePrice = parseIndianNumber(priceLi?.replace(/Current Price/i, ''));

  if (!currentMcapCr || currentMcapCr <= 0 || !livePrice || livePrice <= 0) return null;

  const plSec = parseScreenerSection(html, 'profit-loss');
  const bsSec = parseScreenerSection(html, 'balance-sheet');
  const cfSec = parseScreenerSection(html, 'cash-flow');
  const ratioSec = parseScreenerSection(html, 'ratios');
  const shpSec = parseScreenerSection(html, 'shareholding');

  const salesMap = findRowValuesByPrefix(plSec, ['Sales', 'Revenue', 'Interest Earned']);
  const patMap = findRowValuesByPrefix(plSec, ['Net Profit']);
  const eqCapMap = findRowValuesByPrefix(bsSec, ['Equity Capital']);
  const reservesMap = findRowValuesByPrefix(bsSec, ['Reserves']);
  const debtMap = findRowValuesByPrefix(bsSec, ['Borrowings']);
  const cfoMap = findRowValuesByPrefix(cfSec, ['Cash from Operating Activity']);
  const roceMap = findRowValuesByPrefix(ratioSec, ['ROCE %', 'ROCE']);
  const roeTableMap = findRowValuesByPrefix(ratioSec, ['ROE %', 'ROE']);
  const promoterMap = findShareholdingMap(shpSec, ['Promoters']);
  const pledgedMap = findShareholdingMap(shpSec, ['Pledged']);

  const allYears = Array.from(
    new Set<number>([...salesMap.keys(), ...patMap.keys()])
  )
    .filter((yr) => yr >= 2015)
    .sort((a, b) => a - b);

  if (allYears.length < 4) return null;

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const parsedName = h1Match ? stripTags(h1Match[1]) : '';
  const exchange = existing?.exchange ?? fallbackMeta?.exchange ?? 'NSE';
  const companyName = existing?.companyName || parsedName || fallbackMeta?.companyName || cleanSym;
  const sector = existing?.sector || fallbackMeta?.sector || 'Diversified';

  const existingByFy = new Map<number, SqglpAnnualSnapshot>(
    (existing?.annuals || []).map((a) => [a.fiscalYear, a])
  );

  const needsPriceBars = allYears.some((yr) => !existingByFy.has(yr));
  const weeklyBars = needsPriceBars ? await fetchYahooWeeklyBars(cleanSym, exchange) : [];

  const annuals: SqglpAnnualSnapshot[] = [];
  let latestKnownPromoter =
    existing?.annuals[existing.annuals.length - 1]?.promoterHoldingPct ?? 0;

  for (const yr of allYears) {
    const prevSnap = existingByFy.get(yr);
    const salesCr = salesMap.get(yr);
    const patCr = patMap.get(yr);
    if (salesCr === undefined || patCr === undefined) continue;

    const eqCap = eqCapMap.get(yr) ?? 0;
    const reserves = reservesMap.get(yr) ?? 0;
    const computedNetWorth = eqCap + reserves;
    const netWorthCr =
      computedNetWorth > 0 ? round2(computedNetWorth) : prevSnap?.netWorthCr ?? 0;
    const debtCr = debtMap.get(yr) ?? prevSnap?.debtCr ?? 0;
    const cfoCr = cfoMap.get(yr) ?? prevSnap?.cfoCr ?? 0;
    const rocePct = roceMap.get(yr) ?? prevSnap?.rocePct ?? 0;
    const roePct =
      roeTableMap.get(yr) ??
      (netWorthCr > 0 ? round2((patCr / netWorthCr) * 100) : prevSnap?.roePct ?? 0);
    const debtToEquity =
      netWorthCr > 0 ? round2(debtCr / netWorthCr) : prevSnap?.debtToEquity ?? 9.99;

    const shpPromoter = promoterMap.get(yr);
    if (shpPromoter !== undefined) latestKnownPromoter = shpPromoter;
    const promoterHoldingPct =
      shpPromoter ?? prevSnap?.promoterHoldingPct ?? latestKnownPromoter;
    const pledgedPct = pledgedMap.get(yr) ?? prevSnap?.pledgedPct ?? 0;

    const filingDate = prevSnap?.filingDate || `${yr}-05-25`;
    let tradingDate = prevSnap?.tradingDate ?? null;
    let adjClose = prevSnap?.adjClose ?? null;
    let marketCapCr = prevSnap?.marketCapCr ?? null;

    if ((!tradingDate || adjClose === null || marketCapCr === null) && weeklyBars.length > 0) {
      const bar = weeklyBars.find((b) => b.iso >= filingDate);
      if (bar) {
        tradingDate = bar.iso;
        adjClose = bar.close;
        marketCapCr = Math.round(currentMcapCr * (bar.close / livePrice));
      }
    }

    annuals.push({
      period: `Mar ${yr}`,
      fiscalYear: yr,
      filingDate,
      tradingDate,
      adjClose,
      marketCapCr,
      salesCr: round2(salesCr),
      patCr: round2(patCr),
      netWorthCr,
      debtCr: round2(debtCr),
      cfoCr: round2(cfoCr),
      rocePct: round2(rocePct),
      roePct: round2(roePct),
      debtToEquity,
      promoterHoldingPct: round2(promoterHoldingPct),
      pledgedPct: round2(pledgedPct),
    });
  }

  if (annuals.length < 4) return null;

  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date()
  );

  return {
    symbol: cleanSym,
    companyName,
    exchange,
    sector,
    currentMcapCr: Math.round(currentMcapCr),
    snapshotLivePrice: round2(livePrice),
    snapshotAsOf: todayIso,
    annuals,
  };
}

async function getYahooCrumbSessionForSync(): Promise<{ cookie: string; crumb: string } | null> {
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
        signal: AbortSignal.timeout(5000),
      });
      const cookie = (r1.headers.get('set-cookie') || '').split(';')[0]?.trim() || '';
      if (!cookie) return null;

      const r2 = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)',
          Cookie: cookie,
        },
        signal: AbortSignal.timeout(5000),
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

export async function fetchYahooStockHistory(
  symbol: string,
  existing?: SqglpStockHistory,
  fallbackMeta?: { companyName?: string; sector?: string; exchange?: 'NSE' | 'BSE' }
): Promise<SqglpStockHistory | null> {
  const cleanSym = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  if (!/^[A-Z0-9&-]{1,20}$/.test(cleanSym)) return null;
  if (!canAttemptSourceRequest('yahoo')) return null;

  const exchange = existing?.exchange ?? fallbackMeta?.exchange ?? 'NSE';
  const suffix = exchange === 'BSE' ? '.BO' : '.NS';
  const yahooSym = `${cleanSym}${suffix}`;
  const session = await getYahooCrumbSessionForSync();

  const types = [
    'annualOperatingRevenue',
    'annualNetIncome',
    'annualStockholdersEquity',
    'annualTotalDebt',
    'annualOperatingCashFlow',
    'annualEBIT',
    'annualTotalAssets',
    'annualCurrentLiabilities',
  ].join(',');
  const period2 = Math.floor(Date.now() / 1000);
  const tsUrl = `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(
    yahooSym
  )}?type=${types}&period1=1514764800&period2=${period2}`;

  let qsResult: Record<string, any> | null = null;
  let tsJson: any = null;

  try {
    const [qsRes, tsRes] = await Promise.all([
      session
        ? fetch(
            `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
              yahooSym
            )}?modules=majorHoldersBreakdown,price,defaultKeyStatistics,assetProfile&crumb=${encodeURIComponent(
              session.crumb
            )}`,
            {
              headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)',
                Cookie: session.cookie,
              },
              signal: AbortSignal.timeout(5500),
            }
          ).catch(() => null)
        : Promise.resolve(null),
      fetch(tsUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HDDeepResearch/1.0)' },
        signal: AbortSignal.timeout(6000),
      }).catch(() => null),
    ]);

    if (qsRes && (qsRes.status === 401 || qsRes.status === 403 || qsRes.status === 429)) {
      recordSourceFailure('yahoo', qsRes.status, `HTTP ${qsRes.status}`);
      return null;
    }
    if (tsRes && (tsRes.status === 403 || tsRes.status === 429)) {
      recordSourceFailure('yahoo', tsRes.status, `HTTP ${tsRes.status}`);
      return null;
    }

    if (qsRes?.ok) {
      const qsJson = (await qsRes.json()) as { quoteSummary?: { result?: Array<Record<string, any>> } };
      qsResult = qsJson.quoteSummary?.result?.[0] ?? null;
    }
    if (tsRes?.ok) {
      tsJson = await tsRes.json();
      recordSourceSuccess('yahoo', 200);
    }
  } catch {
    return null;
  }

  const seriesByDate = new Map<string, Record<string, number>>();
  for (const item of tsJson?.timeseries?.result || []) {
    const k = item?.meta?.type?.[0];
    if (!k) continue;
    for (const pt of item[k] || []) {
      if (pt?.asOfDate && pt?.reportedValue?.raw !== undefined && Number.isFinite(pt.reportedValue.raw)) {
        const rec = seriesByDate.get(pt.asOfDate) ?? {};
        rec[k] = pt.reportedValue.raw / 1e7; // INR Cr
        seriesByDate.set(pt.asOfDate, rec);
      }
    }
  }

  const livePriceRaw = Number(qsResult?.price?.regularMarketPrice?.raw);
  const mcapRaw = Number(qsResult?.price?.marketCap?.raw);
  const sharesRaw = Number(qsResult?.defaultKeyStatistics?.sharesOutstanding?.raw);

  const weeklyBars = await fetchYahooWeeklyBars(cleanSym, exchange);
  const latestBarPrice = weeklyBars.length > 0 ? weeklyBars[weeklyBars.length - 1].close : 0;
  const livePrice =
    Number.isFinite(livePriceRaw) && livePriceRaw > 0
      ? livePriceRaw
      : latestBarPrice > 0
        ? latestBarPrice
        : existing?.snapshotLivePrice ?? 0;

  let currentMcapCr =
    Number.isFinite(mcapRaw) && mcapRaw > 0
      ? mcapRaw / 1e7
      : Number.isFinite(sharesRaw) && sharesRaw > 0 && livePrice > 0
        ? (sharesRaw * livePrice) / 1e7
        : existing?.currentMcapCr ?? 0;

  if (!currentMcapCr || currentMcapCr <= 0 || !livePrice || livePrice <= 0) {
    return null;
  }

  const insidersHeldRaw = Number(qsResult?.majorHoldersBreakdown?.insidersPercentHeld?.raw);
  const insidersPct =
    Number.isFinite(insidersHeldRaw) && insidersHeldRaw >= 0 && insidersHeldRaw <= 1
      ? round2(insidersHeldRaw * 100)
      : null;

  const existingByFy = new Map<number, SqglpAnnualSnapshot>(
    (existing?.annuals || []).map((a) => [a.fiscalYear, a])
  );

  // Merge timeseries years into existingByFy (preserving 10Y Screener history for older years)
  const sortedDates = Array.from(seriesByDate.keys()).sort();
  for (const asOfDate of sortedDates) {
    const s = seriesByDate.get(asOfDate)!;
    const yr = Number(asOfDate.slice(0, 4));
    if (!Number.isFinite(yr) || yr < 2015) continue;
    const prev = existingByFy.get(yr);

    const salesCr = s.annualOperatingRevenue ?? prev?.salesCr;
    const patCr = s.annualNetIncome ?? prev?.patCr;
    if (salesCr === undefined || patCr === undefined) continue;

    const netWorthCr = s.annualStockholdersEquity ?? prev?.netWorthCr ?? 0;
    const debtCr = s.annualTotalDebt ?? prev?.debtCr ?? 0;
    const cfoCr = s.annualOperatingCashFlow ?? prev?.cfoCr ?? 0;
    const capEmp =
      s.annualTotalAssets !== undefined &&
      s.annualCurrentLiabilities !== undefined &&
      s.annualTotalAssets > s.annualCurrentLiabilities
        ? s.annualTotalAssets - s.annualCurrentLiabilities
        : netWorthCr + debtCr;
    const computedRoce =
      s.annualEBIT !== undefined && capEmp > 0 ? round2((s.annualEBIT / capEmp) * 100) : 0;
    const rocePct = prev?.rocePct && prev.rocePct !== 0 ? prev.rocePct : computedRoce;
    const roePct =
      prev?.roePct && prev.roePct !== 0
        ? prev.roePct
        : netWorthCr > 0
          ? round2((patCr / netWorthCr) * 100)
          : 0;
    const debtToEquity =
      netWorthCr > 0 ? round2(Math.max(0, debtCr) / netWorthCr) : prev?.debtToEquity ?? 9.99;
    const promoterHoldingPct =
      prev?.promoterHoldingPct && prev.promoterHoldingPct > 0
        ? prev.promoterHoldingPct
        : insidersPct ?? 0;
    const pledgedPct = prev?.pledgedPct ?? 0;

    const filingDate = prev?.filingDate || `${yr}-05-25`;
    let tradingDate = prev?.tradingDate ?? null;
    let adjClose = prev?.adjClose ?? null;
    let marketCapCr = prev?.marketCapCr ?? null;
    if ((!tradingDate || adjClose === null || marketCapCr === null) && weeklyBars.length > 0) {
      const bar = weeklyBars.find((b) => b.iso >= filingDate);
      if (bar) {
        tradingDate = bar.iso;
        adjClose = bar.close;
        marketCapCr = Math.round(currentMcapCr * (bar.close / livePrice));
      }
    }

    existingByFy.set(yr, {
      period: `Mar ${yr}`,
      fiscalYear: yr,
      filingDate,
      tradingDate,
      adjClose,
      marketCapCr,
      salesCr: round2(salesCr),
      patCr: round2(patCr),
      netWorthCr: round2(netWorthCr),
      debtCr: round2(debtCr),
      cfoCr: round2(cfoCr),
      rocePct: round2(rocePct),
      roePct: round2(roePct),
      debtToEquity,
      promoterHoldingPct: round2(promoterHoldingPct),
      pledgedPct: round2(pledgedPct),
    });
  }

  const annuals = Array.from(existingByFy.values()).sort((a, b) => a.fiscalYear - b.fiscalYear);
  if (annuals.length < 4) return null;

  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date()
  );

  return {
    symbol: cleanSym,
    companyName:
      existing?.companyName ||
      qsResult?.price?.longName ||
      qsResult?.price?.shortName ||
      fallbackMeta?.companyName ||
      cleanSym,
    exchange,
    sector:
      existing?.sector ||
      fallbackMeta?.sector ||
      qsResult?.assetProfile?.sector ||
      'Diversified',
    currentMcapCr: Math.round(currentMcapCr),
    snapshotLivePrice: round2(livePrice),
    snapshotAsOf: todayIso,
    annuals,
  };
}

export function readSqglpLiveCache(): SqglpLiveCacheFile | null {
  try {
    if (!fs.existsSync(LIVE_CACHE_PATH)) return null;
    const parsed = JSON.parse(fs.readFileSync(LIVE_CACHE_PATH, 'utf8')) as SqglpLiveCacheFile;
    if (!parsed || typeof parsed !== 'object' || !parsed.entries) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSqglpLiveCache(cache: SqglpLiveCacheFile): void {
  const dir = path.dirname(LIVE_CACHE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${LIVE_CACHE_PATH}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
  fs.renameSync(tmp, LIVE_CACHE_PATH);
}

export function mergeSqglpUniverseWithLiveCache(
  bundledStocks: SqglpStockHistory[]
): SqglpStockHistory[] {
  const liveCache = readSqglpLiveCache();
  if (!liveCache) return bundledStocks;

  let allowedSet: Set<string> | null = null;
  try {
    if (fs.existsSync(UNIVERSE_LIST_CACHE_PATH)) {
      const list = JSON.parse(
        fs.readFileSync(UNIVERSE_LIST_CACHE_PATH, 'utf8')
      ) as SmallcapMicrocapConstituent[];
      if (Array.isArray(list) && list.length >= 400) {
        allowedSet = new Set(list.map((c) => c.symbol));
      }
    }
  } catch {
    // Fallback to bundled symbols check
  }

  const mergedMap = new Map<string, SqglpStockHistory>();
  for (const s of bundledStocks) {
    mergedMap.set(s.symbol, s);
  }

  for (const [sym, cached] of Object.entries(liveCache.entries)) {
    if (!cached || !Array.isArray(cached.annuals) || cached.annuals.length < 4) continue;
    const base = mergedMap.get(sym);
    if (!base) {
      if (allowedSet && allowedSet.has(sym)) {
        mergedMap.set(sym, cached);
      }
      continue;
    }

    const byFy = new Map<number, SqglpAnnualSnapshot>();
    for (const a of base.annuals) byFy.set(a.fiscalYear, a);
    for (const a of cached.annuals) {
      const prev = byFy.get(a.fiscalYear);
      if (!prev) {
        byFy.set(a.fiscalYear, a);
      } else {
        byFy.set(a.fiscalYear, {
          ...prev,
          ...a,
          tradingDate: prev.tradingDate ?? a.tradingDate,
          adjClose: prev.adjClose ?? a.adjClose,
          marketCapCr: prev.marketCapCr ?? a.marketCapCr,
          pledgedPct: prev.pledgedPct ?? a.pledgedPct,
        });
      }
    }

    const mergedAnnuals = Array.from(byFy.values()).sort((a, b) => a.fiscalYear - b.fiscalYear);
    const useCachedSnapshot = cached.snapshotAsOf >= base.snapshotAsOf;
    mergedMap.set(sym, {
      ...base,
      currentMcapCr: useCachedSnapshot ? cached.currentMcapCr : base.currentMcapCr,
      snapshotLivePrice: useCachedSnapshot ? cached.snapshotLivePrice : base.snapshotLivePrice,
      snapshotAsOf: useCachedSnapshot ? cached.snapshotAsOf : base.snapshotAsOf,
      annuals: mergedAnnuals,
    });
  }

  return Array.from(mergedMap.values());
}

function parseNiftyIndexCsv(
  csvText: string,
  indexGroup: 'Smallcap 250' | 'Microcap 250'
): SmallcapMicrocapConstituent[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 100) return [];
  if (!lines[0].toLowerCase().includes('symbol')) return [];

  const out: SmallcapMicrocapConstituent[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    // Simple RFC-4180 CSV line split
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let j = 0; j < lines[i].length; j += 1) {
      const ch = lines[i][j];
      if (ch === '"') {
        if (inQuotes && lines[i][j + 1] === '"') {
          cur += '"';
          j += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());

    const [name, sector, rawSym, series] = cells;
    const symbol = String(rawSym || '')
      .trim()
      .toUpperCase()
      .replace(/\.(NS|BO)$/i, '');
    if (!symbol || !/^[A-Z0-9&-]{1,20}$/.test(symbol)) continue;
    if (series && series.toUpperCase() !== 'EQ' && series.toUpperCase() !== 'BE') continue;
    out.push({
      symbol,
      name: String(name || symbol).trim(),
      sector: String(sector || 'Diversified').trim(),
      indexGroup,
    });
  }
  return out;
}

export async function fetchSmallcapMicrocap500Constituents(
  forceRefresh = false
): Promise<SmallcapMicrocapConstituent[]> {
  try {
    if (!forceRefresh && fs.existsSync(UNIVERSE_LIST_CACHE_PATH)) {
      const stat = fs.statSync(UNIVERSE_LIST_CACHE_PATH);
      if (Date.now() - stat.mtimeMs < LIST_REFRESH_TTL_MS) {
        const cached = JSON.parse(
          fs.readFileSync(UNIVERSE_LIST_CACHE_PATH, 'utf8')
        ) as SmallcapMicrocapConstituent[];
        if (Array.isArray(cached) && cached.length >= 400) return cached;
      }
    }
  } catch {
    // Re-fetch below
  }

  try {
    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
    };
    const [resSc, resMc] = await Promise.all([
      fetch(SMALLCAP_250_CSV_URL, { headers, signal: AbortSignal.timeout(8000) }),
      fetch(MICROCAP_250_CSV_URL, { headers, signal: AbortSignal.timeout(8000) }),
    ]);

    const sc = resSc.ok ? parseNiftyIndexCsv(await resSc.text(), 'Smallcap 250') : [];
    const mc = resMc.ok ? parseNiftyIndexCsv(await resMc.text(), 'Microcap 250') : [];
    const bySym = new Map<string, SmallcapMicrocapConstituent>();
    for (const item of [...sc, ...mc]) {
      if (!bySym.has(item.symbol)) bySym.set(item.symbol, item);
    }
    const combined = Array.from(bySym.values());
    if (combined.length >= 400) {
      const dir = path.dirname(UNIVERSE_LIST_CACHE_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${UNIVERSE_LIST_CACHE_PATH}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(combined, null, 2), 'utf8');
      fs.renameSync(tmp, UNIVERSE_LIST_CACHE_PATH);
      return combined;
    }
  } catch {
    // Fall through to cached copy if present
  }

  try {
    if (fs.existsSync(UNIVERSE_LIST_CACHE_PATH)) {
      const cached = JSON.parse(
        fs.readFileSync(UNIVERSE_LIST_CACHE_PATH, 'utf8')
      ) as SmallcapMicrocapConstituent[];
      if (Array.isArray(cached)) return cached;
    }
  } catch {
    // Empty fallback
  }
  return [];
}

/**
 * Self-updating background sync for SQGLP Multibagger universe:
 * - Refreshes official Nifty Smallcap 250 + Nifty Microcap 250 (~500 stocks) weekly
 * - Pulls latest Mar YYYY annual financials & live MCap/CMP from Screener + Yahoo
 * - Rate-limited cleanly to prevent 403/429 upstream errors
 * - Persists to data/sqglp-live-cache.json without blocking API responses
 */
export function maybeRefreshSqglpUniverseInBackground(
  bundledStocks: SqglpStockHistory[],
  onUpdated?: () => void
): void {
  const now = Date.now();
  if (syncPromise || now - lastSyncAttemptMs < SYNC_COOLDOWN_MS) return;
  if (now < screenerCooldownUntilMs) return;
  lastSyncAttemptMs = now;

  syncPromise = (async () => {
    let updatedCount = 0;
    try {
      const constituents = await fetchSmallcapMicrocap500Constituents(false);
      const cache = readSqglpLiveCache() || {
        version: 1 as const,
        updatedAt: new Date().toISOString(),
        entries: {},
      };

      const bundledBySym = new Map(bundledStocks.map((s) => [s.symbol, s]));
      const constituentBySym = new Map(constituents.map((s) => [s.symbol, s]));

      const allCandidateSyms =
        constituents.length >= 400
          ? constituents.map((s) => s.symbol)
          : bundledStocks.map((s) => s.symbol);

      const currentCalYear = new Date().getUTCFullYear();
      const currentMonth = new Date().getUTCMonth() + 1;
      const inFilingSeason = currentMonth >= 5 && currentMonth <= 8;

      const dueSymbols = allCandidateSyms
        .map((sym) => {
          const cached = cache.entries[sym];
          const bundled = bundledBySym.get(sym);
          const syncedAtMs = cached?.syncedAt ? Date.parse(cached.syncedAt) : 0;
          const latestFy = Math.max(
            0,
            ...(cached?.annuals || bundled?.annuals || []).map((a) => a.fiscalYear)
          );
          const needsNewFy = inFilingSeason && latestFy < currentCalYear;
          const ttl = needsNewFy ? FILING_SEASON_TTL_MS : ENTRY_TTL_MS;
          const isStale = !syncedAtMs || now - syncedAtMs > ttl;
          return { sym, syncedAtMs, isExisting: Boolean(bundled), isStale };
        })
        .filter((item) => item.isStale)
        .sort((a, b) => {
          if (a.syncedAtMs === 0 && b.syncedAtMs > 0) return -1;
          if (b.syncedAtMs === 0 && a.syncedAtMs > 0) return 1;
          if (a.isExisting !== b.isExisting) return a.isExisting ? -1 : 1;
          return a.syncedAtMs - b.syncedAtMs;
        })
        .slice(0, MAX_STOCKS_PER_CYCLE);

      for (const item of dueSymbols) {
        const bundled = bundledBySym.get(item.sym);
        const meta = constituentBySym.get(item.sym);
        const existingEntry = cache.entries[item.sym] || bundled;
        const fallbackMeta = meta
          ? { companyName: meta.name, sector: meta.sector, exchange: 'NSE' as const }
          : undefined;

        let fresh: SqglpStockHistory | null = null;
        if (Date.now() >= screenerCooldownUntilMs) {
          fresh = await fetchScreenerStockHistory(item.sym, existingEntry, fallbackMeta);
        }
        if (!fresh) {
          fresh = await fetchYahooStockHistory(item.sym, existingEntry, fallbackMeta);
        }
        if (fresh) {
          cache.entries[item.sym] = {
            ...fresh,
            syncedAt: new Date().toISOString(),
          };
          updatedCount += 1;
        }
        await new Promise((resolve) => setTimeout(resolve, 350));
      }

      if (updatedCount > 0) {
        cache.updatedAt = new Date().toISOString();
        writeSqglpLiveCache(cache);
        onUpdated?.();
      }
    } catch (err) {
      console.warn(
        '[SQGLP-LiveSync] Background sync cycle skipped:',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      syncPromise = null;
    }
    return updatedCount;
  })();
}
