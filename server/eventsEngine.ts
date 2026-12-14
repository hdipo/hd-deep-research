import crypto from 'node:crypto';
import { getIstClock } from './newsDeskConfig.ts';
import { getOfficialNifty500Stocks, matchNifty500StocksInHeadline } from './nifty500Universe.ts';
import type {
  MarketEventCategory,
  MarketEventItem,
  MarketEventTiming,
  MarketEventsResponse,
} from '../src/types/events.ts';

/**
 * Isolated All-India Corporate Events Scanner (Event Tab ONLY — V2)
 *
 * Completely decoupled from News Desk, Swing, Long Term, Portfolio, and Deep Research.
 * Scans ALL ~4,500+ Indian listed equities (Largecap, Midcap, Smallcap, Microcap — NOT restricted to Nifty 500)
 * strictly for the 3 V2 Allowed Events ONLY:
 *   1) BUYBACK
 *   2) STOCK_SPLIT (including Face Value Sub-Division)
 *   3) BONUS_ISSUE
 *
 * Strictly ignores pure Dividends, Results, AGMs, Mergers, Demergers, Spin-offs, and standalone Rights/QIPs
 * so ZERO bandwidth or row limits are wasted on non-actionable noise.
 */

const BSE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://www.bseindia.com/',
  Origin: 'https://www.bseindia.com',
};

const CACHE_TTL_MS = 5 * 60_000;
let cachedEvents: { fetchedAtMs: number; data: MarketEventsResponse } | null = null;
let inflightFetch: Promise<MarketEventsResponse> | null = null;

interface BseCorpActionRow {
  scrip_code?: number | string;
  short_name?: string;
  long_name?: string;
  Ex_date?: string;
  exdate?: string;
  Purpose?: string;
  RD_Date?: string;
  payment_date?: string;
}

interface BseAnnouncementRow {
  NEWSID?: string;
  SCRIP_CD?: number | string;
  SLONGNAME?: string;
  NEWSSUB?: string;
  HEADLINE?: string;
  MORE?: string;
  NEWS_DT?: string;
  DT_TM?: string;
  ATTACHMENTNAME?: string;
  NSURL?: string;
  CATEGORYNAME?: string;
  SUBCATNAME?: string;
}

interface NseCorpActionRow {
  symbol?: string;
  comp?: string;
  subject?: string;
  exDate?: string;
  recDate?: string;
  isin?: string;
  series?: string;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function addDaysIstIso(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatDateLabel(dateIso: string): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (!y || !m || !d) return dateIso;
  return `${String(d).padStart(2, '0')} ${MONTH_NAMES[m - 1] || 'Jan'} ${y}`;
}

function parseExchangeDateToIso(raw: string | undefined): string | null {
  const clean = String(raw || '').trim();
  if (!clean || clean === '-') return null;
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  const isoMatch = clean.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const dmyWord = clean.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{2,4})/);
  if (dmyWord) {
    const day = String(Number(dmyWord[1])).padStart(2, '0');
    const mon = MONTH_MAP[dmyWord[2].toLowerCase()];
    const yr = dmyWord[3].length === 2 ? `20${dmyWord[3]}` : dmyWord[3];
    if (mon) return `${yr}-${String(mon).padStart(2, '0')}-${day}`;
  }
  return null;
}

function resolveTiming(eventDateIso: string, todayIstIso: string): MarketEventTiming {
  if (eventDateIso === todayIstIso) return 'TODAY';
  if (eventDateIso > todayIstIso) return 'UPCOMING';
  return 'RECENT';
}

/**
 * Strictly checks if an exchange headline/purpose belongs to the 3 V2 Allowed Events:
 * BUYBACK, STOCK_SPLIT (sub-division), or BONUS_ISSUE.
 */
function classifyV2AllowedEvent(
  text: string
): { category: MarketEventCategory; label: string; kind: 'BUYBACK' | 'SPLIT' | 'BONUS' } | null {
  const lower = text.toLowerCase();
  if (/\bbuy\s*[-\s]?back\b/.test(lower)) {
    // Exclude non-equity debenture/NCD buybacks
    if (/\b(ncd|debenture|bond|preference\s+share)\b/.test(lower)) return null;
    return { category: 'BUYBACK_RIGHTS', label: 'Buyback', kind: 'BUYBACK' };
  }
  if (/\b(stock\s*split|sub[-\s]?division|split\s+from|split\s+of\s+(equity\s+)?shares?)\b/.test(lower)) {
    // Exclude reverse split / consolidation
    if (/\b(consolidation|reverse\s+split)\b/.test(lower)) return null;
    return { category: 'BONUS_SPLIT', label: 'Stock Split', kind: 'SPLIT' };
  }
  if (/\bbonus\b/.test(lower)) {
    // Exclude employee bonus / debenture bonus / non-share bonus noise
    if (/\b(ncd|debenture|employee\s+bonus|performance\s+bonus)\b/.test(lower)) return null;
    return { category: 'BONUS_SPLIT', label: 'Bonus Issue', kind: 'BONUS' };
  }
  return null;
}

function resolveSymbolInfo(
  rawShortName: string,
  rawLongName: string,
  niftySet: Set<string>
): { symbol: string; companyName: string; isNifty500: boolean } {
  const cleanLong = String(rawLongName || '')
    .replace(/-\$+$/g, '')
    .trim()
    .replace(/\s+/g, ' ');
  const cleanShort = String(rawShortName || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9&-]/g, '');

  if (cleanShort && niftySet.has(cleanShort)) {
    return { symbol: cleanShort, companyName: cleanLong || cleanShort, isNifty500: true };
  }

  const matchedStock = cleanLong ? matchNifty500StocksInHeadline(cleanLong, 1)[0] : undefined;
  if (matchedStock && niftySet.has(matchedStock.symbol)) {
    return { symbol: matchedStock.symbol, companyName: cleanLong || matchedStock.name, isNifty500: true };
  }

  const fallbackSymbol =
    cleanShort ||
    cleanLong
      .toUpperCase()
      .replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT)\b/g, '')
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 14) ||
    'BSE';

  return {
    symbol: fallbackSymbol,
    companyName: cleanLong || fallbackSymbol,
    isNifty500: niftySet.has(fallbackSymbol),
  };
}

function cleanBseSubject(rawSub: string, companyName: string): string {
  let s = String(rawSub || '').trim().replace(/\s+/g, ' ');
  s = s.replace(/^[^-]{2,80}\s*-\s*\d{5,7}\s*-\s*/, '').trim();
  if (!s && companyName) return companyName;
  return s;
}

function buildBseAttachmentUrl(row: BseAnnouncementRow): string {
  const att = String(row.ATTACHMENTNAME || '').trim();
  if (att && /^[A-Za-z0-9._-]+\.pdf$/i.test(att)) {
    return `https://www.bseindia.com/xml-data/corpfiling/AttachLive/${encodeURIComponent(att)}`;
  }
  const nsurl = String(row.NSURL || '').trim();
  if (/^https?:\/\//i.test(nsurl)) return nsurl;
  const scrip = String(row.SCRIP_CD || '').trim();
  return scrip
    ? `https://www.bseindia.com/stock-share-price/x/y/${encodeURIComponent(scrip)}/`
    : 'https://www.bseindia.com/corporates/ann.html';
}

/**
 * Fetches ALL upcoming BSE Corporate Actions for the next 60 days across all ~4,500+ BSE equities
 * (NO row cap!), strictly keeping ONLY Buyback, Stock Split, and Bonus Issue.
 */
async function fetchUpcomingBseCorpActions(
  todayIstIso: string,
  niftySet: Set<string>
): Promise<MarketEventItem[]> {
  const fromYmd = todayIstIso.replace(/-/g, '');
  const toYmd = addDaysIstIso(todayIstIso, 60).replace(/-/g, '');
  const url = `https://api.bseindia.com/BseIndiaAPI/api/DefaultData/w?Fdate=${fromYmd}&Purposecode=&TDate=${toYmd}&ddlcategorys=E&ddlindustrys=&scripcode=&segment=0&strSearch=S`;

  try {
    const res = await fetch(url, {
      headers: BSE_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const text = await res.text();
    if (!text.trim().startsWith('[')) return [];
    const rows = JSON.parse(text) as BseCorpActionRow[];
    if (!Array.isArray(rows)) return [];

    const items: MarketEventItem[] = [];
    for (const row of rows) {
      const purpose = String(row.Purpose || '').trim().replace(/\s+/g, ' ');
      if (!purpose) continue;
      const matched = classifyV2AllowedEvent(purpose);
      if (!matched) continue; // Strictly ignore Dividends, Rights, Mergers, AGMs!

      const dateIso = parseExchangeDateToIso(row.exdate) || parseExchangeDateToIso(row.Ex_date) || todayIstIso;
      const scripCode = row.scrip_code ? String(row.scrip_code).trim() : undefined;
      const resolved = resolveSymbolInfo(
        String(row.short_name || ''),
        String(row.long_name || ''),
        niftySet
      );
      const rd = String(row.RD_Date || '').trim();
      const rdClean = rd && rd !== '-' ? rd : undefined;
      const exLabel = String(row.Ex_date || '').trim() || formatDateLabel(dateIso);
      const idHash = crypto
        .createHash('sha1')
        .update(`ca:${scripCode || resolved.symbol}:${dateIso}:${matched.kind}:${purpose}`)
        .digest('hex')
        .slice(0, 12);

      items.push({
        id: `ev_ca_${idHash}`,
        symbol: resolved.symbol,
        companyName: resolved.companyName,
        scripCode,
        isNifty500: resolved.isNifty500,
        category: matched.category,
        categoryLabel: matched.label,
        timing: resolveTiming(dateIso, todayIstIso),
        eventDateIso: dateIso,
        eventDateLabel: exLabel,
        recordDateLabel: rdClean,
        title: purpose,
        detail: rdClean
          ? `Ex-Date: ${exLabel} · Record Date: ${rdClean}`
          : `Ex-Date: ${exLabel}`,
        source: 'BSE Corporate Actions',
        sourceUrl: 'https://www.bseindia.com/corporates/corporate_act.aspx',
      });
    }
    return items;
  } catch {
    return [];
  }
}

/**
 * Fetches BSE Exchange Filings (Corp. Action + Board Meetings) across all ~4,500+ companies,
 * strictly filtering to Buyback, Stock Split, and Bonus Issue ONLY (zero Results/Dividends/AGM noise).
 */
async function fetchBseV2Filings(params: {
  strCat: 'Corp. Action' | 'Board Meeting';
  fromIso: string;
  toIso: string;
  todayIstIso: string;
  niftySet: Set<string>;
  maxPages: number;
}): Promise<MarketEventItem[]> {
  const fromYmd = params.fromIso.replace(/-/g, '');
  const toYmd = params.toIso.replace(/-/g, '');
  const pages = Array.from({ length: params.maxPages }, (_, i) => i + 1);

  const pageLists = await Promise.all(
    pages.map(async (pageNo) => {
      try {
        const url = `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=${pageNo}&strCat=${encodeURIComponent(params.strCat)}&strPrevDate=${fromYmd}&strScrip=&strSearch=P&strToDate=${toYmd}&strType=C&subcategory=-1`;
        const res = await fetch(url, {
          headers: BSE_HEADERS,
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return [] as BseAnnouncementRow[];
        const text = await res.text();
        if (!text.trim().startsWith('{')) return [] as BseAnnouncementRow[];
        const parsed = JSON.parse(text) as { Table?: BseAnnouncementRow[] };
        return Array.isArray(parsed.Table) ? parsed.Table : [];
      } catch {
        return [] as BseAnnouncementRow[];
      }
    })
  );

  const items: MarketEventItem[] = [];
  for (const row of pageLists.flat()) {
    const longName = String(row.SLONGNAME || '').trim();
    const rawSub = String(row.NEWSSUB || row.HEADLINE || '').trim();
    const detailRaw = String(row.MORE || '').trim().replace(/\s+/g, ' ');
    if (!rawSub) continue;

    const matched = classifyV2AllowedEvent(`${rawSub} ${detailRaw}`);
    if (!matched) continue; // Strictly Buyback, Split, Bonus ONLY

    const resolved = resolveSymbolInfo('', longName || rawSub.split(' - ')[0] || '', params.niftySet);
    const title = cleanBseSubject(rawSub, resolved.companyName);
    const filingDateIso =
      parseExchangeDateToIso(row.NEWS_DT) ||
      parseExchangeDateToIso(row.DT_TM) ||
      params.todayIstIso;
    const scripCode = row.SCRIP_CD ? String(row.SCRIP_CD).trim() : undefined;

    const isIntimationOnly =
      params.strCat === 'Board Meeting' &&
      !/\b(outcome|approved|recommend|record\s+date|ex[-\s]?date)\b/i.test(`${title} ${detailRaw}`);

    const scheduledMeetingIso = isIntimationOnly
      ? extractScheduledBoardMeetingDateIso(`${title} ${detailRaw}`, filingDateIso)
      : null;
    const dateIso = scheduledMeetingIso || filingDateIso;

    const finalCategory: MarketEventCategory = isIntimationOnly ? 'BOARD_MEETING' : matched.category;

    const newsId = String(row.NEWSID || '').trim();
    const idHash = crypto
      .createHash('sha1')
      .update(newsId || `${matched.kind}:${scripCode || resolved.symbol}:${dateIso}:${title}`)
      .digest('hex')
      .slice(0, 12);

    items.push({
      id: `ev_ann_${idHash}`,
      symbol: resolved.symbol,
      companyName: resolved.companyName,
      scripCode,
      isNifty500: resolved.isNifty500,
      category: finalCategory,
      categoryLabel: isIntimationOnly ? `Intimation (${matched.label})` : matched.label,
      timing: resolveTiming(dateIso, params.todayIstIso),
      eventDateIso: dateIso,
      eventDateLabel: formatDateLabel(dateIso),
      title: title.slice(0, 200),
      detail: detailRaw && detailRaw !== title ? detailRaw.slice(0, 320) : undefined,
      source: 'BSE Exchange Filing',
      sourceUrl: buildBseAttachmentUrl(row),
    });
  }
  return items;
}

const LONG_MONTH_MAP: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

/**
 * Extracts the exact scheduled Board Meeting Date from BSE intimation text
 * (e.g. "scheduled on 12/12/2026" or "To Be Held On December 12, 2026").
 */
export function extractScheduledBoardMeetingDateIso(
  text: string,
  filingDateIso: string
): string | null {
  const raw = String(text || '');
  if (!raw) return null;

  const isPlausibleMeetingDate = (iso: string): boolean => {
    const mMs = Date.parse(`${iso}T00:00:00Z`);
    const fMs = Date.parse(`${filingDateIso}T00:00:00Z`);
    if (Number.isNaN(mMs) || Number.isNaN(fMs)) return false;
    const diffDays = (mMs - fMs) / 86_400_000;
    return diffDays >= -2 && diffDays <= 45;
  };

  // Pattern 1: "scheduled on DD/MM/YYYY" or "held on DD-MM-YYYY"
  const dmyMatch = raw.match(
    /(?:scheduled\s+(?:to\s+be\s+held\s+)?on|held\s+on|meeting\s+(?:is\s+)?on)\s+(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})/i
  );
  if (dmyMatch) {
    const dd = Number(dmyMatch[1]);
    const mm = Number(dmyMatch[2]);
    const yyyy = dmyMatch[3];
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const iso = `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
      if (isPlausibleMeetingDate(iso)) return iso;
    }
  }

  // Pattern 2: "December 12, 2026" / "Dec 12 2026"
  const mdyMatch = raw.match(
    /(?:scheduled\s+(?:to\s+be\s+held\s+)?on|held\s+on|meeting\s+(?:is\s+)?on)\s+(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})/i
  );
  if (mdyMatch) {
    const mm = LONG_MONTH_MAP[mdyMatch[1].toLowerCase()];
    const dd = Number(mdyMatch[2]);
    if (mm && dd >= 1 && dd <= 31) {
      const iso = `${mdyMatch[3]}-${mm}-${String(dd).padStart(2, '0')}`;
      if (isPlausibleMeetingDate(iso)) return iso;
    }
  }

  // Pattern 3: "12 December 2026" / "12th Dec, 2026"
  const dMonYMatch = raw.match(
    /(?:scheduled\s+(?:to\s+be\s+held\s+)?on|held\s+on|meeting\s+(?:is\s+)?on)\s+(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9}),?\s+(20\d{2})/i
  );
  if (dMonYMatch) {
    const dd = Number(dMonYMatch[1]);
    const mm = LONG_MONTH_MAP[dMonYMatch[2].toLowerCase()];
    if (mm && dd >= 1 && dd <= 31) {
      const iso = `${dMonYMatch[3]}-${mm}-${String(dd).padStart(2, '0')}`;
      if (isPlausibleMeetingDate(iso)) return iso;
    }
  }

  return null;
}

/**
 * Opportunistic NSE Direct Corporate Actions feed (non-blocking 3.5s timeout).
 * Automatically merges NSE-only listings whenever NSE Akamai allows access; never fails BSE flow.
 */
async function fetchUpcomingNseCorpActions(
  todayIstIso: string,
  niftySet: Set<string>
): Promise<MarketEventItem[]> {
  try {
    const home = await fetch('https://www.nseindia.com/', {
      headers: { 'User-Agent': BSE_HEADERS['User-Agent'], Accept: 'text/html' },
      signal: AbortSignal.timeout(3000),
    });
    const setCookies =
      typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [];
    const cookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    if (!cookie) return [];

    const res = await fetch(
      'https://www.nseindia.com/api/corporates-corporateActions?index=equities',
      {
        headers: {
          'User-Agent': BSE_HEADERS['User-Agent'],
          Accept: 'application/json',
          Referer: 'https://www.nseindia.com/',
          Cookie: cookie,
        },
        signal: AbortSignal.timeout(3500),
      }
    );
    if (!res.ok) return [];
    const rows = (await res.json()) as NseCorpActionRow[];
    if (!Array.isArray(rows)) return [];

    const items: MarketEventItem[] = [];
    for (const row of rows) {
      const subject = String(row.subject || '').trim().replace(/\s+/g, ' ');
      if (!subject) continue;
      const matched = classifyV2AllowedEvent(subject);
      if (!matched) continue;

      const dateIso = parseExchangeDateToIso(row.exDate);
      if (!dateIso || dateIso < todayIstIso) continue;
      const sym = String(row.symbol || '').trim().toUpperCase();
      if (!sym) continue;
      const comp = String(row.comp || sym).trim();
      const rdIso = parseExchangeDateToIso(row.recDate);
      const idHash = crypto
        .createHash('sha1')
        .update(`nse_ca:${sym}:${dateIso}:${matched.kind}:${subject}`)
        .digest('hex')
        .slice(0, 12);

      const cleanSeries = row.series ? String(row.series).trim().toUpperCase() : undefined;
      const cleanIsin = row.isin && /^[A-Z]{2}[A-Z0-9]{10}$/i.test(String(row.isin).trim())
        ? String(row.isin).trim().toUpperCase()
        : undefined;

      items.push({
        id: `ev_nse_${idHash}`,
        symbol: sym,
        companyName: comp,
        isin: cleanIsin,
        series: cleanSeries,
        isNifty500: niftySet.has(sym),
        category: matched.category,
        categoryLabel: matched.label,
        timing: resolveTiming(dateIso, todayIstIso),
        eventDateIso: dateIso,
        eventDateLabel: formatDateLabel(dateIso),
        recordDateLabel: rdIso ? formatDateLabel(rdIso) : undefined,
        title: subject,
        detail: rdIso ? `Ex-Date: ${formatDateLabel(dateIso)} · Record Date: ${formatDateLabel(rdIso)}` : `Ex-Date: ${formatDateLabel(dateIso)}`,
        source: 'NSE Corporate Actions',
        sourceUrl: 'https://www.nseindia.com/companies-listing/corporate-filings-actions',
      });
    }
    return items;
  } catch {
    return [];
  }
}

export async function fetchMarketEventsCalendar(options?: {
  forceRefresh?: boolean;
}): Promise<MarketEventsResponse> {
  const nowMs = Date.now();
  if (!options?.forceRefresh && cachedEvents && nowMs - cachedEvents.fetchedAtMs < CACHE_TTL_MS) {
    return cachedEvents.data;
  }

  if (inflightFetch) {
    return inflightFetch;
  }

  inflightFetch = (async () => {
    const ist = getIstClock(nowMs);
    const todayIstIso = ist.dateIso;
    const from12dIso = addDaysIstIso(todayIstIso, -12);
    const from10dIso = addDaysIstIso(todayIstIso, -10);

    const niftyUniverse = getOfficialNifty500Stocks();
    const niftySet = new Set(niftyUniverse.map((s) => s.symbol.toUpperCase()));

    const [bseCorpActions, nseCorpActions, corpActionFilings, boardMeetings] = await Promise.all([
      fetchUpcomingBseCorpActions(todayIstIso, niftySet),
      fetchUpcomingNseCorpActions(todayIstIso, niftySet),
      fetchBseV2Filings({
        strCat: 'Corp. Action',
        fromIso: from10dIso,
        toIso: todayIstIso,
        todayIstIso,
        niftySet,
        maxPages: 4,
      }),
      fetchBseV2Filings({
        strCat: 'Board Meeting',
        fromIso: from12dIso,
        toIso: todayIstIso,
        todayIstIso,
        niftySet,
        maxPages: 4,
      }),
    ]);

    // Build a lookup of recent filings by scripCode/symbol so generic Corporate Actions
    // (like "Buy Back of Shares") inherit exact Offer Price / Tender / Dilution text & PDF link!
    const filingByKey = new Map<string, MarketEventItem>();
    for (const f of [...corpActionFilings, ...boardMeetings]) {
      const k1 = f.scripCode ? `sc:${f.scripCode}` : '';
      const k2 = `sym:${f.symbol}`;
      if (k1 && !filingByKey.has(k1)) filingByKey.set(k1, f);
      if (!filingByKey.has(k2)) filingByKey.set(k2, f);
    }

    const enrichedCorpActions = [...bseCorpActions, ...nseCorpActions].map((ca) => {
      const filing =
        (ca.scripCode ? filingByKey.get(`sc:${ca.scripCode}`) : undefined) ||
        filingByKey.get(`sym:${ca.symbol}`);
      if (!filing) return ca;
      const extraText = [filing.title, filing.detail].filter(Boolean).join(' — ');
      const mergedDetail = ca.detail
        ? `${ca.detail} · Filing: ${extraText.slice(0, 220)}`
        : extraText.slice(0, 260);
      return {
        ...ca,
        detail: mergedDetail,
        sourceUrl: filing.sourceUrl || ca.sourceUrl,
      };
    });

    // Deduplicate cleanly (keep distinct event kinds on the same stock, e.g. BOSCHLTD Bonus + Split!)
    // Official Corporate Actions (confirmed Ex-Date & exact ratio) ALWAYS supersede raw filings for the same stock + event kind
    // so a stock never appears twice (once with real Ex-Date and once with a fallback +25d filing estimate).
    const seen = new Set<string>();
    const coveredByCorpAction = new Set<string>();
    const coveredByFiling = new Set<string>();
    const merged: MarketEventItem[] = [];

    for (const item of enrichedCorpActions) {
      const kind = classifyV2AllowedEvent(`${item.title} ${item.detail || ''}`)?.kind || 'OTHER';
      const dedupeKey = `${item.scripCode || item.symbol}|${kind}|${item.eventDateIso}`;
      const symDateKey = `${item.symbol}|${kind}|${item.eventDateIso}`;
      if (seen.has(item.id) || seen.has(dedupeKey) || seen.has(symDateKey)) continue;
      seen.add(item.id);
      seen.add(dedupeKey);
      seen.add(symDateKey);
      if (item.scripCode) coveredByCorpAction.add(`sc:${item.scripCode}|${kind}`);
      coveredByCorpAction.add(`sym:${item.symbol}|${kind}`);
      merged.push(item);
    }

    // For filings without an official Corporate Action yet, keep at most 1 per (stock, event kind),
    // prioritizing approved/outcome filings (corpActionFilings) over earlier Board Meeting intimations.
    for (const item of [...corpActionFilings, ...boardMeetings]) {
      const kind = classifyV2AllowedEvent(`${item.title} ${item.detail || ''}`)?.kind || 'OTHER';
      const scKindKey = item.scripCode ? `sc:${item.scripCode}|${kind}` : '';
      const symKindKey = `sym:${item.symbol}|${kind}`;
      if (
        (scKindKey && coveredByCorpAction.has(scKindKey)) ||
        coveredByCorpAction.has(symKindKey)
      ) {
        continue;
      }
      if (
        (scKindKey && coveredByFiling.has(scKindKey)) ||
        coveredByFiling.has(symKindKey)
      ) {
        continue;
      }
      const dedupeKey = `${item.scripCode || item.symbol}|${kind}|${item.eventDateIso}`;
      const symDateKey = `${item.symbol}|${kind}|${item.eventDateIso}`;
      if (seen.has(item.id) || seen.has(dedupeKey) || seen.has(symDateKey)) continue;
      seen.add(item.id);
      seen.add(dedupeKey);
      seen.add(symDateKey);
      if (scKindKey) coveredByFiling.add(scKindKey);
      coveredByFiling.add(symKindKey);
      merged.push(item);
    }

    const timingRank: Record<MarketEventTiming, number> = {
      TODAY: 0,
      UPCOMING: 1,
      RECENT: 2,
    };
    merged.sort((a, b) => {
      if (timingRank[a.timing] !== timingRank[b.timing]) {
        return timingRank[a.timing] - timingRank[b.timing];
      }
      if (a.timing === 'UPCOMING') {
        if (a.eventDateIso !== b.eventDateIso) {
          return a.eventDateIso.localeCompare(b.eventDateIso);
        }
      } else if (a.eventDateIso !== b.eventDateIso) {
        return b.eventDateIso.localeCompare(a.eventDateIso);
      }
      if (a.isNifty500 !== b.isNifty500) {
        return a.isNifty500 ? -1 : 1;
      }
      return a.symbol.localeCompare(b.symbol);
    });

    const counts = {
      all: merged.length,
      today: merged.filter((e) => e.timing === 'TODAY').length,
      upcoming: merged.filter((e) => e.timing === 'UPCOMING').length,
      recent: merged.filter((e) => e.timing === 'RECENT').length,
      nifty500: merged.filter((e) => e.isNifty500).length,
      dividend: 0,
      bonusSplit: merged.filter((e) => e.category === 'BONUS_SPLIT').length,
      buybackRights: merged.filter((e) => e.category === 'BUYBACK_RIGHTS').length,
      boardMeeting: merged.filter((e) => e.category === 'BOARD_MEETING').length,
      results: 0,
      agmOther: 0,
    };

    const response: MarketEventsResponse = {
      asOfIstDate: todayIstIso,
      fetchedAtIso: new Date(nowMs).toISOString(),
      totalCount: merged.length,
      counts,
      events: merged,
      sourceNote:
        nseCorpActions.length > 0
          ? 'Live All-India BSE + NSE Corporate Actions & Filings (Buyback · Split · Bonus Only)'
          : 'Live All-India BSE (4,500+ Equities) Corporate Actions & Filings (Buyback · Split · Bonus Only)',
    };

    cachedEvents = { fetchedAtMs: nowMs, data: response };
    return response;
  })().finally(() => {
    inflightFetch = null;
  });

  return inflightFetch;
}
