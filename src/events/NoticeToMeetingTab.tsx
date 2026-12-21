import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  NoticeToMeetingEventType,
  NoticeToMeetingItem,
  NoticeToMeetingResponse,
  NoticeToMeetingStatus,
} from './noticeToMeetingTypes';
import {
  NTM_CAPITAL_PRESETS,
  NTM_RETENTION_DAYS,
  computeDailyNoticeAlerts,
  computeHardSlPrice,
  computeMaxEntryLimitPrice,
  computeOrderQty,
  fetchNoticeToMeetingData,
  formatInr,
  formatPrice,
  formatShortDayMonth,
  formatSignedPct,
  loadNtmCapitalCap,
  loadSavedNoticeItems90d,
  mergeAndSaveNoticeItems90d,
  saveNtmCapitalCap,
} from './noticeToMeetingClient';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';
import { toSafeHttpUrl } from '../utils/safeHelpers';

interface NoticeToMeetingTabProps {
  remoteApiBaseUrl?: string;
  onOpenDeepResearch?: (symbol: string) => void;
}

type NoticeTabFilter =
  | 'LIVE'
  | 'BUY_READY'
  | 'ACTIVE_HOLDING'
  | 'WATCH_ONLY'
  | 'EXITED'
  | 'ALL';

type EventFilter = 'ALL' | NoticeToMeetingEventType;

function isActiveTradeStatus(status: NoticeToMeetingStatus): boolean {
  return status === 'BUY_READY' || status === 'ACTIVE' || status === 'EXIT_TODAY_1515';
}

function isLiveNoticeItem(it: NoticeToMeetingItem, todayIso: string): boolean {
  if (isActiveTradeStatus(it.status)) return true;
  if (it.status === 'WATCH_ONLY') {
    return !it.meetingDate || todayIso <= it.meetingDate;
  }
  return false;
}

function renderNoticeStatusBadge(status: NoticeToMeetingStatus): React.ReactNode {
  switch (status) {
    case 'EXIT_TODAY_1515':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-600 text-white px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
          <span>EXIT 3:15 PM</span>
        </span>
      );
    case 'BUY_READY':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-blue-700 text-white px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
          <ShieldCheck className="w-3 h-3" />
          <span>BUY READY</span>
        </span>
      );
    case 'ACTIVE':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
          <span>ACTIVE</span>
        </span>
      );
    case 'WATCH_ONLY':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
          <span>WATCH &gt;+8%</span>
        </span>
      );
    case 'EXITED':
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
          <span>EXITED</span>
        </span>
      );
  }
}

function getNoticePriceTag(it: NoticeToMeetingItem): string {
  if (it.noticePriceSource === 'INTRADAY_TIME' && it.noticeTimeLabel) {
    return it.noticeTimeLabel.replace(/\s*IST$/i, '');
  }
  if (it.noticePriceSource === 'PREV_CLOSE') return 'Prev Close';
  return 'Close';
}

export const NoticeToMeetingTab: React.FC<NoticeToMeetingTabProps> = ({
  remoteApiBaseUrl,
  onOpenDeepResearch,
}) => {
  const initialSavedRef = useRef<NoticeToMeetingItem[] | null>(null);
  if (initialSavedRef.current === null) {
    initialSavedRef.current = loadSavedNoticeItems90d();
  }
  const [persistedItems, setPersistedItems] = useState<NoticeToMeetingItem[]>(
    () => initialSavedRef.current ?? []
  );
  const [data, setData] = useState<NoticeToMeetingResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(
    () => (initialSavedRef.current ?? []).length === 0
  );
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const hasAnyItemsRef = useRef<boolean>((initialSavedRef.current ?? []).length > 0);
  hasAnyItemsRef.current = persistedItems.length > 0 || data !== null;

  const [capitalCap, setCapitalCap] = useState<number>(() => loadNtmCapitalCap());
  const [customCapInput, setCustomCapInput] = useState<string>(() =>
    String(loadNtmCapitalCap())
  );
  const [showCapitalControls, setShowCapitalControls] = useState<boolean>(false);
  const [statusFilter, setStatusFilter] = useState<NoticeTabFilter>('LIVE');
  const [eventFilter, setEventFilter] = useState<EventFilter>('ALL');
  const [showSafetyBlocked, setShowSafetyBlocked] = useState<boolean>(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  // Live IST ticker updated every 30 seconds for 08:55 / 09:16 / 15:00 checkpoints
  const [nowDate, setNowDate] = useState<Date>(() => new Date());
  const triggeredCheckpointsRef = useRef<Set<string>>(new Set());

  const applyServerResponse = useCallback((res: NoticeToMeetingResponse) => {
    setData(res);
    const merged90d = mergeAndSaveNoticeItems90d(
      res.items ?? [],
      res.safetyBlockedItems ?? []
    );
    setPersistedItems(merged90d);
  }, []);

  const loadFeed = useCallback(
    async (forceRefresh: boolean) => {
      if (forceRefresh) {
        setIsRefreshing(true);
      } else if (!hasAnyItemsRef.current) {
        setIsLoading(true);
      }
      setErrorMessage(null);
      try {
        const res = await fetchNoticeToMeetingData({
          forceRefresh,
          apiBaseUrl: remoteApiBaseUrl,
        });
        applyServerResponse(res);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Notice-to-Meeting feed load nahi ho paya.';
        setErrorMessage(msg);
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [remoteApiBaseUrl, applyServerResponse]
  );

  // Initial fetch + 3-minute visible auto-refresh
  useEffect(() => {
    void loadFeed(false);

    const pollId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadFeed(false);
      }
    }, 3 * 60_000);

    return () => {
      window.clearInterval(pollId);
    };
  }, [loadFeed]);

  // 30s IST clock tick (only while visible) + instant catch-up on resume for 08:55, 09:16, 15:00, 15:16 IST
  useEffect(() => {
    const checkIstCheckpoints = () => {
      if (document.visibilityState !== 'visible') return;
      const current = new Date();
      setNowDate(current);
      const summary = computeDailyNoticeAlerts(persistedItems, current);
      const { dateIso, minutesOfDay, isWeekday } = summary.ist;
      if (!isWeekday) return;

      const triggerOnce = (tag: string) => {
        const key = `${dateIso}_${tag}`;
        if (triggeredCheckpointsRef.current.has(key)) return;
        triggeredCheckpointsRef.current.add(key);
        void loadFeed(true);
      };

      if (minutesOfDay >= 8 * 60 + 55 && minutesOfDay <= 8 * 60 + 57) {
        triggerOnce('0855');
      }
      if (minutesOfDay >= 9 * 60 + 16 && minutesOfDay <= 9 * 60 + 18) {
        triggerOnce('0916');
      }
      if (minutesOfDay >= 15 * 60 && minutesOfDay <= 15 * 60 + 2) {
        triggerOnce('1500');
      }
      if (minutesOfDay >= 15 * 60 + 16 && minutesOfDay <= 15 * 60 + 18) {
        triggerOnce('1516');
      }
    };

    const tickId = window.setInterval(checkIstCheckpoints, 30_000);
    const handleVisibilityResume = () => {
      if (document.visibilityState === 'visible') {
        checkIstCheckpoints();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityResume);

    return () => {
      window.clearInterval(tickId);
      document.removeEventListener('visibilitychange', handleVisibilityResume);
    };
  }, [persistedItems, loadFeed]);

  const handleCapitalChange = (nextVal: number) => {
    if (!Number.isFinite(nextVal) || nextVal < 10_000) return;
    const clamped = Math.min(50_000_000, Math.round(nextVal));
    setCapitalCap(clamped);
    setCustomCapInput(String(clamped));
    saveNtmCapitalCap(clamped);
  };

  const items = persistedItems;
  const safetyBlockedItems = useMemo(() => data?.safetyBlockedItems ?? [], [data]);

  const alerts = useMemo(
    () => computeDailyNoticeAlerts(items, nowDate),
    [items, nowDate]
  );

  const selectedItem = useMemo(
    () => items.find((it) => it.id === selectedItemId) ?? null,
    [items, selectedItemId]
  );

  useBodyScrollLock(Boolean(selectedItem));

  useEffect(() => {
    if (!selectedItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedItemId(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedItem]);

  const statusCounts = useMemo(() => {
    const todayIso = alerts.ist.dateIso;
    let live = 0;
    let buyReady = 0;
    let active = 0;
    let exitToday = 0;
    let watchOnly = 0;
    let exited = 0;
    for (const it of items) {
      if (isLiveNoticeItem(it, todayIso)) {
        live += 1;
      }
      if (it.status === 'BUY_READY') {
        buyReady += 1;
      } else if (it.status === 'ACTIVE') {
        active += 1;
      } else if (it.status === 'EXIT_TODAY_1515') {
        exitToday += 1;
      } else if (it.status === 'WATCH_ONLY') {
        watchOnly += 1;
      } else if (it.status === 'EXITED') {
        exited += 1;
      }
    }
    return {
      ALL: items.length,
      LIVE: live,
      BUY_READY: buyReady,
      ACTIVE: active,
      EXIT_TODAY_1515: exitToday,
      ACTIVE_HOLDING: active + exitToday,
      WATCH_ONLY: watchOnly,
      EXITED: exited,
    };
  }, [items, alerts.ist.dateIso]);

  const filteredItems = useMemo(() => {
    const todayIso = alerts.ist.dateIso;
    return items.filter((it) => {
      if (eventFilter !== 'ALL' && it.eventType !== eventFilter) return false;
      switch (statusFilter) {
        case 'LIVE':
          return isLiveNoticeItem(it, todayIso);
        case 'BUY_READY':
          return it.status === 'BUY_READY';
        case 'ACTIVE_HOLDING':
          return it.status === 'ACTIVE' || it.status === 'EXIT_TODAY_1515';
        case 'WATCH_ONLY':
          return it.status === 'WATCH_ONLY';
        case 'EXITED':
          return it.status === 'EXITED';
        case 'ALL':
        default:
          return true;
      }
    });
  }, [items, statusFilter, eventFilter, alerts.ist.dateIso]);

  const renderNoticeCard = (it: NoticeToMeetingItem) => {
    const closeBase = it.noticeClose;
    const anchorForCalc = closeBase ?? it.noticePrice;
    const maxBuyLimit =
      it.maxEntryLimitPrice ?? computeMaxEntryLimitPrice(anchorForCalc);
    const refPriceForQty = it.entryPrice ?? maxBuyLimit ?? anchorForCalc;
    const qty = computeOrderQty(capitalCap, refPriceForQty);
    const isWatchOnly = it.status === 'WATCH_ONLY';
    const isExitToday = it.status === 'EXIT_TODAY_1515';
    const isExited = it.status === 'EXITED';

    const estSlFromClose =
      !isWatchOnly && it.slPrice == null && anchorForCalc != null
        ? computeHardSlPrice(anchorForCalc)
        : null;
    const isEstimatedSl = it.entryPrice == null;
    const displaySl = isWatchOnly ? null : (it.slPrice ?? estSlFromClose);

    const scheduledExitDate = it.effectiveExitDate || it.meetingDate;
    const showLiveInHero =
      it.liveLtp != null &&
      (it.status === 'ACTIVE' ||
        isExitToday ||
        isWatchOnly ||
        (it.status === 'BUY_READY' && closeBase == null));

    const heroLabel = isExited
      ? 'Exit'
      : showLiveInHero
        ? 'LIVE'
        : it.entryPrice != null
          ? 'Open'
          : closeBase != null
            ? 'Close'
            : 'Notice';
    const heroPrice = isExited
      ? (it.exitPrice ?? it.liveLtp ?? it.entryPrice ?? anchorForCalc)
      : showLiveInHero
        ? it.liveLtp
        : (it.entryPrice ?? closeBase ?? anchorForCalc);

    const heroMovePct = isWatchOnly
      ? it.entryGapPct
      : it.returnPct != null
        ? it.returnPct
        : it.entryGapPct;
    const hasHeroMove = heroMovePct != null && Number.isFinite(heroMovePct);
    const isHeroMovePositive = (heroMovePct ?? 0) >= 0;

    const exitDateLabel = isWatchOnly
      ? `Until ${formatShortDayMonth(it.meetingDate)}`
      : it.exitReasonTag === 'SL_HIT_5PCT' && it.exitDate
        ? `${formatShortDayMonth(it.exitDate)} (Intraday SL)`
        : `${formatShortDayMonth(scheduledExitDate)} · 03:15 PM`;

    const safeFilingUrl = toSafeHttpUrl(it.sourceUrl);

    return (
      <article
        key={it.id}
        className={`rounded-xl bg-white dark:bg-[#131A26] border transition-all p-2.5 sm:p-3 flex flex-col justify-between gap-2 shadow-2xs ${
          isExitToday
            ? 'border-amber-300 dark:border-amber-800/80 hover:border-amber-500'
            : isWatchOnly
              ? 'border-amber-200 dark:border-amber-900/60 hover:border-amber-400'
              : 'border-slate-200 dark:border-slate-800 hover:border-blue-400/80 dark:hover:border-blue-700'
        }`}
      >
        <button
          type="button"
          onClick={() => setSelectedItemId(it.id)}
          className="w-full text-left space-y-1.5 group focus-visible:outline-2 focus-visible:outline-blue-600 rounded-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                  {it.symbol}
                </h2>
                {renderNoticeStatusBadge(it.status)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {it.companyName} · {it.source}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                <span className="text-[11px] font-extrabold text-blue-700 dark:text-blue-400">
                  {it.eventShortLabel}
                </span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  {it.tradingDaysNoticeToMeeting}T to Meeting
                </span>
                {qty != null && !isWatchOnly && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                      {qty.toLocaleString('en-IN')} Qty
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="text-right shrink-0 tabular-nums">
              <div className="text-[9.5px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500 leading-none">
                {heroLabel}
              </div>
              <div className="mt-0.5 text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display leading-tight">
                {formatPrice(heroPrice)}
              </div>
              {hasHeroMove ? (
                <div
                  title={
                    isWatchOnly
                      ? 'Opening Gap vs Closing Price'
                      : it.returnPct != null
                        ? 'Trade Return vs 09:15 Open'
                        : 'Opening Gap vs Closing Price'
                  }
                  className={`mt-0.5 inline-flex items-center justify-end gap-0.5 text-xs font-bold ${
                    isWatchOnly
                      ? 'text-amber-700 dark:text-amber-400'
                      : isHeroMovePositive
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {isHeroMovePositive ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : (
                    <TrendingDown className="w-3.5 h-3.5" />
                  )}
                  <span>{formatSignedPct(heroMovePct)}</span>
                </div>
              ) : maxBuyLimit != null ? (
                <div className="mt-0.5 text-[10.5px] font-semibold text-blue-700 dark:text-blue-400">
                  Max {formatPrice(maxBuyLimit)}
                </div>
              ) : null}
            </div>
          </div>

          <div
            className={`rounded-lg border px-2 py-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 ${
              isExitToday
                ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200/90 dark:border-amber-900/50'
                : isWatchOnly
                  ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200/80 dark:border-amber-900/50'
                  : 'bg-blue-50/60 dark:bg-blue-950/25 border-blue-100/90 dark:border-blue-900/40'
            }`}
          >
            <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
              <Clock
                className={`w-3 h-3 shrink-0 ${
                  isExitToday
                    ? 'text-amber-600 dark:text-amber-400'
                    : isWatchOnly
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-blue-600 dark:text-blue-400'
                }`}
              />
              <span>
                Notice {formatShortDayMonth(it.noticeDate)}
                {it.noticeTimeLabel ? ` (${it.noticeTimeLabel.replace(/\s*IST$/i, '')})` : ''} → Entry{' '}
                {formatShortDayMonth(it.entryDate)} 9:15
              </span>
            </div>
            <div className="text-[10.5px] font-medium text-slate-600 dark:text-slate-300 tabular-nums">
              Mtg:{' '}
              <span className="text-slate-900 dark:text-white font-semibold">
                {formatShortDayMonth(it.meetingDate)}
              </span>
              <span className="ml-1 text-blue-700 dark:text-blue-400 font-semibold">
                {scheduledExitDate !== it.meetingDate
                  ? `(Exit ${formatShortDayMonth(scheduledExitDate)} 3:15)`
                  : '(3:15 PM)'}
              </span>
            </div>
          </div>
        </button>

        {/* 2x2 Metrics Grid (Exact match to Event Radar / Long Desk) */}
        <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden tabular-nums">
          <div className="px-2 py-1.5 min-w-0">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              {closeBase != null
                ? it.noticePriceSource === 'PREV_CLOSE'
                  ? 'Prev Close'
                  : 'Day Close'
                : `Notice (${getNoticePriceTag(it)})`}
            </div>
            <div className="mt-0.5 text-[12px] font-bold text-slate-900 dark:text-white leading-snug truncate">
              {closeBase != null
                ? formatPrice(closeBase)
                : it.noticePrice != null
                  ? formatPrice(it.noticePrice)
                  : 'Pending Close'}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
              {it.noticePriceSource === 'INTRADAY_TIME' &&
              it.noticePrice != null &&
              it.noticeTimeLabel
                ? `@${it.noticeTimeLabel.replace(/\s*IST$/i, '')}: ${formatPrice(it.noticePrice)}${
                    closeBase == null ? ' · Close 3:30' : ''
                  }`
                : qty != null && !isWatchOnly
                  ? `~${qty.toLocaleString('en-IN')} Qty · ${formatInr(capitalCap)}`
                  : `Cap ${formatInr(capitalCap)}`}
            </div>
          </div>

          <div className="px-2 py-1.5 min-w-0">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              {closeBase == null && it.noticePrice != null
                ? 'Est. Max (+8%)'
                : 'Max Entry (+8%)'}
            </div>
            <div className="mt-0.5 text-[12px] font-bold text-blue-700 dark:text-blue-400 leading-snug truncate">
              {formatPrice(maxBuyLimit)}
            </div>
            <div className="text-[10px] truncate">
              {it.entryPrice != null ? (
                <span className="text-slate-700 dark:text-slate-300 font-semibold">
                  Open {formatPrice(it.entryPrice)}
                  {it.entryGapPct != null ? ` (${formatSignedPct(it.entryGapPct)})` : ''}
                </span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  {closeBase == null
                    ? 'Pending 3:30 Close · >+8% Watch'
                    : 'Awaiting 09:15 Open · >+8% Watch'}
                </span>
              )}
            </div>
          </div>

          <div className="px-2 py-1.5 min-w-0">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Hard SL (-5%)
            </div>
            {isWatchOnly ? (
              <>
                <div className="mt-0.5 text-[12px] font-bold text-amber-700 dark:text-amber-400 leading-snug truncate">
                  Watch Only
                </div>
                <div className="text-[10px] text-amber-700/85 dark:text-amber-400/80 truncate">
                  Opened &gt;+8% · No Entry
                </div>
              </>
            ) : (
              <>
                <div className="mt-0.5 text-[12px] font-bold text-red-600 dark:text-red-400 leading-snug truncate">
                  {displaySl != null
                    ? `${isEstimatedSl ? '~' : ''}${formatPrice(displaySl)}`
                    : '09:15 Open × 0.95'}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {!isEstimatedSl ? '-5.0% vs 09:15 Open' : 'Est. -5% (Locks at 9:15)'}
                </div>
              </>
            )}
          </div>

          <div className="px-2 py-1.5 min-w-0">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              {isWatchOnly
                ? 'Watch Tracking'
                : isExited
                  ? 'Realized Exit'
                  : 'Compulsory Exit'}
            </div>
            <div className="mt-0.5 text-[12px] font-bold text-slate-900 dark:text-white leading-snug truncate">
              {exitDateLabel}
            </div>
            <div className="text-[10px] truncate">
              {isWatchOnly ? (
                <span className="text-amber-700 dark:text-amber-400 font-semibold">
                  {it.liveLtp != null
                    ? `LTP ${formatPrice(it.liveLtp)} · Track Only`
                    : 'No Entry · Mtg 03:15 PM'}
                </span>
              ) : it.exitPrice != null ? (
                <span
                  className={`font-bold ${
                    (it.returnPct ?? 0) >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  Exit {formatPrice(it.exitPrice)}
                  {it.returnPct != null ? ` (${formatSignedPct(it.returnPct)})` : ''}
                </span>
              ) : it.liveLtp != null && isActiveTradeStatus(it.status) ? (
                <span
                  className={`font-semibold ${
                    (it.returnPct ?? 0) >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  LTP {formatPrice(it.liveLtp)}
                  {it.returnPct != null ? ` (${formatSignedPct(it.returnPct)})` : ''}
                </span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  {it.exitReasonTag || 'Mtg Day 03:15 PM IST'}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Card Footer Actions (Exact match to Event Radar / Long Desk) */}
        <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedItemId(it.id)}
            className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[11.5px] font-semibold transition-colors whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Details</span>
            <ChevronRight className="w-3 h-3 opacity-70" />
          </button>

          <div className="flex items-center gap-2.5 shrink-0">
            {safeFilingUrl && (
              <a
                href={safeFilingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-slate-600 dark:text-slate-300 hover:text-blue-700 dark:hover:text-blue-400 hover:underline min-h-[32px] px-1 whitespace-nowrap"
              >
                <span>Filing</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            {onOpenDeepResearch && (
              <button
                type="button"
                onClick={() => onOpenDeepResearch(it.symbol)}
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[32px] px-1 whitespace-nowrap"
              >
                <Search className="w-3 h-3" />
                <span>HD Research</span>
              </button>
            )}
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-3">
      {/* Compact KPI Boxes & Clean Rule Strip */}
      <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3.5 space-y-2">
        {/* Compact 4-Column KPI Row */}
        <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() =>
              setStatusFilter((prev) => (prev === 'BUY_READY' ? 'LIVE' : 'BUY_READY'))
            }
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              statusFilter === 'BUY_READY'
                ? 'border-blue-600/70 bg-blue-50/70 dark:bg-blue-950/35'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Ready Buy
            </div>
            <div className="mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-none">
              {statusCounts.BUY_READY}
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              setStatusFilter((prev) =>
                prev === 'ACTIVE_HOLDING' ? 'LIVE' : 'ACTIVE_HOLDING'
              )
            }
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              statusFilter === 'ACTIVE_HOLDING'
                ? 'border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/35'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Active
            </div>
            <div className="mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-none">
              {statusCounts.ACTIVE_HOLDING}
              {statusCounts.EXIT_TODAY_1515 > 0 && (
                <span className="ml-1 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                  ({statusCounts.EXIT_TODAY_1515})
                </span>
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              setStatusFilter((prev) => (prev === 'WATCH_ONLY' ? 'LIVE' : 'WATCH_ONLY'))
            }
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              statusFilter === 'WATCH_ONLY'
                ? 'border-amber-600/70 bg-amber-50/70 dark:bg-amber-950/35'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Watch &gt;8%
            </div>
            <div
              className={`mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums leading-none ${
                statusCounts.WATCH_ONLY > 0
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {statusCounts.WATCH_ONLY}
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              setStatusFilter((prev) => (prev === 'EXITED' ? 'LIVE' : 'EXITED'))
            }
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              statusFilter === 'EXITED'
                ? 'border-blue-600/60 bg-slate-100 dark:bg-slate-800/80'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Closed
            </div>
            <div className="mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white leading-none">
              {statusCounts.EXITED}
            </div>
          </button>
        </div>

        {/* Clean Organized Limit + Rules + Actions Strip */}
        <div className="rounded-lg bg-slate-50/80 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[11px] tabular-nums">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-200 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>Cap {formatInr(capitalCap)}</span>
            </span>
            <button
              type="button"
              onClick={() => setShowCapitalControls((prev) => !prev)}
              className="font-semibold text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              {showCapitalControls ? 'Done' : 'Edit'}
            </button>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span className="text-slate-500 dark:text-slate-400">
              Max +8% vs Close · SL -5% on Open
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 text-[11px]">
            <span className="text-slate-500 dark:text-slate-400 font-medium hidden sm:inline">
              {alerts.ist.timeLabel}
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span className="text-slate-500 dark:text-slate-400 hidden md:inline">
              {data ? `Scanned ${data.totalScanned} · ` : ''}
              {NTM_RETENTION_DAYS}D {items.length}
            </span>
            <button
              type="button"
              onClick={() => void loadFeed(true)}
              disabled={isRefreshing || isLoading}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-700 dark:hover:text-blue-400 hover:border-blue-400 disabled:opacity-60 whitespace-nowrap transition-colors"
            >
              <RefreshCw
                className={`w-3 h-3 ${
                  isRefreshing
                    ? 'animate-spin text-blue-600 dark:text-blue-400'
                    : 'text-blue-600 dark:text-blue-400'
                }`}
              />
              <span>{isRefreshing ? 'Scanning...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Collapsible Capital & Scan Stats Controls */}
        {showCapitalControls && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  Capital / Trade:
                </span>
                {NTM_CAPITAL_PRESETS.map((preset) => {
                  const active = capitalCap === preset;
                  const label =
                    preset === 50_000
                      ? '₹50K'
                      : preset === 100_000
                        ? '₹1L'
                        : preset === 200_000
                          ? '₹2L'
                          : '₹5L';
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleCapitalChange(preset)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border transition-colors ${
                        active
                          ? 'border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
                <div className="flex items-center gap-1 ml-1">
                  <span className="text-slate-500">₹</span>
                  <input
                    type="number"
                    min={10000}
                    max={50000000}
                    step={10000}
                    value={customCapInput}
                    onChange={(e) => setCustomCapInput(e.target.value)}
                    onBlur={() => {
                      const num = Number(customCapInput);
                      if (Number.isFinite(num) && num >= 10_000) {
                        handleCapitalChange(num);
                      } else {
                        setCustomCapInput(String(capitalCap));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const num = Number(customCapInput);
                        if (Number.isFinite(num) && num >= 10_000) {
                          handleCapitalChange(num);
                        }
                      }
                    }}
                    aria-label="Capital per trade in INR"
                    className="w-24 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold tabular-nums bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              {data && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  &lt;2T Excluded: {data.excludedTimingCount} · Safety Blocked:{' '}
                  {data.excludedSafetyCount}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Row 4: Sub-Tabs + Event Type Filter Dropdown (Exact match to Event Radar) */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <div className="flex items-center gap-1.5 flex-1 sm:flex-none overflow-x-auto">
            <button
              type="button"
              onClick={() => setStatusFilter('LIVE')}
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[32px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                statusFilter === 'LIVE'
                  ? 'bg-blue-700 text-white'
                  : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <span>Live ({statusCounts.LIVE})</span>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter('ALL')}
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[32px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                statusFilter === 'ALL'
                  ? 'bg-blue-700 text-white'
                  : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <span>All ({statusCounts.ALL})</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value as EventFilter)}
              aria-label="Filter Notice by Event Type"
              className="h-[32px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-700 dark:text-slate-200"
            >
              <option value="ALL">All Types</option>
              <option value="BONUS_ISSUE">Bonus</option>
              <option value="BUYBACK">Buyback</option>
              <option value="STOCK_SPLIT">Split</option>
            </select>
          </div>
        </div>
      </section>

      {/* Compact Daily IST Alerts Strip (08:55 AM / 09:16 AM / 03:00 PM IST) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        <div
          className={`rounded-xl border px-3 py-2 transition-colors ${
            alerts.is0855WindowActive || alerts.freshBuyReadyToday.length > 0
              ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800/70'
              : 'bg-white dark:bg-[#131A26] border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-blue-700 dark:text-blue-400">
            <span className="inline-flex items-center gap-1.5">
              <BellRing className="w-3.5 h-3.5" />
              <span>08:55 AM · Max +8% Buy</span>
            </span>
            <span className="tabular-nums text-slate-700 dark:text-slate-200">
              {alerts.entriesToday.length}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 truncate">
            {alerts.entriesToday.length > 0
              ? alerts.entriesToday
                  .map((x) => {
                    const lim =
                      x.maxEntryLimitPrice ??
                      computeMaxEntryLimitPrice(x.noticeClose ?? x.noticePrice);
                    return lim != null ? `${x.symbol} (${formatPrice(lim)})` : x.symbol;
                  })
                  .join(' · ')
              : alerts.upcomingBuyReady.length > 0
                ? `Next (${formatShortDayMonth(alerts.upcomingBuyReady[0].entryDate)} 9:15): ${alerts.upcomingBuyReady
                    .map((x) => {
                      const lim =
                        x.maxEntryLimitPrice ??
                        computeMaxEntryLimitPrice(x.noticeClose ?? x.noticePrice);
                      return lim != null ? `${x.symbol} (Max ${formatPrice(lim)})` : x.symbol;
                    })
                    .join(' · ')}`
                : 'Aaj 09:15 AM ke liye koi fresh entry nahi.'}
          </div>
        </div>

        <div
          className={`rounded-xl border px-3 py-2 transition-colors ${
            alerts.watchOnlyToday.length > 0 || alerts.is0916WindowActive
              ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70'
              : 'bg-white dark:bg-[#131A26] border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-amber-700 dark:text-amber-400">
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>09:16 AM · &gt;+8% Watch Only</span>
            </span>
            <span className="tabular-nums text-slate-700 dark:text-slate-200">
              {alerts.watchOnlyToday.length}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 truncate">
            {alerts.watchOnlyToday.length > 0
              ? `Watch (>+8%): ${alerts.watchOnlyToday.map((x) => x.symbol).join(' · ')}`
              : 'Aaj koi stock >+8% gap se watch-only nahi hua.'}
          </div>
        </div>

        <div
          className={`rounded-xl border px-3 py-2 transition-colors ${
            alerts.exitsToday1515.length > 0
              ? alerts.is1500WindowActive
                ? 'bg-rose-100/80 dark:bg-rose-950/50 border-rose-300 dark:border-rose-700'
                : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/70'
              : 'bg-white dark:bg-[#131A26] border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-rose-700 dark:text-rose-400">
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="w-3.5 h-3.5" />
              <span>03:00 PM · Exit 03:15 PM</span>
            </span>
            <span className="tabular-nums text-slate-700 dark:text-slate-200">
              {alerts.exitsToday1515.length}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 truncate">
            {alerts.exitsToday1515.length > 0
              ? `Exit TODAY: ${alerts.exitsToday1515.map((x) => x.symbol).join(' · ')}`
              : 'Aaj kisi active trade ka meeting exit nahi hai.'}
          </div>
        </div>
      </div>

      {/* Error State */}
      {errorMessage && (
        <div className="rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/40 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between gap-2">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void loadFeed(true)}
            className="font-bold underline shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main 2-Column Card Grid (Matches Event Radar & Long/Swing Desk) */}
      {isLoading && items.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <RefreshCw className="w-6 h-6 animate-spin text-blue-600 dark:text-blue-400 mx-auto" />
          <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
            Scanning live NSE &amp; BSE Board Meetings (Bonus, Buyback, Split)...
          </p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-1.5">
          <div className="text-base font-semibold text-slate-900 dark:text-white">
            {items.length === 0
              ? 'No qualifying Notice → Meeting trades right now.'
              : 'No trades match this filter right now.'}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Only Bonus, Buyback &amp; Split board intimations with ≥ 2 trading days to Meeting Date and passing ASM/GSM/T2T/&lt;10% band safety checks appear here.
          </p>
          {statusFilter !== 'ALL' && items.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setStatusFilter('ALL')}
                className="inline-flex items-center px-3 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold"
              >
                Show All ({items.length})
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {filteredItems.map(renderNoticeCard)}
        </div>
      )}

      {/* Bottom Collapsed Safety Gate Excluded Drawer (Exact match to Event Radar) */}
      {safetyBlockedItems.length > 0 && (
        <section className="pt-1 space-y-2">
          <button
            type="button"
            onClick={() => setShowSafetyBlocked((prev) => !prev)}
            aria-expanded={showSafetyBlocked}
            className="w-full rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 transition-colors"
          >
            <span className="inline-flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                {showSafetyBlocked ? 'Hide' : 'Show'} Safety Gate Excluded (
                {safetyBlockedItems.length} stock
                {safetyBlockedItems.length === 1 ? '' : 's'} · ASM/GSM, T2T or &lt;10% Band)
              </span>
            </span>
            {showSafetyBlocked ? (
              <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
            )}
          </button>

          {showSafetyBlocked && (
            <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/70 overflow-hidden">
              {safetyBlockedItems.map((blk) => (
                <div
                  key={blk.id}
                  className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {blk.symbol}
                    </span>
                    <span className="text-slate-400 dark:text-slate-600">·</span>
                    <span className="font-semibold text-blue-700 dark:text-blue-400">
                      {blk.eventShortLabel}
                    </span>
                    <span className="text-slate-400 dark:text-slate-600">·</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {formatShortDayMonth(blk.noticeDate)}
                      {blk.noticeTimeLabel ? ` (${blk.noticeTimeLabel.replace(/\s*IST$/i, '')})` : ''}{' '}
                      → Mtg {formatShortDayMonth(blk.meetingDate)}
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                    {blk.safetyBlockReason || 'Safety Gate Blocked'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Detail Modal — Exact Match to Event Radar / Long Desk Sheet */}
      {selectedItem &&
        (() => {
          const it = selectedItem;
          const closeBase = it.noticeClose;
          const anchorForCalc = closeBase ?? it.noticePrice;
          const maxBuyLimit =
            it.maxEntryLimitPrice ?? computeMaxEntryLimitPrice(anchorForCalc);
          const refPriceForQty = it.entryPrice ?? maxBuyLimit ?? anchorForCalc;
          const qty = computeOrderQty(capitalCap, refPriceForQty);
          const isWatchOnly = it.status === 'WATCH_ONLY';
          const estSl =
            !isWatchOnly && it.slPrice == null && anchorForCalc != null
              ? computeHardSlPrice(anchorForCalc)
              : null;
          const displaySl = isWatchOnly ? null : (it.slPrice ?? estSl);
          const safeUrl = toSafeHttpUrl(it.sourceUrl);
          const scheduledExitDate = it.effectiveExitDate || it.meetingDate;
          const showLiveModalHero =
            it.liveLtp != null &&
            (it.status === 'ACTIVE' ||
              it.status === 'EXIT_TODAY_1515' ||
              isWatchOnly ||
              (it.status === 'BUY_READY' && closeBase == null));
          const modalHeroLabel =
            it.status === 'EXITED'
              ? 'Exit Price'
              : showLiveModalHero
                ? 'Live Price'
                : it.entryPrice != null
                  ? '09:15 Open Price'
                  : closeBase != null
                    ? 'Session Closing Price'
                    : 'Notice Reference Price';
          const heroPrice =
            it.status === 'EXITED'
              ? (it.exitPrice ?? it.liveLtp ?? it.entryPrice ?? anchorForCalc)
              : showLiveModalHero
                ? it.liveLtp
                : (it.entryPrice ?? closeBase ?? anchorForCalc);

          return (
            <div
              className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
              role="dialog"
              aria-modal="true"
              aria-label={`${it.symbol} Notice to Meeting Details`}
            >
              <button
                type="button"
                aria-label="Close details"
                onClick={() => setSelectedItemId(null)}
                className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 md:backdrop-blur-[2px] touch-none"
              />

              <div className="relative z-10 w-full sm:max-w-2xl max-h-[90vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden overscroll-contain">
                <div className="flex-1 overflow-y-auto overscroll-contain">
                  <div className="sticky top-0 z-10 bg-white dark:bg-[#131A26] px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white font-display">
                          {it.symbol}
                        </h2>
                        {renderNoticeStatusBadge(it.status)}
                        <span className="text-xs font-extrabold text-blue-700 dark:text-blue-400">
                          {it.eventShortLabel}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {it.companyName} · {it.source}
                        {it.scripCode ? ` · ${it.scripCode}` : ''}
                        {it.priceBandPct ? ` · ${it.priceBandPct}% Band` : ''}
                      </div>
                      <div className="pt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                          <span>
                            Notice: {formatShortDayMonth(it.noticeDate)}
                            {it.noticeTimeLabel ? ` (${it.noticeTimeLabel})` : ''}
                          </span>
                        </span>
                        <span>→</span>
                        <span>
                          Meeting: {formatShortDayMonth(it.meetingDate)} ({it.tradingDaysNoticeToMeeting}T)
                          {scheduledExitDate !== it.meetingDate
                            ? ` · Exit ${formatShortDayMonth(scheduledExitDate)} 3:15 PM`
                            : ''}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedItemId(null)}
                      aria-label="Close"
                      className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="px-4 sm:px-5 py-4 space-y-3.5">
                    {/* Price & Return Summary Box */}
                    <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70 dark:border-slate-800">
                        <div>
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {modalHeroLabel}
                          </div>
                          <div className="text-xl font-extrabold text-slate-900 dark:text-white font-display tabular-nums">
                            {formatPrice(heroPrice)}
                          </div>
                        </div>

                        <div className="text-right tabular-nums">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {isWatchOnly
                              ? 'Opening Gap vs Close'
                              : it.returnPct != null
                                ? 'Trade Return'
                                : 'Opening Gap vs Close'}
                          </div>
                          <div
                            className={`text-base font-extrabold ${
                              isWatchOnly
                                ? 'text-amber-700 dark:text-amber-400'
                                : (it.returnPct ?? it.entryGapPct ?? 0) >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {isWatchOnly
                              ? formatSignedPct(it.entryGapPct)
                              : it.returnPct != null
                                ? formatSignedPct(it.returnPct)
                                : it.entryGapPct != null
                                  ? formatSignedPct(it.entryGapPct)
                                  : 'Pending Open'}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            {closeBase != null ? 'Close / Notice' : 'Notice Price'}
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-slate-900 dark:text-white">
                            {closeBase != null
                              ? formatPrice(closeBase)
                              : formatPrice(it.noticePrice)}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                            {it.noticePriceSource === 'INTRADAY_TIME' && it.noticePrice != null
                              ? `@${getNoticePriceTag(it)}: ${formatPrice(it.noticePrice)}`
                              : getNoticePriceTag(it)}
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            {closeBase == null && it.noticePrice != null
                              ? 'Est. Max (+8%)'
                              : 'Max Entry (+8%)'}
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-blue-700 dark:text-blue-400">
                            {formatPrice(maxBuyLimit)}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                            {it.entryPrice != null
                              ? `Open ${formatPrice(it.entryPrice)}`
                              : `${formatShortDayMonth(it.entryDate)} · 09:15 AM`}
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            Hard SL (-5%)
                          </div>
                          <div
                            className={`mt-0.5 text-[12.5px] font-bold ${
                              isWatchOnly
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {isWatchOnly
                              ? 'Watch Only'
                              : displaySl != null
                                ? formatPrice(displaySl)
                                : '09:15 Open × 0.95'}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                            {isWatchOnly
                              ? 'Opened >+8% · No Entry'
                              : it.entryPrice != null
                                ? '-5.0% vs 09:15 Open'
                                : 'Est. -5% on Close'}
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            Position Size
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-slate-900 dark:text-white">
                            {qty != null && !isWatchOnly
                              ? `${qty.toLocaleString('en-IN')} Qty`
                              : '0 Qty (Watch)'}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500">
                            Cap {formatInr(capitalCap)}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Exchange Intimation Headline */}
                    {it.headline && (
                      <div className="rounded-2xl bg-white dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          Exchange Board Meeting Intimation
                        </div>
                        <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                          {it.headline}
                        </p>
                      </div>
                    )}

                    {/* Execution Checklist */}
                    <div className="rounded-2xl bg-white dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <div className="font-semibold text-slate-900 dark:text-white">
                        Execution Discipline
                      </div>
                      <ul className="list-disc pl-4 space-y-1">
                        <li>
                          Max Entry ceiling is{' '}
                          <strong className="text-slate-900 dark:text-white">
                            {formatPrice(maxBuyLimit)} (+8.0% above Day Close)
                          </strong>
                          . Practical entry fills at next morning 09:15 AM Open up to +8.0%. If 09:15 AM Open exceeds +8.0%, no trade is taken (Watch Only).
                        </li>
                        <li>
                          Hard SL{' '}
                          <strong className="text-red-600 dark:text-red-400">
                            ({displaySl != null ? formatPrice(displaySl) : '09:15 Open × 0.95'})
                          </strong>{' '}
                          locks strictly at <strong>-5.0% below actual 09:15 AM Open</strong> (the practical gap-up entry price).
                        </li>
                        <li>
                          If SL holds, compulsory exit on Board Meeting day (
                          <strong className="text-slate-900 dark:text-white">
                            {formatShortDayMonth(it.meetingDate)}
                          </strong>
                          ) at <strong className="text-slate-900 dark:text-white">03:15 PM IST</strong>. Closed &amp; watch-only logs stay saved for {NTM_RETENTION_DAYS} days.
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>

                {/* Sticky Modal Footer */}
                <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] flex flex-wrap items-center justify-between gap-2">
                  {safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <span>Official Filing PDF</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <span className="text-[11px] text-slate-400">
                      90D Notice Ledger Auto-Synced
                    </span>
                  )}

                  {onOpenDeepResearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedItemId(null);
                        onOpenDeepResearch(it.symbol);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>HD Research</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
    </div>
  );
};
