import { authFetch } from '../utils/authSession';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import type {
  NoticeToMeetingItem,
  NoticeToMeetingResponse,
  NoticeToMeetingStatus,
} from './noticeToMeetingTypes';

export const DEFAULT_NTM_CAPITAL_INR = 100_000;
export const NTM_CAPITAL_PRESETS = [50_000, 100_000, 200_000, 500_000] as const;
export const NTM_RETENTION_DAYS = 90;
export const NTM_MAX_ENTRY_GAP_PCT = 8.0;
export const NTM_SKIP_GAP_PCT = 8.0;
const NTM_STORAGE_KEY = 'event_notice_to_meeting_v1';

interface PersistedNtmStore {
  capitalPerTradeInr: number;
  savedItems?: NoticeToMeetingItem[];
}

function getNseCashTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0.05;
  if (price < 250) return 0.01;
  if (price <= 1000) return 0.05;
  if (price <= 5000) return 0.1;
  if (price <= 10000) return 0.5;
  if (price <= 20000) return 1.0;
  return 5.0;
}

function floorToNseTick(price: number): number {
  const tick = getNseCashTick(price);
  const steps = Math.floor(price / tick + 1e-9);
  return Math.round(steps * tick * 100) / 100;
}

/**
 * Computes the Max Entry price (+8.0% above Closing Price, NSE tick-aligned).
 * Calls opening strictly above Closing + 8.0% switch to WATCH_ONLY (no entry).
 */
export function computeMaxEntryLimitPrice(
  closingBasePrice: number | null | undefined
): number | null {
  if (closingBasePrice == null || !Number.isFinite(closingBasePrice) || closingBasePrice <= 0) {
    return null;
  }
  return floorToNseTick(closingBasePrice * (1 + NTM_MAX_ENTRY_GAP_PCT / 100));
}

export function computeHardSlPrice(
  anchorPrice: number | null | undefined
): number | null {
  if (anchorPrice == null || !Number.isFinite(anchorPrice) || anchorPrice <= 0) {
    return null;
  }
  return floorToNseTick(anchorPrice * 0.95);
}

function fallbackTradingExitDate(meetingDate: string | null | undefined): string | undefined {
  if (!meetingDate || !/^\d{4}-\d{2}-\d{2}$/.test(meetingDate)) return meetingDate ?? undefined;
  const dt = new Date(`${meetingDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return meetingDate;
  const dow = dt.getUTCDay();
  if (dow === 6) {
    return new Date(dt.getTime() - 86_400_000).toISOString().slice(0, 10);
  }
  if (dow === 0) {
    return new Date(dt.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  }
  return meetingDate;
}

function normalizePersistedItem(raw: NoticeToMeetingItem): NoticeToMeetingItem {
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

  return {
    ...raw,
    effectiveExitDate:
      raw.effectiveExitDate && /^\d{4}-\d{2}-\d{2}$/.test(raw.effectiveExitDate)
        ? raw.effectiveExitDate
        : fallbackTradingExitDate(raw.meetingDate),
    status,
    noticePrice,
    noticePriceSource: raw.noticePriceSource ?? (noticePrice != null ? 'NOTICE_CLOSE' : null),
    maxEntryLimitPrice,
    slPrice: status === 'WATCH_ONLY' ? null : raw.slPrice,
    returnPct: status === 'WATCH_ONLY' ? null : raw.returnPct,
  };
}

function daysBetweenIso(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.floor((b - a) / 86_400_000);
}

function isClosedStatus(status: NoticeToMeetingStatus): boolean {
  return status === 'EXITED' || status === 'WATCH_ONLY';
}

function normalizeCompanyForDedupe(name: string | undefined): string {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(limited|ltd|india|private|pvt)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function isSameNoticeEntity(a: NoticeToMeetingItem, b: NoticeToMeetingItem): boolean {
  if (a.eventType !== b.eventType || a.meetingDate !== b.meetingDate) return false;
  if (a.symbol.toUpperCase() === b.symbol.toUpperCase()) return true;
  if (a.scripCode && b.scripCode && String(a.scripCode).trim() === String(b.scripCode).trim()) {
    return true;
  }
  const urlA = String(a.sourceUrl || '').trim();
  const urlB = String(b.sourceUrl || '').trim();
  if (urlA && urlB && urlA === urlB && /\.pdf$/i.test(urlA)) {
    return true;
  }
  if (a.noticeDate && b.noticeDate && a.noticeDate === b.noticeDate) {
    const compA = normalizeCompanyForDedupe(a.companyName);
    const compB = normalizeCompanyForDedupe(b.companyName);
    if (compA.length >= 5 && compA === compB) {
      return true;
    }
  }
  return false;
}

function isZombieUnfilledPastMeeting(it: NoticeToMeetingItem, todayIso: string): boolean {
  const endIso = it.effectiveExitDate || it.meetingDate;
  if (!endIso || endIso >= todayIso) return false;
  return it.status === 'BUY_READY' && it.entryPrice == null;
}

export function mergeAndPruneNoticeItems90d(
  existingItems: NoticeToMeetingItem[],
  freshItems: NoticeToMeetingItem[],
  todayIso: string = getIstNowParts().dateIso,
  nowIso: string = new Date().toISOString(),
  blockedItems: NoticeToMeetingItem[] = []
): NoticeToMeetingItem[] {
  const map = new Map<string, NoticeToMeetingItem>();

  const itemKey = (it: NoticeToMeetingItem) =>
    `${it.symbol.toUpperCase()}|${it.eventType}|${it.meetingDate}`;

  const isBlockedItem = (it: NoticeToMeetingItem) =>
    blockedItems.some((blk) => blk?.symbol && blk?.meetingDate && isSameNoticeEntity(blk, it));

  const itemRichnessScore = (it: NoticeToMeetingItem): number => {
    let score = 0;
    if (it.status === 'EXITED' || it.status === 'EXIT_TODAY_1515' || it.status === 'ACTIVE') score += 100;
    else if (it.status === 'WATCH_ONLY') score += 80;
    if (it.entryPrice != null) score += 20;
    if (it.exitPrice != null) score += 20;
    if (it.noticeClose != null) score += 10;
    if (it.scripCode) score += 5;
    return score;
  };

  for (const raw of existingItems) {
    if (!raw?.symbol || !raw?.meetingDate) continue;
    const norm = normalizePersistedItem(raw);
    if (isBlockedItem(norm) || isZombieUnfilledPastMeeting(norm, todayIso)) continue;
    const k = itemKey(norm);

    let skipNorm = false;
    for (const [existingKey, existingVal] of Array.from(map.entries())) {
      if (isSameNoticeEntity(existingVal, norm)) {
        if (itemRichnessScore(norm) > itemRichnessScore(existingVal)) {
          map.delete(existingKey);
        } else {
          skipNorm = true;
        }
      }
    }
    if (!skipNorm) {
      map.set(k, norm);
    }
  }

  const freshCanonicalKeys = new Set<string>();

  for (const raw of freshItems) {
    if (!raw?.symbol || !raw?.meetingDate) continue;
    const fresh = normalizePersistedItem(raw);
    const key = itemKey(fresh);
    if (isBlockedItem(fresh)) continue;
    freshCanonicalKeys.add(key);

    let bestPrev: NoticeToMeetingItem | undefined = map.get(key);
    for (const [existingKey, existingVal] of Array.from(map.entries())) {
      if (existingKey !== key && isSameNoticeEntity(existingVal, fresh)) {
        if (!bestPrev || itemRichnessScore(existingVal) > itemRichnessScore(bestPrev)) {
          bestPrev = existingVal;
        }
        map.delete(existingKey);
      }
    }

    if (!bestPrev) {
      map.set(key, {
        ...fresh,
        closedAtIso: isClosedStatus(fresh.status)
          ? fresh.closedAtIso || (fresh.exitDate ? `${fresh.exitDate}T10:00:00Z` : nowIso)
          : null,
      });
      continue;
    }

    // Preserve earliest closedAtIso once closed; update with fresh evaluation otherwise
    const mergedClosedAt = isClosedStatus(fresh.status)
      ? bestPrev.closedAtIso || fresh.closedAtIso || (fresh.exitDate ? `${fresh.exitDate}T10:00:00Z` : nowIso)
      : null;

    const keepPrevIntradayPrice =
      bestPrev.noticePriceSource === 'INTRADAY_TIME' &&
      bestPrev.noticePrice != null &&
      fresh.noticePriceSource !== 'INTRADAY_TIME';

    map.set(key, {
      ...bestPrev,
      ...fresh,
      noticeTimeLabel: fresh.noticeTimeLabel ?? bestPrev.noticeTimeLabel ?? null,
      noticePrice: keepPrevIntradayPrice ? bestPrev.noticePrice : fresh.noticePrice ?? bestPrev.noticePrice ?? null,
      noticePriceSource: keepPrevIntradayPrice
        ? bestPrev.noticePriceSource
        : fresh.noticePriceSource ?? bestPrev.noticePriceSource ?? null,
      maxEntryLimitPrice:
        keepPrevIntradayPrice && !fresh.noticeClose
          ? bestPrev.maxEntryLimitPrice
          : fresh.maxEntryLimitPrice ?? bestPrev.maxEntryLimitPrice ?? null,
      closedAtIso: mergedClosedAt,
    });
  }

  const kept: NoticeToMeetingItem[] = [];
  for (const [k, it] of map.entries()) {
    if (isZombieUnfilledPastMeeting(it, todayIso)) {
      continue;
    }
    if (
      freshItems.length > 0 &&
      !freshCanonicalKeys.has(k) &&
      !isClosedStatus(it.status) &&
      (it.effectiveExitDate || it.meetingDate) < todayIso
    ) {
      continue;
    }
    const isWatchLiveBeforeMeeting =
      it.status === 'WATCH_ONLY' && (!it.meetingDate || todayIso <= it.meetingDate);
    if (!isClosedStatus(it.status) || isWatchLiveBeforeMeeting) {
      kept.push(it);
      continue;
    }
    const refCloseIso =
      (it.closedAtIso && /^\d{4}-\d{2}-\d{2}/.test(it.closedAtIso) ? it.closedAtIso.slice(0, 10) : null) ||
      it.exitDate ||
      it.meetingDate ||
      it.noticeDate;
    if (daysBetweenIso(refCloseIso, todayIso) <= NTM_RETENTION_DAYS) {
      kept.push(it);
    }
  }

  const statusOrder: Record<NoticeToMeetingStatus, number> = {
    EXIT_TODAY_1515: 0,
    BUY_READY: 1,
    ACTIVE: 2,
    WATCH_ONLY: 3,
    EXITED: 4,
  };

  return kept.sort((a, b) => {
    if (statusOrder[a.status] !== statusOrder[b.status]) {
      return statusOrder[a.status] - statusOrder[b.status];
    }
    if (a.entryDate !== b.entryDate) {
      return b.entryDate.localeCompare(a.entryDate);
    }
    return a.symbol.localeCompare(b.symbol);
  });
}

function readStore(): PersistedNtmStore {
  if (typeof window === 'undefined') {
    return { capitalPerTradeInr: DEFAULT_NTM_CAPITAL_INR, savedItems: [] };
  }
  try {
    const raw = window.localStorage.getItem(NTM_STORAGE_KEY);
    if (!raw) return { capitalPerTradeInr: DEFAULT_NTM_CAPITAL_INR, savedItems: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedNtmStore>;
    const cap = Number(parsed?.capitalPerTradeInr);
    const capitalPerTradeInr =
      Number.isFinite(cap) && cap >= 10_000 && cap <= 50_000_000
        ? Math.round(cap)
        : DEFAULT_NTM_CAPITAL_INR;
    const savedItems = Array.isArray(parsed?.savedItems)
      ? parsed.savedItems.map((it) => normalizePersistedItem(it))
      : [];
    return { capitalPerTradeInr, savedItems };
  } catch {
    return { capitalPerTradeInr: DEFAULT_NTM_CAPITAL_INR, savedItems: [] };
  }
}

function writeStore(store: PersistedNtmStore): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NTM_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadNtmCapitalCap(): number {
  return readStore().capitalPerTradeInr;
}

export function saveNtmCapitalCap(capitalPerTradeInr: number): void {
  const sanitized =
    Number.isFinite(capitalPerTradeInr) && capitalPerTradeInr >= 10_000
      ? Math.min(50_000_000, Math.round(capitalPerTradeInr))
      : DEFAULT_NTM_CAPITAL_INR;
  const current = readStore();
  writeStore({ ...current, capitalPerTradeInr: sanitized });
}

export function loadSavedNoticeItems90d(): NoticeToMeetingItem[] {
  const current = readStore();
  const pruned = mergeAndPruneNoticeItems90d(current.savedItems ?? [], []);
  return pruned;
}

export function mergeAndSaveNoticeItems90d(
  freshItems: NoticeToMeetingItem[],
  blockedItems: NoticeToMeetingItem[] = []
): NoticeToMeetingItem[] {
  const current = readStore();
  const merged = mergeAndPruneNoticeItems90d(
    current.savedItems ?? [],
    freshItems,
    getIstNowParts().dateIso,
    new Date().toISOString(),
    blockedItems
  );
  writeStore({ ...current, savedItems: merged });
  return merged;
}

export async function fetchNoticeToMeetingData(options?: {
  forceRefresh?: boolean;
  apiBaseUrl?: string;
}): Promise<NoticeToMeetingResponse> {
  const base = resolveBackendApiBase(options?.apiBaseUrl);
  const query = options?.forceRefresh ? '?refresh=1' : '';
  const url = `${base}/api/events/notice-to-meeting${query}`;

  const res = await authFetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    if (contentType.includes('application/json')) {
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) errText = body.error;
      } catch {
        // fallback to status
      }
    }
    throw new Error(errText);
  }

  if (!contentType.includes('application/json')) {
    throw new Error('Server returned non-JSON response. Please retry in a moment.');
  }

  return (await res.json()) as NoticeToMeetingResponse;
}

export interface IstNowParts {
  dateIso: string; // YYYY-MM-DD
  hours: number;
  minutes: number;
  minutesOfDay: number;
  timeLabel: string; // e.g., "09:16 AM IST"
  isWeekday: boolean;
}

export function getIstNowParts(now: Date = new Date()): IstNowParts {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(now);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const year = map.year || '2026';
  const month = map.month || '01';
  const day = map.day || '01';
  const rawHour = Number(map.hour ?? '0');
  const hours = rawHour === 24 ? 0 : rawHour;
  const minutes = Number(map.minute ?? '0');
  const weekday = (map.weekday || '').toLowerCase();
  const isWeekday = !weekday.startsWith('sat') && !weekday.startsWith('sun');

  const ampm = hours >= 12 ? 'PM' : 'AM';
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  const timeLabel = `${String(h12).padStart(2, '0')}:${String(minutes).padStart(2, '0')} ${ampm} IST`;

  return {
    dateIso: `${year}-${month}-${day}`,
    hours,
    minutes,
    minutesOfDay: hours * 60 + minutes,
    timeLabel,
    isWeekday,
  };
}

export interface DailyNoticeAlertsSummary {
  ist: IstNowParts;
  /** 08:55 AM IST checkpoint: stocks scheduled to enter today @ 09:15 AM (Max +8% vs Closing) */
  entriesToday: NoticeToMeetingItem[];
  freshBuyReadyToday: NoticeToMeetingItem[];
  upcomingBuyReady: NoticeToMeetingItem[];
  is0855WindowActive: boolean;
  /** 09:16 AM IST checkpoint: stocks opening > +8% today moved to Watch Only (No Entry) */
  watchOnlyToday: NoticeToMeetingItem[];
  is0916WindowActive: boolean;
  /** 03:00 PM IST checkpoint: active trades whose effective exit trading day is TODAY -> Exit @ 03:15 PM IST */
  exitsToday1515: NoticeToMeetingItem[];
  is1500WindowActive: boolean;
}

export function computeDailyNoticeAlerts(
  items: NoticeToMeetingItem[],
  now: Date = new Date()
): DailyNoticeAlertsSummary {
  const ist = getIstNowParts(now);
  const today = ist.dateIso;

  const entriesToday = items.filter(
    (it) =>
      it.entryDate === today &&
      (it.status === 'BUY_READY' || it.status === 'ACTIVE' || it.status === 'EXIT_TODAY_1515')
  );
  const freshBuyReadyToday = items.filter(
    (it) => it.entryDate === today && it.status === 'BUY_READY'
  );
  const upcomingBuyReady = items.filter(
    (it) => it.entryDate > today && it.status === 'BUY_READY'
  );
  const watchOnlyToday = items.filter(
    (it) => it.entryDate === today && it.status === 'WATCH_ONLY'
  );
  const exitsToday1515 = items.filter(
    (it) => (it.effectiveExitDate || it.meetingDate) === today && it.status === 'EXIT_TODAY_1515'
  );

  // 08:00 AM to 09:20 AM IST: highlight today's 09:15 AM fresh entries (Max +8% vs Closing)
  const is0855WindowActive =
    ist.isWeekday && ist.minutesOfDay >= 8 * 60 && ist.minutesOfDay < 9 * 60 + 20;

  // 09:16 AM to 10:30 AM IST: post-open >+8% Watch Only check
  const is0916WindowActive =
    ist.isWeekday && ist.minutesOfDay >= 9 * 60 + 16 && ist.minutesOfDay < 10 * 60 + 30;

  // 03:00 PM to 03:20 PM IST: mandatory meeting-day exit at 03:15 PM IST
  const is1500WindowActive =
    ist.isWeekday && ist.minutesOfDay >= 15 * 60 && ist.minutesOfDay <= 15 * 60 + 20;

  return {
    ist,
    entriesToday,
    freshBuyReadyToday,
    upcomingBuyReady,
    is0855WindowActive,
    watchOnlyToday,
    is0916WindowActive,
    exitsToday1515,
    is1500WindowActive,
  };
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatShortDayMonth(isoDate: string | null | undefined): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return '—';
  const monthIdx = Number(isoDate.slice(5, 7)) - 1;
  const day = Number(isoDate.slice(8, 10));
  const mon = SHORT_MONTHS[monthIdx];
  if (!mon || !Number.isFinite(day)) return isoDate;
  return `${day} ${mon}`;
}

export function formatInr(amount: number): string {
  if (!Number.isFinite(amount)) return '₹0';
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function formatPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '—';
  return `₹${value.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatSignedPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function computeOrderQty(
  capitalInr: number,
  referencePrice: number | null | undefined
): number | null {
  if (
    !Number.isFinite(capitalInr) ||
    capitalInr <= 0 ||
    referencePrice == null ||
    !Number.isFinite(referencePrice) ||
    referencePrice <= 0
  ) {
    return null;
  }
  const qty = Math.floor(capitalInr / referencePrice);
  return qty > 0 ? qty : null;
}
