import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  BookmarkCheck,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Info,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  CorporateEventType,
  EvaluatedEventTrade,
  EventV2DecisionJson,
  StrategyConfig,
} from './types';
import { formatInr, formatPct, formatPrice } from './engine';
import {
  buildClosedSavedLedgerEntry,
  evaluateRadarItem,
  filterActionableMainViewItems,
  getTodayIso,
  isActionableBuySetup,
  isFilteredOrSkippedSetup,
  mergeClosedSavedLedgerEntries,
} from './radarEngine';
import type {
  ClosedSavedEventLedgerEntry,
  EvaluatedRadarItem,
  FutureRadarItem,
  RadarBucket,
} from './radarTypes';
import type { PlannerLang } from './ScreenerCalculator';
import type { EventMarketRegimeSnapshot } from './liveQuoteSync';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';
import { toSafeHttpUrl } from '../utils/safeHelpers';
import {
  AddEditUpcomingEventModal,
  AiFilingAuditModal,
  MarkBoughtModal,
  MarkExitedModal,
} from './FutureEventModals';

interface FutureTradeRadarProps {
  items: FutureRadarItem[];
  savedLedgerEntries?: ClosedSavedEventLedgerEntry[];
  config: StrategyConfig;
  lang: PlannerLang;
  marketRegime?: EventMarketRegimeSnapshot | null;
  onChangeLang: (lang: PlannerLang) => void;
  onUpdateConfig: React.Dispatch<React.SetStateAction<StrategyConfig>>;
  onOpenRules: () => void;
  onAddOrUpdateItem: (item: FutureRadarItem) => void;
  onMarkBought: (id: string, buyPrice: number, buyDate: string, quantity: number) => void;
  onMarkExited: (id: string, exitPrice: number, exitDate: string) => void;
  onSaveToHistory?: (id: string) => void;
  onDeleteItem: (id: string) => void;
  onDeleteHistoryEntry?: (id: string) => void;
  onSyncLivePrices: () => void;
  onLoadLiveBseEvents: () => void;
  onFetchLivePrice?: (item: FutureRadarItem) => Promise<number | null>;
  onRunAiAudit: (item: FutureRadarItem, filingText?: string) => Promise<EventV2DecisionJson | null>;
  aiAuditingIds?: Record<string, boolean>;
  isSyncingPrices?: boolean;
  isLoadingBseEvents?: boolean;
  syncStatusMessage?: string | null;
  onInspectAudit: (trade: EvaluatedEventTrade) => void;
  onOpenDeepResearch?: (symbol: string) => void;
}

type RadarFilterTab = 'ALL_ACTIVE' | RadarBucket;

const CAPITAL_PRESETS = [
  { label: '₹50K', value: 50_000 },
  { label: '₹1L', value: 100_000 },
  { label: '₹2.5L', value: 250_000 },
  { label: '₹5L', value: 500_000 },
  { label: '₹10L', value: 1_000_000 },
  { label: '₹25L', value: 2_500_000 },
];

const MAX_INVEST_PRESETS = [
  { label: '₹25K', value: 25_000 },
  { label: '₹50K', value: 50_000 },
  { label: '₹1L', value: 100_000 },
  { label: '₹1.85L', value: 185_000 },
  { label: '₹2.5L', value: 250_000 },
];

function formatHitTimeIst(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return `${d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })} IST`;
  } catch {
    return null;
  }
}

function formatShortIsoDate(iso?: string | null): string | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dt.getTime())) return iso;
  const curYear = new Date().getUTCFullYear();
  try {
    return dt.toLocaleDateString('en-IN', {
      timeZone: 'UTC',
      day: '2-digit',
      month: 'short',
      ...(y !== curYear ? { year: '2-digit' } : {}),
    });
  } catch {
    return iso;
  }
}

function renderEventStatusBadge(entry: EvaluatedRadarItem) {
  const { item, evaluated } = entry;
  const isPass = evaluated.status === 'PASS';
  const isPreWatchlist = evaluated.status === 'PRE_WATCHLIST';
  const isPendingVerify = evaluated.status === 'PENDING_VERIFICATION';
  const isBought = item.lifecycle === 'BOUGHT';
  const isExited = item.lifecycle === 'EXITED';

  if (entry.isExitAlert) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-600 text-white px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
        <span>EXIT NOW</span>
      </span>
    );
  }
  if (isExited) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
        <span>DONE</span>
      </span>
    );
  }
  if (isBought) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3" />
        <span>HOLDING</span>
      </span>
    );
  }
  if (isPass) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 text-white px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
        <ShieldCheck className="w-3 h-3" />
        <span>BUY</span>
      </span>
    );
  }
  if (isPreWatchlist) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200/80 dark:border-blue-900/60 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
        <Clock className="w-3 h-3" />
        <span>UPCOMING</span>
      </span>
    );
  }
  if (isPendingVerify) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
        <span>VERIFY</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap">
      <span>AVOID</span>
    </span>
  );
}

export const FutureTradeRadar: React.FC<FutureTradeRadarProps> = ({
  items,
  savedLedgerEntries = [],
  config,
  lang,
  marketRegime = null,
  onChangeLang,
  onUpdateConfig,
  onOpenRules,
  onAddOrUpdateItem,
  onMarkBought,
  onMarkExited,
  onSaveToHistory,
  onDeleteItem,
  onDeleteHistoryEntry,
  onSyncLivePrices,
  onLoadLiveBseEvents,
  onFetchLivePrice,
  onRunAiAudit,
  aiAuditingIds = {},
  isSyncingPrices = false,
  isLoadingBseEvents = false,
  syncStatusMessage = null,
  onInspectAudit,
  onOpenDeepResearch,
}) => {
  const hi = lang === 'hinglish';
  const todayIso = getTodayIso();

  const [bucketFilter, setBucketFilter] = useState<RadarFilterTab>('ALL_ACTIVE');
  const [eventTypeFilter, setEventTypeFilter] = useState<'ALL' | CorporateEventType>('ALL');
  const [showCapitalControls, setShowCapitalControls] = useState(false);
  const [showSkippedEvents, setShowSkippedEvents] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Modals
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<FutureRadarItem | null>(null);
  const [buyTarget, setBuyTarget] = useState<EvaluatedRadarItem | null>(null);
  const [exitTarget, setExitTarget] = useState<EvaluatedRadarItem | null>(null);
  const [aiAuditTarget, setAiAuditTarget] = useState<FutureRadarItem | null>(null);

  const evaluatedItems = useMemo(
    () =>
      items
        .filter((it) => !it.isSample)
        .map((item) => evaluateRadarItem(item, config, todayIso)),
    [items, config, todayIso]
  );

  const mergedClosedSavedEntries = useMemo(() => {
    const derivedFromRadar = evaluatedItems
      .filter((e) => e.item.lifecycle === 'EXITED' || e.item.savedToHistory)
      .map((e) =>
        buildClosedSavedLedgerEntry(
          e,
          savedLedgerEntries.find((s) => s.id === e.item.id) || null
        )
      );
    return mergeClosedSavedLedgerEntries(derivedFromRadar, savedLedgerEntries);
  }, [evaluatedItems, savedLedgerEntries]);

  const savedLedgerIdSet = useMemo(
    () => new Set(mergedClosedSavedEntries.map((e) => e.id)),
    [mergedClosedSavedEntries]
  );

  const selectedEntry = useMemo(() => {
    if (!selectedItemId) return null;
    const liveMatch = evaluatedItems.find((e) => e.item.id === selectedItemId);
    if (liveMatch) return liveMatch;
    const ledgerMatch = mergedClosedSavedEntries.find((e) => e.id === selectedItemId);
    return ledgerMatch ? evaluateRadarItem(ledgerMatch.itemSnapshot, config, todayIso) : null;
  }, [evaluatedItems, mergedClosedSavedEntries, selectedItemId, config, todayIso]);

  useBodyScrollLock(Boolean(selectedEntry));

  useEffect(() => {
    if (!selectedEntry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedItemId(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedEntry]);

  const handleCopyV2Json = async (entry: EvaluatedRadarItem) => {
    const payload = entry.item.aiAuditResult || entry.v2DecisionJson;
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedId(entry.item.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === entry.item.id ? null : prev)), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  // Pipeline Counts
  const counts = useMemo(() => {
    const upcomingBuy = evaluatedItems.filter(isActionableBuySetup).length;
    const preWatchlist = evaluatedItems.filter(
      (e) => e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PRE_WATCHLIST'
    ).length;
    const activeHolding = evaluatedItems.filter((e) => e.item.lifecycle === 'BOUGHT').length;
    const exitAlert = evaluatedItems.filter((e) => e.isExitAlert).length;
    const skippedTrap = evaluatedItems.filter(isFilteredOrSkippedSetup).length;
    const closedSaved = mergedClosedSavedEntries.length;
    const actionableLive = upcomingBuy + activeHolding;
    return {
      upcomingBuy,
      preWatchlist,
      activeHolding,
      exitAlert,
      skippedTrap,
      closedSaved,
      actionableLive,
    };
  }, [evaluatedItems, mergedClosedSavedEntries]);

  const filteredSkippedItems = useMemo(() => {
    const filtered = evaluatedItems.filter((e) => {
      if (eventTypeFilter !== 'ALL' && e.item.record.eventType !== eventTypeFilter) return false;
      return isFilteredOrSkippedSetup(e);
    });
    return filtered.slice().sort((a, b) => {
      const rankA = a.evaluated.status === 'PENDING_VERIFICATION' ? 0 : 1;
      const rankB = b.evaluated.status === 'PENDING_VERIFICATION' ? 0 : 1;
      if (rankA !== rankB) return rankA - rankB;
      return a.daysUntilBuy - b.daysUntilBuy;
    });
  }, [evaluatedItems, eventTypeFilter]);

  const visibleClosedSavedEntries = useMemo(() => {
    return mergedClosedSavedEntries.filter((e) =>
      eventTypeFilter === 'ALL' ? true : e.eventType === eventTypeFilter
    );
  }, [mergedClosedSavedEntries, eventTypeFilter]);

  const visibleItems = useMemo(() => {
    const typeFiltered = evaluatedItems.filter((e) =>
      eventTypeFilter === 'ALL' ? true : e.item.record.eventType === eventTypeFilter
    );

    let filtered: EvaluatedRadarItem[];
    switch (bucketFilter) {
      case 'UPCOMING_BUY':
        filtered = typeFiltered.filter(isActionableBuySetup);
        break;
      case 'PRE_WATCHLIST':
        filtered = typeFiltered.filter(
          (e) => e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PRE_WATCHLIST'
        );
        break;
      case 'ACTIVE_HOLDING':
        filtered = typeFiltered.filter((e) => e.item.lifecycle === 'BOUGHT');
        break;
      case 'EXIT_ALERT':
        filtered = typeFiltered.filter((e) => e.isExitAlert);
        break;
      case 'ALL_ACTIVE':
      default:
        // Strict BUY-only & active holding view: hides AVOID, SKIP, PENDING_VERIFICATION, ENTRY CLOSED, PRE_WATCHLIST
        filtered = filterActionableMainViewItems(typeFiltered);
        break;
    }

    const rank = (e: EvaluatedRadarItem) => {
      if (e.isExitAlert) return 0;
      if (e.item.lifecycle === 'BOUGHT') return 1;
      if (e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PASS') return 2;
      return 3;
    };
    return filtered.slice().sort((a, b) => {
      if (bucketFilter === 'PRE_WATCHLIST') {
        const mtgA = a.item.record.boardMeetingDate || a.item.record.announceDate || '9999-12-31';
        const mtgB = b.item.record.boardMeetingDate || b.item.record.announceDate || '9999-12-31';
        return mtgA.localeCompare(mtgB);
      }
      const r = rank(a) - rank(b);
      if (r !== 0) return r;
      return a.daysUntilBuy - b.daysUntilBuy;
    });
  }, [evaluatedItems, bucketFilter, eventTypeFilter]);

  const renderRadarCard = (entry: EvaluatedRadarItem) => {
    const { item, evaluated } = entry;
    const { record } = item;
    const isPass = evaluated.status === 'PASS';
    const isPreWatchlist = evaluated.status === 'PRE_WATCHLIST';
    const isPendingVerify = evaluated.status === 'PENDING_VERIFICATION';
    const isBought = item.lifecycle === 'BOUGHT';
    const isExited = item.lifecycle === 'EXITED';
    const isBlockedWatchlist = !isPass && !isBought && !isExited;
    const isSavedToHistory = Boolean(item.savedToHistory || savedLedgerIdSet.has(item.id));

    const displayCmp =
      typeof item.liveCmp === 'number' && item.liveCmp > 0
        ? item.liveCmp
        : entry.effectiveEntryPrice;

    const shortEventTag =
      record.eventType === 'BUYBACK'
        ? record.buybackPrice && record.buybackPrice > 0
          ? `BUYBACK @ ${formatPrice(record.buybackPrice)}`
          : isPreWatchlist
            ? 'BUYBACK (Offer TBA)'
            : 'BUYBACK'
        : record.eventType === 'SPLIT'
          ? record.splitRatioLabel
            ? `SPLIT ${record.splitRatioLabel}`
            : isPreWatchlist
              ? 'SPLIT (Ratio TBA)'
              : 'SPLIT 1:2'
          : record.bonusRatioLabel
            ? `BONUS ${record.bonusRatioLabel}`
            : isPreWatchlist
              ? 'BONUS (Ratio TBA)'
              : 'BONUS 1:1';

    const missingBuybackOffer =
      record.eventType === 'BUYBACK' && (!record.buybackPrice || record.buybackPrice <= 0);

    const displayScore =
      item.aiAuditResult?.final_decision.ai_conviction_score ?? evaluated.aiConvictionScore;

    const shortExDate = formatShortIsoDate(record.recordOrExDate) || record.recordOrExDate;
    const shortMeetingDate =
      formatShortIsoDate(record.boardMeetingDate || record.announceDate) ||
      record.boardMeetingDate ||
      record.announceDate ||
      'Date N/A';
    const shortSellDate = formatShortIsoDate(entry.effectiveSellDate) || entry.effectiveSellDate;
    const shortBuyDate = formatShortIsoDate(entry.effectiveBuyDate) || entry.effectiveBuyDate;
    const shortExitActualDate = formatShortIsoDate(item.actualExitDate || entry.effectiveSellDate);
    const rawPassedIso =
      item.passedDate ||
      record.finalApprovalDate ||
      record.announceDate ||
      (/^\d{4}-\d{2}-\d{2}/.test(item.createdAt || '') ? item.createdAt.slice(0, 10) : null);
    const shortPassedDate = formatShortIsoDate(rawPassedIso);

    const meetingDayTrigger =
      record.eventType === 'BUYBACK'
        ? 'Tender ≥ +20% · Vol ≥ 1.3×'
        : record.eventType === 'SPLIT'
          ? 'Ratio ≥ 2:1 · Vol ≥ 1.5×'
          : 'Ratio ≥ 1:1 · Vol ≥ 1.5×';
    const prePriceCheckLabel =
      record.eventType === 'BUYBACK'
        ? `${formatPrice(displayCmp)} ≤ ₹6,000`
        : record.eventType === 'SPLIT'
          ? `${formatPrice(displayCmp)} (₹250–₹5k)`
          : `${formatPrice(displayCmp)} (₹300–₹6k)`;
    const pre15dText =
      typeof record.preAnnounce15dReturnPct === 'number'
        ? `${record.preAnnounce15dReturnPct >= 0 ? '+' : ''}${record.preAnnounce15dReturnPct.toFixed(1)}%`
        : 'Clean';
    const preRsiText =
      typeof record.rsi14 === 'number' && record.rsi14 > 0
        ? `RSI ${record.rsi14.toFixed(0)}`
        : 'RSI OK';
    const preQualityText =
      record.eventType === 'BUYBACK'
        ? 'Safety Clean · MCap OK'
        : record.eventType === 'BONUS'
          ? typeof record.roePct === 'number'
            ? `ROE ${record.roePct.toFixed(0)}% (≥12%)`
            : 'ROE Pending · Clean'
          : typeof record.roePct === 'number'
            ? `ROE ${record.roePct.toFixed(0)}% · Clean`
            : 'ROE Pending · Clean';

    const livePnlInr = isBought
      ? (displayCmp - entry.effectiveEntryPrice) * entry.effectiveQuantity
      : 0;
    const livePnlPct =
      isBought && entry.effectiveEntryPrice > 0
        ? ((displayCmp - entry.effectiveEntryPrice) / entry.effectiveEntryPrice) * 100
        : 0;
    const slHitLive = isBought && displayCmp <= evaluated.stopLossPrice;
    const targetHitLive =
      isBought &&
      !slHitLive &&
      evaluated.targetPrice > 0 &&
      displayCmp >= evaluated.targetPrice;

    const shortBlockedReason = isPreWatchlist
      ? hi
        ? 'Pre-Checks OK — Board Outcome ke baad BUY khulega'
        : 'Pre-Checks Passed — BUY unlocks after Board Outcome'
      : isPendingVerify
        ? evaluated.missingUnverifiedFields.slice(0, 2).join(' · ')
        : evaluated.rejectionTags.slice(0, 3).join(' · ');

    const liveDayMovePct =
      typeof item.liveDayChangePct === 'number' && Number.isFinite(item.liveDayChangePct)
        ? item.liveDayChangePct
        : typeof item.livePrevClose === 'number' && item.livePrevClose > 0
          ? Math.round(((displayCmp - item.livePrevClose) / item.livePrevClose) * 10000) / 100
          : typeof record.entryDayGapUpPct === 'number' &&
              Number.isFinite(record.entryDayGapUpPct)
            ? record.entryDayGapUpPct
            : null;
    const headerMovePct = isExited
      ? (item.realizedNetRoiPct ?? entry.expectedNetRoiPct)
      : liveDayMovePct;
    const isHeaderMovePositive = (headerMovePct ?? 0) >= 0;

    return (
      <article
        key={item.id}
        className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:border-blue-400/80 dark:hover:border-blue-700 transition-all p-2.5 sm:p-3 flex flex-col justify-between gap-2 shadow-2xs"
      >
        <button
          type="button"
          onClick={() => setSelectedItemId(item.id)}
          className="w-full text-left space-y-1.5 group focus-visible:outline-2 focus-visible:outline-blue-600 rounded-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1">
                <h2 className="text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                  {record.symbol}
                </h2>
                {renderEventStatusBadge(entry)}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {record.stockName} · {record.exchange}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="text-[11px] font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                  {shortEventTag}
                </span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                  Score {displayScore}/100
                </span>
                {shortPassedDate && (isPass || isPreWatchlist || isBought || isExited) && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                      Passed {shortPassedDate}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="text-right shrink-0">
              <div className="text-[9.5px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500 leading-none">
                {isExited ? 'Exit' : item.liveCmpUpdatedAt ? 'LIVE' : 'CMP'}
              </div>
              <div className="mt-0.5 text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display tabular-nums leading-tight">
                {formatPrice(
                  isExited && item.actualExitPrice ? item.actualExitPrice : displayCmp
                )}
              </div>
              {headerMovePct !== null ? (
                <div
                  title={isExited ? 'Realized Net Return' : "Today's Intraday / Daily % Move"}
                  className={`mt-0.5 inline-flex items-center justify-end gap-0.5 text-xs font-bold tabular-nums ${
                    isHeaderMovePositive
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {isHeaderMovePositive ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : (
                    <TrendingDown className="w-3.5 h-3.5" />
                  )}
                  <span>{formatPct(headerMovePct, true)}</span>
                </div>
              ) : (
                <div className="mt-0.5 text-[10.5px] font-medium text-slate-400 dark:text-slate-500 tabular-nums">
                  {isPreWatchlist ? entry.buyCountdownLabel : `Ex ${shortExDate}`}
                </div>
              )}
            </div>
          </div>

          <div
            className={`rounded-lg border px-2 py-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 ${
              isPreWatchlist
                ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-100/90 dark:border-blue-900/50'
                : 'bg-blue-50/60 dark:bg-blue-950/25 border-blue-100/90 dark:border-blue-900/40'
            }`}
          >
            <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
              <Clock
                className={`w-3 h-3 shrink-0 ${
                  isPreWatchlist
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-blue-600 dark:text-blue-400'
                }`}
              />
              <span>
                {isPreWatchlist ? `Board Mtg: ${shortMeetingDate}` : `Ex-Date: ${shortExDate}`}
              </span>
            </div>
            <div className="text-[10.5px] font-medium text-slate-600 dark:text-slate-300 tabular-nums">
              {isExited ? (
                <span>Closed {shortExitActualDate || ''}</span>
              ) : isPreWatchlist ? (
                <span className="text-blue-700 dark:text-blue-300 font-semibold">
                  {entry.buyCountdownLabel}
                </span>
              ) : isBlockedWatchlist ? (
                <span className="text-slate-700 dark:text-slate-300 font-semibold">
                  {isPendingVerify ? 'Verify Needed' : 'T-1 / Filter Skip'}
                </span>
              ) : (
                <>
                  Exit:{' '}
                  <span className="text-slate-900 dark:text-white font-semibold">
                    {shortSellDate}
                  </span>
                  <span className="ml-1 text-blue-700 dark:text-blue-400 font-semibold">
                    (3:15 PM)
                  </span>
                </>
              )}
            </div>
          </div>
        </button>

        {isPreWatchlist ? (
          <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800">
            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                Price Check
              </div>
              <div className="mt-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums leading-snug break-words">
                {prePriceCheckLabel}
              </div>
            </div>

            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                15D Move &amp; RSI
              </div>
              <div className="mt-0.5 text-[11px] font-bold text-slate-800 dark:text-slate-200 tabular-nums leading-snug break-words">
                {pre15dText} · {preRsiText}
              </div>
            </div>

            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                Pre-Screen Quality
              </div>
              <div className="mt-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums leading-snug break-words">
                {preQualityText}
              </div>
            </div>

            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                Meeting Trigger
              </div>
              <div className="mt-0.5 text-[11px] font-bold text-blue-700 dark:text-blue-400 tabular-nums leading-snug break-words">
                {meetingDayTrigger}
              </div>
            </div>
          </div>
        ) : isBlockedWatchlist ? (
          <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
            <div className="px-2 py-1.5">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                {record.eventType === 'BUYBACK' ? 'Offer Price' : 'Event Ratio'}
              </div>
              <div className="mt-0.5 text-[12px] font-bold text-blue-700 dark:text-blue-400 tabular-nums truncate">
                {record.eventType === 'BUYBACK'
                  ? record.buybackPrice && record.buybackPrice > 0
                    ? formatPrice(record.buybackPrice)
                    : 'Missing'
                  : record.splitRatioLabel || record.bonusRatioLabel || '—'}
              </div>
            </div>

            <div className="px-2 py-1.5">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                Status
              </div>
              <div
                className={`mt-0.5 text-[12px] font-bold truncate ${
                  isPendingVerify
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {isPendingVerify ? 'Verify Data' : 'Avoid / Skip'}
              </div>
            </div>

            <div className="col-span-2 px-2 py-1.5">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                {isPendingVerify
                  ? 'Verify Required'
                  : hi
                    ? `Kyun Avoid (${evaluated.rejectionTags.length} Fail)`
                    : `Why Avoid (${evaluated.rejectionTags.length} Failed)`}
              </div>
              <div
                title={
                  isPendingVerify
                    ? evaluated.missingUnverifiedFields.join(' · ')
                    : evaluated.rejectionTags.join(' · ')
                }
                className={`mt-0.5 text-[11.5px] font-semibold line-clamp-2 leading-snug ${
                  isPendingVerify
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {shortBlockedReason}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                {isBought ? 'Bought' : 'Entry'} ({entry.effectiveQuantity} Qty)
              </div>
              <div className="mt-0.5 text-[12px] font-bold text-blue-700 dark:text-blue-400 tabular-nums leading-snug">
                {formatPrice(entry.effectiveEntryPrice)} · {shortBuyDate}
              </div>
            </div>

            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                Stoploss
              </div>
              <div className="mt-0.5 flex items-baseline gap-1 tabular-nums">
                <span className="text-[12px] font-bold text-red-600 dark:text-red-400">
                  {formatPrice(evaluated.stopLossPrice)}
                </span>
                <span className="text-[10px] font-semibold text-red-500/85 dark:text-red-400/80">
                  -{evaluated.stopLossPct}%
                </span>
              </div>
            </div>

            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                {isExited ? 'Realized' : 'Target / Exit'}
              </div>
              <div className="mt-0.5 flex items-baseline gap-1 tabular-nums flex-wrap">
                <span className="text-[12px] font-bold text-emerald-700 dark:text-emerald-400">
                  {evaluated.targetPrice > 0
                    ? formatPrice(evaluated.targetPrice)
                    : 'T-1 Exit'}
                </span>
                <span
                  className={`text-[10px] font-semibold ${
                    entry.expectedNetRoiPct >= 0
                      ? 'text-emerald-600/90 dark:text-emerald-400/85'
                      : 'text-red-500/85 dark:text-red-400/80'
                  }`}
                >
                  {formatPct(entry.expectedNetRoiPct, true)}
                </span>
              </div>
            </div>

            <div className="px-2 py-1.5 min-w-0">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                {isBought ? 'Live P&L' : 'Net Est'} · {entry.totalHoldingTradingDays}d Hold
              </div>
              <div
                className={`mt-0.5 flex items-baseline gap-1 text-[12px] font-bold tabular-nums flex-wrap ${
                  (isBought ? livePnlInr : entry.expectedNetPnl) >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                <span>
                  {slHitLive
                    ? 'SL HIT'
                    : targetHitLive
                      ? 'TARGET HIT'
                      : formatInr(isBought ? livePnlInr : entry.expectedNetPnl, true)}
                </span>
                {isBought && !slHitLive && !targetHitLive && (
                  <span className="text-[10px] font-semibold opacity-85">
                    ({formatPct(livePnlPct, true)})
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedItemId(item.id)}
            className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[11.5px] font-semibold transition-colors whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Details</span>
            <ChevronRight className="w-3 h-3 opacity-70" />
          </button>

          {item.lifecycle === 'WATCHLIST' && isPass ? (
            <div className="flex items-center gap-1.5 shrink-0">
              {onSaveToHistory && (
                <button
                  type="button"
                  onClick={() => onSaveToHistory(item.id)}
                  title={
                    isSavedToHistory
                      ? 'Locked in Closed / Saved History Ledger'
                      : 'Lock & track this BUY call in Closed / Saved History'
                  }
                  className={`inline-flex items-center gap-1 min-h-[32px] px-2 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap border ${
                    isSavedToHistory
                      ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                      : 'bg-white dark:bg-[#0B0F17] border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {isSavedToHistory ? (
                    <BookmarkCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  ) : (
                    <Bookmark className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  )}
                  <span>{isSavedToHistory ? 'Saved' : 'Save to History'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setBuyTarget(entry)}
                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11.5px] font-semibold transition-colors shrink-0 whitespace-nowrap"
              >
                <Briefcase className="w-3.5 h-3.5" />
                <span>Bought</span>
              </button>
            </div>
          ) : isBought ? (
            <button
              type="button"
              onClick={() => setExitTarget(entry)}
              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11.5px] font-semibold transition-colors shrink-0 whitespace-nowrap"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Mark Exited</span>
            </button>
          ) : !isExited && isPreWatchlist ? (
            <span
              title={
                hi
                  ? 'Board Meeting Outcome aane tak BUY locked hai'
                  : 'BUY is locked until Board Meeting Outcome is declared'
              }
              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-800/70 text-blue-700 dark:text-blue-300 text-[11px] font-semibold shrink-0 whitespace-nowrap"
            >
              <Lock className="w-3 h-3" />
              <span>{hi ? 'Wait Outcome' : 'Wait Outcome'}</span>
            </span>
          ) : !isExited && (isPendingVerify || missingBuybackOffer) ? (
            <button
              type="button"
              onClick={() => {
                setEditingItem(item);
                setAddModalOpen(true);
              }}
              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11.5px] font-semibold transition-colors shrink-0 whitespace-nowrap"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>
                {missingBuybackOffer
                  ? hi
                    ? 'Offer Price'
                    : 'Set Offer'
                  : 'Verify'}
              </span>
            </button>
          ) : onOpenDeepResearch ? (
            <button
              type="button"
              onClick={() => onOpenDeepResearch(record.symbol)}
              className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[32px] px-1 whitespace-nowrap"
            >
              <Search className="w-3 h-3" />
              <span>HD Research</span>
            </button>
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-3">
      {/* Compact KPI Boxes & Clean Regime/Action Strip */}
      <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3.5 space-y-2">
        {/* Compact 4-Column KPI Row */}
        <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() =>
              setBucketFilter((prev) => (prev === 'UPCOMING_BUY' ? 'ALL_ACTIVE' : 'UPCOMING_BUY'))
            }
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              bucketFilter === 'UPCOMING_BUY'
                ? 'border-blue-600/70 bg-blue-50/70 dark:bg-blue-950/35'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Ready Buy
            </div>
            <div className="mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-none">
              {counts.upcomingBuy}
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              setBucketFilter((prev) => (prev === 'ACTIVE_HOLDING' ? 'ALL_ACTIVE' : 'ACTIVE_HOLDING'))
            }
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              bucketFilter === 'ACTIVE_HOLDING'
                ? 'border-emerald-600/70 bg-emerald-50/70 dark:bg-emerald-950/35'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Active
            </div>
            <div className="mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-none">
              {counts.activeHolding}
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              setBucketFilter((prev) => (prev === 'EXIT_ALERT' ? 'ALL_ACTIVE' : 'EXIT_ALERT'))
            }
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              bucketFilter === 'EXIT_ALERT'
                ? 'border-amber-600/70 bg-amber-50/70 dark:bg-amber-950/35'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Exit Alert
            </div>
            <div
              className={`mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums leading-none ${
                counts.exitAlert > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {counts.exitAlert}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setBucketFilter((prev) => (prev === 'EXITED' ? 'ALL_ACTIVE' : 'EXITED'))}
            className={`rounded-lg border px-2 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left transition-colors ${
              bucketFilter === 'EXITED'
                ? 'border-blue-600/60 bg-slate-100 dark:bg-slate-800/80'
                : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/80 dark:hover:bg-slate-800/40'
            }`}
          >
            <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Closed
            </div>
            <div className="mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white leading-none">
              {counts.closedSaved}
            </div>
          </button>
        </div>

        {/* Clean Organized Market Regime + Limit + Lang + Action Strip */}
        <div className="rounded-lg bg-slate-50/80 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[11px] tabular-nums">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <ShieldCheck
              className={`w-3.5 h-3.5 shrink-0 ${
                config.marketRegimeBearish
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            />
            <span
              title={marketRegime ? marketRegime.summary : 'Market Regime & Capital Limit'}
              className="font-semibold text-slate-700 dark:text-slate-200 truncate"
            >
              {config.marketRegimeBearish ? 'Bearish (-50%)' : 'Bullish'} · Cap{' '}
              {formatInr(config.maxInvestPerTrade ?? 50_000)}
            </span>
            <button
              type="button"
              onClick={() => setShowCapitalControls((prev) => !prev)}
              className="font-semibold text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              {showCapitalControls ? (hi ? 'Band' : 'Done') : hi ? 'Edit' : 'Edit'}
            </button>
            <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 p-0.5 bg-white dark:bg-[#131A26] ml-0.5">
              <button
                type="button"
                onClick={() => onChangeLang('hinglish')}
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap transition-colors ${
                  lang === 'hinglish'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                HI
              </button>
              <button
                type="button"
                onClick={() => onChangeLang('english')}
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap transition-colors ${
                  lang === 'english'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                EN
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-semibold">
            <button
              type="button"
              onClick={onSyncLivePrices}
              disabled={isSyncingPrices || isLoadingBseEvents}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-200 hover:text-blue-700 dark:hover:text-blue-400 hover:border-blue-400 disabled:opacity-60 whitespace-nowrap transition-colors"
            >
              <RefreshCw
                className={`w-3 h-3 ${
                  isSyncingPrices || isLoadingBseEvents
                    ? 'animate-spin text-blue-600 dark:text-blue-400'
                    : 'text-blue-600 dark:text-blue-400'
                }`}
              />
              <span>{isSyncingPrices || isLoadingBseEvents ? 'Scanning...' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingItem(null);
                setAddModalOpen(true);
              }}
              className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-blue-700 hover:bg-blue-800 text-white whitespace-nowrap transition-colors"
            >
              <Plus className="w-3 h-3" />
              <span>Add</span>
            </button>
          </div>
        </div>

        {/* Collapsible Capital & Regime Controls */}
        {showCapitalControls && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 space-y-2.5 text-xs">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between tabular-nums">
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  {hi ? 'Max Invest / Trade' : 'Max Invest per Trade'}
                </span>
                <span className="font-mono font-bold text-blue-700 dark:text-blue-400">
                  {formatInr(config.maxInvestPerTrade ?? 50_000)}
                </span>
              </div>
              <input
                type="range"
                min={10_000}
                max={250_000}
                step={5_000}
                value={Math.min(250_000, config.maxInvestPerTrade ?? 50_000)}
                onChange={(e) =>
                  onUpdateConfig((prev) => ({ ...prev, maxInvestPerTrade: Number(e.target.value) }))
                }
                aria-label="Max Invest Per Trade"
                className="w-full accent-blue-700 cursor-pointer"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {MAX_INVEST_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() =>
                      onUpdateConfig((prev) => ({ ...prev, maxInvestPerTrade: preset.value }))
                    }
                    className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border transition-colors ${
                      (config.maxInvestPerTrade ?? 50_000) === preset.value
                        ? 'border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="sm:col-span-8 space-y-1.5">
                <div className="flex items-center justify-between tabular-nums">
                  <span className="text-slate-600 dark:text-slate-400">Total Trading Capital</span>
                  <span className="font-mono font-semibold text-slate-900 dark:text-white">
                    {formatInr(config.tradingCapital)}
                  </span>
                </div>
                <input
                  type="range"
                  min={50_000}
                  max={5_000_000}
                  step={50_000}
                  value={Math.min(5_000_000, config.tradingCapital)}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, tradingCapital: Number(e.target.value) }))
                  }
                  aria-label="Trading Capital"
                  className="w-full accent-blue-700 cursor-pointer"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  {CAPITAL_PRESETS.map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() =>
                        onUpdateConfig((prev) => ({ ...prev, tradingCapital: preset.value }))
                      }
                      className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border transition-colors ${
                        config.tradingCapital === preset.value
                          ? 'border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-4 flex flex-col justify-center gap-2 sm:border-l border-slate-200 dark:border-slate-800 sm:pl-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Split/Bonus:</span>
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#0B0F17]">
                    {[20, 22, 25].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() =>
                          onUpdateConfig((prev) => ({ ...prev, splitBonusAllocationPct: pct }))
                        }
                        className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold transition-colors ${
                          config.splitBonusAllocationPct === pct
                            ? 'bg-blue-700 text-white'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>
                <label className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                  <span>Bearish (-50% size)</span>
                  <input
                    type="checkbox"
                    checked={Boolean(config.marketRegimeBearish)}
                    onChange={(e) =>
                      onUpdateConfig((prev) => ({
                        ...prev,
                        marketRegimeBearish: e.target.checked,
                      }))
                    }
                    className="rounded border-slate-300 text-amber-600"
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {syncStatusMessage && (
          <div className="rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 px-2.5 py-1.5 text-[11px] text-blue-900 dark:text-blue-200 leading-snug">
            {syncStatusMessage}
          </div>
        )}

        {/* Compact Live / Upcoming / Closed & Saved Sub-Tabs + Type Filter */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <div className="flex items-center gap-1.5 flex-1 sm:flex-none">
            <button
              type="button"
              onClick={() => setBucketFilter('ALL_ACTIVE')}
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[32px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                bucketFilter !== 'EXITED' && bucketFilter !== 'PRE_WATCHLIST'
                  ? 'bg-blue-700 text-white'
                  : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5 shrink-0" />
              <span>Live ({counts.actionableLive})</span>
            </button>

            <button
              type="button"
              onClick={() => setBucketFilter('PRE_WATCHLIST')}
              title={
                hi
                  ? 'Pre-screened upcoming Board Meetings — Outcome aane tak BUY locked'
                  : 'Pre-screened upcoming Board Meetings — BUY locked until Board Outcome'
              }
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[32px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                bucketFilter === 'PRE_WATCHLIST'
                  ? 'bg-blue-700 text-white'
                  : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>Upcoming ({counts.preWatchlist})</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              value={eventTypeFilter}
              onChange={(e) => setEventTypeFilter(e.target.value as 'ALL' | CorporateEventType)}
              aria-label="Filter Radar by Event Type"
              className="h-[32px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-700 dark:text-slate-200"
            >
              <option value="ALL">All Types</option>
              <option value="BUYBACK">Buyback</option>
              <option value="SPLIT">Split</option>
              <option value="BONUS">Bonus</option>
            </select>
          </div>
        </div>
      </section>

      {/* Events List (BUY-Only Active View, Upcoming Pre-Screen, or Closed/Saved Ledger) */}
      {isLoadingBseEvents && evaluatedItems.length === 0 && bucketFilter !== 'EXITED' ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <RefreshCw className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
          <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
            {hi
              ? 'All-India NSE & BSE Events load ho rahe hain...'
              : 'Loading live NSE & BSE corporate events...'}
          </p>
        </div>
      ) : bucketFilter === 'EXITED' ? (
        visibleClosedSavedEntries.length === 0 ? (
          <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-1.5">
            <div className="text-base font-semibold text-slate-900 dark:text-white">
              {hi ? 'Abhi koi Closed ya Saved call nahi hai' : 'No closed or saved event calls yet'}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              {hi
                ? 'Kisi bhi BUY card par "Save to History" dabayein ya position exit karein — entry price, exit reason aur net P&L% yahan hamesha safe rahega.'
                : 'Click "Save to History" on any actionable BUY card or exit a trade to track entry price, exit reason, and net P&L% permanently here.'}
            </p>
            <button
              type="button"
              onClick={() => setBucketFilter('ALL_ACTIVE')}
              className="mt-2 inline-flex items-center px-3 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold"
            >
              {hi ? 'Live BUY Radar Dekho' : 'Back to Live BUY Radar'}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {visibleClosedSavedEntries.map((ledgerEntry) => {
              const isExited = ledgerEntry.status === 'EXITED';
              const isProfitable = ledgerEntry.netPnlPct >= 0;
              const shortEntryDate =
                formatShortIsoDate(ledgerEntry.entryDate) || ledgerEntry.entryDate || '—';
              const shortExitOrT1 = ledgerEntry.exitDate
                ? formatShortIsoDate(ledgerEntry.exitDate) || ledgerEntry.exitDate
                : formatShortIsoDate(ledgerEntry.tMinus1ExitDate) || ledgerEntry.tMinus1ExitDate;
              const shortExDate =
                formatShortIsoDate(ledgerEntry.recordOrExDate) || ledgerEntry.recordOrExDate;
              const displayExitPx =
                typeof ledgerEntry.exitPrice === 'number' && ledgerEntry.exitPrice > 0
                  ? ledgerEntry.exitPrice
                  : ledgerEntry.latestCmp && ledgerEntry.latestCmp > 0
                    ? ledgerEntry.latestCmp
                    : ledgerEntry.entryPrice;

              return (
                <article
                  key={ledgerEntry.id}
                  className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:border-blue-400/80 dark:hover:border-blue-700 transition-all p-2.5 sm:p-3 flex flex-col justify-between gap-2 shadow-2xs"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedItemId(ledgerEntry.id)}
                    className="w-full text-left space-y-1.5 group focus-visible:outline-2 focus-visible:outline-blue-600 rounded-lg"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1">
                          <h2 className="text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                            {ledgerEntry.symbol}
                          </h2>
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-bold whitespace-nowrap ${
                              isExited
                                ? 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                                : 'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300'
                            }`}
                          >
                            {isExited ? (
                              <span>CLOSED</span>
                            ) : (
                              <>
                                <BookmarkCheck className="w-3 h-3" />
                                <span>SAVED</span>
                              </>
                            )}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {ledgerEntry.stockName} · {ledgerEntry.exchange} · {ledgerEntry.eventType}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-[9.5px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500 leading-none">
                          Net P&amp;L%
                        </div>
                        <div
                          className={`mt-0.5 inline-flex items-center justify-end gap-0.5 text-[15px] font-extrabold font-display tabular-nums leading-tight ${
                            isProfitable
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {isProfitable ? (
                            <TrendingUp className="w-3.5 h-3.5" />
                          ) : (
                            <TrendingDown className="w-3.5 h-3.5" />
                          )}
                          <span>{formatPct(ledgerEntry.netPnlPct, true)}</span>
                        </div>
                        <div className="mt-0.5 text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                          {formatInr(ledgerEntry.netPnlInr, true)}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg border px-2 py-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800">
                      <span className="text-[10.5px] font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                        Ex-Date: {shortExDate}
                      </span>
                      <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-400 tabular-nums">
                        {isExited ? `Closed ${shortExitOrT1}` : `T-1 Plan: ${shortExitOrT1}`}
                      </span>
                    </div>
                  </button>

                  <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
                    <div className="px-2 py-1.5 min-w-0">
                      <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                        Entry Price ({ledgerEntry.quantity} Qty)
                      </div>
                      <div className="mt-0.5 text-[12px] font-bold text-blue-700 dark:text-blue-400 tabular-nums leading-snug">
                        {formatPrice(ledgerEntry.entryPrice)} · {shortEntryDate}
                      </div>
                    </div>

                    <div className="px-2 py-1.5 min-w-0">
                      <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                        {isExited ? 'Exit Price' : 'Tracked CMP'}
                      </div>
                      <div className="mt-0.5 text-[12px] font-bold text-slate-900 dark:text-white tabular-nums leading-snug">
                        {formatPrice(displayExitPx)}
                      </div>
                    </div>

                    <div className="px-2 py-1.5 min-w-0 col-span-2">
                      <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                        Exit Reason / Status
                      </div>
                      <div className="mt-0.5 text-[11.5px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {ledgerEntry.exitReason}
                      </div>
                    </div>
                  </div>

                  <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedItemId(ledgerEntry.id)}
                      className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[11.5px] font-semibold transition-colors whitespace-nowrap"
                    >
                      <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      <span>Details</span>
                      <ChevronRight className="w-3 h-3 opacity-70" />
                    </button>

                    <div className="flex items-center gap-1.5">
                      {onOpenDeepResearch && (
                        <button
                          type="button"
                          onClick={() => onOpenDeepResearch(ledgerEntry.symbol)}
                          className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[32px] px-1 whitespace-nowrap"
                        >
                          <Search className="w-3 h-3" />
                          <span>HD Research</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          onDeleteHistoryEntry
                            ? onDeleteHistoryEntry(ledgerEntry.id)
                            : onDeleteItem(ledgerEntry.id)
                        }
                        title="Remove from Closed / Saved History"
                        aria-label={`Remove ${ledgerEntry.symbol} from history`}
                        className="inline-flex items-center justify-center min-h-[32px] min-w-[32px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : visibleItems.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-1.5">
          <div className="text-base font-semibold text-slate-900 dark:text-white">
            {bucketFilter === 'PRE_WATCHLIST'
              ? hi
                ? 'Abhi koi clean Upcoming Board Meeting nahi hai'
                : 'No pre-screened Upcoming Board Meetings yet'
              : bucketFilter === 'ACTIVE_HOLDING' || bucketFilter === 'EXIT_ALERT'
                ? 'No active event holdings right now.'
                : 'No actionable BUY setups right now — waiting for clean criteria match.'}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {bucketFilter === 'PRE_WATCHLIST'
              ? hi
                ? 'Sirf clean pre-screened Buyback / Split / Bonus Board Meetings (Safety Gate Clean, MCap ≥ ₹1,000 Cr, Liquidity, Price Range, 15D ≤ +15%, RSI ≤ 70) yahan dikhti hain. Feed refresh karein ya + Add se jodein.'
                : 'Only clean pre-screened Buyback, Split, and Bonus Board Meetings (Safety Gate Clean, MCap ≥ ₹1,000 Cr, Liquidity, Price Range, 15D ≤ +15%, RSI ≤ 70) appear here. Refresh Feed or add manually.'
              : hi
                ? 'Sirf 100% pass hone wale actionable BUY setups yahan dikhte hain. Avoided / Skipped / Entry Closed stocks neeche collapsed toggle me hain.'
                : 'Only setups passing every strict rule and within valid entry window appear here. Filtered or skipped stocks are tucked safely below.'}
          </p>
          {bucketFilter !== 'ALL_ACTIVE' && (
            <button
              type="button"
              onClick={() => setBucketFilter('ALL_ACTIVE')}
              className="mt-2 inline-flex items-center px-3 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold"
            >
              {hi ? 'Sabhi Live BUY Dekhao' : 'Show Live BUY Setups'}
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {visibleItems.map(renderRadarCard)}
        </div>
      )}

      {/* Optional Collapsed Secondary Section for Filtered / Skipped / Avoided / Entry-Closed Events */}
      {bucketFilter !== 'EXITED' &&
        bucketFilter !== 'PRE_WATCHLIST' &&
        filteredSkippedItems.length > 0 && (
          <section className="pt-1 space-y-2.5">
            <button
              type="button"
              onClick={() => setShowSkippedEvents((prev) => !prev)}
              aria-expanded={showSkippedEvents}
              className="w-full rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 transition-colors"
            >
              <span>
                {showSkippedEvents
                  ? `Hide Filtered / Skipped Events (${filteredSkippedItems.length})`
                  : `Show Filtered / Skipped Events (${filteredSkippedItems.length})`}
              </span>
              {showSkippedEvents ? (
                <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
              )}
            </button>

            {showSkippedEvents && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {filteredSkippedItems.map(renderRadarCard)}
              </div>
            )}
          </section>
        )}

      {/* Full Event Detail Sheet / Modal — Exact Long/Swing Modal Design */}
      {selectedEntry &&
        (() => {
          const entry = selectedEntry;
          const { item, evaluated } = entry;
          const { record } = item;
          const isPass = evaluated.status === 'PASS';
          const isPreWatchlist = evaluated.status === 'PRE_WATCHLIST';
          const isPendingVerify = evaluated.status === 'PENDING_VERIFICATION';
          const isBought = item.lifecycle === 'BOUGHT';
          const isExited = item.lifecycle === 'EXITED';
          const isBlockedWatchlist = !isPass && !isBought && !isExited;
          const isAuditingThis = Boolean(aiAuditingIds[item.id]);

          const displayCmp =
            typeof item.liveCmp === 'number' && item.liveCmp > 0
              ? item.liveCmp
              : entry.effectiveEntryPrice;

          const shortEventTag =
            record.eventType === 'BUYBACK'
              ? record.buybackPrice && record.buybackPrice > 0
                ? `BUYBACK @ ${formatPrice(record.buybackPrice)}`
                : isPreWatchlist
                  ? 'BUYBACK (Offer TBA)'
                  : 'BUYBACK'
              : record.eventType === 'SPLIT'
                ? record.splitRatioLabel
                  ? `SPLIT ${record.splitRatioLabel}`
                  : isPreWatchlist
                    ? 'SPLIT (Ratio TBA)'
                    : 'SPLIT 1:2'
                : record.bonusRatioLabel
                  ? `BONUS ${record.bonusRatioLabel}`
                  : isPreWatchlist
                    ? 'BONUS (Ratio TBA)'
                    : 'BONUS 1:1';

          const missingBuybackOffer =
            record.eventType === 'BUYBACK' && (!record.buybackPrice || record.buybackPrice <= 0);

          const displayScore =
            item.aiAuditResult?.final_decision.ai_conviction_score ?? evaluated.aiConvictionScore;

          const livePnlInr = isBought
            ? (displayCmp - entry.effectiveEntryPrice) * entry.effectiveQuantity
            : 0;
          const livePnlPct =
            isBought && entry.effectiveEntryPrice > 0
              ? ((displayCmp - entry.effectiveEntryPrice) / entry.effectiveEntryPrice) * 100
              : 0;
          const slHitLive = isBought && displayCmp <= evaluated.stopLossPrice;
          const targetHitLive =
            isBought &&
            !slHitLive &&
            evaluated.targetPrice > 0 &&
            displayCmp >= evaluated.targetPrice;
          const slBufferPct =
            isBought && evaluated.stopLossPrice > 0
              ? ((displayCmp - evaluated.stopLossPrice) / evaluated.stopLossPrice) * 100
              : 0;
          const nearSlLive = isBought && !slHitLive && slBufferPct <= 1.5;
          const hitTimeLabel = slHitLive
            ? formatHitTimeIst(item.slHitAt || item.liveCmpUpdatedAt || new Date().toISOString())
            : targetHitLive || item.targetHitAt
              ? formatHitTimeIst(item.targetHitAt || item.liveCmpUpdatedAt || new Date().toISOString())
              : null;

          return (
            <div
              className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
              role="dialog"
              aria-modal="true"
              aria-label={`${record.symbol} Full Event Details`}
            >
              {/* Backdrop */}
              <button
                type="button"
                aria-label="Close details"
                onClick={() => setSelectedItemId(null)}
                className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 md:backdrop-blur-[2px] touch-none"
              />

              {/* Modal Sheet Container */}
              <div className="relative z-10 w-full sm:max-w-2xl max-h-[90vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden overscroll-contain">
                <div className="flex-1 overflow-y-auto overscroll-contain">
                  {/* Sticky Modal Header */}
                  <div className="sticky top-0 z-10 bg-white dark:bg-[#131A26] md:bg-white/95 md:dark:bg-[#131A26]/95 md:backdrop-blur-sm px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white font-display">
                          {record.symbol}
                        </h2>
                        {renderEventStatusBadge(entry)}
                        <span className="text-xs font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                          {shortEventTag}
                        </span>
                        <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          Score {displayScore}/100
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {record.stockName} · {record.exchange}
                        {record.bseScripCode ? ` · ${record.bseScripCode}` : ''}
                      </div>
                      <div className="pt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="inline-flex items-center gap-1.5 text-[12.5px] font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                          <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                          <span>
                            {isPreWatchlist
                              ? `Board Meeting: ${record.boardMeetingDate || record.announceDate || 'Date N/A'}`
                              : `Ex-Date: ${record.recordOrExDate}`}
                          </span>
                        </span>
                        <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                          {isExited
                            ? `Exited ${item.actualExitDate || entry.effectiveSellDate}`
                            : entry.isExitAlert
                              ? entry.sellCountdownLabel
                              : entry.buyCountdownLabel}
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

                  {/* Scrollable Modal Body */}
                  <div className="px-4 sm:px-5 py-4 space-y-3.5">
                    {/* AI V2 Hinglish Verdict Banner (if audited) */}
                    {item.aiAuditResult && (
                      <div className="rounded-2xl bg-blue-50/60 dark:bg-blue-950/25 border border-blue-200/80 dark:border-blue-900/50 p-3.5 space-y-1">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>AI V2 Audit ({item.aiAuditResult.final_decision.bucket})</span>
                        </div>
                        <p className="text-[12.5px] text-slate-800 dark:text-slate-200 leading-relaxed">
                          {item.aiAuditResult.final_decision.summary_hinglish}
                        </p>
                      </div>
                    )}

                    {/* Blocked Status / Upcoming Prep Trigger / Why Avoid / Verify Banner */}
                    {isBlockedWatchlist && (
                      <div
                        className={`rounded-2xl border p-3.5 text-xs space-y-1.5 ${
                          isPreWatchlist
                            ? 'bg-blue-50/70 dark:bg-blue-950/25 border-blue-200 dark:border-blue-900/60 text-blue-900 dark:text-blue-200'
                            : isPendingVerify
                              ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200'
                              : 'bg-red-50/70 dark:bg-red-950/25 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold uppercase tracking-wider text-[11px]">
                            {isPreWatchlist
                              ? hi
                                ? 'Upcoming Pre-Event Prep · BUY Locked'
                                : 'Upcoming Pre-Event Prep · BUY Locked'
                              : isPendingVerify
                                ? hi
                                  ? 'Verify Karna Zaroori Hai'
                                  : 'Pending V2 Verification'
                                : hi
                                  ? 'Kyun Avoid Karein'
                                  : 'Why Avoid'}
                          </span>
                          {isPreWatchlist && (
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-bold">
                              <Lock className="w-3 h-3" />
                              <span>Wait Outcome</span>
                            </span>
                          )}
                        </div>
                        <p className="text-[12.5px] leading-relaxed">
                          {isPreWatchlist
                            ? hi
                              ? `Pre-checks pass hain (Safety Gate Clean, ${record.eventType === 'BUYBACK' ? 'Price ≤ ₹6,000' : record.eventType === 'SPLIT' ? 'Price ₹250–₹5,000' : 'Price ₹300–₹6,000'}, 15D ≤ +15%, RSI ≤ 70). Board Meeting (${record.boardMeetingDate || record.announceDate || 'Date N/A'}) ke outcome me ${record.eventType === 'BUYBACK' ? 'Confirmed Tender ≥ +20% + Vol ≥ 1.3×' : record.eventType === 'SPLIT' ? 'Ratio ≥ 2:1 + Vol ≥ 1.5×' : 'Ratio ≥ 1:1 + Vol ≥ 1.5×'} aate hi BUY unlock hoga.`
                              : `Pre-checks passed (Safety Gate Clean, ${record.eventType === 'BUYBACK' ? 'Price ≤ ₹6,000' : record.eventType === 'SPLIT' ? 'Price ₹250–₹5,000' : 'Price ₹300–₹6,000'}, 15D ≤ +15%, RSI ≤ 70). BUY unlocks automatically after Board Meeting (${record.boardMeetingDate || record.announceDate || 'Date N/A'}) if outcome confirms ${record.eventType === 'BUYBACK' ? 'Confirmed Tender ≥ +20% + Vol ≥ 1.3×' : record.eventType === 'SPLIT' ? 'Ratio ≥ 2:1 + Vol ≥ 1.5×' : 'Ratio ≥ 1:1 + Vol ≥ 1.5×'}.`
                            : isPendingVerify
                              ? evaluated.missingUnverifiedFields.join(' · ')
                              : evaluated.rejectionTags.join(' · ')}
                        </p>
                        {!isPreWatchlist && !isPendingVerify && evaluated.failedReasons.length > 0 && (
                          <ul className="pt-1.5 mt-1.5 border-t border-red-200/70 dark:border-red-900/50 space-y-1 text-[11.5px] leading-snug list-disc pl-4">
                            {evaluated.failedReasons.map((reason, rIdx) => (
                              <li key={rIdx}>{reason}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {/* Warnings & Buyback Dual-Exit Strategy */}
                    {(evaluated.sebiLimitWarning || entry.gapUpWarning) && !isExited && (
                      <div className="space-y-2">
                        {evaluated.sebiLimitWarning && (
                          <div className="rounded-xl bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3 py-2.5 flex items-start gap-2 text-xs text-red-800 dark:text-red-300">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{evaluated.sebiLimitWarning}</span>
                          </div>
                        )}
                        {entry.gapUpWarning && (
                          <div className="rounded-xl bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3 py-2.5 flex items-start gap-2 text-xs text-red-800 dark:text-red-300">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{entry.gapUpWarning}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {record.eventType === 'BUYBACK' &&
                      !isExited &&
                      (isPass || isBought) &&
                      evaluated.buybackDualExitBadge && (
                        <div
                          className={`rounded-2xl border p-3.5 space-y-1 text-xs tabular-nums ${
                            evaluated.buybackDualExitMode === 'HOLD_FOR_FULL_TENDER'
                              ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                              : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold uppercase text-[11px]">
                              {evaluated.buybackDualExitBadge}
                            </span>
                            <div className="flex flex-wrap items-center gap-2 font-mono font-bold text-[11px]">
                              {typeof evaluated.buybackRemainingPremiumPct === 'number' && (
                                <span>
                                  Rem. Prem:{' '}
                                  {evaluated.buybackRemainingPremiumPct >= 0 ? '+' : ''}
                                  {evaluated.buybackRemainingPremiumPct.toFixed(1)}%
                                </span>
                              )}
                              {typeof evaluated.buybackEstAcceptanceRatioPct === 'number' && (
                                <span>
                                  · Est. Acc: {evaluated.buybackEstAcceptanceRatioPct.toFixed(0)}%
                                </span>
                              )}
                            </div>
                          </div>
                          {evaluated.buybackDualExitAdvice && (
                            <p className="text-[12px] leading-relaxed opacity-95">
                              {evaluated.buybackDualExitAdvice}
                            </p>
                          )}
                        </div>
                      )}

                    {/* Section 1: Live Price, Levels & Milestone Tracker (Matches Long/Swing Section 1) */}
                    <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70 dark:border-slate-800">
                        <div>
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {isExited ? 'Exit / Last Price' : item.liveCmpUpdatedAt ? 'Live Price' : 'CMP'}
                          </div>
                          <div className="flex items-baseline gap-2">
                            <span className="text-xl font-extrabold text-slate-900 dark:text-white font-display tabular-nums">
                              {formatPrice(displayCmp)}
                            </span>
                            {!isExited &&
                              typeof item.liveDayChangePct === 'number' &&
                              Number.isFinite(item.liveDayChangePct) && (
                                <span
                                  className={`text-xs font-bold tabular-nums ${
                                    item.liveDayChangePct >= 0
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-red-600 dark:text-red-400'
                                  }`}
                                >
                                  {formatPct(item.liveDayChangePct, true)}
                                </span>
                              )}
                          </div>
                        </div>

                        <div className="text-right tabular-nums">
                          {isBought ? (
                            <>
                              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                Live P&amp;L ({slHitLive ? `SL HIT${hitTimeLabel ? ` · ${hitTimeLabel}` : ''}` : targetHitLive || item.targetHitAt ? `TARGET HIT${hitTimeLabel ? ` · ${hitTimeLabel}` : ''}` : nearSlLive ? `NEAR SL +${slBufferPct.toFixed(1)}%` : `SL SAFE +${slBufferPct.toFixed(1)}%`})
                              </div>
                              <div
                                className={`text-base font-extrabold ${
                                  livePnlInr >= 0
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-red-600 dark:text-red-400'
                                }`}
                              >
                                {formatInr(livePnlInr, true)} ({formatPct(livePnlPct, true)})
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                {isExited ? 'Realized Net' : 'Expected Net'}
                              </div>
                              <div
                                className={`text-base font-extrabold ${
                                  entry.expectedNetPnl >= 0
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-red-600 dark:text-red-400'
                                }`}
                              >
                                {formatInr(entry.expectedNetPnl, true)} ({formatPct(entry.expectedNetRoiPct, true)})
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      {/* 4-Tile Price Levels */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            {isBought ? 'Bought Price' : 'Buy Zone'}
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-blue-700 dark:text-blue-400">
                            {isBought
                              ? formatPrice(entry.effectiveEntryPrice)
                              : `${formatPrice(entry.idealBuyMinPrice)}–${formatPrice(entry.idealBuyMaxPrice)}`}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500">
                            {entry.effectiveBuyDate}
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            Strict SL
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-red-600 dark:text-red-400">
                            {formatPrice(evaluated.stopLossPrice)}
                          </div>
                          <div className="text-[10px] font-semibold text-red-500/80 dark:text-red-400/80">
                            -{evaluated.stopLossPct}%
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            Target / Exit
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400">
                            {evaluated.targetPrice > 0
                              ? formatPrice(evaluated.targetPrice)
                              : 'T-1 Exit'}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500">
                            {entry.effectiveSellDate} · 3:15 PM
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            Position Size
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-slate-900 dark:text-white">
                            {entry.effectiveQuantity} Qty
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500">
                            {formatInr(entry.effectiveInvestedAmount)}
                          </div>
                        </div>
                      </div>

                      {isBought && (
                        <div className="space-y-1 pt-1">
                          <div className="flex justify-between text-[11px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                            <span>Holding Progress</span>
                            <span>{entry.holdingProgressPct}% elapsed</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                entry.isExitAlert ? 'bg-amber-600' : 'bg-emerald-600'
                              }`}
                              style={{ width: `${entry.holdingProgressPct}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {/* Event Milestone Move Tracker (Board Mtg -> Final -> Today %) */}
                      {(record.boardMeetingDate || record.finalApprovalDate) &&
                        (() => {
                          const bmDateLabel = formatShortIsoDate(record.boardMeetingDate);
                          const finDateLabel = formatShortIsoDate(record.finalApprovalDate);
                          const bmPx =
                            typeof record.boardMeetingPrice === 'number' && record.boardMeetingPrice > 0
                              ? record.boardMeetingPrice
                              : null;
                          const finPx =
                            typeof record.finalApprovalPrice === 'number' && record.finalApprovalPrice > 0
                              ? record.finalApprovalPrice
                              : null;
                          const aToFPct =
                            bmPx && finPx
                              ? Math.round(((finPx - bmPx) / bmPx) * 1000) / 10
                              : typeof record.announceToFinalPct === 'number'
                                ? record.announceToFinalPct
                                : null;
                          const fToTPct =
                            finPx && displayCmp > 0
                              ? Math.round(((displayCmp - finPx) / finPx) * 1000) / 10
                              : typeof record.finalToTodayPct === 'number'
                                ? record.finalToTodayPct
                                : null;
                          const aToTPct =
                            bmPx && displayCmp > 0
                              ? Math.round(((displayCmp - bmPx) / bmPx) * 1000) / 10
                              : typeof record.announceToTodayPct === 'number'
                                ? record.announceToTodayPct
                                : null;

                          const pctTone = (v: number | null) =>
                            v === null
                              ? 'text-slate-500 dark:text-slate-400'
                              : v > 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : v < 0
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-700 dark:text-slate-300';

                          return (
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 tabular-nums">
                              <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                                <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-snug">
                                  Board Mtg → Final
                                </div>
                                <div className={`mt-0.5 text-[12.5px] font-bold ${pctTone(aToFPct)}`}>
                                  {aToFPct !== null ? formatPct(aToFPct, true) : finDateLabel ? '—' : 'Pending'}
                                </div>
                                <div className="text-[10px] text-slate-400 dark:text-slate-500 leading-snug">
                                  {bmDateLabel || '—'} → {finDateLabel || 'TBA'}
                                </div>
                                {bmPx !== null && finPx !== null && (
                                  <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 leading-snug">
                                    {formatPrice(bmPx)} → {formatPrice(finPx)}
                                  </div>
                                )}
                              </div>

                              <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                                <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-snug">
                                  {hi ? 'Final → Aaj Tak' : 'Final → Today'}
                                </div>
                                <div className={`mt-0.5 text-[12.5px] font-bold ${pctTone(fToTPct)}`}>
                                  {fToTPct !== null ? formatPct(fToTPct, true) : finDateLabel ? '—' : 'Pending'}
                                </div>
                                <div className="text-[10px] text-slate-400 dark:text-slate-500 leading-snug">
                                  Final: {finDateLabel || 'TBA'}
                                </div>
                                {finPx !== null && (
                                  <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 leading-snug">
                                    {formatPrice(finPx)} → {formatPrice(displayCmp)}
                                  </div>
                                )}
                              </div>

                              <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                                <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-snug">
                                  {hi ? 'Announce → Aaj Tak' : 'Announce → Today'}
                                </div>
                                <div className={`mt-0.5 text-[12.5px] font-bold ${pctTone(aToTPct)}`}>
                                  {aToTPct !== null ? formatPct(aToTPct, true) : '—'}
                                </div>
                                <div className="text-[10px] text-slate-400 dark:text-slate-500 leading-snug">
                                  {bmDateLabel ? `${bmDateLabel} → Today` : 'Date N/A'}
                                </div>
                                {bmPx !== null && (
                                  <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 leading-snug">
                                    {formatPrice(bmPx)} → {formatPrice(displayCmp)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })()}
                    </div>

                    {/* Section 2: Entry Plan & Exit/Tax Plan — 2 Clean Boxes (Matches Long/Swing) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 tabular-nums">
                      <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5 text-xs">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                          {hi ? 'Kab Entry & Schedule' : 'Entry & Schedule'}
                        </div>
                        <div className="text-slate-700 dark:text-slate-300">
                          Buy Window:{' '}
                          <strong className="text-slate-900 dark:text-white">
                            9:45–10:15 AM IST (&gt;VWAP)
                          </strong>
                        </div>
                        <div className="text-slate-600 dark:text-slate-400">
                          {isPreWatchlist ? (
                            <>
                              Board Meeting:{' '}
                              <strong className="font-mono text-blue-700 dark:text-blue-400">
                                {record.boardMeetingDate || record.announceDate || 'Date N/A'}
                              </strong>{' '}
                              <span className="text-blue-600 dark:text-blue-400 font-semibold">
                                (Outcome Pending)
                              </span>
                            </>
                          ) : (
                            <>
                              Ex / Record Date:{' '}
                              <strong className="font-mono text-slate-900 dark:text-white">
                                {record.recordOrExDate}
                              </strong>
                              {!item.recordDateConfirmed && !isExited && (
                                <span className="ml-1 text-amber-600 dark:text-amber-400 font-semibold">
                                  (Unconfirmed)
                                </span>
                              )}
                            </>
                          )}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400">
                          {item.passedDate && (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              Filter Passed {formatShortIsoDate(item.passedDate) || item.passedDate} ·{' '}
                            </span>
                          )}
                          {isPreWatchlist
                            ? `Pre-Screened · Trigger: ${
                                record.eventType === 'BUYBACK'
                                  ? 'Confirmed Tender ≥ +20% + Vol ≥ 1.3×'
                                  : record.eventType === 'SPLIT'
                                    ? 'Ratio ≥ 2:1 + Vol ≥ 1.5×'
                                    : 'Ratio ≥ 1:1 + Vol ≥ 1.5×'
                              }`
                            : `Announced ${record.announceDate || 'Date N/A'} · Hold ${entry.totalHoldingTradingDays} Trading / ${entry.totalHoldingCalendarDays} Cal Days`}
                        </div>
                      </div>

                      <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5 text-xs">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                          Risk, Cost &amp; Tax (FY 2026-27)
                        </div>
                        <div className="text-slate-700 dark:text-slate-300">
                          Max Risk:{' '}
                          <strong className="font-mono text-red-600 dark:text-red-400">
                            -{formatInr(evaluated.maxRiskInr)}
                          </strong>{' '}
                          <span className="text-slate-500">
                            (Cap {formatInr(evaluated.allocatedCapitalCap)})
                          </span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-400">
                          Cost -{formatInr(entry.expectedCostInr)} (0.45%) · STCG -
                          {formatInr(entry.expectedStcgTaxInr)} (20.8%)
                        </div>
                        {record.eventType === 'BUYBACK' && evaluated.targetPrice > 0 ? (
                          <div className="text-slate-700 dark:text-slate-300">
                            Tender 100% @ {formatPrice(record.buybackPrice ?? 0)} · Unacc B/E{' '}
                            <strong className="font-mono text-blue-700 dark:text-blue-400">
                              {formatPrice(evaluated.unacceptedBreakevenPrice ?? 0)}
                            </strong>
                          </div>
                        ) : (
                          <div className="text-slate-500 dark:text-slate-400">
                            {entry.trailingSlNote}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Section 3: V2 Technical & Fundamental Metrics */}
                    <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                          Technical &amp; Fundamental Snapshot
                        </div>
                        {evaluated.bearishRegimeHalved && isPass && (
                          <span className="text-[10.5px] font-semibold text-amber-700 dark:text-amber-400">
                            -50% Bearish Size
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 tabular-nums">
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">Market Cap</div>
                          <div className="text-xs font-bold text-slate-900 dark:text-white mt-0.5">
                            {record.marketCapCr != null ? `₹${record.marketCapCr.toFixed(0)} Cr` : 'Unverified'}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">5D Delivery</div>
                          <div className="text-xs font-bold text-slate-900 dark:text-white mt-0.5">
                            {record.avgDelivery5dPct != null ? `${record.avgDelivery5dPct.toFixed(1)}%` : 'Unverified'}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">Pre-15D Move</div>
                          <div
                            className={`text-xs font-bold mt-0.5 ${
                              record.preAnnounce15dReturnPct != null && record.preAnnounce15dReturnPct > 15
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {record.preAnnounce15dReturnPct != null
                              ? `${record.preAnnounce15dReturnPct >= 0 ? '+' : ''}${record.preAnnounce15dReturnPct.toFixed(1)}%`
                              : 'Unverified'}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">RSI (14)</div>
                          <div
                            className={`text-xs font-bold mt-0.5 ${
                              record.rsi14 > 70
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {record.rsi14.toFixed(1)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">20D Med. Turnover</div>
                          <div className="text-xs font-bold text-slate-900 dark:text-white mt-0.5">
                            ₹{record.avgDailyValueCr.toFixed(1)} Cr
                          </div>
                        </div>
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            {record.roePct != null ? 'ROE / Band' : 'Band / ISIN'}
                          </div>
                          <div className="text-xs font-bold text-slate-900 dark:text-white mt-0.5 truncate">
                            {record.roePct != null
                              ? `${record.roePct.toFixed(1)}%${record.priceBandPct != null ? ` · ${record.priceBandPct}%` : ''}`
                              : record.priceBandPct != null
                                ? `${record.priceBandPct}% Band`
                                : record.isin || '—'}
                          </div>
                        </div>
                      </div>

                      {record.notes && (
                        <p className="text-[11.5px] text-slate-500 dark:text-slate-400 leading-relaxed pt-1">
                          {record.notes}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Sticky Modal Action Bar (Exact Long/Swing Pattern) */}
                <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2 pb-safe shrink-0 overscroll-contain">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.lifecycle === 'WATCHLIST' && isPass && (
                      <>
                        {onSaveToHistory && (
                          <button
                            type="button"
                            onClick={() => onSaveToHistory(item.id)}
                            className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors border ${
                              item.savedToHistory || savedLedgerIdSet.has(item.id)
                                ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                                : 'bg-white dark:bg-[#131A26] border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            {item.savedToHistory || savedLedgerIdSet.has(item.id) ? (
                              <BookmarkCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                            ) : (
                              <Bookmark className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {item.savedToHistory || savedLedgerIdSet.has(item.id)
                                ? 'Saved in History'
                                : 'Save to History'}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedItemId(null);
                            setBuyTarget(entry);
                          }}
                          className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold whitespace-nowrap transition-colors"
                        >
                          <Briefcase className="w-3.5 h-3.5" />
                          <span>Mark Bought</span>
                        </button>
                      </>
                    )}

                    {isBought && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedItemId(null);
                          setExitTarget(entry);
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold whitespace-nowrap transition-colors"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Mark Exited</span>
                      </button>
                    )}

                    {!isExited && (isPendingVerify || isPreWatchlist || missingBuybackOffer) && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedItemId(null);
                          setEditingItem(item);
                          setAddModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold whitespace-nowrap transition-colors"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>
                          {missingBuybackOffer
                            ? hi
                              ? 'Offer Price Daalein'
                              : 'Set Offer Price'
                            : 'Verify / Update'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setAiAuditTarget(item)}
                      disabled={isAuditingThis}
                      className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 text-xs font-semibold whitespace-nowrap hover:bg-blue-100/70 disabled:opacity-60"
                    >
                      {isAuditingThis ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>AI V2 Audit</span>
                    </button>

                    {onOpenDeepResearch && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedItemId(null);
                          onOpenDeepResearch(record.symbol);
                        }}
                        className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-blue-700 dark:text-blue-400 text-xs font-semibold whitespace-nowrap hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Search className="w-3.5 h-3.5" />
                        <span>HD Research</span>
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {(() => {
                      const safeFilingUrl = toSafeHttpUrl(record.sourceFilingUrl);
                      if (!safeFilingUrl) return null;
                      return (
                        <a
                          href={safeFilingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-emerald-700 dark:text-emerald-400 text-xs font-medium whitespace-nowrap hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>PDF</span>
                        </a>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={() => onInspectAudit(evaluated)}
                      className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-300 text-xs font-medium whitespace-nowrap hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Audit</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyV2Json(entry)}
                      className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-300 text-xs font-medium whitespace-nowrap hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      {copiedId === item.id ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedId === item.id ? 'Copied' : 'JSON'}</span>
                    </button>

                    {!isExited && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedItemId(null);
                          setEditingItem(item);
                          setAddModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-300 text-xs font-medium whitespace-nowrap hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setSelectedItemId(null);
                        onDeleteItem(item.id);
                      }}
                      className="inline-flex items-center justify-center min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      title="Delete from Radar"
                      aria-label={`Delete ${record.symbol}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Modals */}
      <AddEditUpcomingEventModal
        key={editingItem?.id || (addModalOpen ? 'new_open' : 'closed')}
        open={addModalOpen}
        editingItem={editingItem}
        config={config}
        lang={lang}
        onClose={() => {
          setAddModalOpen(false);
          setEditingItem(null);
        }}
        onSave={onAddOrUpdateItem}
      />

      <MarkBoughtModal
        key={buyTarget?.item.id || 'buy_closed'}
        target={buyTarget}
        onClose={() => setBuyTarget(null)}
        onConfirm={onMarkBought}
      />

      <MarkExitedModal
        key={exitTarget?.item.id || 'exit_closed'}
        target={exitTarget}
        onClose={() => setExitTarget(null)}
        onConfirm={onMarkExited}
        onFetchLivePrice={onFetchLivePrice}
      />

      <AiFilingAuditModal
        key={aiAuditTarget?.id || 'ai_audit_closed'}
        target={aiAuditTarget}
        onClose={() => setAiAuditTarget(null)}
        onRunAiAudit={onRunAiAudit}
      />
    </div>
  );
};
