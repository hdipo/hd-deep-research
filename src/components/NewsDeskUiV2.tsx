import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  Briefcase,
  Check,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  ExternalLink,
  FileDown,
  Info,
  Loader2,
  LogOut,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  NewsIntradayCall,
  NewsIntradayDeskResponse,
  NewsWaitItem,
} from '../types';
import { NEWS_DESK_CONFIG } from '../../server/newsDeskConfig';
import { getLifecycleCardGuidanceTextV2 } from '../../server/newsLifecycleV2';
import { toSafeHttpUrl } from '../utils/safeHelpers';
import {
  formatNewsCardLevelV2,
  formatNewsRankV2,
  getNewsUiV2StatusStyle,
} from '../utils/newsUiV2Config';
import { buildSimpleNewsSummaryHinglish } from '../utils/newsSimpleSummary';
import { NewsPipelineStatusPanel } from './NewsPipelineStatusPanel';
import { NewsWaitListPanel, WAIT_LIST_UI_CONTRACT } from './NewsWaitListPanel';

type DeskTab = 'morning' | 'live' | 'closed' | 'wait';
type SortMode = 'rank' | 'newest';

interface QtyGuideInfo {
  shares: number;
  riskRupees: number;
  isHalfQty: boolean;
}

export interface NewsDeskUiV2Props {
  deskData: NewsIntradayDeskResponse | null;
  loading: boolean;
  errorMsg: string | null;
  activeTab: DeskTab;
  onTabChange: (tab: DeskTab) => void;
  sortMode: SortMode;
  onToggleSort: () => void;
  morningRows: NewsIntradayCall[];
  liveRows: NewsIntradayCall[];
  closedRows: NewsIntradayCall[];
  waitRows: NewsWaitItem[];
  activeRows: NewsIntradayCall[];
  stopForToday: boolean;
  showPipelineStatus: boolean;
  showWaitTab: boolean;
  showWatchlistGuidance: boolean;
  capitalInput: string;
  onCapitalChange: (val: string) => void;
  riskPctInput: string;
  onRiskPctChange: (val: string) => void;
  computeQtyGuide: (call: NewsIntradayCall) => QtyGuideInfo | null;
  selectedCall: NewsIntradayCall | null;
  onSelectCall: (call: NewsIntradayCall | null) => void;
  addedSymbol: string | null;
  firebaseUser: User | null;
  syncState: 'idle' | 'syncing' | 'synced' | 'error';
  syncMessage: string | null;
  onFirebaseSignIn: () => void;
  onFirebaseSignOut: () => void;
  onDownloadRulesPdf: () => void;
  onOpenRulesModal: () => void;
  onOpenDeepResearch: (symbol: string) => void;
  onAddToPortfolioClick: (call: NewsIntradayCall) => void;
}

function fmtIstTimeShort(iso?: string | null): string {
  if (!iso) return 'DATA NOT AVAILABLE';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'DATA NOT AVAILABLE';
  try {
    return d.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return 'DATA NOT AVAILABLE';
  }
}

function fmtIstDateShort(iso?: string | null): string {
  if (!iso) return 'DATA NOT AVAILABLE';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'DATA NOT AVAILABLE';
  try {
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return 'DATA NOT AVAILABLE';
  }
}

function fmtSignedR(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0.00R';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}R`;
}

const EXECUTION_NOTE_V2 =
  '09:20:05 IST par completed 09:15–09:20 5m candle se Static SL-Limit Trigger, Limit, SL aur Target (1.6R) lock. 09:20–11:30 IST window me SL-Limit (MIS) lagao.';

/**
 * PART 8: UI V2 — Mobile-first (360–412px) News Desk styling.
 * Strict styling-only presentation:
 * - Top summary strip
 * - Scannable card: Stock + BUY/SELL + Rank | big Entry, SL, Target | 1-line news (source) | muted News/Filter Time | status badge
 * - Everything else inside "Details" bottom sheet
 * - Semantic colors: green=hold/target, red=SL/stop, yellow=watch, blue=info
 * - Text min 14px, buttons min 44px, dark mode, zero horizontal clipping
 */
export const NewsDeskUiV2: React.FC<NewsDeskUiV2Props> = ({
  deskData,
  loading,
  errorMsg,
  activeTab,
  onTabChange,
  sortMode,
  onToggleSort,
  morningRows,
  liveRows,
  closedRows,
  waitRows,
  activeRows,
  stopForToday,
  showPipelineStatus,
  showWaitTab,
  showWatchlistGuidance,
  capitalInput,
  onCapitalChange,
  riskPctInput,
  onRiskPctChange,
  computeQtyGuide,
  selectedCall,
  onSelectCall,
  addedSymbol,
  firebaseUser,
  syncState,
  syncMessage,
  onFirebaseSignIn,
  onFirebaseSignOut,
  onDownloadRulesPdf,
  onOpenRulesModal,
  onOpenDeepResearch,
  onAddToPortfolioClick,
}) => {
  const metrics = deskData?.metrics;
  const regime = deskData?.marketRegime;
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedCall) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSelectCall(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedCall, onSelectCall]);

  const tabs: Array<{ id: DeskTab; label: string }> = [
    { id: 'morning', label: `Morning (${morningRows.length})` },
    ...(NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED
      ? [{ id: 'live' as DeskTab, label: `Live (${liveRows.length})` }]
      : []),
    { id: 'closed', label: `Closed (${closedRows.length})` },
    ...(showWaitTab
      ? [{ id: 'wait' as DeskTab, label: `${WAIT_LIST_UI_CONTRACT.tabLabel} (${waitRows.length})` }]
      : []),
  ];

  const renderMobileCardV2 = (call: NewsIntradayCall) => {
    const statusStyle = getNewsUiV2StatusStyle(call.status);
    const rankText = formatNewsRankV2(call);
    const isBuy = call.side === 'BUY';
    const isWatchlist = call.status === 'WATCHLIST';
    const newsUrlSafe = toSafeHttpUrl(call.newsUrl);
    const stockCmp =
      (typeof call.liveLtp === 'number' && call.liveLtp > 0 ? call.liveLtp : null) ??
      (typeof call.prevClose === 'number' && call.prevClose > 0 ? call.prevClose : null);
    const simplePoint = buildSimpleNewsSummaryHinglish(call);

    return (
      <article
        key={call.id}
        className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-4 space-y-3 shadow-2xs overflow-hidden"
      >
        {/* Row 1: Stock + BUY/SELL + Rank + Real Stock Price */}
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center rounded-lg bg-slate-900 dark:bg-slate-700 text-white px-2 py-0.5 text-[14px] font-extrabold tabular-nums">
              {rankText}
            </span>
            <h2 className="text-[19px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display break-words">
              {call.symbol}
            </h2>
            <span
              className={`inline-flex items-center rounded-lg px-2 py-0.5 text-[14px] font-extrabold ${
                isBuy
                  ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-200'
                  : 'bg-red-100 text-red-900 dark:bg-red-950/70 dark:text-red-200'
              }`}
            >
              {isBuy ? 'BUY' : 'SELL'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {stockCmp !== null && (
              <span className="text-[17px] font-extrabold text-slate-900 dark:text-white tabular-nums">
                ₹{stockCmp.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
              </span>
            )}
            {!isWatchlist && (
              <span
                className={`inline-flex items-center rounded-lg px-2.5 py-1 text-[14px] font-bold whitespace-nowrap ${statusStyle.badgeClasses}`}
              >
                {statusStyle.label}
              </span>
            )}
          </div>
        </div>

        {/* Row 2: Entry Range, SL, Target — Large, High-Contrast Semantic Blocks (Pending when WATCHLIST) */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-blue-50/80 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-900/70 px-2.5 py-2 min-w-0">
            <div className="text-[14px] font-semibold text-blue-800 dark:text-blue-300">
              {typeof call.entryMin === 'number' && typeof call.entryMax === 'number' ? 'Range' : 'Entry'}
            </div>
            <div className="mt-0.5 text-[15px] font-extrabold text-blue-900 dark:text-blue-100 tabular-nums truncate">
              {isWatchlist
                ? 'Pending'
                : typeof call.entryMin === 'number' &&
                    typeof call.entryMax === 'number' &&
                    Math.abs(call.entryMax - call.entryMin) >= 0.05
                  ? `₹${call.entryMin.toLocaleString('en-IN', { maximumFractionDigits: 1 })}–${call.entryMax.toLocaleString('en-IN', { maximumFractionDigits: 1 })}`
                  : formatNewsCardLevelV2(call, call.entry)}
            </div>
          </div>

          <div className="rounded-xl bg-red-50/80 dark:bg-red-950/35 border border-red-200 dark:border-red-900/70 px-2.5 py-2 min-w-0">
            <div className="text-[14px] font-semibold text-red-700 dark:text-red-300">
              SL
            </div>
            <div className="mt-0.5 text-[17px] font-extrabold text-red-800 dark:text-red-100 tabular-nums truncate">
              {isWatchlist ? 'Pending' : formatNewsCardLevelV2(call, call.sl)}
            </div>
          </div>

          <div className="rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900/70 px-2.5 py-2 min-w-0">
            <div className="text-[14px] font-semibold text-emerald-800 dark:text-emerald-300">
              Target
            </div>
            <div className="mt-0.5 text-[17px] font-extrabold text-emerald-900 dark:text-emerald-100 tabular-nums truncate">
              {isWatchlist ? 'Pending' : formatNewsCardLevelV2(call, call.target)}
            </div>
          </div>
        </div>
        {isWatchlist && (
          <div className="text-[14px] font-medium text-amber-800 dark:text-amber-300">
            Watchlist me added — 09:20:05 IST par Final Top {NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} SL-Limit levels lock honge.
          </div>
        )}
        {call.surveillanceStale && (
          <div className="text-[14px] font-bold text-amber-800 dark:text-amber-300">
            SURVEILLANCE STALE (½ Qty cap applied)
          </div>
        )}
        {call.status === 'PENDING' && (() => {
          const trigger = call.entry;
          const limit = call.side === 'BUY' ? call.entryMax ?? call.entry : call.entryMin ?? call.entry;
          const qty = computeQtyGuide(call);
          const isCopied = copiedId === call.id;
          const copyText = [
            `${call.symbol} (${call.side === 'SELL' ? 'SELL F&O' : 'BUY'}) | SL-LIMIT (MIS)`,
            `Trigger: Rs.${trigger?.toFixed(2) ?? '-'} | Limit: Rs.${limit?.toFixed(2) ?? '-'}`,
            `SL: Rs.${call.sl?.toFixed(2) ?? '-'} | Target: Rs.${call.target?.toFixed(2) ?? '-'}`,
            `Qty: ${qty ? `${qty.shares} sh` : '-'} | Window: 09:20-11:30 IST`,
          ].join('\n');
          return (
            <div className="rounded-xl bg-blue-50/75 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-900/70 p-2.5 space-y-1.5 text-[14px] tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-blue-900 dark:text-blue-200">
                  SL-LIMIT (MIS) · 09:20–11:30
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(copyText).catch(() => {});
                    }
                    setCopiedId(call.id);
                    window.setTimeout(() => setCopiedId((prev) => (prev === call.id ? null : prev)), 2000);
                  }}
                  className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg bg-white dark:bg-[#0B0F17] border border-blue-300 dark:border-blue-800 text-blue-800 dark:text-blue-200 font-bold"
                >
                  {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{isCopied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-800 dark:text-slate-100">
                <span>Trig: <strong>{formatNewsCardLevelV2(call, trigger)}</strong></span>
                <span>Lim: <strong>{formatNewsCardLevelV2(call, limit)}</strong></span>
                <span>SL: <strong>{formatNewsCardLevelV2(call, call.sl)}</strong></span>
                <span>Tgt: <strong>{formatNewsCardLevelV2(call, call.target)}</strong></span>
                <span>Qty: <strong>{qty ? `${qty.shares}` : '—'}</strong></span>
              </div>
            </div>
          );
        })()}

        {/* Row 3: Easy Hinglish Main Point (Source) */}
        <p
          className="text-[14px] font-semibold text-slate-900 dark:text-white leading-snug"
          title={`${call.newsTitle} (${call.newsSource})`}
        >
          {simplePoint}{' '}
          <span className="font-normal text-slate-500 dark:text-slate-400">({call.newsSource})</span>
        </p>

        {/* Row 4: News Time, Filter Time & Target/SL Hit Time (IST) */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[14px] text-slate-500 dark:text-slate-400 tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>News {fmtIstTimeShort(call.newsTime)}</span>
            </span>
            <span>Filter {fmtIstTimeShort(call.filterTime)}</span>
          </div>

          {(call.exitTime || call.updatedAt) &&
            (call.status === 'TARGET_HIT' ||
              call.status === 'SL_HIT' ||
              call.status === 'CLOSED_1515') && (
              <div
                className={`rounded-lg px-2.5 py-1.5 text-[14px] font-bold flex items-center justify-between gap-2 tabular-nums ${
                  call.status === 'TARGET_HIT'
                    ? 'bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-300'
                    : call.status === 'SL_HIT'
                      ? 'bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300'
                      : 'bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {call.status === 'TARGET_HIT'
                      ? 'Target Hit Time'
                      : call.status === 'SL_HIT'
                        ? 'SL Hit Time'
                        : 'Exit Time'}
                  </span>
                </span>
                <span>{fmtIstDateShort(call.exitTime || call.updatedAt)} IST</span>
              </div>
            )}
        </div>

        {/* Row 5: Min-44px Touch Actions — Everything Else in "Details" Bottom Sheet */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSelectCall(call)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-[14px] font-bold transition-colors"
          >
            <span>Details</span>
            <ChevronRight className="w-4 h-4 shrink-0" />
          </button>

          {newsUrlSafe && (
            <a
              href={newsUrlSafe}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-800 dark:text-slate-100 text-[14px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              <ExternalLink className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>News</span>
            </a>
          )}
        </div>
      </article>
    );
  };

  const selectedStatusStyle = selectedCall ? getNewsUiV2StatusStyle(selectedCall.status) : null;
  const selectedQty = selectedCall ? computeQtyGuide(selectedCall) : null;
  const selectedIsTerminal = selectedCall
    ? [
        'TARGET_HIT',
        'SL_HIT',
        'NOT_TRIGGERED',
        'MISSED_MOVE',
        'MISSED_GAP_PAST_LIMIT',
        'CLOSED_1515',
        'OUT_OF_RANGE',
        'SL_TOUCHED_PRE_ENTRY',
        'TARGET_TOUCHED_PRE_ENTRY',
        'CIRCUIT_AT_ENTRY',
        'SKIPPED_CAP',
        'SKIPPED_KILL_SWITCH',
        'RR_FAILED_AT_ENTRY',
        'DATA_MISSING_AT_ENTRY',
      ].includes(selectedCall.status)
    : false;
  const selectedIsWatchlist = selectedCall?.status === 'WATCHLIST';

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-6 py-3 sm:py-5 space-y-3.5 overflow-x-hidden">
      {/* Top Summary Strip + Controls (Mobile-First 360–412px) */}
      <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3.5 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="text-[20px] sm:text-[22px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display truncate">
              News Desk
            </h1>
            <button
              type="button"
              onClick={onOpenRulesModal}
              aria-label="News Desk Rules"
              className="min-h-[44px] min-w-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-blue-700 dark:text-blue-400 flex items-center justify-center hover:bg-blue-50 dark:hover:bg-blue-950/60 transition-colors shrink-0"
            >
              <Info className="w-5 h-5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onDownloadRulesPdf}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 text-[14px] font-bold transition-colors"
            >
              <FileDown className="w-4 h-4 shrink-0" />
              <span>Rules PDF</span>
            </button>
          </div>
        </div>

        {/* Summary Strip: High-Contrast Semantic Tiles (min 14px text) */}
        <div
          className={`grid gap-2 ${
            NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'
          }`}
        >
          <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900/60 px-3 py-2.5 min-w-0">
            <div className="text-[14px] font-medium text-blue-800 dark:text-blue-300">
              Morning
            </div>
            <div className="mt-0.5 text-[18px] font-extrabold text-blue-900 dark:text-white tabular-nums">
              {morningRows.length} / {NEWS_DESK_CONFIG.MORNING_MAX_LOCKED}
            </div>
          </div>

          {NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED && (
            <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 px-3 py-2.5 min-w-0">
              <div className="text-[14px] font-medium text-amber-900 dark:text-amber-300">
                Live Cap
              </div>
              <div className="mt-0.5 text-[18px] font-extrabold text-amber-950 dark:text-white tabular-nums">
                {liveRows.length} / {NEWS_DESK_CONFIG.LIVE_MAX_DAILY_CALLS}
              </div>
            </div>
          )}

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-3 py-2.5 min-w-0">
            <div className="text-[14px] font-medium text-slate-600 dark:text-slate-300">
              Win Rate
            </div>
            <div
              className={`mt-0.5 text-[18px] font-extrabold tabular-nums truncate ${
                metrics?.winRate === null || metrics?.winRate === undefined
                  ? 'text-slate-600 dark:text-slate-300'
                  : metrics.winRate >= 55
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {metrics?.winRate !== null && metrics?.winRate !== undefined
                ? `${metrics.winRate.toFixed(1)}%`
                : 'Tracking'}
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-3 py-2.5 min-w-0">
            <div className="text-[14px] font-medium text-slate-600 dark:text-slate-300">
              Net R (90d)
            </div>
            <div
              className={`mt-0.5 text-[18px] font-extrabold tabular-nums ${
                (metrics?.netR ?? 0) >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {fmtSignedR(metrics?.netR ?? 0)}
            </div>
          </div>
        </div>

        {/* Regime Line + Sync / Sort Row (all >= 44px targets & >= 14px text) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start gap-2 text-[14px] text-slate-700 dark:text-slate-200 min-w-0">
            <ShieldCheck
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                regime?.buyBlocked
                  ? 'text-red-600 dark:text-red-400'
                  : regime?.sellHalfQty
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
              }`}
            />
            <span className="leading-snug break-words">
              {regime?.note || 'Pre-open Nifty gap & VIX regime live check.'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleSort}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-[14px] font-semibold text-slate-800 dark:text-slate-100"
            >
              <ArrowUpDown className="w-4 h-4 shrink-0" />
              <span>{sortMode === 'rank' ? 'Rank' : 'Newest'}</span>
            </button>

            {firebaseUser ? (
              <div className="inline-flex items-center gap-1.5 min-h-[44px] pl-3 pr-1.5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-[14px] font-semibold text-emerald-900 dark:text-emerald-200">
                <Cloud className="w-4 h-4 shrink-0" />
                <span>{syncState === 'syncing' ? 'Syncing...' : syncMessage || 'Cloud Sync'}</span>
                <button
                  type="button"
                  onClick={onFirebaseSignOut}
                  aria-label="Disconnect Cloud Sync"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onFirebaseSignIn}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-[14px] font-semibold text-slate-800 dark:text-slate-100"
              >
                <CloudOff className="w-4 h-4 shrink-0" />
                <span>Cloud Sync</span>
              </button>
            )}
          </div>
        </div>

        {/* STOP FOR TODAY Red Banner */}
        {stopForToday && (
          <div
            role="alert"
            className="rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-400 dark:border-red-700 px-3.5 py-3 text-[14px] text-red-900 dark:text-red-100 space-y-1"
          >
            <div className="flex items-center gap-2 font-extrabold">
              <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
              <span>STOP FOR TODAY</span>
            </div>
            <p className="leading-snug">
              {deskData?.dayRisk?.stopReason || 'Daily drawdown ya SL limit poori ho gayi hai.'}
            </p>
          </div>
        )}

        {/* Optional Pipeline Status Panel */}
        {showPipelineStatus && <NewsPipelineStatusPanel status={deskData?.pipelineStatus} />}

        {errorMsg && (
          <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 px-3.5 py-3 text-[14px] text-red-900 dark:text-red-200 flex items-center gap-2">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Mobile-First Sub-Tabs (min 44px height, min 14px text, zero clipping) */}
        <div
          role="tablist"
          aria-label="News Desk sections"
          className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(tab.id)}
                className={`inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl text-[14px] font-bold transition-colors ${
                  active
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Main Content */}
      {showWaitTab && activeTab === 'wait' ? (
        <NewsWaitListPanel items={waitRows} onOpenDeepResearch={onOpenDeepResearch} />
      ) : loading && !deskData ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <Loader2 className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
          <p className="mt-3 text-[14px] font-medium text-slate-700 dark:text-slate-200">
            News Desk load ho raha hai...
          </p>
        </div>
      ) : activeRows.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-6 text-center space-y-2">
          <div className="text-[16px] font-bold text-slate-900 dark:text-white">
            {activeTab === 'morning'
              ? 'Abhi koi Morning call nahi hai'
              : activeTab === 'live'
                ? 'Abhi koi Live News call nahi hai'
                : 'Abhi koi Closed call nahi hai'}
          </div>
          <p className="text-[14px] text-slate-600 dark:text-slate-300 leading-relaxed">
            Verified NSE/BSE news filter pass hone par yahan automatically card dikhega.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {activeRows.map((call) => renderMobileCardV2(call))}
        </div>
      )}

      {/* "Details" Bottom Sheet (All Extra Info & Actions Here) */}
      {selectedCall && selectedStatusStyle && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedCall.symbol} Call Details`}
        >
          <button
            type="button"
            aria-label="Close details bottom sheet"
            onClick={() => onSelectCall(null)}
            className="fixed inset-0 bg-slate-950/65 md:backdrop-blur-[2px] touch-none"
          />

          <div className="relative z-10 w-full sm:max-w-lg max-h-[88vh] bg-white dark:bg-[#131A26] border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden overscroll-contain">
            {/* Bottom-sheet grab handle on mobile */}
            <div className="sm:hidden flex justify-center pt-2.5 pb-1">
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>

            {/* Sticky Sheet Header */}
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[20px] font-extrabold text-slate-900 dark:text-white font-display">
                    {selectedCall.symbol}
                  </h2>
                  <span
                    className={`inline-flex items-center rounded-lg px-2 py-0.5 text-[14px] font-extrabold ${
                      selectedCall.side === 'BUY'
                        ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-200'
                        : 'bg-red-100 text-red-900 dark:bg-red-950/70 dark:text-red-200'
                    }`}
                  >
                    {selectedCall.side === 'SELL' ? 'SELL (F&O)' : 'BUY'}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-lg px-2 py-0.5 text-[14px] font-bold ${selectedStatusStyle.badgeClasses}`}
                  >
                    {selectedStatusStyle.label}
                  </span>
                </div>
                <p className="text-[14px] text-slate-600 dark:text-slate-300 truncate">
                  {selectedCall.companyName} · {selectedCall.exchange}
                </p>
              </div>

              <button
                type="button"
                onClick={() => onSelectCall(null)}
                aria-label="Close details"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Sheet Body */}
            <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 space-y-3.5 text-[14px]">
              {/* Simple Hinglish Point + Full Original Headline & Source */}
              <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900/60 p-3.5 space-y-1">
                <div className="font-bold text-emerald-800 dark:text-emerald-300">
                  News Ka Main Point
                </div>
                <div className="font-semibold text-slate-900 dark:text-white leading-snug">
                  {buildSimpleNewsSummaryHinglish(selectedCall)}
                </div>
              </div>

              <div className="rounded-xl bg-blue-50/60 dark:bg-blue-950/25 border border-blue-200 dark:border-blue-900/60 p-3.5 space-y-1.5">
                <div className="font-medium text-slate-800 dark:text-slate-100 leading-snug">
                  {selectedCall.newsTitle}
                </div>
                <div className="text-slate-600 dark:text-slate-300">
                  Source: {selectedCall.newsSource} · Score {selectedCall.score.toFixed(1)}/10
                </div>
                <div className="text-slate-600 dark:text-slate-300 tabular-nums">
                  News: {fmtIstDateShort(selectedCall.newsTime)} · Filter:{' '}
                  {fmtIstTimeShort(selectedCall.filterTime)}
                </div>
                {(selectedCall.exitTime || selectedCall.updatedAt) &&
                  (selectedCall.status === 'TARGET_HIT' ||
                    selectedCall.status === 'SL_HIT' ||
                    selectedCall.status === 'CLOSED_1515') && (
                    <div
                      className={`font-bold tabular-nums ${
                        selectedCall.status === 'TARGET_HIT'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : selectedCall.status === 'SL_HIT'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {selectedCall.status === 'TARGET_HIT'
                        ? 'Target Hit Time'
                        : selectedCall.status === 'SL_HIT'
                          ? 'SL Hit Time'
                          : 'Exit Time'}
                      : {fmtIstDateShort(selectedCall.exitTime || selectedCall.updatedAt)} IST
                    </div>
                  )}
              </div>

              {/* Big Entry / SL / Target Boxes (Pending when WATCHLIST) */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl bg-blue-50/80 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-900/70 p-3">
                  <div className="font-semibold text-blue-800 dark:text-blue-300">Entry</div>
                  <div className="mt-0.5 text-[17px] font-extrabold text-blue-900 dark:text-blue-100 tabular-nums">
                    {selectedIsWatchlist ? 'Pending' : formatNewsCardLevelV2(selectedCall, selectedCall.entry)}
                  </div>
                </div>
                <div className="rounded-xl bg-red-50/80 dark:bg-red-950/35 border border-red-200 dark:border-red-900/70 p-3">
                  <div className="font-semibold text-red-700 dark:text-red-300">SL</div>
                  <div className="mt-0.5 text-[17px] font-extrabold text-red-800 dark:text-red-100 tabular-nums">
                    {selectedIsWatchlist ? 'Pending' : formatNewsCardLevelV2(selectedCall, selectedCall.sl)}
                  </div>
                </div>
                <div className="rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900/70 p-3">
                  <div className="font-semibold text-emerald-800 dark:text-emerald-300">Target</div>
                  <div className="mt-0.5 text-[17px] font-extrabold text-emerald-900 dark:text-emerald-100 tabular-nums">
                    {selectedIsWatchlist ? 'Pending' : formatNewsCardLevelV2(selectedCall, selectedCall.target)}
                  </div>
                </div>
              </div>
              {selectedIsWatchlist && (
                <div className="rounded-xl bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/70 px-3 py-2 text-[14px] font-semibold text-amber-950 dark:text-amber-200">
                  Completed 09:15–09:20 5m candle ke baad 09:20:05 IST par SL-Limit levels lock honge.
                </div>
              )}

              {/* Qty Guide + Capital / Risk Controls */}
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white">
                    Qty Guide {selectedQty?.isHalfQty ? '(½ Qty)' : ''}
                  </span>
                  <span className="font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                    {selectedIsWatchlist
                      ? '—'
                      : selectedQty
                        ? `${selectedQty.shares} sh (Risk ₹${selectedQty.riskRupees.toLocaleString('en-IN')})`
                        : 'DATA NOT AVAILABLE'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="block text-slate-600 dark:text-slate-300 font-medium">
                      Capital (₹)
                    </span>
                    <input
                      type="number"
                      min={1000}
                      step={5000}
                      value={capitalInput}
                      onChange={(e) => onCapitalChange(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131A26] px-3 text-[14px] font-bold text-slate-900 dark:text-white tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-slate-600 dark:text-slate-300 font-medium">
                      Risk (%)
                    </span>
                    <input
                      type="number"
                      min={0.1}
                      max={NEWS_DESK_CONFIG.MAX_RISK_PCT}
                      step={0.1}
                      value={riskPctInput}
                      onChange={(e) => onRiskPctChange(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131A26] px-3 text-[14px] font-bold text-slate-900 dark:text-white tabular-nums"
                    />
                  </label>
                </div>
                {selectedCall.rr && (
                  <div className="text-slate-600 dark:text-slate-300 tabular-nums">
                    R:R 1:{selectedCall.rr.toFixed(2)} · Tag: {selectedCall.tag}
                  </div>
                )}
              </div>

              {/* Guidance / Execution Note / Final Outcome */}
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3.5 text-slate-800 dark:text-slate-200 leading-relaxed">
                {selectedIsTerminal
                  ? selectedCall.statusReason ||
                    `Final status: ${selectedStatusStyle.label} (${fmtSignedR(selectedCall.netR)})`
                  : showWatchlistGuidance
                    ? getLifecycleCardGuidanceTextV2({
                        call: selectedCall,
                        serverMinutesIst: deskData?.serverMinutesIst ?? 0,
                      }) || EXECUTION_NOTE_V2
                    : EXECUTION_NOTE_V2}
              </div>
            </div>

            {/* Sticky Bottom Sheet Actions (all min-h-[44px]) */}
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] flex flex-wrap items-center gap-2 pb-safe">
              {!selectedIsTerminal && !selectedIsWatchlist && selectedCall.side === 'BUY' && (
                <button
                  type="button"
                  onClick={() => onAddToPortfolioClick(selectedCall)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-[14px] font-bold"
                >
                  {addedSymbol === selectedCall.symbol ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Added</span>
                    </>
                  ) : (
                    <>
                      <Briefcase className="w-4 h-4" />
                      <span>Track Trade</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const sym = selectedCall.symbol;
                  onSelectCall(null);
                  onOpenDeepResearch(sym);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-900 dark:text-white text-[14px] font-bold"
              >
                <Search className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>HD Research</span>
              </button>

              {toSafeHttpUrl(selectedCall.newsUrl) && (
                <a
                  href={toSafeHttpUrl(selectedCall.newsUrl) || undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 text-[14px] font-bold"
                >
                  <ExternalLink className="w-4 h-4" />
                  <span>Source</span>
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
