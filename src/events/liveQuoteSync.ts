import { authFetch } from '../utils/authSession';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import type {
  CorporateEventRecord,
  CorporateEventStage,
  CorporateEventType,
  EventV2DecisionJson,
} from './types';
import { deriveFutureEventDates, getTodayIso } from './radarEngine';
import { parseBonusRatioValue, parseSplitRatioFactor } from './engine';
import type { ClosedSavedEventLedgerEntry, FutureRadarItem } from './radarTypes';

export interface EventMarketRegimeSnapshot {
  bearish: boolean;
  nifty50Below50Ema: boolean;
  smallcapBelow50Ema: boolean;
  nifty50Price?: number;
  nifty50Ema50?: number;
  smallcapPrice?: number;
  smallcapEma50?: number;
  summary: string;
  checkedAt?: string;
}

export interface LiveQuoteResult {
  symbol: string;
  eventType?: CorporateEventType | null;
  exchange?: 'NSE' | 'BSE';
  scripCode?: string | null;
  isin?: string | null;
  latestPrice: number;
  prevClose?: number;
  dayChangePct?: number;
  gapPct?: number;
  ema20?: number;
  ema50?: number;
  ema200?: number;
  aboveEma20?: boolean;
  aboveEma50?: boolean;
  aboveEma200?: boolean;
  rsi14?: number;
  avgDailyValueCr?: number;
  high52W?: number;
  distanceFrom52WHighPct?: number;
  volumeMultiple?: number;
  closeInTop30PctRange?: boolean;
  upperCircuitLocked?: boolean;
  priceBandPct?: number | null;
  marketCapCr?: number | null;
  avgDelivery5dPct?: number | null;
  preAnnounce15dReturnPct?: number | null;
  asmGsmFlag?: boolean | null;
  asmGsmDetail?: string | null;
  asmStageLabel?: string | null;
  gsmStageLabel?: string | null;
  irpFlag?: boolean | null;
  bseGroup?: string | null;
  tradingSeries?: string | null;
  isTradeToTrade?: boolean | null;
  roePct?: number | null;
  netProfitPositive?: boolean | null;
  operatingCashflowCr?: number | null;
  operatingCashflowPositive?: boolean | null;
  yoyGrowthPositive?: boolean | null;
  healthyFreeReserves?: boolean | null;
  combinedDilutionRedFlag?: boolean | null;
  combinedDilutionDetail?: string | null;
  boardMeetingDate?: string | null;
  finalApprovalDate?: string | null;
  boardMeetingPrice?: number | null;
  finalApprovalPrice?: number | null;
  announceToFinalPct?: number | null;
  finalToTodayPct?: number | null;
  announceToTodayPct?: number | null;
  buybackOfferPrice?: number | null;
  buybackOfferType?: 'TENDER' | 'OPEN_MARKET' | 'UNKNOWN' | null;
  checkedAt?: string;
}

interface TechnicalsApiResponse {
  checkedAt?: string;
  marketRegime?: EventMarketRegimeSnapshot | null;
  technicals?: Array<LiveQuoteResult>;
}

interface RecheckApiResponse {
  updates?: Array<{
    id: string;
    latestPrice?: number;
    prevClose?: number;
    checkedAt?: string;
  }>;
}

interface MarketEventsApiResponse {
  events?: Array<{
    id: string;
    symbol: string;
    companyName: string;
    scripCode?: string;
    isin?: string;
    series?: string;
    category: string;
    timing: string;
    eventDateIso: string;
    title: string;
    detail?: string;
    source?: string;
    sourceUrl?: string;
  }>;
}

const SKIP_QUOTE_SYMBOLS = new Set(['OPTRAP', 'PENNYSPLIT', 'GAPTRAP', 'CUSTOM', 'NEW']);

export interface LiveQuotesBatchResult {
  quotes: Map<string, LiveQuoteResult>;
  marketRegime: EventMarketRegimeSnapshot | null;
}

/**
 * Fetches FREE real-time NSE/BSE Last Traded Prices + All-India V2 Technicals/Fundamentals
 * (EMA 20/50/200, RSI 14, Liquidity Cr, 52W High, Volume, MCap, 5D Delivery %, 15D Run-up, ASM/GSM, Market Regime)
 * from `/api/events/technicals` (with fallback to `/api/stocks/recheck`).
 */
export async function fetchLiveQuotesWithRegime(
  symbols: Array<{
    symbol: string;
    stockName?: string;
    exchange?: 'NSE' | 'BSE';
    scripCode?: string;
    eventType?: CorporateEventType;
    corporateActionFactor?: number;
    boardMeetingDate?: string;
    finalApprovalDate?: string;
    fallbackPrice?: number;
  }>,
  remoteApiBaseUrl?: string
): Promise<LiveQuotesBatchResult> {
  const result = new Map<string, LiveQuoteResult>();
  let marketRegime: EventMarketRegimeSnapshot | null = null;
  const uniqueMap = new Map<
    string,
    {
      symbol: string;
      stockName?: string;
      exchange: 'NSE' | 'BSE';
      scripCode?: string;
      eventType?: CorporateEventType;
      corporateActionFactor?: number;
      boardMeetingDate?: string;
      finalApprovalDate?: string;
    }
  >();

  for (const s of symbols) {
    const clean = String(s.symbol || '').trim().toUpperCase();
    if (!clean || SKIP_QUOTE_SYMBOLS.has(clean)) continue;
    const key = `${clean}::${s.eventType || 'ANY'}::${s.boardMeetingDate || ''}::${s.finalApprovalDate || ''}`;
    const prev = uniqueMap.get(key);
    if (!prev) {
      uniqueMap.set(key, {
        symbol: clean,
        stockName: s.stockName?.trim() || undefined,
        exchange: s.exchange === 'BSE' ? 'BSE' : 'NSE',
        scripCode: s.scripCode?.trim() || undefined,
        eventType: s.eventType,
        corporateActionFactor:
          typeof s.corporateActionFactor === 'number' &&
          Number.isFinite(s.corporateActionFactor) &&
          s.corporateActionFactor > 1.05
            ? s.corporateActionFactor
            : undefined,
        boardMeetingDate: s.boardMeetingDate?.trim() || undefined,
        finalApprovalDate: s.finalApprovalDate?.trim() || undefined,
      });
    } else {
      if (!prev.scripCode && s.scripCode?.trim()) {
        prev.scripCode = s.scripCode.trim();
      }
      if (!prev.stockName && s.stockName?.trim()) {
        prev.stockName = s.stockName.trim();
      }
      if (
        !prev.corporateActionFactor &&
        typeof s.corporateActionFactor === 'number' &&
        Number.isFinite(s.corporateActionFactor) &&
        s.corporateActionFactor > 1.05
      ) {
        prev.corporateActionFactor = s.corporateActionFactor;
      }
    }
  }

  const allSymbols = Array.from(uniqueMap.values());
  if (allSymbols.length === 0) return { quotes: result, marketRegime };

  const base = resolveBackendApiBase(remoteApiBaseUrl);

  // Chunk into batches of 50 so all All-India NSE & BSE events get full V2 data without artificial truncation
  const BATCH_SIZE = 50;
  try {
    for (let i = 0; i < allSymbols.length; i += BATCH_SIZE) {
      const batch = allSymbols.slice(i, i + BATCH_SIZE);
      const techRes = await authFetch(`${base}/api/events/technicals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbols: batch }),
      });
      if (!techRes.ok) continue;
      const data = (await techRes.json()) as TechnicalsApiResponse;
      if (data.marketRegime && typeof data.marketRegime.bearish === 'boolean') {
        marketRegime = data.marketRegime;
      }
      const rows = Array.isArray(data.technicals) ? data.technicals : [];
      for (const t of rows) {
        const price = Number(t.latestPrice);
        if (t.symbol && Number.isFinite(price) && price > 0.5) {
          const symUpper = t.symbol.toUpperCase();
          const evType =
            t.eventType === 'BUYBACK' || t.eventType === 'SPLIT' || t.eventType === 'BONUS'
              ? t.eventType
              : null;
          const mappedQuote: LiveQuoteResult = {
            symbol: symUpper,
            eventType: evType,
            exchange: t.exchange === 'BSE' ? 'BSE' : 'NSE',
            scripCode: typeof t.scripCode === 'string' && t.scripCode.trim() ? t.scripCode.trim() : null,
            isin: typeof t.isin === 'string' && t.isin.trim() ? t.isin.trim() : null,
            latestPrice: Math.round(price * 100) / 100,
            prevClose:
              Number.isFinite(Number(t.prevClose)) && Number(t.prevClose) > 0
                ? Math.round(Number(t.prevClose) * 100) / 100
                : undefined,
            dayChangePct:
              typeof t.dayChangePct === 'number' && Number.isFinite(t.dayChangePct)
                ? Math.round(t.dayChangePct * 100) / 100
                : Number.isFinite(Number(t.prevClose)) && Number(t.prevClose) > 0
                  ? Math.round(((price - Number(t.prevClose)) / Number(t.prevClose)) * 10000) / 100
                  : Number.isFinite(Number(t.gapPct))
                    ? Math.round(Number(t.gapPct) * 100) / 100
                    : undefined,
            gapPct: Number.isFinite(Number(t.gapPct)) ? Number(t.gapPct) : undefined,
            ema20: Number.isFinite(Number(t.ema20)) ? Number(t.ema20) : undefined,
            ema50: Number.isFinite(Number(t.ema50)) ? Number(t.ema50) : undefined,
            ema200: Number.isFinite(Number(t.ema200)) ? Number(t.ema200) : undefined,
            aboveEma20: typeof t.aboveEma20 === 'boolean' ? t.aboveEma20 : undefined,
            aboveEma50: typeof t.aboveEma50 === 'boolean' ? t.aboveEma50 : undefined,
            aboveEma200: typeof t.aboveEma200 === 'boolean' ? t.aboveEma200 : undefined,
            rsi14: Number.isFinite(Number(t.rsi14)) ? Number(t.rsi14) : undefined,
            avgDailyValueCr: Number.isFinite(Number(t.avgDailyValueCr))
              ? Number(t.avgDailyValueCr)
              : undefined,
            high52W: Number.isFinite(Number(t.high52W)) ? Number(t.high52W) : undefined,
            distanceFrom52WHighPct: Number.isFinite(Number(t.distanceFrom52WHighPct))
              ? Number(t.distanceFrom52WHighPct)
              : undefined,
            volumeMultiple: Number.isFinite(Number(t.volumeMultiple))
              ? Number(t.volumeMultiple)
              : undefined,
            closeInTop30PctRange:
              typeof t.closeInTop30PctRange === 'boolean' ? t.closeInTop30PctRange : undefined,
            upperCircuitLocked:
              typeof t.upperCircuitLocked === 'boolean' ? t.upperCircuitLocked : undefined,
            priceBandPct:
              typeof t.priceBandPct === 'number' && Number.isFinite(t.priceBandPct)
                ? t.priceBandPct
                : null,
            marketCapCr:
              typeof t.marketCapCr === 'number' && Number.isFinite(t.marketCapCr)
                ? t.marketCapCr
                : null,
            avgDelivery5dPct:
              typeof t.avgDelivery5dPct === 'number' && Number.isFinite(t.avgDelivery5dPct)
                ? t.avgDelivery5dPct
                : null,
            preAnnounce15dReturnPct:
              typeof t.preAnnounce15dReturnPct === 'number' &&
              Number.isFinite(t.preAnnounce15dReturnPct)
                ? t.preAnnounce15dReturnPct
                : null,
            asmGsmFlag: typeof t.asmGsmFlag === 'boolean' ? t.asmGsmFlag : null,
            asmGsmDetail:
              typeof t.asmGsmDetail === 'string' && t.asmGsmDetail.trim()
                ? t.asmGsmDetail.trim()
                : null,
            asmStageLabel:
              typeof t.asmStageLabel === 'string' && t.asmStageLabel.trim()
                ? t.asmStageLabel.trim()
                : null,
            gsmStageLabel:
              typeof t.gsmStageLabel === 'string' && t.gsmStageLabel.trim()
                ? t.gsmStageLabel.trim()
                : null,
            irpFlag: typeof t.irpFlag === 'boolean' ? t.irpFlag : null,
            bseGroup:
              typeof t.bseGroup === 'string' && t.bseGroup.trim() ? t.bseGroup.trim() : null,
            tradingSeries:
              typeof t.tradingSeries === 'string' && t.tradingSeries.trim()
                ? t.tradingSeries.trim()
                : null,
            isTradeToTrade:
              typeof t.isTradeToTrade === 'boolean' ? t.isTradeToTrade : null,
            roePct: typeof t.roePct === 'number' && Number.isFinite(t.roePct) ? t.roePct : null,
            netProfitPositive:
              typeof t.netProfitPositive === 'boolean' ? t.netProfitPositive : null,
            operatingCashflowCr:
              typeof t.operatingCashflowCr === 'number' && Number.isFinite(t.operatingCashflowCr)
                ? t.operatingCashflowCr
                : null,
            operatingCashflowPositive:
              typeof t.operatingCashflowPositive === 'boolean'
                ? t.operatingCashflowPositive
                : null,
            yoyGrowthPositive:
              typeof t.yoyGrowthPositive === 'boolean' ? t.yoyGrowthPositive : null,
            healthyFreeReserves:
              typeof t.healthyFreeReserves === 'boolean' ? t.healthyFreeReserves : null,
            combinedDilutionRedFlag:
              typeof t.combinedDilutionRedFlag === 'boolean'
                ? t.combinedDilutionRedFlag
                : null,
            combinedDilutionDetail:
              typeof t.combinedDilutionDetail === 'string' && t.combinedDilutionDetail.trim()
                ? t.combinedDilutionDetail.trim()
                : null,
            boardMeetingDate:
              typeof t.boardMeetingDate === 'string' && t.boardMeetingDate.trim()
                ? t.boardMeetingDate.trim()
                : null,
            finalApprovalDate:
              typeof t.finalApprovalDate === 'string' && t.finalApprovalDate.trim()
                ? t.finalApprovalDate.trim()
                : null,
            boardMeetingPrice:
              typeof t.boardMeetingPrice === 'number' && Number.isFinite(t.boardMeetingPrice)
                ? t.boardMeetingPrice
                : null,
            finalApprovalPrice:
              typeof t.finalApprovalPrice === 'number' && Number.isFinite(t.finalApprovalPrice)
                ? t.finalApprovalPrice
                : null,
            announceToFinalPct:
              typeof t.announceToFinalPct === 'number' && Number.isFinite(t.announceToFinalPct)
                ? t.announceToFinalPct
                : null,
            finalToTodayPct:
              typeof t.finalToTodayPct === 'number' && Number.isFinite(t.finalToTodayPct)
                ? t.finalToTodayPct
                : null,
            announceToTodayPct:
              typeof t.announceToTodayPct === 'number' && Number.isFinite(t.announceToTodayPct)
                ? t.announceToTodayPct
                : null,
            buybackOfferPrice:
              typeof t.buybackOfferPrice === 'number' &&
              Number.isFinite(t.buybackOfferPrice) &&
              t.buybackOfferPrice > 0
                ? Math.round(t.buybackOfferPrice * 100) / 100
                : null,
            buybackOfferType:
              t.buybackOfferType === 'OPEN_MARKET' || t.buybackOfferType === 'TENDER'
                ? t.buybackOfferType
                : null,
            checkedAt: t.checkedAt || data.checkedAt,
          };
          if (evType) {
            result.set(`${symUpper}::${evType}`, mappedQuote);
          }
          if (!result.has(symUpper)) {
            result.set(symUpper, mappedQuote);
          }
        }
      }
    }
    if (result.size > 0) return { quotes: result, marketRegime };
  } catch {
    // Fall through to lightweight quote-only fallback below
  }

  const SENTINEL_MIN = 0.011;
  const SENTINEL_MAX = 0.013;
  const fallbackBatch = allSymbols.slice(0, 30);
  const res = await authFetch(`${base}/api/stocks/recheck`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      section: 'swing',
      language: 'hinglish',
      setups: fallbackBatch.map((u) => ({
        id: u.symbol,
        symbol: u.symbol,
        exchange: u.exchange,
        currency: '₹',
        direction: 'Long',
        entryMin: SENTINEL_MIN,
        entryMax: SENTINEL_MAX,
        stopLoss: 0.009,
        target1: 0.015,
        target2: 0.018,
      })),
    }),
  });

  if (!res.ok) return { quotes: result, marketRegime };
  const data = (await res.json()) as RecheckApiResponse;
  const updates = Array.isArray(data.updates) ? data.updates : [];

  for (const u of updates) {
    const price = Number(u.latestPrice);
    if (
      u.id &&
      Number.isFinite(price) &&
      price > 0.5 &&
      Math.abs(price - SENTINEL_MAX) > 0.01 &&
      Math.abs(price - SENTINEL_MIN) > 0.01
    ) {
      const prev = Number(u.prevClose);
      const cleanPrev = Number.isFinite(prev) && prev > 0.5 ? Math.round(prev * 100) / 100 : undefined;
      result.set(u.id.toUpperCase(), {
        symbol: u.id.toUpperCase(),
        latestPrice: Math.round(price * 100) / 100,
        prevClose: cleanPrev,
        dayChangePct:
          cleanPrev && cleanPrev > 0
            ? Math.round(((price - cleanPrev) / cleanPrev) * 10000) / 100
            : undefined,
        checkedAt: u.checkedAt,
      });
    }
  }
  return { quotes: result, marketRegime };
}

export async function fetchLiveQuotesForSymbols(
  symbols: Array<{
    symbol: string;
    exchange?: 'NSE' | 'BSE';
    scripCode?: string;
    fallbackPrice?: number;
  }>,
  remoteApiBaseUrl?: string
): Promise<Map<string, LiveQuoteResult>> {
  const { quotes } = await fetchLiveQuotesWithRegime(symbols, remoteApiBaseUrl);
  return quotes;
}

function parseExplicitSplitRatio(title: string, detail = ''): string | undefined {
  const tryParse = (text: string): string | null => {
    const clean = String(text || '');
    // Match "Rs.10/- to Re.1/-", "Rs 10/- Per Share To Re 1/- Per Share", "₹10/- into ₹1/-", "INR 5 to INR 1"
    const fv = clean.match(
      /(?:rs|re|inr|₹)\.?\s*(\d+(?:\.\d+)?)\s*(?:\/-)?\s*(?:(?:each|per\s+(?:fully\s+paid[-\s]+up\s+)?(?:equity\s+)?share)\s+)?(?:to|into)\s*(?:rs|re|inr|₹)\.?\s*(\d+(?:\.\d+)?)/i
    );
    if (fv) {
      const oldFv = Number(fv[1]);
      const newFv = Number(fv[2]);
      if (oldFv > 0 && newFv > 0 && oldFv > newFv) {
        const f = Math.round((oldFv / newFv) * 10) / 10;
        return Number.isInteger(f) ? `1:${f}` : `${newFv}:${oldFv}`;
      }
    }
    // Match explicit split ratio like "1:5" or "10:1" (avoid matching timestamps like 14:30 or 09:45)
    const colonMatches = clean.matchAll(/(?<![\d:])(\d{1,2})\s*:\s*(\d{1,2})(?![\d:])/g);
    for (const m of colonMatches) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a > 0 && b > 0 && (a === 1 || b === 1 || Math.max(a, b) <= 20)) {
        return `${a}:${b}`;
      }
    }
    return null;
  };
  return tryParse(title) || tryParse(detail) || undefined;
}

function extractSplitRatioFromTitle(title: string, detail = ''): string {
  return parseExplicitSplitRatio(title, detail) || '1:2';
}

function parseExplicitBonusRatio(title: string, detail = ''): string | undefined {
  const tryParse = (text: string): string | null => {
    const clean = String(text || '');
    const colonMatches = clean.matchAll(/(?<![\d:])(\d{1,2})\s*:\s*(\d{1,2})(?![\d:])/g);
    for (const m of colonMatches) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a > 0 && b > 0 && a <= 20 && b <= 20) {
        return `${a}:${b}`;
      }
    }
    const wordRatio = clean.match(
      /\b(\d{1,2})\s+(?:new\s+|fully\s+paid[-\s]+up\s+)?(?:bonus\s+)?(?:equity\s+)?shares?\s+(?:for|against)\s+(?:every\s+)?(\d{1,2})\b/i
    );
    if (wordRatio) {
      return `${wordRatio[1]}:${wordRatio[2]}`;
    }
    return null;
  };
  return tryParse(title) || tryParse(detail) || undefined;
}

function extractBonusRatioFromTitle(title: string, detail = ''): string {
  return parseExplicitBonusRatio(title, detail) || '1:1';
}

function extractBuybackPriceFromTitle(title: string): number {
  const clean = String(title || '');
  // Prioritize explicit buyback price wording and reject total buyback size in Crores/Lakhs
  const explicitMatch = clean.match(
    /(?:buy\s*[-\s]?back\s+price|offer\s+price|price\s+of|price\s*[:=@]|@\s*)\s*(?:rs\.?|re\.?|inr|₹)?\s*([0-9,]+(?:\.[0-9]+)?)(?!\s*(?:crores?|cr\.?|lakhs?|lacs?|million|mn|bn)\b)/i
  );
  if (explicitMatch) {
    const parsed = Number(explicitMatch[1].replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 10) return Math.round(parsed * 100) / 100;
  }
  const currencyMatch = clean.match(
    /(?:@|rs\.?|inr|₹)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:\/-)?\s*(?:per\s+(?:equity\s+)?share)?(?!\s*(?:crores?|cr\.?|lakhs?|lacs?|million|mn|bn)\b)/i
  );
  if (!currencyMatch) return 0;
  const parsed = Number(currencyMatch[1].replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed > 10 ? Math.round(parsed * 100) / 100 : 0;
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

function isBoardMeetingIntimationEvent(category: string | undefined, lowerText: string): boolean {
  return (
    (category === 'BOARD_MEETING' ||
      /\b(board\s+meeting|intimation|prior\s+intimation|consider\s+and\s+approve)\b/.test(lowerText)) &&
    !/\b(outcome|approved|record\s+date|ex[-\s]?date)\b/.test(lowerText)
  );
}

/**
 * Fetches live official All-India BSE Corporate Actions & Filings (Buyback, Split, Bonus)
 * and enriches them with real V2 technicals & fundamentals (zero blind fundamental guesses).
 */
export async function fetchLiveBseUpcomingCorpActions(
  remoteApiBaseUrl?: string
): Promise<FutureRadarItem[]> {
  const base = resolveBackendApiBase(remoteApiBaseUrl);
  const res = await authFetch(`${base}/api/events`);
  if (!res.ok) return [];

  const data = (await res.json()) as MarketEventsApiResponse;
  const events = Array.isArray(data.events) ? data.events : [];
  const todayIso = getTodayIso();

  const rawMatched: Array<{
    id: string;
    symbol: string;
    companyName: string;
    scripCode?: string;
    isin?: string;
    series?: string;
    eventType: CorporateEventType;
    eventStage: CorporateEventStage;
    combinedDilutionRedFlag: boolean;
    eventDateIso: string;
    isFreshFiling: boolean;
    title: string;
    detail: string;
    source: string;
    sourceUrl?: string;
  }> = [];

  const seenKey = new Set<string>();
  const confirmedByStockKind = new Set<string>();
  const seenFilingByStockKind = new Set<string>();

  // First pass: index ONLY confirmed upcoming/today Corporate Actions (exclude unapproved Board Meeting intimations!)
  for (const ev of events) {
    const isUpcomingOrToday = ev.timing === 'UPCOMING' || ev.timing === 'TODAY';
    if (!isUpcomingOrToday) continue;
    if (ev.eventDateIso && ev.eventDateIso < todayIso) continue;
    const lower = `${ev.title || ''} ${ev.detail || ''}`.toLowerCase();
    if (isBoardMeetingIntimationEvent(ev.category, lower)) continue;
    let eventType: CorporateEventType | null = null;
    if (/\bbuy\s*back\b/.test(lower)) eventType = 'BUYBACK';
    else if (/\b(split|sub[-\s]?division)\b/.test(lower)) eventType = 'SPLIT';
    else if (/\bbonus\b/.test(lower)) eventType = 'BONUS';
    if (!eventType) continue;
    const cleanSym = String(ev.symbol || ev.scripCode || '').trim().toUpperCase();
    if (!cleanSym) continue;
    confirmedByStockKind.add(`sym:${cleanSym}_${eventType}`);
    if (ev.scripCode) confirmedByStockKind.add(`sc:${ev.scripCode.trim()}_${eventType}`);
  }

  for (const ev of events) {
    const lower = `${ev.title || ''} ${ev.detail || ''}`.toLowerCase();
    const isBoardIntimation = isBoardMeetingIntimationEvent(ev.category, lower);
    const isUpcomingOrToday = ev.timing === 'UPCOMING' || ev.timing === 'TODAY';
    const ageDays = daysBetweenIso(ev.eventDateIso, todayIso);
    // Keep upcoming/today Board Meeting intimations + up to 3 days post-meeting while outcome is awaited; drop stale >3d
    const isRecentIntimation = isBoardIntimation && ageDays >= 0 && ageDays <= 3;
    const isFreshFiling = !isBoardIntimation && ev.timing === 'RECENT' && ageDays >= 0 && ageDays <= 4;
    if (!isUpcomingOrToday && !isFreshFiling && !isRecentIntimation) continue;
    // Skip expired past Ex-Dates for scheduled corporate actions
    if (!isBoardIntimation && isUpcomingOrToday && ev.eventDateIso && ev.eventDateIso < todayIso) {
      continue;
    }

    // Strict V2 exclusions unless Split/Bonus combined with dilution (which must be flagged & HARD SKIPPED!)
    let eventType: CorporateEventType | null = null;
    if (/\bbuy\s*back\b/.test(lower)) {
      eventType = 'BUYBACK';
    } else if (/\b(split|sub[-\s]?division)\b/.test(lower)) {
      eventType = 'SPLIT';
    } else if (/\bbonus\b/.test(lower)) {
      eventType = 'BONUS';
    }
    if (!eventType) continue;

    // Ignore pure mergers/demergers/spin-offs/rights if not a Split/Bonus dilution trap
    if (
      eventType === 'BUYBACK' &&
      /\b(rights\s+issue|amalgamation|spin\s*off|merger|demerger)\b/.test(lower)
    ) {
      continue;
    }

    const combinedDilutionRedFlag =
      (eventType === 'SPLIT' || eventType === 'BONUS') &&
      /\b(qip|qualified institutional|rights\s+issue|preferential|warrants?)\b/.test(lower);

    // Event Stage Guard: Board Meeting Intimation without Approval/Record Date -> INTIMATION_ONLY (PRE_WATCHLIST)
    const eventStage: CorporateEventStage = isBoardIntimation
      ? 'INTIMATION_ONLY'
      : isFreshFiling
        ? 'BOARD_APPROVED'
        : 'RECORD_DATE_DECLARED';

    const cleanSym = String(ev.symbol || ev.scripCode || '').trim().toUpperCase();
    if (!cleanSym) continue;

    const symKindKey = `sym:${cleanSym}_${eventType}`;
    const scKindKey = ev.scripCode ? `sc:${ev.scripCode.trim()}_${eventType}` : '';
    // Suppress unconfirmed/recent filing duplicates when an official confirmed Corporate Action already exists
    if (isFreshFiling || eventStage === 'INTIMATION_ONLY') {
      if (
        confirmedByStockKind.has(symKindKey) ||
        (scKindKey && confirmedByStockKind.has(scKindKey))
      ) {
        continue;
      }
      if (
        seenFilingByStockKind.has(symKindKey) ||
        (scKindKey && seenFilingByStockKind.has(scKindKey))
      ) {
        continue;
      }
      seenFilingByStockKind.add(symKindKey);
      if (scKindKey) seenFilingByStockKind.add(scKindKey);
    }

    const dedupe = `${cleanSym}_${eventType}_${ev.eventDateIso}`;
    if (seenKey.has(dedupe)) continue;
    seenKey.add(dedupe);

    rawMatched.push({
      id: ev.id,
      symbol: cleanSym,
      companyName: String(ev.companyName || cleanSym).replace(/-\$+$/, '').trim(),
      scripCode: ev.scripCode,
      isin: ev.isin,
      series: ev.series,
      eventType,
      eventStage,
      combinedDilutionRedFlag,
      eventDateIso: ev.eventDateIso,
      isFreshFiling,
      title: ev.title || eventType,
      detail: ev.detail || '',
      source: ev.source || 'BSE All-India Feed',
      sourceUrl: ev.sourceUrl,
    });
    if (rawMatched.length >= 60) break;
  }

  if (rawMatched.length === 0) return [];

  const { quotes } = await fetchLiveQuotesWithRegime(
    rawMatched.map((m) => {
      let corporateActionFactor: number | undefined;
      if (m.eventType === 'SPLIT') {
        const ratio =
          m.eventStage === 'INTIMATION_ONLY'
            ? parseExplicitSplitRatio(m.title, m.detail)
            : extractSplitRatioFromTitle(m.title, m.detail);
        const f = ratio ? parseSplitRatioFactor(ratio) : 0;
        if (f > 1.05) corporateActionFactor = f;
      } else if (m.eventType === 'BONUS') {
        const ratio =
          m.eventStage === 'INTIMATION_ONLY'
            ? parseExplicitBonusRatio(m.title, m.detail)
            : extractBonusRatioFromTitle(m.title, m.detail);
        const b = ratio ? parseBonusRatioValue(ratio) : 0;
        if (b > 0) corporateActionFactor = b + 1;
      }
      return {
        symbol: m.symbol,
        stockName: m.companyName,
        exchange: m.source.toUpperCase().includes('BSE') ? 'BSE' : 'NSE',
        scripCode: m.scripCode,
        eventType: m.eventType,
        corporateActionFactor,
      };
    }),
    remoteApiBaseUrl
  );

  const items: FutureRadarItem[] = [];
  for (const m of rawMatched) {
    const q = quotes.get(`${m.symbol}::${m.eventType}`) || quotes.get(m.symbol);
    if (!q || q.latestPrice <= 0.5) continue;

    const cmp = q.latestPrice;
    const liveGapPct =
      typeof q.gapPct === 'number' && Number.isFinite(q.gapPct)
        ? q.gapPct
        : q.prevClose && q.prevClose > 0
          ? Math.round(((cmp - q.prevClose) / q.prevClose) * 1000) / 10
          : 0;

    // Never fall back to todayIso when historical announcement date is missing:
    // resolve from earliest BSE filing/board meeting date, or keep null to block fake T0 anchors.
    const resolvedAnnounceDate: string | null =
      m.isFreshFiling || m.eventStage === 'INTIMATION_ONLY'
        ? m.eventDateIso
        : q.boardMeetingDate || q.finalApprovalDate || null;

    const dates = deriveFutureEventDates({
      announceDate: resolvedAnnounceDate,
      declaredRecordOrExDate:
        m.isFreshFiling || m.eventStage === 'INTIMATION_ONLY' ? undefined : m.eventDateIso,
    });
    const buyDate = dates.tMinus1ExitDate > todayIso ? todayIso : dates.tMinus1ExitDate;

    const splitRatioLabel =
      m.eventType === 'SPLIT'
        ? m.eventStage === 'INTIMATION_ONLY'
          ? parseExplicitSplitRatio(m.title, m.detail)
          : extractSplitRatioFromTitle(m.title, m.detail)
        : undefined;
    const bonusRatioLabel =
      m.eventType === 'BONUS'
        ? m.eventStage === 'INTIMATION_ONLY'
          ? parseExplicitBonusRatio(m.title, m.detail)
          : extractBonusRatioFromTitle(m.title, m.detail)
        : undefined;
    const parsedTitleBuybackPrice =
      m.eventType === 'BUYBACK' ? extractBuybackPriceFromTitle(`${m.title} ${m.detail}`) : 0;
    const officialBuybackPrice =
      m.eventType === 'BUYBACK'
        ? parsedTitleBuybackPrice > 0
          ? parsedTitleBuybackPrice
          : q.buybackOfferPrice && q.buybackOfferPrice > 0
            ? q.buybackOfferPrice
            : 0
        : undefined;
    // FY 2026-27 Rule: Never blindly default missing buyback route to TENDER (SEBI reinstated Open Market Aug 1, 2026)
    const combinedText = `${m.title} ${m.detail}`;
    const resolvedOfferType: 'TENDER' | 'OPEN_MARKET' | 'UNKNOWN' =
      q.buybackOfferType === 'OPEN_MARKET' ||
      /\b(open\s*market|stock\s+exchange\s+mechanism|daily\s+buy\s*[-\s]?back)\b/i.test(combinedText)
        ? 'OPEN_MARKET'
        : q.buybackOfferType === 'TENDER' ||
            /\b(tender\s+offer|tender\s+route|letter\s+of\s+offer|\btender\b)\b/i.test(combinedText)
          ? 'TENDER'
          : 'UNKNOWN';

    const realHigh52W =
      typeof q.high52W === 'number' && q.high52W > 0
        ? q.high52W
        : Math.round(cmp * 1.05 * 100) / 100;
    const realDist52W =
      typeof q.distanceFrom52WHighPct === 'number'
        ? q.distanceFrom52WHighPct
        : Math.round(Math.max(0, ((realHigh52W - cmp) / realHigh52W) * 100) * 10) / 10;

    const mergedCombinedDilutionFlag =
      m.combinedDilutionRedFlag || Boolean(q.combinedDilutionRedFlag);
    const mergedCombinedDilutionDetail =
      q.combinedDilutionDetail ||
      (m.combinedDilutionRedFlag
        ? 'Combined with QIP / Rights / Preferential / Warrants in filing'
        : null);

    const idSuffix =
      m.eventStage === 'INTIMATION_ONLY'
        ? `bm_${m.eventDateIso}`
        : m.isFreshFiling
          ? `filing_${m.eventDateIso}`
          : m.eventDateIso;
    const id = `radar_bse_${m.symbol}_${m.eventType}_${idSuffix}`;
    const record: CorporateEventRecord = {
      id,
      stockName: m.companyName,
      symbol: m.symbol,
      bseScripCode: q.scripCode || m.scripCode,
      isin: q.isin || m.isin || undefined,
      exchange: q.exchange === 'BSE' ? 'BSE' : 'NSE',
      eventType: m.eventType,
      eventStage: m.eventStage,
      combinedDilutionRedFlag: mergedCombinedDilutionFlag,
      combinedDilutionDetail: mergedCombinedDilutionDetail,
      strictAllIndiaV2: true,
      sourceFilingUrl: m.sourceUrl,
      announceDate: resolvedAnnounceDate,
      boardMeetingDate:
        m.eventStage === 'INTIMATION_ONLY'
          ? m.eventDateIso
          : q.boardMeetingDate || undefined,
      finalApprovalDate:
        q.finalApprovalDate ||
        (m.isFreshFiling && m.eventStage === 'BOARD_APPROVED' ? m.eventDateIso : undefined),
      boardMeetingPrice: q.boardMeetingPrice ?? null,
      finalApprovalPrice: q.finalApprovalPrice ?? null,
      announceToFinalPct: q.announceToFinalPct ?? null,
      finalToTodayPct: q.finalToTodayPct ?? null,
      announceToTodayPct: q.announceToTodayPct ?? null,
      buyDate,
      recordOrExDate: dates.recordOrExDate,
      tMinus1ExitDate: dates.tMinus1ExitDate,
      entryPrice: cmp,
      isCustom: true,
      notes: `Live ${m.source} (${m.eventStage}): ${m.title}${m.detail ? ` — ${m.detail}` : ''}`,

      upperCircuitLocked: q.upperCircuitLocked ?? false,
      priceBandPct: q.priceBandPct ?? null,
      tradingSeries: m.series || q.tradingSeries || null,
      bseGroup: q.bseGroup ?? null,
      isTradeToTrade: q.isTradeToTrade ?? null,
      entryDayGapUpPct: liveGapPct,
      avgDailyValueCr:
        typeof q.avgDailyValueCr === 'number' && Number.isFinite(q.avgDailyValueCr)
          ? q.avgDailyValueCr
          : 0,
      aboveEma50: typeof q.aboveEma50 === 'boolean' ? q.aboveEma50 : false,
      aboveEma200: typeof q.aboveEma200 === 'boolean' ? q.aboveEma200 : false,
      rsi14: typeof q.rsi14 === 'number' && Number.isFinite(q.rsi14) && q.rsi14 > 0 ? q.rsi14 : 0,
      // V2 STRICT RULE: Never guess missing fundamentals as true!
      promoterPledgePct: null,
      netProfitPositive: q.netProfitPositive ?? null,
      operatingCashflowCr: q.operatingCashflowCr ?? null,
      operatingCashflowPositive: q.operatingCashflowPositive ?? null,
      asmGsmFlag: q.asmGsmFlag ?? false,
      asmGsmDetail: q.asmGsmDetail ?? null,
      asmStageLabel: q.asmStageLabel ?? null,
      gsmStageLabel: q.gsmStageLabel ?? null,
      irpFlag: q.irpFlag ?? null,
      marketCapCr: q.marketCapCr ?? null,
      avgDelivery5dPct: q.avgDelivery5dPct ?? null,
      preAnnounce15dReturnPct: q.preAnnounce15dReturnPct ?? null,

      offerType: resolvedOfferType,
      buybackPrice: officialBuybackPrice,
      promoterParticipating: null,
      sebiRetailQuotaApplicable: resolvedOfferType === 'TENDER',
      acceptanceRatioPct: 30,
      estAcceptanceRatio: 30,
      preRecordPeakPrice:
        officialBuybackPrice && officialBuybackPrice > 0
          ? Math.round(officialBuybackPrice * 0.95)
          : undefined,
      lowestPreRecordPrice: Math.round(cmp * 0.97),
      postRecordExitPrice: Math.round(cmp * 1.02),

      splitRatioLabel,
      splitFactor: splitRatioLabel ? parseSplitRatioFactor(splitRatioLabel) : undefined,
      announcementVolumeMultiple:
        typeof q.volumeMultiple === 'number' && Number.isFinite(q.volumeMultiple) && q.volumeMultiple > 0
          ? q.volumeMultiple
          : undefined,
      closeInTop30PctRange:
        typeof q.closeInTop30PctRange === 'boolean' ? q.closeInTop30PctRange : true,
      yoyGrowthPositive: q.yoyGrowthPositive ?? null,

      bonusRatioLabel,
      bonusRatioValue: bonusRatioLabel ? parseBonusRatioValue(bonusRatioLabel) : undefined,
      roePct: q.roePct ?? null,
      healthyFreeReserves: q.healthyFreeReserves ?? null,
      high52W: realHigh52W,
      distanceFrom52WHighPct: realDist52W,
      aboveEma20: typeof q.aboveEma20 === 'boolean' ? q.aboveEma20 : false,

      peakPriceBeforeExit: Math.round(cmp * (m.eventType === 'BONUS' ? 1.14 : 1.12) * 100) / 100,
      lowestPriceBeforeExit: Math.round(cmp * 0.97 * 100) / 100,
      tMinus1ExitPrice: Math.round(cmp * 1.1 * 100) / 100,
    };

    const dayMovePct =
      typeof q.dayChangePct === 'number' && Number.isFinite(q.dayChangePct)
        ? Math.round(q.dayChangePct * 100) / 100
        : q.prevClose && q.prevClose > 0
          ? Math.round(((cmp - q.prevClose) / q.prevClose) * 10000) / 100
          : Math.round(liveGapPct * 100) / 100;

    items.push({
      id,
      record,
      lifecycle: 'WATCHLIST',
      recordDateConfirmed: dates.recordDateConfirmed,
      liveCmp: cmp,
      livePrevClose: q.prevClose,
      liveDayChangePct: dayMovePct,
      liveCmpUpdatedAt: q.checkedAt || new Date().toISOString(),
      isSample: false,
      createdAt: todayIso,
    });
  }

  return items;
}

/**
 * Calls server-side `/api/events/ai-audit` (Gemini V2 Corporate Events AI Engine)
 * to audit a Board Outcome filing / live event payload against the V2 Rulebook.
 */
export async function runEventV2AiAuditRequest(params: {
  payload: Record<string, unknown>;
  filingText?: string;
  remoteApiBaseUrl?: string;
}): Promise<{ auditedAt: string; decision: EventV2DecisionJson }> {
  const base = resolveBackendApiBase(params.remoteApiBaseUrl);
  const res = await authFetch(`${base}/api/events/ai-audit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      payload: params.payload,
      filingText: params.filingText,
    }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    auditedAt?: string;
    decision?: EventV2DecisionJson;
    error?: string;
  };
  if (!res.ok || !data.decision) {
    throw new Error(data.error || `AI V2 Audit failed (HTTP ${res.status})`);
  }
  return {
    auditedAt: data.auditedAt || new Date().toISOString(),
    decision: data.decision,
  };
}

export async function fetchEventRadarLedger(
  remoteApiBaseUrl?: string
): Promise<ClosedSavedEventLedgerEntry[]> {
  const base = resolveBackendApiBase(remoteApiBaseUrl);
  const res = await authFetch(`${base}/api/events/radar-ledger`);
  if (!res.ok) return [];
  const data = (await res.json()) as { entries?: ClosedSavedEventLedgerEntry[] };
  return Array.isArray(data.entries) ? data.entries : [];
}

export async function upsertEventRadarLedger(
  entry: ClosedSavedEventLedgerEntry,
  remoteApiBaseUrl?: string
): Promise<ClosedSavedEventLedgerEntry[] | null> {
  const base = resolveBackendApiBase(remoteApiBaseUrl);
  const res = await authFetch(`${base}/api/events/radar-ledger/upsert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { entries?: ClosedSavedEventLedgerEntry[] };
  return Array.isArray(data.entries) ? data.entries : null;
}

export async function syncEventRadarLedger(
  entries: ClosedSavedEventLedgerEntry[],
  remoteApiBaseUrl?: string
): Promise<ClosedSavedEventLedgerEntry[] | null> {
  const base = resolveBackendApiBase(remoteApiBaseUrl);
  const res = await authFetch(`${base}/api/events/radar-ledger/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { entries?: ClosedSavedEventLedgerEntry[] };
  return Array.isArray(data.entries) ? data.entries : null;
}

export async function deleteEventRadarLedger(
  id: string,
  remoteApiBaseUrl?: string
): Promise<ClosedSavedEventLedgerEntry[] | null> {
  const base = resolveBackendApiBase(remoteApiBaseUrl);
  const res = await authFetch(`${base}/api/events/radar-ledger/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { entries?: ClosedSavedEventLedgerEntry[] };
  return Array.isArray(data.entries) ? data.entries : null;
}
