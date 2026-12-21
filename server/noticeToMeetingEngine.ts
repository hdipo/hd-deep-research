import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './safeJsonStore.ts';
import { trackedFetch } from './sourceHealthTracker.ts';
import { fetchNseJson } from './nseSession.ts';
import {
  addCalendarDaysIso,
  getIstClock,
  getNextTradingDay,
  getNseTickSize,
  getPreviousTradingDay,
  isNseTradingDay,
} from './newsDeskConfig.ts';
import { extractScheduledBoardMeetingDateIso } from './eventsEngine.ts';
import {
  fetchBseFullStockV2Data,
  fetchEventV2AsmGsmSet,
  resolveBseScripCode,
  resolveYahooEquitySymbol,
} from './eventsV2AuditEngine.ts';
import { fetchNseSeriesAndCircuitBand } from './newsQuantEngine.ts';
import { getOfficialNifty500Stocks, matchNifty500StocksInHeadline } from './nifty500Universe.ts';
import type {
  NoticePriceSource,
  NoticeToMeetingEventType,
  NoticeToMeetingExitTag,
  NoticeToMeetingItem,
  NoticeToMeetingResponse,
  NoticeToMeetingStatus,
} from '../src/events/noticeToMeetingTypes.ts';

/**
 * Isolated Notice-to-Meeting Board Meeting Swing Scanner (Events Sub-Tab)
 *
 * Rules:
 * 1) Data Source: NSE + BSE Board Meeting Intimations (Last 10 days + Live).
 * 2) Allowed Events ONLY: BONUS_ISSUE, BUYBACK, STOCK_SPLIT / Sub-division.
 * 3) Timing Filter: Meeting Date MUST be >= 2 trading days away from Notice Date.
 * 4) Basic Safety Gate: Exclude ASM/GSM, T2T (BE/BZ/Z/T/XT/MT/ST), and < 10% circuit band stocks.
 * 5) Entry Rules: Next trading day after Notice Date @ 09:15 AM IST (Market Open).
 *    Max Entry Limit: Closing Price + 8.0%.
 *    Gap-Up Guard: If (Entry Open - Notice Close) / Notice Close > +8.0% -> WATCH_ONLY (No Entry).
 * 6) Stop-Loss & Exit Rules:
 *    - Hard SL: -5.0% from actual 09:15 AM Open Entry Price (SL = Entry * 0.95). Exit immediately if breached intraday or any day before meeting -> SL_HIT_5PCT.
 *    - Compulsory Time Exit: Board Meeting Date @ 03:15 PM IST (if SL not hit) -> MEETING_DAY_EXIT_1515.
 */

export const NOTICE_TO_MEETING_CONSTANTS = {
  LOOKBACK_CALENDAR_DAYS: 10,
  RETENTION_DAYS: 90,
  MIN_TRADING_DAYS_TO_MEETING: 2,
  MAX_ENTRY_LIMIT_PCT: 8.0, // Closing + 8.0% = Max Entry limit
  MAX_GAP_UP_PCT: 8.0, // 09:15 Open strictly above Closing + 8.0% -> WATCH_ONLY (No Entry)
  HARD_SL_PCT: 5.0, // -5.0% below actual 09:15 AM Open Entry Price
  MIN_CIRCUIT_BAND_PCT: 10,
  ENTRY_TIME_MIN_IST: 9 * 60 + 15, // 09:15 AM IST
  MARKET_CLOSE_MIN_IST: 15 * 60 + 30, // 03:30 PM IST
  GAP_AUTO_FLAG_MIN_IST: 9 * 60 + 16, // 09:16 AM IST
  EXIT_ALERT_MIN_IST: 15 * 60, // 03:00 PM IST
  COMPULSORY_EXIT_MIN_IST: 15 * 60 + 15, // 03:15 PM IST
} as const;

const LEDGER_FILE_PATH = path.resolve(process.cwd(), 'data', 'notice-to-meeting-ledger.json');
const ALL_INDIA_CACHE_PATH = path.resolve(process.cwd(), 'data', 'india-all-stocks-cache.json');

interface CachedDirectoryStock {
  symbol?: string;
  bseSymbol?: string;
  bseCode?: string;
  name?: string;
  exchange?: string;
  isin?: string;
}

let cachedBseCodeMap: Map<string, { symbol: string; exchange: 'NSE' | 'BSE'; name?: string }> | null =
  null;

function getBseCodeLookupMap(): Map<
  string,
  { symbol: string; exchange: 'NSE' | 'BSE'; name?: string }
> {
  if (cachedBseCodeMap) return cachedBseCodeMap;
  const map = new Map<string, { symbol: string; exchange: 'NSE' | 'BSE'; name?: string }>();
  try {
    if (fs.existsSync(ALL_INDIA_CACHE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(ALL_INDIA_CACHE_PATH, 'utf8'));
      if (Array.isArray(raw)) {
        for (const row of raw as CachedDirectoryStock[]) {
          const code = String(row.bseCode || '').trim();
          const sym = String(row.bseSymbol || row.symbol || '')
            .trim()
            .toUpperCase();
          if (code && sym) {
            map.set(code, {
              symbol: sym,
              exchange: row.exchange === 'NSE' ? 'NSE' : 'BSE',
              name: row.name,
            });
          }
        }
      }
    }
  } catch {
    // Non-fatal fallback
  }
  cachedBseCodeMap = map;
  return map;
}

const BSE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://www.bseindia.com/',
  Origin: 'https://www.bseindia.com',
};

const T2T_SERIES_AND_GROUPS = new Set(['BE', 'BZ', 'Z', 'ZP', 'T', 'XT', 'MT', 'ST', 'TS']);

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

const CACHE_TTL_MS = 3 * 60_000;
let cachedResponse: { fetchedAtMs: number; data: NoticeToMeetingResponse } | null = null;
let inflightFetch: Promise<NoticeToMeetingResponse> | null = null;

interface BseBoardMeetingRow {
  NEWSID?: string;
  SCRIP_CD?: number | string;
  SLONGNAME?: string;
  NEWSSUB?: string;
  HEADLINE?: string;
  MORE?: string;
  NEWS_DT?: string;
  DT_TM?: string;
  DissemDT?: string;
  ATTACHMENTNAME?: string;
  NSURL?: string;
}

interface NseBoardMeetingRow {
  bm_symbol?: string;
  symbol?: string;
  sm_name?: string;
  bm_desc?: string;
  bm_purpose?: string;
  bm_date?: string;
  bm_timestamp?: string;
  attachment?: string;
}

export interface DailyOhlcBar {
  date: string; // YYYY-MM-DD (IST)
  open: number;
  high: number;
  low: number;
  close: number;
}

interface RawBoardIntimation {
  symbol: string;
  companyName: string;
  exchange: 'NSE' | 'BSE';
  scripCode?: string;
  eventType: NoticeToMeetingEventType;
  eventShortLabel: 'Bonus' | 'Buyback' | 'Split';
  noticeDate: string;
  noticeTimeLabel: string | null;
  meetingDate: string;
  source: 'NSE' | 'BSE' | 'NSE + BSE';
  sourceUrl: string;
  headline: string;
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function roundDownToNseTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const tick = getNseTickSize(price);
  return round2(Math.floor(price / tick + 1e-9) * tick);
}

/**
 * Computes the Max Entry price (+8.0% above Closing Price, NSE tick-aligned).
 * Calls opening strictly above Closing + 8.0% move to WATCH_ONLY (no entry).
 */
export function computeMaxEntryLimitPrice(closingBasePrice: number | null): number | null {
  if (closingBasePrice == null || !Number.isFinite(closingBasePrice) || closingBasePrice <= 0) {
    return null;
  }
  return roundDownToNseTick(
    closingBasePrice * (1 + NOTICE_TO_MEETING_CONSTANTS.MAX_ENTRY_LIMIT_PCT / 100)
  );
}

/**
 * Parses a normalized IST notice time label (e.g. "01:40 PM IST") into minutes since midnight IST.
 */
export function parseNoticeTimeLabelToIstMinutes(label: string | null | undefined): number | null {
  if (!label) return null;
  const m = String(label)
    .trim()
    .match(/^(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  const ampm = m[3].toUpperCase();
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 1 || hh > 12 || mm < 0 || mm > 59) {
    return null;
  }
  if (ampm === 'PM' && hh < 12) hh += 12;
  if (ampm === 'AM' && hh === 12) hh = 0;
  return hh * 60 + mm;
}

function isClosedNoticeStatus(status: NoticeToMeetingStatus): boolean {
  return status === 'EXITED' || status === 'WATCH_ONLY';
}

function daysBetweenIsoDates(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.floor((b - a) / 86_400_000);
}

function normalizeStoredNoticeItem(raw: NoticeToMeetingItem): NoticeToMeetingItem {
  const rawStatus = String(raw.status || '');
  const status: NoticeToMeetingStatus =
    rawStatus === 'SKIP_GAP_7PCT' || rawStatus === 'SKIP_GAP_8PCT'
      ? 'WATCH_ONLY'
      : rawStatus === 'BUY_READY' ||
          rawStatus === 'WATCH_ONLY' ||
          rawStatus === 'ACTIVE' ||
          rawStatus === 'EXIT_TODAY_1515' ||
          rawStatus === 'EXITED'
        ? (rawStatus as NoticeToMeetingStatus)
        : 'EXITED';

  const noticePrice =
    typeof raw.noticePrice === 'number' && Number.isFinite(raw.noticePrice) && raw.noticePrice > 0
      ? raw.noticePrice
      : raw.noticeClose;

  const anchorCloseForMax =
    typeof raw.noticeClose === 'number' && Number.isFinite(raw.noticeClose) && raw.noticeClose > 0
      ? raw.noticeClose
      : noticePrice;

  const computedMaxEntry = computeMaxEntryLimitPrice(anchorCloseForMax);
  const maxEntryLimitPrice =
    computedMaxEntry ??
    (typeof raw.maxEntryLimitPrice === 'number' && Number.isFinite(raw.maxEntryLimitPrice)
      ? raw.maxEntryLimitPrice
      : null);

  const effectiveExitDate =
    raw.effectiveExitDate && /^\d{4}-\d{2}-\d{2}$/.test(raw.effectiveExitDate)
      ? raw.effectiveExitDate
      : raw.meetingDate && /^\d{4}-\d{2}-\d{2}$/.test(raw.meetingDate)
        ? isNseTradingDay(raw.meetingDate)
          ? raw.meetingDate
          : getPreviousTradingDay(raw.meetingDate)
        : raw.meetingDate;

  return {
    ...raw,
    effectiveExitDate,
    status,
    noticePrice,
    noticePriceSource: raw.noticePriceSource ?? (noticePrice != null ? 'NOTICE_CLOSE' : null),
    maxEntryLimitPrice,
    slPrice: status === 'WATCH_ONLY' ? null : raw.slPrice,
    returnPct: status === 'WATCH_ONLY' ? null : raw.returnPct,
  };
}

/**
 * Merges fresh evaluated Notice-to-Meeting items into the persisted ledger and retains
 * closed/watch-only items for 90 calendar days (open trades and active pre-meeting watch items are always preserved).
 */
export function mergeAndPruneNoticeLedger90d(
  existingItems: NoticeToMeetingItem[],
  freshItems: NoticeToMeetingItem[],
  todayIst: string,
  nowIso: string,
  blockedItems: NoticeToMeetingItem[] = []
): NoticeToMeetingItem[] {
  const map = new Map<string, NoticeToMeetingItem>();
  const scripToKey = new Map<string, string>();
  const keyOf = (it: NoticeToMeetingItem) =>
    `${it.symbol.toUpperCase()}|${it.eventType}|${it.meetingDate}`;
  const scripKeyOf = (it: NoticeToMeetingItem) =>
    it.scripCode ? `SCRIP:${String(it.scripCode).trim()}|${it.eventType}|${it.meetingDate}` : null;

  const blockedKeys = new Set<string>();
  const blockedScripKeys = new Set<string>();
  for (const blk of blockedItems) {
    if (!blk?.symbol || !blk?.meetingDate) continue;
    blockedKeys.add(keyOf(blk));
    const sk = scripKeyOf(blk);
    if (sk) blockedScripKeys.add(sk);
  }

  for (const raw of existingItems) {
    if (!raw?.symbol || !raw?.meetingDate) continue;
    const norm = normalizeStoredNoticeItem(raw);
    const k = keyOf(norm);
    const sk = scripKeyOf(norm);
    if (blockedKeys.has(k) || (sk && blockedScripKeys.has(sk))) continue;
    map.set(k, norm);
    if (sk) scripToKey.set(sk, k);
  }

  for (const raw of freshItems) {
    if (!raw?.symbol || !raw?.meetingDate) continue;
    const fresh = normalizeStoredNoticeItem(raw);
    const key = keyOf(fresh);
    const sk = scripKeyOf(fresh);
    if (blockedKeys.has(key) || (sk && blockedScripKeys.has(sk))) continue;
    const prevKey = map.has(key) ? key : sk ? scripToKey.get(sk) : undefined;
    const prev = prevKey ? map.get(prevKey) : undefined;
    if (prevKey && prevKey !== key) {
      map.delete(prevKey);
    }
    const closedAtIso = isClosedNoticeStatus(fresh.status)
      ? prev?.closedAtIso || fresh.closedAtIso || (fresh.exitDate ? `${fresh.exitDate}T10:00:00Z` : nowIso)
      : null;

    const keepPrevIntraday =
      prev?.noticePriceSource === 'INTRADAY_TIME' &&
      prev.noticePrice != null &&
      fresh.noticePriceSource !== 'INTRADAY_TIME';

    map.set(key, {
      ...(prev ?? {}),
      ...fresh,
      noticeTimeLabel: fresh.noticeTimeLabel ?? prev?.noticeTimeLabel ?? null,
      noticePrice: keepPrevIntraday ? prev!.noticePrice : fresh.noticePrice ?? prev?.noticePrice ?? null,
      noticePriceSource: keepPrevIntraday
        ? prev!.noticePriceSource
        : fresh.noticePriceSource ?? prev?.noticePriceSource ?? null,
      maxEntryLimitPrice: keepPrevIntraday && !fresh.noticeClose
        ? prev!.maxEntryLimitPrice
        : fresh.maxEntryLimitPrice ?? prev?.maxEntryLimitPrice ?? null,
      closedAtIso,
    });
    if (sk) scripToKey.set(sk, key);
  }

  const kept: NoticeToMeetingItem[] = [];
  for (const it of map.values()) {
    const isWatchLiveBeforeMeeting =
      it.status === 'WATCH_ONLY' && (!it.meetingDate || todayIst <= it.meetingDate);
    if (!isClosedNoticeStatus(it.status) || isWatchLiveBeforeMeeting) {
      kept.push(it);
      continue;
    }
    const closeDateIso =
      (it.closedAtIso && /^\d{4}-\d{2}-\d{2}/.test(it.closedAtIso)
        ? it.closedAtIso.slice(0, 10)
        : null) ||
      it.exitDate ||
      it.meetingDate ||
      it.noticeDate;
    if (daysBetweenIsoDates(closeDateIso, todayIst) <= NOTICE_TO_MEETING_CONSTANTS.RETENTION_DAYS) {
      kept.push(it);
    }
  }
  return kept;
}

function readNoticeLedgerFromDisk(): NoticeToMeetingItem[] {
  const parsed = readJsonSafe<{ items?: NoticeToMeetingItem[] }>(LEDGER_FILE_PATH, {});
  if (!Array.isArray(parsed?.items)) return [];
  return parsed.items.map((it) => normalizeStoredNoticeItem(it));
}

async function writeNoticeLedgerToDisk(
  items: NoticeToMeetingItem[],
  updatedAtIso: string
): Promise<void> {
  try {
    await writeJsonAtomic(LEDGER_FILE_PATH, {
      version: 1,
      retentionDays: NOTICE_TO_MEETING_CONSTANTS.RETENTION_DAYS,
      updatedAtIso,
      items,
    });
  } catch {
    // Non-fatal: keep serving live response even if disk write fails
  }
}

function parseFlexibleDateToIso(raw: string | undefined): string | null {
  const clean = String(raw || '').trim();
  if (!clean || clean === '-') return null;
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  const dmyWord = clean.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{2,4})/);
  if (dmyWord) {
    const mon = MONTH_MAP[dmyWord[2].slice(0, 3).toLowerCase()];
    if (mon) {
      const yr = dmyWord[3].length === 2 ? `20${dmyWord[3]}` : dmyWord[3];
      return `${yr}-${String(mon).padStart(2, '0')}-${String(Number(dmyWord[1])).padStart(2, '0')}`;
    }
  }

  const dmyNum = clean.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})/);
  if (dmyNum) {
    const dd = Number(dmyNum[1]);
    const mm = Number(dmyNum[2]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${dmyNum[3]}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }
  return null;
}

/**
 * Extracts exact exchange filing arrival time in IST ("hh:mm AM/PM IST") from BSE/NSE timestamps,
 * e.g. "2026-12-14T13:40:57.437" -> "01:40 PM IST" or "14-Dec-2026 18:24:15" -> "06:24 PM IST".
 * Returns null for date-only values or midnight placeholders ("00:00:00").
 */
export function parseExchangeNoticeTimeLabel(raw: string | undefined): string | null {
  const clean = String(raw || '').trim();
  if (!clean || clean === '-') return null;

  const match = clean.match(/(?:T|\s)(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*(AM|PM))?/i);
  if (!match) return null;

  let hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = match[3] !== undefined ? Number(match[3]) : 0;
  const meridiem = match[4]?.toUpperCase() || null;

  if (!Number.isFinite(hh) || !Number.isFinite(mm) || mm < 0 || mm > 59) return null;
  if (meridiem) {
    if (hh < 1 || hh > 12) return null;
    if (meridiem === 'PM' && hh < 12) hh += 12;
    if (meridiem === 'AM' && hh === 12) hh = 0;
  } else {
    if (hh < 0 || hh > 23) return null;
    // Ignore midnight date-only placeholder (00:00:00)
    if (hh === 0 && mm === 0 && ss === 0) return null;
  }

  const ampm = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${ampm} IST`;
}

/**
 * Counts strictly forward NSE/BSE trading days from noticeDate -> meetingDate
 * (e.g., Notice Thu -> Entry Fri (1) -> Meeting Mon (2) => returns 2).
 */
export function countTradingDaysBetween(startIso: string, endIso: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) return 0;
  if (endIso <= startIso) return 0;
  let cur = startIso;
  let count = 0;
  for (let i = 0; i < 120; i += 1) {
    cur = addCalendarDaysIso(cur, 1);
    if (isNseTradingDay(cur)) {
      count += 1;
    }
    if (cur >= endIso) break;
  }
  return count;
}

export function classifyAllowedBoardEvent(
  text: string
): { eventType: NoticeToMeetingEventType; shortLabel: 'Bonus' | 'Buyback' | 'Split' } | null {
  const lower = String(text || '').toLowerCase();
  if (!lower) return null;

  if (/\bbuy\s*[-\s]?back\b/.test(lower)) {
    if (/\b(ncds?|debentures?|bonds?|preference\s+shares?)\b/.test(lower)) return null;
    return { eventType: 'BUYBACK', shortLabel: 'Buyback' };
  }
  if (
    /\b(stock\s*split|sub[-\s]?division|split\s+from|split\s+of\s+(equity\s+)?shares?)\b/.test(lower)
  ) {
    if (/\b(consolidation|reverse\s+split)\b/.test(lower)) return null;
    return { eventType: 'STOCK_SPLIT', shortLabel: 'Split' };
  }
  if (/\bbonus\b/.test(lower)) {
    if (/\b(ncds?|debentures?|employee\s+bonus|performance\s+bonus)\b/.test(lower)) return null;
    return { eventType: 'BONUS_ISSUE', shortLabel: 'Bonus' };
  }
  return null;
}

function isOutcomeNotIntimation(text: string): boolean {
  const lower = String(text || '').toLowerCase();
  // Keep prior intimations even if they say "to consider and approve..."
  if (
    /\b(prior\s+intimation|intimation\s+of\s+board\s+meeting|board\s+meeting\s+intimation|notice\s+of\s+board\s+meeting|board\s+to\s+consider|to\s+be\s+held\s+on|scheduled\s+(?:to\s+be\s+held\s+)?on)\b/i.test(
      lower
    )
  ) {
    return false;
  }
  return /\b(outcome\s+of\s+board\s+meeting|board\s+meeting\s+outcome|record\s+date\s+fixed|fixes?\s+record\s+date|voting\s+results|scrutinizer)\b/i.test(
    lower
  );
}

function buildBseAttachmentUrl(row: BseBoardMeetingRow): string {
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

function resolveSymbolFromNames(
  rawSymbol: string,
  companyName: string,
  niftySet: Set<string>,
  scripCode?: string
): { symbol: string; companyName: string; exchange: 'NSE' | 'BSE' } {
  const cleanLong = String(companyName || '')
    .replace(/-\$+$/g, '')
    .trim()
    .replace(/\s+/g, ' ');
  const cleanSym = String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9&-]/g, '');

  if (cleanSym && niftySet.has(cleanSym)) {
    return { symbol: cleanSym, companyName: cleanLong || cleanSym, exchange: 'NSE' };
  }

  if (scripCode) {
    const bseEntry = getBseCodeLookupMap().get(String(scripCode).trim());
    if (bseEntry) {
      return {
        symbol: bseEntry.symbol,
        companyName: cleanLong || bseEntry.name || bseEntry.symbol,
        exchange: bseEntry.exchange,
      };
    }
  }

  const matched = cleanLong ? matchNifty500StocksInHeadline(cleanLong, 1)[0] : undefined;
  if (matched && niftySet.has(matched.symbol)) {
    return { symbol: matched.symbol, companyName: cleanLong || matched.name, exchange: 'NSE' };
  }

  const fallback =
    cleanSym ||
    cleanLong
      .toUpperCase()
      .replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT)\b/g, '')
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 14) ||
    'BSE';

  return {
    symbol: fallback,
    companyName: cleanLong || fallback,
    exchange: cleanSym ? 'NSE' : 'BSE',
  };
}

/**
 * Pure deterministic evaluator for a Notice-to-Meeting Swing candidate.
 * Exported for unit tests and live server evaluation.
 */
export function evaluateNoticeToMeetingTrade(params: {
  noticeDate: string;
  noticeTimeLabel?: string | null;
  intradayNoticePrice?: number | null;
  intradayExitPrice?: number | null;
  meetingDate: string;
  todayIst: string;
  istMinutesOfDay: number;
  bars: DailyOhlcBar[];
  liveLtp?: number | null;
  liveDayOpen?: number | null;
  liveDayLow?: number | null;
}): {
  entryDate: string;
  effectiveExitDate: string;
  tradingDaysNoticeToMeeting: number;
  noticePrice: number | null;
  noticePriceSource: NoticePriceSource | null;
  noticeClose: number | null;
  maxEntryLimitPrice: number | null;
  entryPrice: number | null;
  entryGapPct: number | null;
  slPrice: number | null;
  exitPrice: number | null;
  exitDate: string | null;
  exitReasonTag: NoticeToMeetingExitTag;
  status: NoticeToMeetingStatus;
  returnPct: number | null;
} {
  const { noticeDate, meetingDate, todayIst, istMinutesOfDay } = params;
  const tradingDaysNoticeToMeeting = countTradingDaysBetween(noticeDate, meetingDate);
  const entryDate = getNextTradingDay(noticeDate);
  const effectiveExitDate = isNseTradingDay(meetingDate)
    ? meetingDate
    : getPreviousTradingDay(meetingDate);

  const sortedBars = [...params.bars]
    .filter((b) => b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const tradingBars = sortedBars.filter((b) => isNseTradingDay(b.date));
  const noticeIsTradingDay = isNseTradingDay(noticeDate);
  const lastCompletedSession = noticeIsTradingDay ? noticeDate : getPreviousTradingDay(noticeDate);
  const prevTradingSession = getPreviousTradingDay(noticeDate);
  const sameDayLiveBeforeClose =
    noticeIsTradingDay &&
    noticeDate === todayIst &&
    istMinutesOfDay < NOTICE_TO_MEETING_CONSTANTS.MARKET_CLOSE_MIN_IST;

  // 1) Notice Day Official Closing Price & Previous Session Close (Holiday + After-Hours + Live-Market Guard):
  //    - Weekends & NSE/BSE holidays NEVER use spurious same-day bars; anchor strictly to getPreviousTradingDay(noticeDate).
  //    - During live market hours (< 15:30 IST) on noticeDate itself, ignore unsettled today bar so Day Close stays pending until 15:30 IST.
  //    - After-hours (>= 15:30 IST) on the notice trading day itself uses liveLtp if Yahoo's daily candle hasn't settled yet.
  let noticeClose: number | null = null;
  let exactNoticeBarFound = false;
  let prevCloseBeforeNotice: number | null = null;

  for (let i = tradingBars.length - 1; i >= 0; i -= 1) {
    const bar = tradingBars[i];
    const barIsUnsettledToday =
      bar.date === todayIst && istMinutesOfDay < NOTICE_TO_MEETING_CONSTANTS.MARKET_CLOSE_MIN_IST;
    if (
      !sameDayLiveBeforeClose &&
      !barIsUnsettledToday &&
      bar.date <= lastCompletedSession &&
      noticeClose === null
    ) {
      const diffMs =
        Date.parse(`${lastCompletedSession}T00:00:00Z`) - Date.parse(`${bar.date}T00:00:00Z`);
      if (diffMs >= 0 && diffMs <= 7 * 86_400_000) {
        noticeClose = round2(bar.close);
        exactNoticeBarFound = bar.date === lastCompletedSession;
      }
    }
    if (bar.date <= prevTradingSession && prevCloseBeforeNotice === null) {
      const diffMs =
        Date.parse(`${prevTradingSession}T00:00:00Z`) - Date.parse(`${bar.date}T00:00:00Z`);
      if (diffMs >= 0 && diffMs <= 10 * 86_400_000) {
        prevCloseBeforeNotice = round2(bar.close);
      }
      if (noticeClose !== null || sameDayLiveBeforeClose) break;
    }
  }

  // Same-day after-hours (>= 15:30 IST) guard: if today's close bar hasn't populated yet, anchor to liveLtp
  if (
    noticeIsTradingDay &&
    noticeDate === todayIst &&
    istMinutesOfDay >= NOTICE_TO_MEETING_CONSTANTS.MARKET_CLOSE_MIN_IST &&
    !exactNoticeBarFound &&
    typeof params.liveLtp === 'number' &&
    Number.isFinite(params.liveLtp) &&
    params.liveLtp > 0
  ) {
    noticeClose = round2(params.liveLtp);
    exactNoticeBarFound = true;
  }

  if (!noticeIsTradingDay && noticeClose === null && prevCloseBeforeNotice !== null) {
    noticeClose = prevCloseBeforeNotice;
  }

  // Pre-market notice (< 09:15 IST): anchor closing reference to previous trading session close
  const noticeMinutesIst = parseNoticeTimeLabelToIstMinutes(params.noticeTimeLabel);
  if (
    noticeIsTradingDay &&
    noticeMinutesIst !== null &&
    noticeMinutesIst < NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
    prevCloseBeforeNotice !== null &&
    (sameDayLiveBeforeClose || noticeClose === null)
  ) {
    noticeClose = prevCloseBeforeNotice;
  }

  // 1b) Resolve exact Notice Arrival Price (kept separate from Day Close so both can be displayed):
  //     - Weekend / NSE-BSE Holiday -> Last completed trading session close (PREV_CLOSE)
  //     - Market hours (09:15 AM - 03:30 PM IST) with intraday candle -> INTRADAY_TIME
  //     - Pre-market (< 09:15 AM IST) -> Previous trading day close (PREV_CLOSE)
  //     - Post-market (> 03:30 PM IST) or fallback -> Notice-day close (NOTICE_CLOSE)
  let noticePrice: number | null = null;
  let noticePriceSource: NoticePriceSource | null = null;
  if (!noticeIsTradingDay) {
    const anchorClose = prevCloseBeforeNotice ?? noticeClose;
    if (anchorClose !== null) {
      noticePrice = anchorClose;
      noticePriceSource = 'PREV_CLOSE';
    }
  } else if (
    typeof params.intradayNoticePrice === 'number' &&
    Number.isFinite(params.intradayNoticePrice) &&
    params.intradayNoticePrice > 0 &&
    (noticeMinutesIst === null ||
      (noticeMinutesIst >= NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
        noticeMinutesIst <= NOTICE_TO_MEETING_CONSTANTS.MARKET_CLOSE_MIN_IST))
  ) {
    noticePrice = round2(params.intradayNoticePrice);
    noticePriceSource = 'INTRADAY_TIME';
  } else if (
    sameDayLiveBeforeClose &&
    noticeMinutesIst !== null &&
    noticeMinutesIst >= NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
    typeof params.liveLtp === 'number' &&
    Number.isFinite(params.liveLtp) &&
    params.liveLtp > 0
  ) {
    noticePrice = round2(params.liveLtp);
    noticePriceSource = 'INTRADAY_TIME';
  } else if (
    noticeMinutesIst !== null &&
    noticeMinutesIst < NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
    prevCloseBeforeNotice !== null
  ) {
    noticePrice = prevCloseBeforeNotice;
    noticePriceSource = 'PREV_CLOSE';
  } else if (noticeClose !== null) {
    noticePrice = noticeClose;
    noticePriceSource = 'NOTICE_CLOSE';
  }

  // Max Entry (+8.0%) is anchored strictly to Session Closing Price (provisional preview only while today < 15:30 IST)
  const anchorCloseForMax =
    noticeClose ??
    (sameDayLiveBeforeClose
      ? (typeof params.liveLtp === 'number' && Number.isFinite(params.liveLtp) && params.liveLtp > 0
          ? round2(params.liveLtp)
          : noticePrice ?? prevCloseBeforeNotice)
      : prevCloseBeforeNotice ?? noticePrice);

  const maxEntryLimitPrice = computeMaxEntryLimitPrice(anchorCloseForMax);

  // 2) Check whether Entry Date @ 09:15 AM IST has arrived yet
  const entryHasOpened =
    entryDate < todayIst ||
    (entryDate === todayIst && istMinutesOfDay >= NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST);

  if (!entryHasOpened) {
    const estSl =
      anchorCloseForMax !== null
        ? roundDownToNseTick(
            anchorCloseForMax * (1 - NOTICE_TO_MEETING_CONSTANTS.HARD_SL_PCT / 100)
          )
        : null;
    return {
      entryDate,
      effectiveExitDate,
      tradingDaysNoticeToMeeting,
      noticePrice,
      noticePriceSource,
      noticeClose,
      maxEntryLimitPrice,
      entryPrice: null,
      entryGapPct: null,
      slPrice: estSl,
      exitPrice: null,
      exitDate: null,
      exitReasonTag: null,
      status: 'BUY_READY',
      returnPct: null,
    };
  }

  // 3) Resolve Practical Entry Price on Entry Date (09:15 AM IST Market Open)
  const entryBar = sortedBars.find((b) => b.date === entryDate) ?? null;
  let entryPrice: number | null = null;
  if (entryBar && entryBar.open > 0) {
    entryPrice = round2(entryBar.open);
  } else if (
    entryDate === todayIst &&
    typeof params.liveDayOpen === 'number' &&
    Number.isFinite(params.liveDayOpen) &&
    params.liveDayOpen > 0
  ) {
    entryPrice = round2(params.liveDayOpen);
  }

  if (entryPrice === null || entryPrice <= 0) {
    // Entry day opened but feed hasn't published open price yet — stay BUY_READY safely
    const estSl =
      anchorCloseForMax !== null
        ? roundDownToNseTick(
            anchorCloseForMax * (1 - NOTICE_TO_MEETING_CONSTANTS.HARD_SL_PCT / 100)
          )
        : null;
    return {
      entryDate,
      effectiveExitDate,
      tradingDaysNoticeToMeeting,
      noticePrice,
      noticePriceSource,
      noticeClose,
      maxEntryLimitPrice,
      entryPrice: null,
      entryGapPct: null,
      slPrice: estSl,
      exitPrice: null,
      exitDate: null,
      exitReasonTag: null,
      status: 'BUY_READY',
      returnPct: null,
    };
  }

  const gapBaseClose = noticeClose ?? prevCloseBeforeNotice ?? noticePrice;
  const entryGapPct =
    gapBaseClose !== null && gapBaseClose > 0
      ? round2(((entryPrice - gapBaseClose) / gapBaseClose) * 100)
      : null;

  // 4) Gap-Up Watch-Only Guard (> +8.0% above Closing Price -> WATCH_ONLY with NO entry / SL / trade P&L)
  if (entryGapPct !== null && entryGapPct > NOTICE_TO_MEETING_CONSTANTS.MAX_GAP_UP_PCT) {
    return {
      entryDate,
      effectiveExitDate,
      tradingDaysNoticeToMeeting,
      noticePrice,
      noticePriceSource,
      noticeClose,
      maxEntryLimitPrice,
      entryPrice,
      entryGapPct,
      slPrice: null,
      exitPrice: null,
      exitDate: entryDate,
      exitReasonTag: 'WATCH_ONLY_GAP_8PCT',
      status: 'WATCH_ONLY',
      returnPct: null,
    };
  }

  // Hard SL (-5.0%) anchored strictly to actual 09:15 AM Opening Price (practical gap-up entry price)
  const slPrice = roundDownToNseTick(
    entryPrice * (1 - NOTICE_TO_MEETING_CONSTANTS.HARD_SL_PCT / 100)
  );

  // 5) Hard Stop-Loss (-5.0%): walk every trading day from entryDate through min(todayIst, effectiveExitDate)
  const maxEvalDate = todayIst < effectiveExitDate ? todayIst : effectiveExitDate;
  const holdingBars = sortedBars.filter((b) => b.date >= entryDate && b.date <= maxEvalDate);

  for (const bar of holdingBars) {
    if (bar.low <= slPrice + 1e-9) {
      // Conservative gap-down SL fill realism on subsequent trading days
      const slFill =
        bar.date > entryDate && bar.open > 0 && bar.open < slPrice ? round2(bar.open) : slPrice;
      const returnPct = round2(((slFill - entryPrice) / entryPrice) * 100);
      return {
        entryDate,
        effectiveExitDate,
        tradingDaysNoticeToMeeting,
        noticePrice,
        noticePriceSource,
        noticeClose,
        maxEntryLimitPrice,
        entryPrice,
        entryGapPct,
        slPrice,
        exitPrice: slFill,
        exitDate: bar.date,
        exitReasonTag: 'SL_HIT_5PCT',
        status: 'EXITED',
        returnPct,
      };
    }
  }

  // Also check live intraday low / LTP today if today is inside [entryDate .. effectiveExitDate]
  if (todayIst >= entryDate && todayIst <= effectiveExitDate) {
    const liveLowBreach =
      typeof params.liveDayLow === 'number' &&
      Number.isFinite(params.liveDayLow) &&
      params.liveDayLow > 0 &&
      params.liveDayLow <= slPrice + 1e-9;
    const liveLtpBreach =
      typeof params.liveLtp === 'number' &&
      Number.isFinite(params.liveLtp) &&
      params.liveLtp > 0 &&
      params.liveLtp <= slPrice + 1e-9;
    if (liveLowBreach || liveLtpBreach) {
      const returnPct = round2(((slPrice - entryPrice) / entryPrice) * 100);
      return {
        entryDate,
        effectiveExitDate,
        tradingDaysNoticeToMeeting,
        noticePrice,
        noticePriceSource,
        noticeClose,
        maxEntryLimitPrice,
        entryPrice,
        entryGapPct,
        slPrice,
        exitPrice: slPrice,
        exitDate: todayIst,
        exitReasonTag: 'SL_HIT_5PCT',
        status: 'EXITED',
        returnPct,
      };
    }
  }

  // 6) Compulsory Time Exit: Effective Trading Exit Date @ 03:15 PM IST
  const meetingExitReached =
    todayIst > effectiveExitDate ||
    (todayIst === effectiveExitDate &&
      istMinutesOfDay >= NOTICE_TO_MEETING_CONSTANTS.COMPULSORY_EXIT_MIN_IST);

  if (meetingExitReached) {
    const exitBar = sortedBars.find((b) => b.date === effectiveExitDate) ?? null;
    const hasIntradayExit =
      typeof params.intradayExitPrice === 'number' &&
      Number.isFinite(params.intradayExitPrice) &&
      params.intradayExitPrice > 0;
    const exitPrice = hasIntradayExit
      ? round2(params.intradayExitPrice as number)
      : exitBar && exitBar.close > 0
        ? round2(exitBar.close)
        : todayIst === effectiveExitDate &&
            typeof params.liveLtp === 'number' &&
            Number.isFinite(params.liveLtp) &&
            params.liveLtp > 0
          ? round2(params.liveLtp)
          : holdingBars.length > 0
            ? round2(holdingBars[holdingBars.length - 1].close)
            : entryPrice;
    const returnPct = round2(((exitPrice - entryPrice) / entryPrice) * 100);
    return {
      entryDate,
      effectiveExitDate,
      tradingDaysNoticeToMeeting,
      noticePrice,
      noticePriceSource,
      noticeClose,
      maxEntryLimitPrice,
      entryPrice,
      entryGapPct,
      slPrice,
      exitPrice,
      exitDate: effectiveExitDate,
      exitReasonTag: 'MEETING_DAY_EXIT_1515',
      status: 'EXITED',
      returnPct,
    };
  }

  const refLtp =
    typeof params.liveLtp === 'number' && Number.isFinite(params.liveLtp) && params.liveLtp > 0
      ? round2(params.liveLtp)
      : holdingBars.length > 0
        ? round2(holdingBars[holdingBars.length - 1].close)
        : null;
  const liveReturnPct = refLtp !== null ? round2(((refLtp - entryPrice) / entryPrice) * 100) : null;

  // 7) Exit Trading Date before 03:15 PM IST -> EXIT_TODAY_1515
  if (todayIst === effectiveExitDate) {
    return {
      entryDate,
      effectiveExitDate,
      tradingDaysNoticeToMeeting,
      noticePrice,
      noticePriceSource,
      noticeClose,
      maxEntryLimitPrice,
      entryPrice,
      entryGapPct,
      slPrice,
      exitPrice: null,
      exitDate: null,
      exitReasonTag: null,
      status: 'EXIT_TODAY_1515',
      returnPct: liveReturnPct,
    };
  }

  return {
    entryDate,
    effectiveExitDate,
    tradingDaysNoticeToMeeting,
    noticePrice,
    noticePriceSource,
    noticeClose,
    maxEntryLimitPrice,
    entryPrice,
    entryGapPct,
    slPrice,
    exitPrice: null,
    exitDate: null,
    exitReasonTag: null,
    status: 'ACTIVE',
    returnPct: liveReturnPct,
  };
}

async function fetchBseBoardIntimations(
  fromIso: string,
  toIso: string,
  niftySet: Set<string>
): Promise<RawBoardIntimation[]> {
  const fromYmd = fromIso.replace(/-/g, '');
  const toYmd = toIso.replace(/-/g, '');

  const fetchBsePage = async (
    pageNo: number
  ): Promise<{ rows: BseBoardMeetingRow[]; totalRowCount: number }> => {
    try {
      const url = `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=${pageNo}&strCat=Board%20Meeting&strPrevDate=${fromYmd}&strScrip=&strSearch=P&strToDate=${toYmd}&strType=C&subcategory=-1`;
      const res = await trackedFetch('bse', url, { headers: BSE_HEADERS }, { timeoutMs: 7000 });
      if (!res || !res.ok) return { rows: [], totalRowCount: 0 };
      const text = await res.text();
      if (!text.trim().startsWith('{')) return { rows: [], totalRowCount: 0 };
      const parsed = JSON.parse(text) as {
        Table?: BseBoardMeetingRow[];
        Table1?: Array<{ ROWCNT?: number }>;
      };
      const rows = Array.isArray(parsed.Table) ? parsed.Table : [];
      const totalRowCount = Number(parsed.Table1?.[0]?.ROWCNT ?? rows.length) || rows.length;
      return { rows, totalRowCount };
    } catch {
      return { rows: [], totalRowCount: 0 };
    }
  };

  const firstPage = await fetchBsePage(1);
  const totalPagesNeeded = Math.min(
    14,
    Math.max(1, Math.ceil((firstPage.totalRowCount || firstPage.rows.length) / 50))
  );
  const extraPageNums = Array.from({ length: Math.max(0, totalPagesNeeded - 1) }, (_, i) => i + 2);
  const extraPages = await Promise.all(extraPageNums.map((p) => fetchBsePage(p)));
  const allRows = [...firstPage.rows, ...extraPages.flatMap((x) => x.rows)];

  const items: RawBoardIntimation[] = [];
  for (const row of allRows) {
    const rawSub = String(row.NEWSSUB || row.HEADLINE || '').trim();
    const detail = String(row.MORE || '').trim().replace(/\s+/g, ' ');
    const fullText = `${rawSub} ${detail}`.trim();
    if (!fullText) continue;

    const classified = classifyAllowedBoardEvent(fullText);
    if (!classified) continue;
    if (isOutcomeNotIntimation(fullText)) continue;

    const noticeDate =
      parseFlexibleDateToIso(row.NEWS_DT) ||
      parseFlexibleDateToIso(row.DT_TM) ||
      parseFlexibleDateToIso(row.DissemDT) ||
      null;
    if (!noticeDate) continue;

    const noticeTimeLabel =
      parseExchangeNoticeTimeLabel(row.DT_TM) ||
      parseExchangeNoticeTimeLabel(row.NEWS_DT) ||
      parseExchangeNoticeTimeLabel(row.DissemDT) ||
      null;

    const meetingDate = extractScheduledBoardMeetingDateIso(fullText, noticeDate);
    if (!meetingDate || meetingDate <= noticeDate) continue;

    const company = String(row.SLONGNAME || '').trim() || rawSub.split(' - ')[0] || '';
    const scripCode = row.SCRIP_CD ? String(row.SCRIP_CD).trim() : undefined;
    const resolved = resolveSymbolFromNames('', company, niftySet, scripCode);

    items.push({
      symbol: resolved.symbol,
      companyName: resolved.companyName,
      exchange: resolved.exchange,
      scripCode,
      eventType: classified.eventType,
      eventShortLabel: classified.shortLabel,
      noticeDate,
      noticeTimeLabel,
      meetingDate,
      source: 'BSE',
      sourceUrl: buildBseAttachmentUrl(row),
      headline: rawSub.slice(0, 220),
    });
  }
  return items;
}

async function fetchNseBoardIntimations(
  fromIso: string,
  niftySet: Set<string>
): Promise<RawBoardIntimation[]> {
  try {
    const rows = await fetchNseJson<NseBoardMeetingRow[]>(
      'https://www.nseindia.com/api/corporate-board-meetings?index=equities',
      { timeoutMs: 3500, userAgent: BSE_HEADERS['User-Agent'] }
    );
    if (!Array.isArray(rows)) return [];

    const items: RawBoardIntimation[] = [];
    for (const row of rows) {
      const text = `${row.bm_purpose || ''} ${row.bm_desc || ''}`.trim();
      if (!text) continue;

      const classified = classifyAllowedBoardEvent(text);
      if (!classified) continue;

      const meetingDate = parseFlexibleDateToIso(row.bm_date);
      const noticeDate = parseFlexibleDateToIso(row.bm_timestamp);
      if (!meetingDate || !noticeDate) continue;
      if (noticeDate < fromIso) continue;
      if (meetingDate <= noticeDate) continue;

      const noticeTimeLabel = parseExchangeNoticeTimeLabel(row.bm_timestamp);
      const rawSym = String(row.bm_symbol || row.symbol || '').trim().toUpperCase();
      if (!rawSym) continue;
      const resolved = resolveSymbolFromNames(rawSym, String(row.sm_name || rawSym), niftySet);

      items.push({
        symbol: rawSym,
        companyName: resolved.companyName,
        exchange: 'NSE',
        eventType: classified.eventType,
        eventShortLabel: classified.shortLabel,
        noticeDate,
        noticeTimeLabel,
        meetingDate,
        source: 'NSE',
        sourceUrl:
          row.attachment && /^https?:\/\//i.test(row.attachment)
            ? row.attachment
            : 'https://www.nseindia.com/companies-listing/corporate-filings-board-meetings',
        headline: text.slice(0, 220),
      });
    }
    return items;
  } catch {
    return [];
  }
}

async function fetchYahooDailyOhlc(
  yahooSymbol: string
): Promise<{
  bars: DailyOhlcBar[];
  ltp: number | null;
  dayOpen: number | null;
  dayLow: number | null;
}> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?range=1mo&interval=1d`;
    const res = await trackedFetch(
      'yahoo',
      url,
      {
        headers: { 'User-Agent': BSE_HEADERS['User-Agent'], Accept: 'application/json' },
      },
      { timeoutMs: 6500 }
    );
    if (!res || !res.ok) return { bars: [], ltp: null, dayOpen: null, dayLow: null };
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
            }>;
          };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    if (!r?.timestamp || !r.indicators?.quote?.[0]) {
      return { bars: [], ltp: null, dayOpen: null, dayLow: null };
    }
    const q = r.indicators.quote[0];
    const barMap = new Map<string, DailyOhlcBar>();
    for (let i = 0; i < r.timestamp.length; i += 1) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      if (
        typeof o === 'number' &&
        typeof h === 'number' &&
        typeof l === 'number' &&
        typeof c === 'number' &&
        Number.isFinite(o) &&
        Number.isFinite(h) &&
        Number.isFinite(l) &&
        Number.isFinite(c) &&
        o > 0 &&
        c > 0
      ) {
        const date = getIstClock(r.timestamp[i] * 1000).dateIso;
        barMap.set(date, { date, open: o, high: h, low: l, close: c });
      }
    }
    const bars = Array.from(barMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    const meta = r.meta || {};
    const todayIstIso = getIstClock().dateIso;
    const todayBar = bars.find((b) => b.date === todayIstIso);
    const ltpRaw = Number(meta.regularMarketPrice);
    const openRaw = Number(meta.regularMarketOpen);
    const lowRaw = Number(meta.regularMarketDayLow);
    const resolvedDayOpen =
      Number.isFinite(openRaw) && openRaw > 0
        ? round2(openRaw)
        : todayBar && todayBar.open > 0
          ? round2(todayBar.open)
          : null;
    return {
      bars,
      ltp: Number.isFinite(ltpRaw) && ltpRaw > 0 ? round2(ltpRaw) : null,
      dayOpen: resolvedDayOpen,
      dayLow: Number.isFinite(lowRaw) && lowRaw > 0 ? round2(lowRaw) : null,
    };
  } catch {
    return { bars: [], ltp: null, dayOpen: null, dayLow: null };
  }
}

interface Yahoo5mChartData {
  tsList: number[];
  openArr: Array<number | null>;
  closeArr: Array<number | null>;
}

const yahoo5mCache = new Map<string, { fetchedAtMs: number; data: Yahoo5mChartData | null }>();

async function fetchYahoo5mChart(yahooTicker: string): Promise<Yahoo5mChartData | null> {
  const now = Date.now();
  const cached = yahoo5mCache.get(yahooTicker);
  if (cached && now - cached.fetchedAtMs < CACHE_TTL_MS) {
    return cached.data;
  }
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooTicker
    )}?range=1mo&interval=5m`;
    const res = await trackedFetch(
      'yahoo',
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
      },
      { timeoutMs: 5500 }
    );
    if (!res || !res.ok) {
      yahoo5mCache.set(yahooTicker, { fetchedAtMs: now, data: null });
      return null;
    }
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const r = json.chart?.result?.[0];
    const tsList = r?.timestamp ?? [];
    const quote = r?.indicators?.quote?.[0];
    if (!tsList.length || !quote) {
      yahoo5mCache.set(yahooTicker, { fetchedAtMs: now, data: null });
      return null;
    }
    const data: Yahoo5mChartData = {
      tsList,
      openArr: quote.open ?? [],
      closeArr: quote.close ?? [],
    };
    yahoo5mCache.set(yahooTicker, { fetchedAtMs: now, data });
    return data;
  } catch {
    return null;
  }
}

/**
 * Fetches 5-minute intraday candles from Yahoo Finance (up to 1 month back) and extracts
 * the exact stock price at the exchange notice arrival time (IST) when the notice came during market hours.
 */
async function fetchYahooIntradayPriceAtNoticeTime(
  yahooTicker: string,
  noticeDate: string,
  noticeMinutesIst: number
): Promise<number | null> {
  const chart = await fetchYahoo5mChart(yahooTicker);
  if (!chart) return null;

  let bestBeforeOrAt: { diff: number; price: number } | null = null;
  let firstOnDate: { mins: number; price: number } | null = null;

  for (let i = 0; i < chart.tsList.length; i += 1) {
    const clk = getIstClock(chart.tsList[i] * 1000);
    if (clk.dateIso !== noticeDate) continue;
    const o = chart.openArr[i];
    const c = chart.closeArr[i];
    const price =
      typeof o === 'number' && Number.isFinite(o) && o > 0
        ? o
        : typeof c === 'number' && Number.isFinite(c) && c > 0
          ? c
          : null;
    if (price === null) continue;

    if (!firstOnDate || clk.minutesOfDay < firstOnDate.mins) {
      firstOnDate = { mins: clk.minutesOfDay, price };
    }

    const diff = noticeMinutesIst - clk.minutesOfDay;
    if (diff >= 0 && (bestBeforeOrAt === null || diff < bestBeforeOrAt.diff)) {
      const exactVal =
        diff <= 5 && typeof o === 'number' && Number.isFinite(o) && o > 0
          ? o
          : typeof c === 'number' && Number.isFinite(c) && c > 0
            ? c
            : price;
      bestBeforeOrAt = { diff, price: exactVal };
    }
  }

  if (bestBeforeOrAt) return round2(bestBeforeOrAt.price);
  if (firstOnDate) return round2(firstOnDate.price);
  return null;
}

/**
 * Extracts exact 03:15 PM IST (15:05..15:20 window, closest to 15:15) compulsory exit price from Yahoo 5m candles.
 * Returns null if no trade occurred in that window so evaluation cleanly falls back to closing/LTP.
 */
async function fetchYahooIntradayExitPriceAt1515(
  yahooTicker: string,
  exitDate: string
): Promise<number | null> {
  const chart = await fetchYahoo5mChart(yahooTicker);
  if (!chart) return null;

  const targetMins = NOTICE_TO_MEETING_CONSTANTS.COMPULSORY_EXIT_MIN_IST; // 915 (15:15 IST)
  let best: { dist: number; price: number } | null = null;

  for (let i = 0; i < chart.tsList.length; i += 1) {
    const clk = getIstClock(chart.tsList[i] * 1000);
    if (clk.dateIso !== exitDate) continue;
    if (clk.minutesOfDay < targetMins - 10 || clk.minutesOfDay > targetMins + 5) continue;
    const o = chart.openArr[i];
    const c = chart.closeArr[i];
    const price =
      clk.minutesOfDay === targetMins
        ? typeof o === 'number' && Number.isFinite(o) && o > 0
          ? o
          : typeof c === 'number' && Number.isFinite(c) && c > 0
            ? c
            : null
        : typeof c === 'number' && Number.isFinite(c) && c > 0
          ? c
          : typeof o === 'number' && Number.isFinite(o) && o > 0
            ? o
            : null;
    if (price === null) continue;
    const dist = Math.abs(clk.minutesOfDay - targetMins);
    if (!best || dist < best.dist) {
      best = { dist, price };
    }
  }

  return best ? round2(best.price) : null;
}

/**
 * Extracts today's exact 09:15 AM opening candle price from Yahoo 5m data when 1d bars/meta lack regularMarketOpen.
 */
async function fetchYahooTodayOpenAt0915(
  yahooTicker: string,
  todayIst: string
): Promise<number | null> {
  const chart = await fetchYahoo5mChart(yahooTicker);
  if (!chart) return null;

  for (let i = 0; i < chart.tsList.length; i += 1) {
    const clk = getIstClock(chart.tsList[i] * 1000);
    if (clk.dateIso !== todayIst) continue;
    if (clk.minutesOfDay < 9 * 60 + 15 || clk.minutesOfDay > 9 * 60 + 30) continue;
    const o = chart.openArr[i];
    const c = chart.closeArr[i];
    const price =
      typeof o === 'number' && Number.isFinite(o) && o > 0
        ? o
        : typeof c === 'number' && Number.isFinite(c) && c > 0
          ? c
          : null;
    if (price !== null) return round2(price);
  }
  return null;
}

async function fetchBseDailyOhlcCsv(scripCode: string): Promise<DailyOhlcBar[]> {
  try {
    const url = `https://api.bseindia.com/BseIndiaAPI/api/StockPriceCSVDownload/w?pageType=0&rbType=D&Scode=${encodeURIComponent(
      scripCode
    )}&FDates=&TDates=`;
    const res = await trackedFetch('bse', url, { headers: BSE_HEADERS }, { timeoutMs: 6500 });
    if (!res || !res.ok) return [];
    const csv = await res.text();
    const lines = csv.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    const bars: DailyOhlcBar[] = [];
    for (let i = 1; i < Math.min(lines.length, 45); i += 1) {
      const cols = lines[i].split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
      if (cols.length < 5) continue;
      const date = parseFlexibleDateToIso(cols[0]);
      const open = Number(cols[1]);
      const high = Number(cols[2]);
      const low = Number(cols[3]);
      const close = Number(cols[4]);
      if (date && open > 0 && high > 0 && low > 0 && close > 0) {
        bars.push({ date, open, high, low, close });
      }
    }
    return bars.sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = idx;
      idx += 1;
      out[cur] = await fn(items[cur]);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function fetchNoticeToMeetingFeed(options?: {
  forceRefresh?: boolean;
}): Promise<NoticeToMeetingResponse> {
  const nowMs = Date.now();
  if (
    !options?.forceRefresh &&
    cachedResponse &&
    nowMs - cachedResponse.fetchedAtMs < CACHE_TTL_MS
  ) {
    return cachedResponse.data;
  }

  if (inflightFetch) {
    return inflightFetch;
  }

  inflightFetch = (async () => {
    const ist = getIstClock(nowMs);
    const todayIst = ist.dateIso;
    const from10dIso = addCalendarDaysIso(
      todayIst,
      -NOTICE_TO_MEETING_CONSTANTS.LOOKBACK_CALENDAR_DAYS
    );
    const niftySet = new Set(getOfficialNifty500Stocks().map((s) => s.symbol.toUpperCase()));

    const [bseRaw, nseRaw, asmGsmSet] = await Promise.all([
      fetchBseBoardIntimations(from10dIso, todayIst, niftySet),
      fetchNseBoardIntimations(from10dIso, niftySet),
      fetchEventV2AsmGsmSet().catch(() => new Set<string>()),
    ]);

    // Dedupe NSE + BSE intimations by (symbol|scripCode + eventType + meetingDate)
    const mergedMap = new Map<string, RawBoardIntimation>();
    const pushRaw = (item: RawBoardIntimation) => {
      const key = `${item.symbol}|${item.eventType}|${item.meetingDate}`;
      const existing = mergedMap.get(key);
      if (!existing) {
        mergedMap.set(key, item);
        return;
      }
      // Keep earliest notice date if same meeting was intimated twice, merge NSE + BSE sources
      const mergedSource: RawBoardIntimation['source'] =
        existing.source !== item.source ? 'NSE + BSE' : existing.source;
      const keepIncomingNotice = item.noticeDate < existing.noticeDate;
      mergedMap.set(key, {
        ...existing,
        exchange: existing.exchange === 'NSE' || item.exchange === 'NSE' ? 'NSE' : 'BSE',
        scripCode: existing.scripCode || item.scripCode,
        noticeDate: keepIncomingNotice ? item.noticeDate : existing.noticeDate,
        noticeTimeLabel: keepIncomingNotice
          ? item.noticeTimeLabel || existing.noticeTimeLabel
          : existing.noticeTimeLabel || item.noticeTimeLabel,
        source: mergedSource,
        sourceUrl: existing.sourceUrl || item.sourceUrl,
      });
    };

    for (const r of nseRaw) pushRaw(r);
    for (const r of bseRaw) pushRaw(r);

    const allCandidates = Array.from(mergedMap.values());
    let excludedTimingCount = 0;

    // 1) Timing Filter: Meeting Date must be >= 2 trading days away from Notice Date
    const timingPassed = allCandidates.filter((c) => {
      const tradingDays = countTradingDaysBetween(c.noticeDate, c.meetingDate);
      if (tradingDays < NOTICE_TO_MEETING_CONSTANTS.MIN_TRADING_DAYS_TO_MEETING) {
        excludedTimingCount += 1;
        return false;
      }
      return true;
    });

    // Limit heavy enrichment to top 35 most recent/relevant intimations
    const sortedForEnrich = timingPassed
      .sort((a, b) => b.noticeDate.localeCompare(a.noticeDate) || a.meetingDate.localeCompare(b.meetingDate))
      .slice(0, 35);

    const checkedAtIso = new Date(nowMs).toISOString();

    const evaluatedAll = await mapWithConcurrency(sortedForEnrich, 6, async (raw) => {
      let resolvedSym = raw.symbol;
      let resolvedExchange = raw.exchange;
      let resolvedScrip = raw.scripCode;

      if (!resolvedScrip) {
        resolvedScrip = (await resolveBseScripCode(resolvedSym).catch(() => null)) ?? undefined;
      }

      const [bseV2, nseSeriesInfo] = await Promise.all([
        resolvedScrip
          ? fetchBseFullStockV2Data({ symbol: resolvedSym, scripCode: resolvedScrip }).catch(() => null)
          : Promise.resolve(null),
        resolvedExchange === 'NSE'
          ? fetchNseSeriesAndCircuitBand(resolvedSym).catch(() => null)
          : Promise.resolve(null),
      ]);

      // Resolve canonical Yahoo symbol via ISIN / company name / india-all-stocks-cache if BSE-only
      let yahooSym = resolvedSym;
      if (resolvedExchange === 'BSE' && bseV2?.isin) {
        const yResolved = await resolveYahooEquitySymbol(bseV2.isin).catch(() => null);
        if (yResolved) {
          yahooSym = yResolved.symbol;
          resolvedSym = yResolved.symbol;
          resolvedExchange = yResolved.exchange;
        }
      }

      // Fetch real daily OHLC bars (Yahoo primary -> alternate exchange -> BSE CSV -> Yahoo search fallback)
      let primarySuffix = resolvedExchange === 'NSE' ? '.NS' : '.BO';
      let secondarySuffix = resolvedExchange === 'NSE' ? '.BO' : '.NS';
      let quotePack = await fetchYahooDailyOhlc(`${yahooSym}${primarySuffix}`);
      if (quotePack.bars.length < 3) {
        const alt = await fetchYahooDailyOhlc(`${yahooSym}${secondarySuffix}`);
        if (alt.bars.length > quotePack.bars.length) quotePack = alt;
      }
      if (quotePack.bars.length === 0 && raw.companyName) {
        try {
          const searchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
            raw.companyName.replace(/\b(LTD|LIMITED)\b/gi, '').trim()
          )}&quotesCount=5`;
          const sRes = await trackedFetch(
            'yahoo',
            searchUrl,
            { headers: { 'User-Agent': BSE_HEADERS['User-Agent'], Accept: 'application/json' } },
            { timeoutMs: 4500 }
          );
          if (sRes && sRes.ok) {
            const sJson = (await sRes.json()) as {
              quotes?: Array<{ symbol?: string; exchange?: string }>;
            };
            const firstIndian = (sJson.quotes || []).find(
              (q) => q.symbol && /\.(NS|BO)$/i.test(q.symbol)
            );
            if (firstIndian?.symbol) {
              const foundPack = await fetchYahooDailyOhlc(firstIndian.symbol);
              if (foundPack.bars.length > quotePack.bars.length) {
                quotePack = foundPack;
                yahooSym = firstIndian.symbol.replace(/\.(NS|BO)$/i, '');
                resolvedSym = yahooSym;
                resolvedExchange = firstIndian.symbol.endsWith('.NS') ? 'NSE' : 'BSE';
                primarySuffix = resolvedExchange === 'NSE' ? '.NS' : '.BO';
                secondarySuffix = resolvedExchange === 'NSE' ? '.BO' : '.NS';
              }
            }
          }
        } catch {
          // ignore search failure
        }
      }
      if (quotePack.bars.length < 3 && resolvedScrip) {
        const bseBars = await fetchBseDailyOhlcCsv(resolvedScrip);
        if (bseBars.length > quotePack.bars.length) {
          quotePack = {
            bars: bseBars,
            ltp: bseV2?.ltp ?? quotePack.ltp,
            dayOpen: quotePack.dayOpen,
            dayLow: bseV2?.dayLow ?? quotePack.dayLow,
          };
        }
      }

      const liveLtp = quotePack.ltp ?? bseV2?.ltp ?? null;
      const liveDayLow = quotePack.dayLow ?? bseV2?.dayLow ?? null;

      // Basic Safety Gate: Exclude ASM/GSM, T2T, and <10% circuit band stocks
      const safetyReasons: string[] = [];
      const inNseAsm = asmGsmSet.has(resolvedSym.toUpperCase());
      const inBseAsm = Boolean(bseV2?.asmGsmFlag || bseV2?.irpFlag);
      const isNseSurv = Boolean(nseSeriesInfo?.isSurveillance);
      if (inNseAsm || inBseAsm || isNseSurv) {
        safetyReasons.push(
          bseV2?.asmStageLabel ||
            bseV2?.gsmStageLabel ||
            bseV2?.asmGsmDetail ||
            (bseV2?.irpFlag ? 'IRP / Insolvency' : 'ASM / GSM Surveillance')
        );
      }

      const bseGrp = String(bseV2?.bseGroup || '').trim().toUpperCase();
      const nseSer = String(nseSeriesInfo?.series || '').trim().toUpperCase();
      const isT2t =
        Boolean(bseV2?.isTradeToTrade) ||
        Boolean(nseSeriesInfo?.isT2t) ||
        (bseGrp !== '' && T2T_SERIES_AND_GROUPS.has(bseGrp)) ||
        (nseSer !== '' && T2T_SERIES_AND_GROUPS.has(nseSer));
      if (isT2t) {
        safetyReasons.push(`T2T (${nseSer || bseGrp || 'BE/T'})`);
      }

      const effectiveBand =
        typeof nseSeriesInfo?.priceBandPct === 'number' && nseSeriesInfo.priceBandPct > 0
          ? nseSeriesInfo.priceBandPct
          : typeof bseV2?.priceBandPct === 'number' && bseV2.priceBandPct > 0
            ? bseV2.priceBandPct
            : null;
      if (
        effectiveBand !== null &&
        effectiveBand < NOTICE_TO_MEETING_CONSTANTS.MIN_CIRCUIT_BAND_PCT
      ) {
        safetyReasons.push(`${effectiveBand}% Circuit Band (< 10%)`);
      }

      // Load any locked intraday noticePrice already saved on disk so it stays immutable
      const existingLedgerForLookup = readNoticeLedgerFromDisk();
      const prevSavedMatch = existingLedgerForLookup.find(
        (x) =>
          x.symbol.toUpperCase() === resolvedSym.toUpperCase() &&
          x.eventType === raw.eventType &&
          x.meetingDate === raw.meetingDate
      );

      let intradayNoticePrice: number | null =
        prevSavedMatch?.noticePriceSource === 'INTRADAY_TIME' &&
        typeof prevSavedMatch.noticePrice === 'number' &&
        prevSavedMatch.noticePrice > 0
          ? prevSavedMatch.noticePrice
          : null;

      // If notice arrived during market hours (09:15 - 15:30 IST) and we don't have a locked intraday price yet, fetch 5m candle price
      const noticeMins = parseNoticeTimeLabelToIstMinutes(raw.noticeTimeLabel);
      if (
        intradayNoticePrice === null &&
        isNseTradingDay(raw.noticeDate) &&
        noticeMins !== null &&
        noticeMins >= NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
        noticeMins <= NOTICE_TO_MEETING_CONSTANTS.MARKET_CLOSE_MIN_IST &&
        daysBetweenIsoDates(raw.noticeDate, todayIst) <= 28
      ) {
        intradayNoticePrice = await fetchYahooIntradayPriceAtNoticeTime(
          `${yahooSym}${primarySuffix}`,
          raw.noticeDate,
          noticeMins
        );
        if (intradayNoticePrice === null) {
          intradayNoticePrice = await fetchYahooIntradayPriceAtNoticeTime(
            `${yahooSym}${secondarySuffix}`,
            raw.noticeDate,
            noticeMins
          );
        }
      }

      let liveDayOpen = quotePack.dayOpen;
      const scheduledEntryDate = getNextTradingDay(raw.noticeDate);
      if (
        scheduledEntryDate === todayIst &&
        ist.minutesOfDay >= NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
        liveDayOpen == null
      ) {
        liveDayOpen =
          (await fetchYahooTodayOpenAt0915(`${yahooSym}${primarySuffix}`, todayIst)) ??
          (await fetchYahooTodayOpenAt0915(`${yahooSym}${secondarySuffix}`, todayIst));
      }

      // Fetch exact 03:15 PM IST compulsory exit price when effective exit time has passed
      const effectiveExitDate = isNseTradingDay(raw.meetingDate)
        ? raw.meetingDate
        : getPreviousTradingDay(raw.meetingDate);
      let intradayExitPrice: number | null = null;
      const exitWindowPassed =
        todayIst > effectiveExitDate ||
        (todayIst === effectiveExitDate &&
          ist.minutesOfDay >= NOTICE_TO_MEETING_CONSTANTS.COMPULSORY_EXIT_MIN_IST);
      if (exitWindowPassed && daysBetweenIsoDates(effectiveExitDate, todayIst) <= 28) {
        intradayExitPrice =
          (await fetchYahooIntradayExitPriceAt1515(`${yahooSym}${primarySuffix}`, effectiveExitDate)) ??
          (await fetchYahooIntradayExitPriceAt1515(`${yahooSym}${secondarySuffix}`, effectiveExitDate));
      }

      const evalTrade = evaluateNoticeToMeetingTrade({
        noticeDate: raw.noticeDate,
        noticeTimeLabel: raw.noticeTimeLabel,
        intradayNoticePrice,
        intradayExitPrice,
        meetingDate: raw.meetingDate,
        todayIst,
        istMinutesOfDay: ist.minutesOfDay,
        bars: quotePack.bars,
        liveLtp,
        liveDayOpen,
        liveDayLow,
      });

      const idHash = crypto
        .createHash('sha1')
        .update(`ntm:${resolvedSym}:${raw.eventType}:${raw.noticeDate}:${raw.meetingDate}`)
        .digest('hex')
        .slice(0, 12);

      const item: NoticeToMeetingItem = {
        id: `ntm_${idHash}`,
        symbol: resolvedSym,
        companyName: raw.companyName,
        exchange: resolvedExchange,
        scripCode: resolvedScrip,
        eventType: raw.eventType,
        eventShortLabel: raw.eventShortLabel,
        noticeDate: raw.noticeDate,
        noticeTimeLabel: raw.noticeTimeLabel,
        meetingDate: raw.meetingDate,
        effectiveExitDate: evalTrade.effectiveExitDate,
        tradingDaysNoticeToMeeting: evalTrade.tradingDaysNoticeToMeeting,
        entryDate: evalTrade.entryDate,
        entryTimeLabel: '09:15 AM IST',
        exitTimeLabel: '03:15 PM IST',
        noticePrice: evalTrade.noticePrice,
        noticePriceSource: evalTrade.noticePriceSource,
        noticeClose: evalTrade.noticeClose,
        maxEntryLimitPrice: evalTrade.maxEntryLimitPrice,
        entryPrice: evalTrade.entryPrice,
        entryGapPct: evalTrade.entryGapPct,
        slPrice: evalTrade.slPrice,
        liveLtp,
        exitPrice: evalTrade.exitPrice,
        exitDate: evalTrade.exitDate,
        exitReasonTag: evalTrade.exitReasonTag,
        status: evalTrade.status,
        returnPct: evalTrade.returnPct,
        source: raw.source,
        sourceUrl: raw.sourceUrl,
        headline: raw.headline,
        safetyPassed: safetyReasons.length === 0,
        safetyBlockReason: safetyReasons.length > 0 ? safetyReasons.join(' · ') : null,
        priceBandPct: effectiveBand,
        closedAtIso: isClosedNoticeStatus(evalTrade.status)
          ? evalTrade.exitDate
            ? `${evalTrade.exitDate}T10:00:00Z`
            : checkedAtIso
          : null,
        checkedAtIso,
      };
      return item;
    });

    const freshPassedItems = evaluatedAll.filter((it) => it.safetyPassed);
    const blockedItems = evaluatedAll.filter((it) => !it.safetyPassed);
    const blockedKeySet = new Set(
      blockedItems.flatMap((it) => {
        const keys = [`${it.symbol.toUpperCase()}|${it.eventType}|${it.meetingDate}`];
        if (it.scripCode) keys.push(`SCRIP:${String(it.scripCode).trim()}|${it.eventType}|${it.meetingDate}`);
        return keys;
      })
    );
    const freshKeySet = new Set(
      freshPassedItems.map((it) => `${it.symbol.toUpperCase()}|${it.eventType}|${it.meetingDate}`)
    );

    // Load 90-day persisted ledger & purge any newly safety-blocked items
    const existingLedgerItems = readNoticeLedgerFromDisk().filter((it) => {
      const symK = `${it.symbol.toUpperCase()}|${it.eventType}|${it.meetingDate}`;
      const scK = it.scripCode
        ? `SCRIP:${String(it.scripCode).trim()}|${it.eventType}|${it.meetingDate}`
        : '';
      return !blockedKeySet.has(symK) && (!scK || !blockedKeySet.has(scK));
    });

    // Re-evaluate open, pre-meeting WATCH_ONLY, legacy <=+8% skipped trades, or recent <=25d items with stale check / non-trading exitDate
    const olderOpenToRefresh = existingLedgerItems.filter((it) => {
      if (freshKeySet.has(`${it.symbol.toUpperCase()}|${it.eventType}|${it.meetingDate}`)) {
        return false;
      }
      if (!isClosedNoticeStatus(it.status)) return true;
      if (it.status === 'WATCH_ONLY') {
        if (!it.meetingDate || todayIst <= it.meetingDate) return true;
        if (
          (typeof it.entryGapPct === 'number' &&
            it.entryGapPct <= NOTICE_TO_MEETING_CONSTANTS.MAX_GAP_UP_PCT) ||
          it.exitReasonTag === 'SKIP_GAP_EXHAUSTION'
        ) {
          return true;
        }
      }
      if (daysBetweenIsoDates(it.noticeDate, todayIst) <= 25) {
        const hasWeekendNoticeMismatch =
          !isNseTradingDay(it.noticeDate) && it.noticePriceSource !== 'PREV_CLOSE';
        const hasNonTradingExit = Boolean(it.exitDate && !isNseTradingDay(it.exitDate));
        const checkedDate = String(it.checkedAtIso || '').slice(0, 10);
        if (hasWeekendNoticeMismatch || hasNonTradingExit || checkedDate !== todayIst) {
          return true;
        }
      }
      return false;
    });

    const refreshedOlderOpen = await mapWithConcurrency(olderOpenToRefresh, 4, async (saved) => {
      const primarySuffix = saved.exchange === 'NSE' ? '.NS' : '.BO';
      const secondarySuffix = saved.exchange === 'NSE' ? '.BO' : '.NS';
      let quotePack = await fetchYahooDailyOhlc(`${saved.symbol}${primarySuffix}`);
      if (quotePack.bars.length < 3) {
        const alt = await fetchYahooDailyOhlc(`${saved.symbol}${secondarySuffix}`);
        if (alt.bars.length > quotePack.bars.length) quotePack = alt;
      }
      if (quotePack.bars.length < 3 && saved.scripCode) {
        const bseBars = await fetchBseDailyOhlcCsv(saved.scripCode);
        if (bseBars.length > quotePack.bars.length) {
          quotePack = { ...quotePack, bars: bseBars };
        }
      }
      if (quotePack.bars.length === 0) return saved;

      let intradayNoticePrice: number | null =
        saved.noticePriceSource === 'INTRADAY_TIME' ? (saved.noticePrice ?? null) : null;
      const noticeMins = parseNoticeTimeLabelToIstMinutes(saved.noticeTimeLabel);
      if (
        intradayNoticePrice === null &&
        isNseTradingDay(saved.noticeDate) &&
        noticeMins !== null &&
        noticeMins >= NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
        noticeMins <= NOTICE_TO_MEETING_CONSTANTS.MARKET_CLOSE_MIN_IST &&
        daysBetweenIsoDates(saved.noticeDate, todayIst) <= 28
      ) {
        intradayNoticePrice =
          (await fetchYahooIntradayPriceAtNoticeTime(
            `${saved.symbol}${primarySuffix}`,
            saved.noticeDate,
            noticeMins
          )) ??
          (await fetchYahooIntradayPriceAtNoticeTime(
            `${saved.symbol}${secondarySuffix}`,
            saved.noticeDate,
            noticeMins
          ));
      }

      let liveDayOpen = quotePack.dayOpen;
      if (
        saved.entryDate === todayIst &&
        ist.minutesOfDay >= NOTICE_TO_MEETING_CONSTANTS.ENTRY_TIME_MIN_IST &&
        liveDayOpen == null
      ) {
        liveDayOpen =
          (await fetchYahooTodayOpenAt0915(`${saved.symbol}${primarySuffix}`, todayIst)) ??
          (await fetchYahooTodayOpenAt0915(`${saved.symbol}${secondarySuffix}`, todayIst));
      }

      const effectiveExitDate = isNseTradingDay(saved.meetingDate)
        ? saved.meetingDate
        : getPreviousTradingDay(saved.meetingDate);
      let intradayExitPrice: number | null = null;
      const exitWindowPassed =
        todayIst > effectiveExitDate ||
        (todayIst === effectiveExitDate &&
          ist.minutesOfDay >= NOTICE_TO_MEETING_CONSTANTS.COMPULSORY_EXIT_MIN_IST);
      if (exitWindowPassed && daysBetweenIsoDates(effectiveExitDate, todayIst) <= 28) {
        intradayExitPrice =
          (await fetchYahooIntradayExitPriceAt1515(
            `${saved.symbol}${primarySuffix}`,
            effectiveExitDate
          )) ??
          (await fetchYahooIntradayExitPriceAt1515(
            `${saved.symbol}${secondarySuffix}`,
            effectiveExitDate
          ));
      }

      const reEval = evaluateNoticeToMeetingTrade({
        noticeDate: saved.noticeDate,
        noticeTimeLabel: saved.noticeTimeLabel,
        intradayNoticePrice,
        intradayExitPrice,
        meetingDate: saved.meetingDate,
        todayIst,
        istMinutesOfDay: ist.minutesOfDay,
        bars: quotePack.bars,
        liveLtp: quotePack.ltp ?? saved.liveLtp,
        liveDayOpen,
        liveDayLow: quotePack.dayLow,
      });
      return {
        ...saved,
        effectiveExitDate: reEval.effectiveExitDate,
        noticePrice: reEval.noticePrice ?? saved.noticePrice ?? saved.noticeClose,
        noticePriceSource: reEval.noticePriceSource ?? saved.noticePriceSource ?? null,
        noticeClose: reEval.noticeClose ?? saved.noticeClose,
        maxEntryLimitPrice: reEval.maxEntryLimitPrice ?? saved.maxEntryLimitPrice,
        entryPrice: reEval.entryPrice ?? saved.entryPrice,
        entryGapPct: reEval.entryGapPct ?? saved.entryGapPct,
        slPrice: reEval.status === 'WATCH_ONLY' ? null : (reEval.slPrice ?? saved.slPrice),
        liveLtp: quotePack.ltp ?? saved.liveLtp,
        exitPrice: reEval.exitPrice,
        exitDate: reEval.exitDate,
        exitReasonTag: reEval.exitReasonTag,
        status: reEval.status,
        returnPct: reEval.returnPct,
        closedAtIso: isClosedNoticeStatus(reEval.status)
          ? reEval.exitDate
            ? `${reEval.exitDate}T10:00:00Z`
            : saved.closedAtIso || checkedAtIso
          : null,
        checkedAtIso,
      };
    });

    const mergedLedgerItems = mergeAndPruneNoticeLedger90d(
      existingLedgerItems,
      [...freshPassedItems, ...refreshedOlderOpen],
      todayIst,
      checkedAtIso,
      blockedItems
    );
    await writeNoticeLedgerToDisk(mergedLedgerItems, checkedAtIso);

    const statusOrder: Record<NoticeToMeetingStatus, number> = {
      EXIT_TODAY_1515: 0,
      BUY_READY: 1,
      ACTIVE: 2,
      WATCH_ONLY: 3,
      EXITED: 4,
    };

    const sortItems = (arr: NoticeToMeetingItem[]) =>
      arr.sort((a, b) => {
        if (statusOrder[a.status] !== statusOrder[b.status]) {
          return statusOrder[a.status] - statusOrder[b.status];
        }
        if (a.entryDate !== b.entryDate) {
          return b.entryDate.localeCompare(a.entryDate);
        }
        return a.symbol.localeCompare(b.symbol);
      });

    const items = sortItems(mergedLedgerItems);
    const safetyBlockedItems = sortItems(evaluatedAll.filter((it) => !it.safetyPassed));
    const archivedClosedCount = items.filter((it) => isClosedNoticeStatus(it.status)).length;

    const hh = String(ist.hour).padStart(2, '0');
    const mm = String(ist.minute).padStart(2, '0');

    const response: NoticeToMeetingResponse = {
      asOfIstDate: todayIst,
      serverTimeIst: `${todayIst} ${hh}:${mm} IST`,
      istMinutesOfDay: ist.minutesOfDay,
      fetchedAtIso: checkedAtIso,
      totalScanned: allCandidates.length,
      excludedTimingCount,
      excludedSafetyCount: safetyBlockedItems.length,
      retentionDays: NOTICE_TO_MEETING_CONSTANTS.RETENTION_DAYS,
      archivedClosedCount,
      items,
      safetyBlockedItems,
      sourceNote:
        nseRaw.length > 0
          ? 'Live NSE + BSE Board Meeting Intimations (Last 10d scan · Closed trades saved 90d)'
          : 'Live BSE + NSE Board Meeting Intimations (Last 10d scan · Closed trades saved 90d)',
    };

    cachedResponse = { fetchedAtMs: nowMs, data: response };
    return response;
  })().finally(() => {
    inflightFetch = null;
  });

  return inflightFetch;
}
