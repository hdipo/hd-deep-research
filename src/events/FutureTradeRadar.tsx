import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Briefcase,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  HelpCircle,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  CorporateEventType,
  EvaluatedEventTrade,
  EventV2DecisionJson,
  StrategyConfig,
} from './types';
import { formatInr, formatPct, formatPrice } from './engine';
import { evaluateRadarItem, getTodayIso } from './radarEngine';
import type { EvaluatedRadarItem, FutureRadarItem, RadarBucket } from './radarTypes';
import type { PlannerLang } from './ScreenerCalculator';
import {
  AddEditUpcomingEventModal,
  AiFilingAuditModal,
  MarkBoughtModal,
  MarkExitedModal,
} from './FutureEventModals';

interface FutureTradeRadarProps {
  items: FutureRadarItem[];
  config: StrategyConfig;
  lang: PlannerLang;
  onAddOrUpdateItem: (item: FutureRadarItem) => void;
  onMarkBought: (id: string, buyPrice: number, buyDate: string, quantity: number) => void;
  onMarkExited: (id: string, exitPrice: number, exitDate: string) => void;
  onDeleteItem: (id: string) => void;
  onSyncLivePrices: () => void;
  onLoadLiveBseEvents: () => void;
  onRunAiAudit: (item: FutureRadarItem, filingText?: string) => Promise<EventV2DecisionJson | null>;
  aiAuditingIds?: Record<string, boolean>;
  isSyncingPrices?: boolean;
  isLoadingBseEvents?: boolean;
  syncStatusMessage?: string | null;
  onInspectAudit: (trade: EvaluatedEventTrade) => void;
  onOpenDeepResearch?: (symbol: string) => void;
}

type RadarFilterTab = 'ALL_ACTIVE' | RadarBucket;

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

export const FutureTradeRadar: React.FC<FutureTradeRadarProps> = ({
  items,
  config,
  lang,
  onAddOrUpdateItem,
  onMarkBought,
  onMarkExited,
  onDeleteItem,
  onSyncLivePrices,
  onLoadLiveBseEvents,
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
  const [showGuide, setShowGuide] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Modals
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<FutureRadarItem | null>(null);
  const [buyTarget, setBuyTarget] = useState<EvaluatedRadarItem | null>(null);
  const [exitTarget, setExitTarget] = useState<EvaluatedRadarItem | null>(null);
  const [aiAuditTarget, setAiAuditTarget] = useState<FutureRadarItem | null>(null);

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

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

  const evaluatedItems = useMemo(
    () =>
      items
        .filter((it) => !it.isSample)
        .map((item) => evaluateRadarItem(item, config, todayIso)),
    [items, config, todayIso]
  );

  // Pipeline Counts including V2 Pre-Watchlist & Pending Verification
  const counts = useMemo(() => {
    const upcomingBuy = evaluatedItems.filter(
      (e) => e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PASS'
    ).length;
    const preWatchlist = evaluatedItems.filter(
      (e) => e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PRE_WATCHLIST'
    ).length;
    const pendingVerify = evaluatedItems.filter(
      (e) => e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PENDING_VERIFICATION'
    ).length;
    const activeHolding = evaluatedItems.filter((e) => e.item.lifecycle === 'BOUGHT').length;
    const exitAlert = evaluatedItems.filter((e) => e.isExitAlert).length;
    const skippedTrap = evaluatedItems.filter(
      (e) => e.item.lifecycle !== 'EXITED' && e.evaluated.status === 'SKIP'
    ).length;
    const exited = evaluatedItems.filter((e) => e.item.lifecycle === 'EXITED').length;
    return {
      upcomingBuy,
      preWatchlist,
      pendingVerify,
      activeHolding,
      exitAlert,
      skippedTrap,
      exited,
    };
  }, [evaluatedItems]);

  const visibleItems = useMemo(() => {
    const filtered = evaluatedItems.filter((e) => {
      if (eventTypeFilter !== 'ALL' && e.item.record.eventType !== eventTypeFilter) return false;
      switch (bucketFilter) {
        case 'UPCOMING_BUY':
          return e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PASS';
        case 'PRE_WATCHLIST':
          return e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PRE_WATCHLIST';
        case 'PENDING_VERIFICATION':
          return e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PENDING_VERIFICATION';
        case 'ACTIVE_HOLDING':
          return e.item.lifecycle === 'BOUGHT';
        case 'EXIT_ALERT':
          return e.isExitAlert;
        case 'SKIPPED_TRAP':
          return e.item.lifecycle !== 'EXITED' && e.evaluated.status === 'SKIP';
        case 'EXITED':
          return e.item.lifecycle === 'EXITED';
        case 'ALL_ACTIVE':
        default:
          return e.item.lifecycle !== 'EXITED';
      }
    });

    const rank = (e: EvaluatedRadarItem) => {
      if (e.isExitAlert) return 0;
      if (e.item.lifecycle === 'BOUGHT') return 1;
      if (e.item.lifecycle === 'WATCHLIST' && e.evaluated.status === 'PASS') return 2;
      if (e.evaluated.status === 'PENDING_VERIFICATION') return 3;
      if (e.evaluated.status === 'PRE_WATCHLIST') return 4;
      if (e.evaluated.status === 'SKIP') return 5;
      return 6;
    };
    return filtered.slice().sort((a, b) => {
      const r = rank(a) - rank(b);
      if (r !== 0) return r;
      return a.daysUntilBuy - b.daysUntilBuy;
    });
  }, [evaluatedItems, bucketFilter, eventTypeFilter]);

  return (
    <div className="space-y-3">
      {/* 1. Primary Pipeline Strip (4 Core Buckets) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <button
          type="button"
          onClick={() =>
            setBucketFilter((prev) => (prev === 'UPCOMING_BUY' ? 'ALL_ACTIVE' : 'UPCOMING_BUY'))
          }
          className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${
            bucketFilter === 'UPCOMING_BUY'
              ? 'border-blue-600 bg-blue-50/80 dark:bg-blue-950/35 dark:border-blue-500'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-400 truncate">
              Ready to Buy
            </span>
            <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          </div>
          <div className="text-xl font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
            {counts.upcomingBuy}
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            setBucketFilter((prev) => (prev === 'ACTIVE_HOLDING' ? 'ALL_ACTIVE' : 'ACTIVE_HOLDING'))
          }
          className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${
            bucketFilter === 'ACTIVE_HOLDING'
              ? 'border-emerald-600 bg-emerald-50/80 dark:bg-emerald-950/35 dark:border-emerald-500'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 truncate">
              Active Trades
            </span>
            <Briefcase className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <div className="text-xl font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
            {counts.activeHolding}
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            setBucketFilter((prev) => (prev === 'EXIT_ALERT' ? 'ALL_ACTIVE' : 'EXIT_ALERT'))
          }
          className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${
            bucketFilter === 'EXIT_ALERT'
              ? 'border-amber-600 bg-amber-50/85 dark:bg-amber-950/40 dark:border-amber-500'
              : counts.exitAlert > 0
                ? 'border-amber-300 dark:border-amber-800 bg-amber-50/45 dark:bg-amber-950/20 hover:border-amber-400'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-400 flex items-center gap-1.5 truncate">
              <span>Exit Alert</span>
              {counts.exitAlert > 0 && (
                <span className="inline-flex h-1.5 w-1.5 rounded-full bg-amber-600 dark:bg-amber-400 animate-pulse shrink-0" />
              )}
            </span>
            <BellRing className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
          </div>
          <div className="text-xl font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
            {counts.exitAlert}
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            setBucketFilter((prev) => (prev === 'SKIPPED_TRAP' ? 'ALL_ACTIVE' : 'SKIPPED_TRAP'))
          }
          className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${
            bucketFilter === 'SKIPPED_TRAP'
              ? 'border-red-600 bg-red-50/80 dark:bg-red-950/35 dark:border-red-500'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-red-700 dark:text-red-400 truncate">
              Avoid / Skip
            </span>
            <ShieldAlert className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
          </div>
          <div className="text-xl font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
            {counts.skippedTrap}
          </div>
        </button>
      </div>

      {/* V2 Gate Buckets Row (Shown when Pre-Watchlist or Pending Verification items exist) */}
      {(counts.pendingVerify > 0 || counts.preWatchlist > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {counts.pendingVerify > 0 && (
            <button
              type="button"
              onClick={() =>
                setBucketFilter((prev) =>
                  prev === 'PENDING_VERIFICATION' ? 'ALL_ACTIVE' : 'PENDING_VERIFICATION'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-semibold transition-colors ${
                bucketFilter === 'PENDING_VERIFICATION'
                  ? 'border-amber-600 bg-amber-100/80 dark:bg-amber-950/50 text-amber-900 dark:text-amber-300'
                  : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20 text-amber-800 dark:text-amber-300 hover:bg-amber-100/60'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5" />
              <span>Verify Data ({counts.pendingVerify})</span>
            </button>
          )}
          {counts.preWatchlist > 0 && (
            <button
              type="button"
              onClick={() =>
                setBucketFilter((prev) =>
                  prev === 'PRE_WATCHLIST' ? 'ALL_ACTIVE' : 'PRE_WATCHLIST'
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-semibold transition-colors ${
                bucketFilter === 'PRE_WATCHLIST'
                  ? 'border-indigo-600 bg-indigo-100/80 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-300'
                  : 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/60 dark:bg-indigo-950/20 text-indigo-800 dark:text-indigo-300 hover:bg-indigo-100/60'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Pre-Watchlist ({counts.preWatchlist})</span>
            </button>
          )}
        </div>
      )}

      {/* 2. Clean Action Toolbar (Zero Demo / Reset / CSV Clutter) */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-2.5 sm:p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setEditingItem(null);
                setAddModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Event</span>
            </button>

            <button
              type="button"
              onClick={onLoadLiveBseEvents}
              disabled={isLoadingBseEvents}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 hover:bg-blue-100/70 dark:hover:bg-blue-950/50 text-xs font-semibold text-blue-800 dark:text-blue-300 transition-colors disabled:opacity-60"
            >
              <Radio className={`w-3.5 h-3.5 ${isLoadingBseEvents ? 'animate-pulse' : ''}`} />
              <span>{isLoadingBseEvents ? 'Scanning 4,500+...' : 'Refresh All-India Feed'}</span>
            </button>

            <button
              type="button"
              onClick={onSyncLivePrices}
              disabled={isSyncingPrices || evaluatedItems.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/50 text-xs font-semibold text-emerald-800 dark:text-emerald-300 transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingPrices ? 'animate-spin' : ''}`} />
              <span>{isSyncingPrices ? 'Syncing...' : 'Sync Live'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#0B0F17]">
              <button
                type="button"
                onClick={() => setBucketFilter('ALL_ACTIVE')}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  bucketFilter === 'ALL_ACTIVE'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                All ({evaluatedItems.length - counts.exited})
              </button>
              <button
                type="button"
                onClick={() => setBucketFilter('EXITED')}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  bucketFilter === 'EXITED'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Done ({counts.exited})
              </button>
            </div>

            <select
              value={eventTypeFilter}
              onChange={(e) => setEventTypeFilter(e.target.value as 'ALL' | CorporateEventType)}
              aria-label="Filter Radar by Event Type"
              className="h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-[11px] text-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Types</option>
              <option value="BUYBACK">Buyback</option>
              <option value="SPLIT">Split</option>
              <option value="BONUS">Bonus</option>
            </select>

            <button
              type="button"
              onClick={() => setShowGuide((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                showGuide
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>{hi ? 'Guide' : 'Guide'}</span>
            </button>
          </div>
        </div>

        {/* Optional V2 Quick Guide */}
        {showGuide && (
          <div className="rounded-lg border border-blue-200/80 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/20 p-3 text-xs text-slate-700 dark:text-slate-300 space-y-1.5">
            <div className="font-semibold text-slate-900 dark:text-white">
              All-India 4,500+ NSE &amp; BSE V2 Engine — 4 Clear Buckets:
            </div>
            <p>
              <strong className="text-emerald-700 dark:text-emerald-400">1. BUY (PASS):</strong>{' '}
              {hi
                ? 'Split/Bonus 5-Gate (Ratio >= 5:1, Price <= ₹300, 15D <= +15% & RSI <= 70, Vol >= 1.5x, ROE > 0%) ya Buyback 4-Gate (Tender, Premium >= 20%, Price <= ₹1,500, 15D <= +15%, RSI <= 70, Vol >= 1.3x) sabhi rules pass.'
                : 'Passes all active backtested rules — Split/Bonus 5-Gate or Buyback 4-Gate + Dual-Exit T-1 check. Enter 9:45–10:15 AM IST above Intraday VWAP with strict Stop Loss.'}
            </p>
            <p>
              <strong className="text-amber-700 dark:text-amber-400">2. VERIFY / PRE-WATCHLIST:</strong>{' '}
              {hi
                ? 'Agar Buyback Offer Price filing me nahi mila ya sirf Board Meeting Intimation hai, toh engine fresh buy block karta hai. Official Filing PDF dekh kar "Offer Price Daalein" ya "AI V2 Audit" se confirm karein.'
                : 'Missing Buyback Offer Price or Intimation-only filings block fresh buys automatically. Confirm via "Set Offer Price" or "AI V2 Audit".'}
            </p>
            <p>
              <strong className="text-red-700 dark:text-red-400">3. AVOID (SKIP):</strong>{' '}
              {hi
                ? 'Ex-Date T-1 pahunch chuka ho, ratio < 5:1, price limit se upar ho, pre-rally > +15% / RSI > 70, low volume spike, ROE <= 0%, ya Open Market buyback wale stocks turant skip.'
                : 'Entry window closed (T-1 reached), ratio < 5:1, price above cap, pre-rally > +15% / RSI > 70, low volume confirmation, ROE <= 0%, or Open Market buybacks are hard-skipped.'}
            </p>
          </div>
        )}
      </div>

      {syncStatusMessage && (
        <div className="rounded-xl border border-blue-200/80 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/25 px-3.5 py-2 text-xs text-blue-800 dark:text-blue-300">
          {syncStatusMessage}
        </div>
      )}

      {/* 3. Ultra-Clean Stock Cards */}
      {visibleItems.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-7 text-center space-y-2">
          {isLoadingBseEvents && evaluatedItems.length === 0 ? (
            <>
              <div className="inline-flex items-center justify-center gap-2 text-sm font-semibold text-blue-700 dark:text-blue-400">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {hi
                    ? 'All-India 4,500+ NSE & BSE Live Corporate Actions scan ho rahe hain...'
                    : 'Scanning All-India 4,500+ NSE & BSE Buybacks, Splits & Bonuses...'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {hi
                  ? 'MCap, 5D Delivery %, 15D Return %, ASM/GSM, EMA aur RSI live fetch ho raha hai.'
                  : 'Fetching real MCap, 5D Delivery %, 15D Return %, ASM/GSM, EMA and RSI.'}
              </p>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {hi ? 'Is filter me koi event nahi hai.' : 'No events match this filter.'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {hi
                  ? 'Upar kisi doosre card par tap karein, "Refresh All-India Feed" dabayein, ya "+ Add Event" se naya stock jodein.'
                  : 'Tap another filter tile above, click "Refresh All-India Feed", or use "+ Add Event".'}
              </p>
              {bucketFilter !== 'ALL_ACTIVE' && (
                <button
                  type="button"
                  onClick={() => setBucketFilter('ALL_ACTIVE')}
                  className="mt-1 inline-flex items-center px-3 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800 transition-colors"
                >
                  {hi ? 'Sabhi Events Dikhao' : 'Show All Events'}
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleItems.map((entry) => {
            const { item, evaluated } = entry;
            const { record } = item;
            const isPass = evaluated.status === 'PASS';
            const isPreWatchlist = evaluated.status === 'PRE_WATCHLIST';
            const isPendingVerify = evaluated.status === 'PENDING_VERIFICATION';
            const isBought = item.lifecycle === 'BOUGHT';
            const isExited = item.lifecycle === 'EXITED';
            const isBlockedWatchlist = !isPass && !isBought && !isExited;
            const isExpanded = Boolean(expandedIds[item.id]);
            const isAuditingThis = Boolean(aiAuditingIds[item.id]);

            const displayCmp =
              typeof item.liveCmp === 'number' && item.liveCmp > 0
                ? item.liveCmp
                : entry.effectiveEntryPrice;

            const shortEventTag =
              record.eventType === 'BUYBACK'
                ? record.buybackPrice && record.buybackPrice > 0
                  ? `BUYBACK @ ${formatPrice(record.buybackPrice)}`
                  : 'BUYBACK'
                : record.eventType === 'SPLIT'
                  ? `SPLIT ${record.splitRatioLabel || '1:2'}`
                  : `BONUS ${record.bonusRatioLabel || '1:1'}`;

            const missingBuybackOffer =
              record.eventType === 'BUYBACK' && (!record.buybackPrice || record.buybackPrice <= 0);

            const displayScore =
              item.aiAuditResult?.final_decision.ai_conviction_score ?? evaluated.aiConvictionScore;

            return (
              <div
                key={item.id}
                className={`rounded-xl border bg-white dark:bg-[#131A26] overflow-hidden ${
                  entry.isExitAlert
                    ? 'border-amber-400 dark:border-amber-700'
                    : isBought
                      ? 'border-emerald-300 dark:border-emerald-800/80'
                      : isPendingVerify && !isExited
                        ? 'border-amber-300/80 dark:border-amber-800/70'
                        : isPreWatchlist && !isExited
                          ? 'border-indigo-300/80 dark:border-indigo-800/70'
                          : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                {/* Clean Card Header */}
                <div className="px-3.5 sm:px-4 py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <h3 className="text-sm sm:text-base font-display font-bold text-slate-900 dark:text-white truncate">
                        {record.stockName}
                      </h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5 text-[11px] font-mono">
                      <span className="font-semibold text-slate-500 dark:text-slate-400">
                        {record.symbol}
                        {record.bseScripCode ? ` (${record.exchange} · ${record.bseScripCode})` : ` (${record.exchange})`}
                      </span>
                      <span className="text-slate-300 dark:text-slate-600">·</span>
                      <span className="font-bold text-blue-700 dark:text-blue-400">
                        {shortEventTag}
                      </span>
                      <span className="text-slate-300 dark:text-slate-600">·</span>
                      <span className="text-slate-500 dark:text-slate-400">
                        Score {displayScore}/100
                      </span>
                      {evaluated.bearishRegimeHalved && isPass && (
                        <>
                          <span className="text-slate-300 dark:text-slate-600">·</span>
                          <span className="text-amber-700 dark:text-amber-400 font-semibold">
                            -50% Bearish Size
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <div className="flex items-baseline gap-1.5 tabular-nums">
                      <span className="text-sm sm:text-base font-mono font-bold text-slate-900 dark:text-white">
                        {formatPrice(displayCmp)}
                      </span>
                      {item.liveCmpUpdatedAt && (
                        <span className="text-[9px] font-mono font-bold text-emerald-700 dark:text-emerald-400">
                          LIVE
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {entry.isExitAlert && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-600 text-white text-[10px] font-mono font-bold">
                          <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                          <span>EXIT</span>
                        </span>
                      )}

                      {isExited ? (
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-mono font-bold">
                          DONE
                        </span>
                      ) : isBought ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-mono font-bold">
                          <ShieldCheck className="w-3 h-3" />
                          <span>HOLDING</span>
                        </span>
                      ) : isPass ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] font-mono font-bold">
                          <ShieldCheck className="w-3 h-3" />
                          <span>BUY (PASS)</span>
                        </span>
                      ) : isPreWatchlist ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 text-[10px] font-mono font-bold">
                          <Clock className="w-3 h-3" />
                          <span>PRE-WATCHLIST</span>
                        </span>
                      ) : isPendingVerify ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-mono font-bold">
                          <HelpCircle className="w-3 h-3" />
                          <span>VERIFY DATA</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 text-[10px] font-mono font-bold">
                          <ShieldAlert className="w-3 h-3" />
                          <span>AVOID</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Optional AI V2 2-Line Hinglish Verdict Banner */}
                {item.aiAuditResult && (
                  <div className="mx-3.5 sm:mx-4 mb-2.5 rounded-lg border border-blue-200/80 dark:border-blue-900/50 bg-blue-50/55 dark:bg-blue-950/20 px-3 py-2 text-xs text-slate-800 dark:text-slate-200 flex items-start gap-2">
                    <Sparkles className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <span className="font-mono text-[10px] font-bold uppercase text-blue-700 dark:text-blue-400 mr-1.5">
                        AI V2 ({item.aiAuditResult.final_decision.bucket}):
                      </span>
                      <span>{item.aiAuditResult.final_decision.summary_hinglish}</span>
                    </div>
                  </div>
                )}

                {/* Event Milestone Move Tracker (Board Meeting -> Final -> Aaj Tak %) */}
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
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-slate-700 dark:text-slate-300';

                    return (
                      <div className="mx-3.5 sm:mx-4 mb-2.5 grid grid-cols-3 gap-1.5 tabular-nums">
                        <div className="rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-50/75 dark:bg-[#0B0F17] px-2.5 py-1.5">
                          <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                            {hi ? 'Board Mtg → Final' : 'Board Mtg → Final'}
                          </div>
                          <div className={`text-xs sm:text-sm font-mono font-bold mt-0.5 ${pctTone(aToFPct)}`}>
                            {aToFPct !== null ? formatPct(aToFPct, true) : finDateLabel ? '—' : 'Pending'}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                            {bmDateLabel || '—'} → {finDateLabel || 'TBA'}
                          </div>
                          {bmPx !== null && finPx !== null && (
                            <div className="text-[9px] font-mono text-slate-400 dark:text-slate-500 truncate">
                              {formatPrice(bmPx)} → {formatPrice(finPx)}
                            </div>
                          )}
                        </div>

                        <div className="rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-50/75 dark:bg-[#0B0F17] px-2.5 py-1.5">
                          <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                            {hi ? 'Final Day → Aaj Tak' : 'Final Day → Today'}
                          </div>
                          <div className={`text-xs sm:text-sm font-mono font-bold mt-0.5 ${pctTone(fToTPct)}`}>
                            {fToTPct !== null ? formatPct(fToTPct, true) : finDateLabel ? '—' : 'Pending'}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                            Final: {finDateLabel || 'TBA'}
                          </div>
                          {finPx !== null && (
                            <div className="text-[9px] font-mono text-slate-400 dark:text-slate-500 truncate">
                              {formatPrice(finPx)} → {formatPrice(displayCmp)}
                            </div>
                          )}
                        </div>

                        <div className="rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-50/75 dark:bg-[#0B0F17] px-2.5 py-1.5">
                          <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                            {hi ? 'Announce → Aaj Tak' : 'Announce → Today'}
                          </div>
                          <div className={`text-xs sm:text-sm font-mono font-bold mt-0.5 ${pctTone(aToTPct)}`}>
                            {aToTPct !== null ? formatPct(aToTPct, true) : '—'}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                            {bmDateLabel ? `${bmDateLabel} → Today` : 'Date N/A'}
                          </div>
                          {bmPx !== null && (
                            <div className="text-[9px] font-mono text-slate-400 dark:text-slate-500 truncate">
                              {formatPrice(bmPx)} → {formatPrice(displayCmp)}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                {/* CASE A: BLOCKED WATCHLIST (PRE_WATCHLIST / PENDING_VERIFICATION / AVOID SKIP) */}
                {isBlockedWatchlist ? (
                  <div className="px-3.5 sm:px-4 pb-3 space-y-2.5">
                    {isPreWatchlist ? (
                      <div className="rounded-lg border border-indigo-200/80 dark:border-indigo-900/50 bg-indigo-50/55 dark:bg-indigo-950/20 px-3 py-2 text-xs text-indigo-900 dark:text-indigo-200 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          <strong className="font-semibold">Board Intimation Only: </strong>
                          {hi
                            ? 'Proposal abhi approve nahi hua — Board Approved Outcome / Record Date tak fresh buy blocked hai.'
                            : 'Proposal not yet board-approved — fresh buy blocked until Board Outcome / Record Date.'}
                        </span>
                        <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400 shrink-0 tabular-nums">
                          Date {record.recordOrExDate}
                        </span>
                      </div>
                    ) : isPendingVerify ? (
                      <div className="rounded-lg border border-amber-200/80 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          <strong className="font-semibold">
                            {hi ? 'Verify Karna Zaroori Hai: ' : 'Pending V2 Verification: '}
                          </strong>
                          {evaluated.missingUnverifiedFields.join(' · ')}
                        </span>
                        <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400 shrink-0 tabular-nums">
                          Ex-Date {record.recordOrExDate}
                        </span>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-red-200/80 dark:border-red-900/50 bg-red-50/55 dark:bg-red-950/20 px-3 py-2 text-xs text-red-800 dark:text-red-300 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          <strong className="font-semibold">
                            {hi ? 'Kyun Avoid karein: ' : 'Why Avoid: '}
                          </strong>
                          {evaluated.rejectionTags.join(' · ')}
                        </span>
                        <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400 shrink-0 tabular-nums">
                          Ex-Date {record.recordOrExDate}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(isPendingVerify || isPreWatchlist || missingBuybackOffer) && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingItem(item);
                              setAddModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-100 dark:hover:bg-amber-950/50 transition-colors"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>
                              {missingBuybackOffer
                                ? hi
                                  ? 'Offer Price Daalein'
                                  : 'Set Offer Price'
                                : isPreWatchlist
                                  ? 'Update Stage'
                                  : 'Verify Data'}
                            </span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setAiAuditTarget(item)}
                          disabled={isAuditingThis}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-100/70 dark:hover:bg-blue-950/50 transition-colors disabled:opacity-60"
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
                            onClick={() => onOpenDeepResearch(record.symbol)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-blue-700 dark:text-blue-400 text-xs font-semibold hover:bg-blue-50/70 dark:hover:bg-blue-950/30 transition-colors"
                          >
                            <Search className="w-3.5 h-3.5" />
                            <span>HD Check</span>
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleExpanded(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                      >
                        <span>Full Details</span>
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  /* CASE B: PASS / ACTIVE HOLDING / COMPLETED — Clean 3-Box Core Strip */
                  <div className="px-3.5 sm:px-4 pb-3 space-y-2.5">
                    {/* Live Active Holding Running P&L + SL Safety Strip */}
                    {isBought &&
                      (() => {
                        const livePrice = displayCmp;
                        const livePnlInr =
                          (livePrice - entry.effectiveEntryPrice) * entry.effectiveQuantity;
                        const livePnlPct =
                          entry.effectiveEntryPrice > 0
                            ? ((livePrice - entry.effectiveEntryPrice) /
                                entry.effectiveEntryPrice) *
                              100
                            : 0;
                        const slHitLive = livePrice <= evaluated.stopLossPrice;
                        const targetHitLive =
                          !slHitLive &&
                          evaluated.targetPrice > 0 &&
                          livePrice >= evaluated.targetPrice;
                        const slBufferPct =
                          evaluated.stopLossPrice > 0
                            ? ((livePrice - evaluated.stopLossPrice) / evaluated.stopLossPrice) *
                              100
                            : 0;
                        const nearSlLive = !slHitLive && slBufferPct <= 1.5;

                        const hitTimeLabel = slHitLive
                          ? formatHitTimeIst(item.slHitAt || item.liveCmpUpdatedAt || new Date().toISOString())
                          : targetHitLive || item.targetHitAt
                            ? formatHitTimeIst(item.targetHitAt || item.liveCmpUpdatedAt || new Date().toISOString())
                            : null;

                        return (
                          <div
                            className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums ${
                              slHitLive
                                ? 'bg-red-50 dark:bg-red-950/35 border-red-200 dark:border-red-900/60'
                                : targetHitLive || item.targetHitAt
                                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/50'
                                  : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            <span
                              className={`font-mono font-bold ${
                                livePnlInr >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {livePnlInr >= 0 ? 'Live P&L' : 'Live Loss'}:{' '}
                              {formatInr(livePnlInr, true)} ({formatPct(livePnlPct, true)})
                            </span>

                            <span
                              className={`font-mono font-bold text-[11px] ${
                                slHitLive
                                  ? 'text-red-700 dark:text-red-400'
                                  : targetHitLive || item.targetHitAt
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : nearSlLive
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {slHitLive
                                ? `SL HIT${hitTimeLabel ? ` · ${hitTimeLabel}` : ''}`
                                : targetHitLive || item.targetHitAt
                                  ? `TARGET HIT${hitTimeLabel ? ` · ${hitTimeLabel}` : ''}`
                                  : nearSlLive
                                    ? `NEAR SL (+${slBufferPct.toFixed(1)}%)`
                                    : `SL SAFE (+${slBufferPct.toFixed(1)}%)`}
                            </span>
                          </div>
                        );
                      })()}

                    {/* SEBI ₹2L or Gap-Up Warning */}
                    {(evaluated.sebiLimitWarning || entry.gapUpWarning) && !isExited && (
                      <div className="space-y-1.5">
                        {evaluated.sebiLimitWarning && (
                          <div className="px-2.5 py-2 rounded-lg bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 flex items-start gap-2 text-[11px] text-red-800 dark:text-red-300">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>{evaluated.sebiLimitWarning}</span>
                          </div>
                        )}
                        {entry.gapUpWarning && (
                          <div className="px-2.5 py-2 rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-300">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>{entry.gapUpWarning}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Buyback Dual-Action T-1 Strategy Verdict Badge (Passed / Active Buybacks Only) */}
                    {record.eventType === 'BUYBACK' &&
                      !isExited &&
                      (isPass || isBought) &&
                      evaluated.buybackDualExitBadge && (
                        <div
                          className={`px-2.5 py-2 rounded-lg border flex flex-col gap-1 text-[11px] tabular-nums ${
                            evaluated.buybackDualExitMode === 'HOLD_FOR_FULL_TENDER'
                              ? 'bg-emerald-50/85 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                              : 'bg-amber-50/85 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-bold uppercase ${
                                evaluated.buybackDualExitMode === 'HOLD_FOR_FULL_TENDER'
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-amber-600 text-white'
                              }`}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              <span>{evaluated.buybackDualExitBadge}</span>
                            </span>
                            {typeof evaluated.buybackRemainingPremiumPct === 'number' && (
                              <span className="font-mono font-bold text-[10px]">
                                Rem. Premium:{' '}
                                {evaluated.buybackRemainingPremiumPct >= 0 ? '+' : ''}
                                {evaluated.buybackRemainingPremiumPct.toFixed(1)}%
                              </span>
                            )}
                          </div>
                          {evaluated.buybackDualExitAdvice && (
                            <p className="text-[11px] leading-snug opacity-90">
                              {evaluated.buybackDualExitAdvice}
                            </p>
                          )}
                        </div>
                      )}

                    {/* 3-Box Core Strip (BUY | STOP LOSS | EXIT / TARGET) */}
                    <div className="grid grid-cols-3 gap-2 tabular-nums">
                      <div className="rounded-lg border border-blue-200/80 dark:border-blue-900/50 bg-blue-50/45 dark:bg-blue-950/20 px-2.5 py-2">
                        <div className="text-[10px] font-mono font-bold uppercase text-blue-700 dark:text-blue-400">
                          {isBought ? 'Bought' : 'Buy'}
                        </div>
                        <div className="text-xs sm:text-sm font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                          {formatPrice(entry.effectiveEntryPrice)}
                        </div>
                        <div className="text-[10px] font-mono text-slate-600 dark:text-slate-400 mt-0.5 truncate">
                          {entry.effectiveBuyDate}
                        </div>
                      </div>

                      <div className="rounded-lg border border-red-200/80 dark:border-red-900/50 bg-red-50/45 dark:bg-red-950/20 px-2.5 py-2">
                        <div className="text-[10px] font-mono font-bold uppercase text-red-700 dark:text-red-400">
                          Stop Loss
                        </div>
                        <div className="text-xs sm:text-sm font-mono font-bold text-red-700 dark:text-red-400 mt-0.5">
                          {formatPrice(evaluated.stopLossPrice)}
                        </div>
                        <div className="text-[10px] font-mono text-red-600/90 dark:text-red-400/90 mt-0.5">
                          -{evaluated.stopLossPct}%
                        </div>
                      </div>

                      <div className="rounded-lg border border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/45 dark:bg-emerald-950/20 px-2.5 py-2">
                        <div className="text-[10px] font-mono font-bold uppercase text-emerald-700 dark:text-emerald-400">
                          {isExited ? 'Realized' : 'Exit / Tgt'}
                        </div>
                        <div className="text-xs sm:text-sm font-mono font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                          {evaluated.targetPrice > 0
                            ? formatPrice(evaluated.targetPrice)
                            : 'T-1 Exit'}
                        </div>
                        <div className="text-[10px] font-mono text-slate-600 dark:text-slate-400 mt-0.5 truncate">
                          {entry.effectiveSellDate} · 3:15 PM
                        </div>
                      </div>
                    </div>

                    {/* 1-Line Clear Summary */}
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                      <span>
                        <strong className="text-slate-900 dark:text-white">
                          {entry.effectiveQuantity} Qty
                        </strong>{' '}
                        ({formatInr(entry.effectiveInvestedAmount)}) · {entry.totalHoldingTradingDays}d
                        {' · '}
                        <strong
                          className={
                            entry.expectedNetPnl >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }
                        >
                          Net {formatInr(entry.expectedNetPnl, true)} (
                          {formatPct(entry.expectedNetRoiPct, true)})
                        </strong>
                      </span>

                      <span
                        className={`font-semibold ${
                          entry.isExitAlert
                            ? 'text-amber-700 dark:text-amber-400'
                            : entry.buyCountdownTone === 'today'
                              ? 'text-blue-700 dark:text-blue-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {isExited
                          ? `Exited ${item.actualExitDate || entry.effectiveSellDate}`
                          : entry.isExitAlert
                            ? entry.sellCountdownLabel
                            : entry.buyCountdownLabel}
                      </span>
                    </div>

                    {/* Clean Primary Action + AI Audit + Full Details Toggle */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.lifecycle === 'WATCHLIST' && isPass && (
                          <button
                            type="button"
                            onClick={() => setBuyTarget(entry)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Mark as Bought</span>
                          </button>
                        )}

                        {item.lifecycle === 'BOUGHT' && (
                          <button
                            type="button"
                            onClick={() => setExitTarget(entry)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition-colors"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Mark as Exited</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setAiAuditTarget(item)}
                          disabled={isAuditingThis}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-100/60 transition-colors disabled:opacity-60"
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
                            onClick={() => onOpenDeepResearch(record.symbol)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-blue-700 dark:text-blue-400 text-xs font-semibold hover:bg-blue-50/70 dark:hover:bg-blue-950/30 transition-colors"
                          >
                            <Search className="w-3.5 h-3.5" />
                            <span>HD Check</span>
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleExpanded(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                      >
                        <span>Full Details</span>
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {/* Collapsible Full Details Drawer */}
                {isExpanded && (
                  <div className="px-3.5 sm:px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/75 dark:bg-[#0B0F17] space-y-2.5 text-xs">
                    {/* V2 All-India Metrics Strip */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-600 dark:text-slate-400 tabular-nums">
                      <span>
                        MCap:{' '}
                        <strong className="text-slate-900 dark:text-white">
                          {record.marketCapCr != null ? `₹${record.marketCapCr.toFixed(0)} Cr` : 'Unverified'}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        5D Del:{' '}
                        <strong className="text-slate-900 dark:text-white">
                          {record.avgDelivery5dPct != null ? `${record.avgDelivery5dPct.toFixed(1)}%` : 'Unverified'}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        Pre-15D:{' '}
                        <strong
                          className={
                            record.preAnnounce15dReturnPct != null && record.preAnnounce15dReturnPct > 15
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-900 dark:text-white'
                          }
                        >
                          {record.preAnnounce15dReturnPct != null
                            ? `${record.preAnnounce15dReturnPct >= 0 ? '+' : ''}${record.preAnnounce15dReturnPct.toFixed(1)}%`
                            : 'Unverified'}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        RSI:{' '}
                        <strong
                          className={
                            record.rsi14 > 70
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-900 dark:text-white'
                          }
                        >
                          {record.rsi14.toFixed(1)}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        20D Val:{' '}
                        <strong className="text-slate-900 dark:text-white">
                          ₹{record.avgDailyValueCr.toFixed(1)} Cr
                        </strong>
                      </span>
                      {record.roePct != null && (
                        <>
                          <span>·</span>
                          <span>
                            ROE:{' '}
                            <strong className="text-slate-900 dark:text-white">
                              {record.roePct.toFixed(1)}%
                            </strong>
                          </span>
                        </>
                      )}
                      {record.isin && (
                        <>
                          <span>·</span>
                          <span>
                            ISIN:{' '}
                            <strong className="text-slate-700 dark:text-slate-300">
                              {record.isin}
                            </strong>
                          </span>
                        </>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 tabular-nums">
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-2.5 space-y-1">
                        <div className="text-[10px] font-mono font-bold uppercase text-slate-500 dark:text-slate-400">
                          Entry &amp; Schedule
                        </div>
                        <div className="text-slate-800 dark:text-slate-200">
                          Buy Zone:{' '}
                          <strong className="font-mono">
                            {formatPrice(entry.idealBuyMinPrice)}–{formatPrice(entry.idealBuyMaxPrice)}
                          </strong>{' '}
                          <span className="text-[11px] text-slate-500">(9:45–10:15 AM, &gt;VWAP)</span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-400">
                          Ex / Record Date:{' '}
                          <strong className="font-mono text-slate-900 dark:text-white">
                            {record.recordOrExDate}
                          </strong>
                          {!item.recordDateConfirmed && !isExited && (
                            <span className="ml-1.5 text-amber-700 dark:text-amber-400 font-semibold">
                              (Unconfirmed)
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Announced {record.announceDate} · Hold {entry.totalHoldingTradingDays}{' '}
                          Trading / {entry.totalHoldingCalendarDays} Cal Days
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-2.5 space-y-1">
                        <div className="text-[10px] font-mono font-bold uppercase text-slate-500 dark:text-slate-400">
                          Risk, Cost &amp; Exit Plan (FY 2026-27)
                        </div>
                        <div className="text-slate-800 dark:text-slate-200">
                          Max Risk:{' '}
                          <strong className="font-mono text-red-700 dark:text-red-400">
                            -{formatInr(evaluated.maxRiskInr)}
                          </strong>{' '}
                          <span className="text-[11px] text-slate-500">
                            (Cap {formatInr(evaluated.allocatedCapitalCap)})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-400">
                          Post 0.35% Cost (-{formatInr(entry.expectedCostInr)}) &amp; 20% STCG (-
                          {formatInr(entry.expectedStcgTaxInr)})
                        </div>
                        {record.eventType === 'BUYBACK' && evaluated.targetPrice > 0 ? (
                          <div className="text-[11px] text-slate-700 dark:text-slate-300">
                            Tender 100% @ {formatPrice(record.buybackPrice ?? 0)} · Unacc B/E{' '}
                            <strong className="font-mono text-blue-700 dark:text-blue-400">
                              {formatPrice(evaluated.unacceptedBreakevenPrice ?? 0)}
                            </strong>
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {entry.trailingSlNote}
                          </div>
                        )}
                      </div>
                    </div>

                    {isBought && (
                      <div className="space-y-1">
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

                    {record.notes && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {record.notes}
                      </div>
                    )}

                    {/* Secondary Management Actions */}
                    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1 border-t border-slate-200/80 dark:border-slate-800">
                      {record.sourceFilingUrl && (
                        <a
                          href={record.sourceFilingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Filing PDF</span>
                        </a>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleCopyV2Json(entry)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-blue-700 dark:text-blue-400"
                      >
                        {copiedId === item.id ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedId === item.id ? 'JSON Copied' : 'Copy V2 JSON'}</span>
                      </button>

                      {!isExited && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingItem(item);
                            setAddModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>{item.recordDateConfirmed ? 'Edit / Verify' : 'Confirm Ex-Date'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onInspectAudit(evaluated)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-300"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Audit Rules</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteItem(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium"
                        title="Delete from Radar"
                        aria-label={`Delete ${record.symbol}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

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
