import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  ExternalLink,
  History,
  Info,
  Loader2,
  Play,
  Rocket,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  IpoMultibaggerCandidate,
  IpoMultibaggerScanResponse,
  IpoStabilizationBadge,
  MultibaggerLongTermGateResponse,
  MultibaggerLongTermGateVerdict,
  SqglpBacktestResponse,
  SqglpBacktestResultRow,
  SqglpBacktestStatus,
  SqglpFilterParams,
  SqglpFutureCandidateRow,
  SqglpFutureScanResponse,
} from '../types';
import type { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';

interface MultibaggerViewProps {
  remoteConfig?: RemoteAppConfig | null;
  onOpenDeepResearch: (symbol: string) => void;
}

const DEFAULT_FILTERS: SqglpFilterParams = {
  minMarketCapCr: 500,
  maxMarketCapCr: 15000,
  minAvgRoce3Yr: 20,
  minAvgRoe3Yr: 15,
  maxDebtToEquity: 0.5,
  minPromoterHoldingPct: 50,
  maxPledgedPct: 5,
  minSalesCagr3Yr: 15,
  minPatCagr3Yr: 20,
  minCumCfoToPat3Yr: 0.8,
  minProfitableYears5Yr: 4,
  maxPegRatio: 1.2,
};

type MultibaggerSubTab = 'proven' | 'ipo';
type ViewMode = 'future' | 'backtest';
type IpoFilterTab = 'ALL' | 'CANDIDATES' | 'STABILIZED' | 'WAIT_90' | 'FAILURE';

type BacktestSortField =
  | 'symbol'
  | 'passedDate'
  | 'entryMarketCapCr'
  | 'currentPrice'
  | 'totalReturnPct'
  | 'cagrPct'
  | 'status';

type FutureSortField =
  | 'symbol'
  | 'passedDate'
  | 'liveMarketCapCr'
  | 'avgRoce3YrPct'
  | 'patCagr3YrPct'
  | 'livePegRatio'
  | 'checksPassedCount';

type SortDir = 'asc' | 'desc';
type BacktestStatusFilter = 'ALL' | SqglpBacktestStatus;
type FutureTierFilter = 'ALL' | 'STRONG' | 'WATCHLIST';

function fmtInr(val: number, decimals?: number): string {
  if (!Number.isFinite(val)) return '—';
  const d = decimals ?? (val >= 1000 ? 0 : 2);
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  })}`;
}

function fmtCrore(val: number): string {
  if (!Number.isFinite(val)) return '—';
  return `₹${Math.round(val).toLocaleString('en-IN')} Cr`;
}

function fmtSignedPct(val: number, digits = 1): string {
  if (!Number.isFinite(val)) return '0.0%';
  return `${val > 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

function filtersEqual(a: SqglpFilterParams, b: SqglpFilterParams): boolean {
  return (
    a.minMarketCapCr === b.minMarketCapCr &&
    a.maxMarketCapCr === b.maxMarketCapCr &&
    a.minAvgRoce3Yr === b.minAvgRoce3Yr &&
    a.minAvgRoe3Yr === b.minAvgRoe3Yr &&
    a.maxDebtToEquity === b.maxDebtToEquity &&
    a.minPromoterHoldingPct === b.minPromoterHoldingPct &&
    a.maxPledgedPct === b.maxPledgedPct &&
    a.minSalesCagr3Yr === b.minSalesCagr3Yr &&
    a.minPatCagr3Yr === b.minPatCagr3Yr &&
    a.minCumCfoToPat3Yr === b.minCumCfoToPat3Yr &&
    a.minProfitableYears5Yr === b.minProfitableYears5Yr &&
    a.maxPegRatio === b.maxPegRatio
  );
}

function statusRank(status: SqglpBacktestStatus): number {
  if (status === 'Active Multibagger 2x+') return 3;
  if (status === 'Outperformer') return 2;
  return 1;
}

function StatusBadge({ status }: { status: SqglpBacktestStatus }) {
  if (status === 'Active Multibagger 2x+') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
        <TrendingUp className="w-3 h-3 shrink-0" />
        <span className="break-words">Active Multibagger 2x+</span>
      </span>
    );
  }
  if (status === 'Outperformer') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200/80 dark:border-blue-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
        <TrendingUp className="w-3 h-3 shrink-0" />
        <span className="break-words">Outperformer</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200/80 dark:border-red-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
      <TrendingDown className="w-3 h-3 shrink-0" />
      <span className="break-words">Underperformer</span>
    </span>
  );
}

function FutureTierBadge({
  row,
  alignRight = false,
}: {
  row: SqglpFutureCandidateRow;
  alignRight?: boolean;
}) {
  if (row.isStrongPick) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span className="break-words">
          {row.checksPassedCount}/{row.totalChecks} Strong Pick
        </span>
      </span>
    );
  }
  if (row.guardTags && row.guardTags.length > 0) {
    const tags = row.guardTags.map((tag) => (
      <span
        key={tag}
        className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full"
      >
        <AlertTriangle className="w-3 h-3 shrink-0" />
        <span className="break-words">{tag}</span>
      </span>
    ));
    if (!alignRight) {
      return <>{tags}</>;
    }
    return <div className="flex flex-wrap items-center justify-end gap-1 max-w-full">{tags}</div>;
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
      <AlertTriangle className="w-3 h-3 shrink-0" />
      <span className="break-words">
        {row.checksPassedCount}/{row.totalChecks} Watchlist
      </span>
    </span>
  );
}

function IpoBadgePill({ badge }: { badge: IpoStabilizationBadge }) {
  if (badge === 'IPO STABILIZED (PASS)') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span className="break-words">IPO STABILIZED (PASS)</span>
      </span>
    );
  }
  if (badge === 'WAIT 90 DAYS') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200/80 dark:border-blue-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
        <Clock className="w-3 h-3 shrink-0" />
        <span className="break-words">WAIT 90 DAYS</span>
      </span>
    );
  }
  if (badge === 'BIG FAILURE RISK') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200/80 dark:border-red-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
        <AlertTriangle className="w-3 h-3 shrink-0" />
        <span className="break-words">BIG FAILURE RISK</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full">
      <AlertTriangle className="w-3 h-3 shrink-0" />
      <span className="break-words">BELOW -5% BASE</span>
    </span>
  );
}

interface FilterSliderFieldProps {
  label: string;
  comparator: string;
  value: number;
  unit?: string;
  min: number;
  max: number;
  step: number;
  onChange: (next: number) => void;
}

const FilterSliderField: React.FC<FilterSliderFieldProps> = ({
  label,
  comparator,
  value,
  unit = '',
  min,
  max,
  step,
  onChange,
}) => {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-medium text-slate-600 dark:text-slate-300 truncate">{label}</span>
        <div className="inline-flex items-center gap-1 shrink-0 tabular-nums">
          <span className="text-[10.5px] font-semibold text-slate-400 dark:text-slate-500">
            {comparator}
          </span>
          <input
            type="number"
            value={value}
            min={min}
            max={max}
            step={step}
            aria-label={label}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed)) {
                onChange(parsed);
              }
            }}
            className="w-[70px] h-7 px-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-right text-xs font-bold text-slate-900 dark:text-white font-mono focus:outline-none focus:border-blue-600"
          />
          {unit && (
            <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
              {unit}
            </span>
          )}
        </div>
      </div>
      <div className="py-1">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={Math.min(max, Math.max(min, value))}
          aria-label={`${label} slider`}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-full h-1.5 accent-blue-700 dark:accent-blue-500 cursor-pointer touch-manipulation"
        />
      </div>
    </div>
  );
};

const LongTermGateSwitch: React.FC<{
  enabled: boolean;
  loading: boolean;
  stats: { total: number; checked: number; passed: number; avoided: number };
  onToggle: () => void;
  error?: string | null;
}> = ({ enabled, loading, stats, onToggle, error }) => (
  <div className="px-3 sm:px-4 py-2 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/70 dark:bg-[#0B0F17]/70 flex flex-wrap items-center justify-between gap-2 text-[11px]">
    <div className="flex flex-wrap items-center gap-2 min-w-0">
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        onClick={onToggle}
        className={`inline-flex items-center gap-2 min-h-[30px] px-2.5 rounded-lg border text-[11px] font-bold transition-colors whitespace-nowrap touch-manipulation ${
          enabled
            ? 'border-emerald-600/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        <span
          aria-hidden="true"
          className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
            enabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-600'
          }`}
        >
          <span
            className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${
              enabled ? 'translate-x-3.5' : 'translate-x-0.5'
            }`}
          />
        </span>
        <span>Long-Term Rule: {enabled ? 'ON' : 'OFF'}</span>
      </button>

      <span className="text-[11px] text-slate-500 dark:text-slate-400">
        {enabled
          ? 'BUY + WAIT pass · AVOID hidden (Trial switch)'
          : 'Turn ON to filter stocks through HD Check Long-Term Rule (BUY + WAIT)'}
      </span>
    </div>

    <div className="flex items-center gap-2 tabular-nums shrink-0">
      {loading && (
        <span className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 font-semibold">
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>Checking Long-Term...</span>
        </span>
      )}
      {enabled && !loading && stats.checked > 0 && (
        <span className="font-semibold text-slate-700 dark:text-slate-200">
          Pass <strong className="text-emerald-700 dark:text-emerald-400">{stats.passed}</strong>/
          {stats.checked}
          {stats.avoided > 0 && (
            <span className="text-slate-500 dark:text-slate-400">
              {' '}
              · {stats.avoided} AVOID hidden
            </span>
          )}
        </span>
      )}
      {error && (
        <span className="text-red-600 dark:text-red-400 font-semibold truncate max-w-[200px]" title={error}>
          {error}
        </span>
      )}
    </div>
  </div>
);

const LongTermGateBadge: React.FC<{
  verdict?: MultibaggerLongTermGateVerdict;
  showWhenPending?: boolean;
}> = ({ verdict, showWhenPending = false }) => {
  if (!verdict) {
    if (!showWhenPending) return null;
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 px-1.5 py-0.5 text-[10px] leading-tight font-semibold max-w-full">
        LT Checking...
      </span>
    );
  }
  const styles =
    verdict.recommendation === 'BUY'
      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60'
      : verdict.recommendation === 'WAIT'
        ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-900/60'
        : 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-200 dark:border-red-900/60';
  return (
    <span
      title={verdict.summary || verdict.actionLabel}
      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full tabular-nums ${styles}`}
    >
      LT {verdict.recommendation}
      {verdict.rating > 0 ? ` ${verdict.rating.toFixed(1)}` : ''}
    </span>
  );
};

const LongTermPlanCard: React.FC<{
  symbol: string;
  verdict?: MultibaggerLongTermGateVerdict;
  loading: boolean;
  onRetry: () => void;
}> = ({ symbol, verdict, loading, onRetry }) => {
  if (loading && !verdict) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17] p-3.5 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
        <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400 shrink-0" />
        <span>Loading live Long-Term Rule Plan (Entry, Target &amp; SL) for {symbol}...</span>
      </div>
    );
  }

  if (!verdict) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17] p-3 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
        <span>Long-Term Rule Plan unavailable right now.</span>
        <button
          type="button"
          onClick={onRetry}
          className="px-2.5 py-1 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-semibold"
        >
          Retry
        </button>
      </div>
    );
  }

  const badgeStyles =
    verdict.recommendation === 'BUY'
      ? 'bg-emerald-600 text-white'
      : verdict.recommendation === 'WAIT'
        ? 'bg-blue-700 text-white'
        : 'bg-red-600 text-white';

  const hasTargets = verdict.levelsValid && verdict.target1 > 0 && verdict.stopLoss > 0;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/90 dark:bg-[#0B0F17] p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-extrabold text-slate-900 dark:text-white">
            Long-Term Rule Plan ({verdict.holdingWindow || '6M–5Y'})
          </span>
          <span className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold tabular-nums ${badgeStyles}`}>
            {verdict.recommendation}
            {verdict.rating > 0 ? ` · ${verdict.rating.toFixed(1)}/10` : ''}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={`text-[10.5px] font-bold ${
              verdict.passed
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {verdict.passed ? 'Passes LT Rule (A)' : 'Blocked by LT Rule (AVOID)'}
          </span>
        </div>
      </div>

      {verdict.summary && (
        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
          {verdict.summary}
        </p>
      )}

      {hasTargets ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Entry Zone</div>
            <div className="mt-0.5 text-[11.5px] font-extrabold text-slate-900 dark:text-white">
              {fmtInr(verdict.entryMin)} – {fmtInr(verdict.entryMax)}
            </div>
          </div>
          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Target 1</div>
            <div className="mt-0.5 text-xs font-extrabold text-emerald-700 dark:text-emerald-400">
              {fmtInr(verdict.target1)}
            </div>
          </div>
          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Target 2</div>
            <div className="mt-0.5 text-xs font-extrabold text-emerald-700 dark:text-emerald-400">
              {fmtInr(verdict.target2)}
            </div>
          </div>
          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2">
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Risk : Reward</div>
            <div className="mt-0.5 text-xs font-extrabold text-blue-700 dark:text-blue-400">
              {verdict.riskReward}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/60 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
          {verdict.error || 'Long-Term technical Entry/Target/SL levels are currently invalid or unavailable.'}
        </div>
      )}

      {verdict.currentPrice > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 tabular-nums">
          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                Long-Term Support SL
              </div>
              <div className="text-[10px] text-slate-400 dark:text-slate-500">
                {verdict.trailedSlAfterT1 > 0
                  ? `Trail after T1: ${fmtInr(verdict.trailedSlAfterT1)}`
                  : 'Support-based 6M–5Y SL'}
              </div>
            </div>
            <div className="text-xs font-extrabold text-red-600 dark:text-red-400">
              {verdict.stopLoss > 0 ? fmtInr(verdict.stopLoss) : '—'}
            </div>
          </div>

          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                Multibagger Hard SL (-25% / -30%)
              </div>
              <div className="text-[10px] text-slate-400 dark:text-slate-500">
                Small/Microcap 3–5Y breathing room
              </div>
            </div>
            <div className="text-[11.5px] font-extrabold text-amber-700 dark:text-amber-400 text-right">
              {fmtInr(verdict.hardSl30Price)} – {fmtInr(verdict.hardSl25Price)}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400 pt-0.5">
        <span>Action: {verdict.actionLabel}</span>
        <span>As of {verdict.asOfDate}</span>
      </div>
    </div>
  );
};

export const MultibaggerView: React.FC<MultibaggerViewProps> = ({
  remoteConfig,
  onOpenDeepResearch,
}) => {
  const [multibaggerSubTab, setMultibaggerSubTab] = useState<MultibaggerSubTab>('proven');
  const [viewMode, setViewMode] = useState<ViewMode>('future');
  const [filters, setFilters] = useState<SqglpFilterParams>(DEFAULT_FILTERS);
  const [showFilters, setShowFilters] = useState(false);

  // Live Future Picks state
  const [futureData, setFutureData] = useState<SqglpFutureScanResponse | null>(null);
  const [isFutureLoading, setIsFutureLoading] = useState(false);
  const [futureError, setFutureError] = useState<string | null>(null);
  const [futureSearch, setFutureSearch] = useState('');
  const [futureTierFilter, setFutureTierFilter] = useState<FutureTierFilter>('ALL');
  const [futureSortField, setFutureSortField] = useState<FutureSortField>('checksPassedCount');
  const [futureSortDir, setFutureSortDir] = useState<SortDir>('desc');
  const [selectedFutureRow, setSelectedFutureRow] = useState<SqglpFutureCandidateRow | null>(null);

  // 10-Year Backtest state
  const [backtestData, setBacktestData] = useState<SqglpBacktestResponse | null>(null);
  const [isBacktestLoading, setIsBacktestLoading] = useState(false);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const [backtestSearch, setBacktestSearch] = useState('');
  const [backtestStatusFilter, setBacktestStatusFilter] = useState<BacktestStatusFilter>('ALL');
  const [backtestSortField, setBacktestSortField] = useState<BacktestSortField>('totalReturnPct');
  const [backtestSortDir, setBacktestSortDir] = useState<SortDir>('desc');
  const [selectedBacktestRow, setSelectedBacktestRow] = useState<SqglpBacktestResultRow | null>(
    null
  );

  // IPO Multibagger (<365d Mainboard IPOs) state
  const [ipoData, setIpoData] = useState<IpoMultibaggerScanResponse | null>(null);
  const [isIpoLoading, setIsIpoLoading] = useState(false);
  const [ipoError, setIpoError] = useState<string | null>(null);
  const [ipoSearch, setIpoSearch] = useState('');
  const [ipoFilter, setIpoFilter] = useState<IpoFilterTab>('ALL');
  const [selectedIpoRow, setSelectedIpoRow] = useState<IpoMultibaggerCandidate | null>(null);

  // Optional Trial Switch: Long-Term Rule Gate (default OFF; Option A = BUY + WAIT pass, AVOID hidden)
  const [longTermGateOn, setLongTermGateOn] = useState(false);
  const [ltGateMap, setLtGateMap] = useState<Record<string, MultibaggerLongTermGateVerdict>>({});
  const [isLtGateLoading, setIsLtGateLoading] = useState(false);
  const [ltGateError, setLtGateError] = useState<string | null>(null);
  const [ltModalLoadingSym, setLtModalLoadingSym] = useState<string | null>(null);

  useBodyScrollLock(Boolean(selectedBacktestRow || selectedFutureRow || selectedIpoRow));

  useEffect(() => {
    if (!selectedBacktestRow && !selectedFutureRow && !selectedIpoRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedBacktestRow(null);
        setSelectedFutureRow(null);
        setSelectedIpoRow(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedBacktestRow, selectedFutureRow, selectedIpoRow]);

  const futureReqSeqRef = useRef(0);
  const backtestReqSeqRef = useRef(0);
  const ipoReqSeqRef = useRef(0);

  const postSqglpJson = useCallback(
    async <T,>(endpoint: string, targetFilters: SqglpFilterParams, fallbackErr: string): Promise<T> => {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const url = `${apiBase}${endpoint}`;
      let lastError: Error | null = null;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const res = await authFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filters: targetFilters }),
          });
          const contentType = (res.headers.get('content-type') || '').toLowerCase();
          const isJson = contentType.includes('application/json');

          if (!res.ok) {
            const errPayload = isJson
              ? ((await res.json().catch(() => ({}))) as { error?: string })
              : {};
            const shouldRetry = attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504);
            if (shouldRetry) {
              await new Promise((resolve) => setTimeout(resolve, 650));
              continue;
            }
            throw new Error(errPayload.error || `${fallbackErr} (HTTP ${res.status})`);
          }

          if (!isJson) {
            if (attempt === 0) {
              await new Promise((resolve) => setTimeout(resolve, 650));
              continue;
            }
            throw new Error('Server response format mismatch. Please refresh and retry.');
          }

          return (await res.json()) as T;
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(fallbackErr);
          const isTransientNetwork =
            attempt === 0 &&
            (lastError.name === 'TypeError' ||
              /failed to fetch|networkerror|load failed/i.test(lastError.message));
          if (isTransientNetwork) {
            await new Promise((resolve) => setTimeout(resolve, 650));
            continue;
          }
          throw lastError;
        }
      }
      throw lastError || new Error(fallbackErr);
    },
    [remoteConfig?.apiBaseUrl]
  );

  const runFutureScan = useCallback(
    async (targetFilters: SqglpFilterParams) => {
      const reqId = ++futureReqSeqRef.current;
      setIsFutureLoading(true);
      setFutureError(null);
      try {
        const payload = await postSqglpJson<SqglpFutureScanResponse>(
          '/api/research/sqglp-future-scan',
          targetFilters,
          'Future scan request failed'
        );
        if (reqId !== futureReqSeqRef.current) return;
        if (!payload || !payload.summary || !Array.isArray(payload.strongPicks) || !Array.isArray(payload.watchlist)) {
          throw new Error('Invalid future scan response received. Please retry.');
        }
        setFutureData(payload);
        if (payload.appliedFilters) {
          setFilters(payload.appliedFilters);
        }
      } catch (err) {
        if (reqId !== futureReqSeqRef.current) return;
        setFutureError(
          err instanceof Error ? err.message : 'Unable to scan live future multibagger stocks.'
        );
      } finally {
        if (reqId === futureReqSeqRef.current) {
          setIsFutureLoading(false);
        }
      }
    },
    [postSqglpJson]
  );

  const runBacktest = useCallback(
    async (targetFilters: SqglpFilterParams) => {
      const reqId = ++backtestReqSeqRef.current;
      setIsBacktestLoading(true);
      setBacktestError(null);
      try {
        const payload = await postSqglpJson<SqglpBacktestResponse>(
          '/api/research/sqglp-backtest',
          targetFilters,
          'Backtest request failed'
        );
        if (reqId !== backtestReqSeqRef.current) return;
        if (!payload || !payload.summary || !Array.isArray(payload.results)) {
          throw new Error('Invalid backtest response received. Please retry.');
        }
        setBacktestData(payload);
        if (payload.appliedFilters) {
          setFilters(payload.appliedFilters);
        }
      } catch (err) {
        if (reqId !== backtestReqSeqRef.current) return;
        setBacktestError(
          err instanceof Error ? err.message : 'Unable to execute 10-year SQGLP backtest.'
        );
      } finally {
        if (reqId === backtestReqSeqRef.current) {
          setIsBacktestLoading(false);
        }
      }
    },
    [postSqglpJson]
  );

  const runIpoScan = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++ipoReqSeqRef.current;
      setIsIpoLoading(true);
      setIpoError(null);
      try {
        const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
        const res = await authFetch(`${apiBase}/api/research/ipo-multibagger-scan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ forceRefresh }),
        });
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const isJson = contentType.includes('application/json');
        if (!res.ok) {
          const errPayload = isJson
            ? ((await res.json().catch(() => ({}))) as { error?: string })
            : {};
          throw new Error(errPayload.error || `IPO Multibagger scan failed (HTTP ${res.status})`);
        }
        const payload = (await res.json()) as IpoMultibaggerScanResponse;
        if (reqId !== ipoReqSeqRef.current) return;
        if (!payload || !payload.summary || !Array.isArray(payload.candidates)) {
          throw new Error('Invalid IPO scan response received. Please retry.');
        }
        setIpoData(payload);
      } catch (err) {
        if (reqId !== ipoReqSeqRef.current) return;
        setIpoError(
          err instanceof Error ? err.message : 'Unable to scan Mainboard IPO candidates.'
        );
      } finally {
        if (reqId === ipoReqSeqRef.current) {
          setIsIpoLoading(false);
        }
      }
    },
    [remoteConfig?.apiBaseUrl]
  );

  // Auto-run Live Future Picks on initial open with default SQGLP parameters
  useEffect(() => {
    void runFutureScan(DEFAULT_FILTERS);
  }, [runFutureScan]);

  const ltAttemptedRef = useRef<Set<string>>(new Set());

  const fetchLongTermGate = useCallback(
    async (
      items: Array<{ symbol: string; exchange: 'NSE' | 'BSE'; companyName?: string; sector?: string }>,
      options?: { forceRefresh?: boolean; modalSymbol?: string }
    ) => {
      const unique = items.filter((item, idx, arr) => {
        const sym = item.symbol.toUpperCase();
        if (!sym) return false;
        if (!options?.forceRefresh && (ltGateMap[sym] || ltAttemptedRef.current.has(sym))) {
          return false;
        }
        return arr.findIndex((x) => x.symbol.toUpperCase() === sym) === idx;
      });
      if (unique.length === 0) return;

      const batch = unique.slice(0, 60);
      for (const it of batch) {
        ltAttemptedRef.current.add(it.symbol.toUpperCase());
      }

      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      if (options?.modalSymbol) {
        setLtModalLoadingSym(options.modalSymbol.toUpperCase());
      } else {
        setIsLtGateLoading(true);
      }
      setLtGateError(null);

      try {
        const res = await authFetch(`${apiBase}/api/research/long-term-gate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: batch,
            forceRefresh: Boolean(options?.forceRefresh),
          }),
        });
        const payload = (await res.json().catch(() => ({}))) as Partial<MultibaggerLongTermGateResponse> & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(payload.error || `Long-Term check failed (${res.status}).`);
        }
        if (payload.results && typeof payload.results === 'object') {
          setLtGateMap((prev) => ({ ...prev, ...payload.results }));
        }
      } catch (err) {
        setLtGateError(
          err instanceof Error ? err.message : 'Unable to run Long-Term rule check.'
        );
      } finally {
        if (options?.modalSymbol) {
          setLtModalLoadingSym((cur) =>
            cur === options.modalSymbol?.toUpperCase() ? null : cur
          );
        } else {
          setIsLtGateLoading(false);
        }
      }
    },
    [ltGateMap, remoteConfig?.apiBaseUrl]
  );

  // When Long-Term Rule switch is ON, auto-evaluate visible SQGLP Future or IPO stocks
  useEffect(() => {
    if (!longTermGateOn || isLtGateLoading) return;
    if (multibaggerSubTab === 'proven' && viewMode === 'future' && futureData) {
      const items = [...futureData.strongPicks, ...futureData.watchlist].map((r) => ({
        symbol: r.symbol,
        exchange: r.exchange,
        companyName: r.companyName,
        sector: r.sector,
      }));
      const missing = items.filter((it) => {
        const sym = it.symbol.toUpperCase();
        return !ltGateMap[sym] && !ltAttemptedRef.current.has(sym);
      });
      if (missing.length > 0) {
        void fetchLongTermGate(missing);
      }
    } else if (multibaggerSubTab === 'ipo' && ipoData) {
      // Prioritize Candidates & Stabilized IPOs first, then rest (up to 60 batch limit)
      const prioritized = ipoData.candidates
        .slice()
        .sort((a, b) => {
          const rank = (x: IpoMultibaggerCandidate) =>
            x.isCandidate
              ? 0
              : x.ipoBadge === 'IPO STABILIZED (PASS)'
                ? 1
                : x.ipoBadge === 'BELOW -5% BASE'
                  ? 2
                  : x.ipoBadge === 'WAIT 90 DAYS'
                    ? 3
                    : 4;
          return rank(a) - rank(b);
        })
        .slice(0, 60)
        .map((r) => ({
          symbol: r.symbol,
          exchange: r.exchange,
          companyName: r.companyName,
          sector: 'Equities',
        }));
      const missing = prioritized.filter((it) => {
        const sym = it.symbol.toUpperCase();
        return !ltGateMap[sym] && !ltAttemptedRef.current.has(sym);
      });
      if (missing.length > 0) {
        void fetchLongTermGate(missing);
      }
    }
  }, [
    longTermGateOn,
    multibaggerSubTab,
    viewMode,
    futureData,
    ipoData,
    ltGateMap,
    isLtGateLoading,
    fetchLongTermGate,
  ]);

  // Lazy-fetch Long-Term Plan whenever user clicks a stock card in SQGLP or IPO Multibagger
  useEffect(() => {
    const target = selectedFutureRow
      ? {
          symbol: selectedFutureRow.symbol,
          exchange: selectedFutureRow.exchange,
          companyName: selectedFutureRow.companyName,
          sector: selectedFutureRow.sector,
        }
      : selectedIpoRow
        ? {
            symbol: selectedIpoRow.symbol,
            exchange: selectedIpoRow.exchange,
            companyName: selectedIpoRow.companyName,
            sector: 'Equities',
          }
        : null;
    if (!target) return;
    const sym = target.symbol.toUpperCase();
    if (!ltGateMap[sym] && !ltAttemptedRef.current.has(sym) && ltModalLoadingSym !== sym) {
      void fetchLongTermGate([target], { modalSymbol: sym });
    }
  }, [selectedFutureRow, selectedIpoRow, ltGateMap, ltModalLoadingSym, fetchLongTermGate]);

  const handleToggleLongTermGate = () => {
    setLtGateError(null);
    if (!longTermGateOn) {
      // Allow retrying previously failed symbols when toggling back ON
      for (const sym of Array.from(ltAttemptedRef.current)) {
        if (!ltGateMap[sym]) {
          ltAttemptedRef.current.delete(sym);
        }
      }
    }
    setLongTermGateOn((prev) => !prev);
  };

  const handleSwitchSubTab = (nextTab: MultibaggerSubTab) => {
    setMultibaggerSubTab(nextTab);
    if (nextTab === 'ipo' && !ipoData && !isIpoLoading) {
      void runIpoScan(false);
    }
  };

  const handleSwitchMode = (nextMode: ViewMode) => {
    setViewMode(nextMode);
    if (nextMode === 'future') {
      if (!futureData || !filtersEqual(filters, futureData.appliedFilters)) {
        void runFutureScan(filters);
      }
    } else if (!backtestData || !filtersEqual(filters, backtestData.appliedFilters)) {
      void runBacktest(filters);
    }
  };

  const handleRunActiveMode = () => {
    if (viewMode === 'future') {
      void runFutureScan(filters);
    } else {
      void runBacktest(filters);
    }
  };

  const handleResetDefaults = () => {
    setFilters(DEFAULT_FILTERS);
    if (viewMode === 'future') {
      setFutureTierFilter('ALL');
      setFutureSearch('');
      void runFutureScan(DEFAULT_FILTERS);
    } else {
      setBacktestStatusFilter('ALL');
      setBacktestSearch('');
      void runBacktest(DEFAULT_FILTERS);
    }
  };

  const activeLoading = viewMode === 'future' ? isFutureLoading : isBacktestLoading;
  const activeError = viewMode === 'future' ? futureError : backtestError;

  const hasPendingFilterChanges = useMemo(() => {
    const applied =
      viewMode === 'future' ? futureData?.appliedFilters : backtestData?.appliedFilters;
    if (!applied) return false;
    return !filtersEqual(filters, applied);
  }, [viewMode, futureData, backtestData, filters]);

  // Future Picks derived rows
  const allFutureCandidates = useMemo(() => {
    if (!futureData) return [];
    return [...futureData.strongPicks, ...futureData.watchlist];
  }, [futureData]);

  const visibleFutureRows = useMemo(() => {
    const q = futureSearch.trim().toLowerCase();
    const filtered = allFutureCandidates.filter((row) => {
      if (futureTierFilter === 'STRONG' && !row.isStrongPick) return false;
      if (futureTierFilter === 'WATCHLIST' && row.isStrongPick) {
        return false;
      }
      if (longTermGateOn) {
        const verdict = ltGateMap[row.symbol.toUpperCase()];
        if (verdict && !verdict.passed) return false;
      }
      if (!q) return true;
      return (
        row.symbol.toLowerCase().includes(q) ||
        row.companyName.toLowerCase().includes(q) ||
        row.sector.toLowerCase().includes(q)
      );
    });

    const dir = futureSortDir === 'asc' ? 1 : -1;
    return filtered.slice().sort((a, b) => {
      switch (futureSortField) {
        case 'symbol':
          return a.symbol.localeCompare(b.symbol) * dir;
        case 'passedDate': {
          const da = a.passedDate ?? '';
          const db = b.passedDate ?? '';
          if (!da && !db) return 0;
          if (!da) return 1;
          if (!db) return -1;
          return da.localeCompare(db) * dir;
        }
        case 'liveMarketCapCr':
          return (a.liveMarketCapCr - b.liveMarketCapCr) * dir;
        case 'avgRoce3YrPct':
          return (a.avgRoce3YrPct - b.avgRoce3YrPct) * dir;
        case 'patCagr3YrPct':
          return ((a.patCagr3YrPct ?? -999) - (b.patCagr3YrPct ?? -999)) * dir;
        case 'livePegRatio':
          return ((a.livePegRatio ?? 999) - (b.livePegRatio ?? 999)) * dir;
        case 'checksPassedCount':
        default: {
          if (a.isStrongPick !== b.isStrongPick) {
            return ((a.isStrongPick ? 1 : 0) - (b.isStrongPick ? 1 : 0)) * dir;
          }
          if (a.checksPassedCount !== b.checksPassedCount) {
            return (a.checksPassedCount - b.checksPassedCount) * dir;
          }
          return (a.convictionScore - b.convictionScore) * dir;
        }
      }
    });
  }, [
    allFutureCandidates,
    futureSearch,
    futureTierFilter,
    futureSortField,
    futureSortDir,
    longTermGateOn,
    ltGateMap,
  ]);

  const handleFutureSort = (field: FutureSortField) => {
    if (futureSortField === field) {
      setFutureSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setFutureSortField(field);
      setFutureSortDir(field === 'symbol' || field === 'livePegRatio' ? 'asc' : 'desc');
    }
  };

  // 10-Year Backtest derived rows
  const backtestStatusCounts = useMemo(() => {
    const rows = backtestData?.results || [];
    return {
      all: rows.length,
      multibagger: rows.filter((r) => r.status === 'Active Multibagger 2x+').length,
      outperformer: rows.filter((r) => r.status === 'Outperformer').length,
      underperformer: rows.filter((r) => r.status === 'Underperformer').length,
    };
  }, [backtestData]);

  const visibleBacktestRows = useMemo(() => {
    const rows = backtestData?.results || [];
    const q = backtestSearch.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (backtestStatusFilter !== 'ALL' && row.status !== backtestStatusFilter) return false;
      if (!q) return true;
      return (
        row.symbol.toLowerCase().includes(q) ||
        row.companyName.toLowerCase().includes(q) ||
        row.sector.toLowerCase().includes(q) ||
        row.passedDate.includes(q)
      );
    });

    const dir = backtestSortDir === 'asc' ? 1 : -1;
    return filtered.slice().sort((a, b) => {
      switch (backtestSortField) {
        case 'symbol':
          return a.symbol.localeCompare(b.symbol) * dir;
        case 'passedDate':
          return a.passedDate.localeCompare(b.passedDate) * dir;
        case 'entryMarketCapCr':
          return (a.entryMarketCapCr - b.entryMarketCapCr) * dir;
        case 'currentPrice':
          return (a.currentPrice - b.currentPrice) * dir;
        case 'cagrPct':
          return (a.cagrPct - b.cagrPct) * dir;
        case 'status':
          return (statusRank(a.status) - statusRank(b.status)) * dir;
        case 'totalReturnPct':
        default:
          return (a.totalReturnPct - b.totalReturnPct) * dir;
      }
    });
  }, [backtestData, backtestSearch, backtestStatusFilter, backtestSortField, backtestSortDir]);

  const handleBacktestSort = (field: BacktestSortField) => {
    if (backtestSortField === field) {
      setBacktestSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setBacktestSortField(field);
      setBacktestSortDir(field === 'symbol' || field === 'passedDate' ? 'asc' : 'desc');
    }
  };

  const visibleIpoRows = useMemo(() => {
    const list = ipoData?.candidates || [];
    const q = ipoSearch.trim().toLowerCase();
    return list.filter((row) => {
      if (ipoFilter === 'CANDIDATES' && !row.isCandidate) return false;
      if (ipoFilter === 'STABILIZED' && row.ipoBadge !== 'IPO STABILIZED (PASS)') return false;
      if (ipoFilter === 'WAIT_90' && row.ipoBadge !== 'WAIT 90 DAYS') return false;
      if (ipoFilter === 'FAILURE' && row.ipoBadge !== 'BIG FAILURE RISK') return false;
      if (longTermGateOn) {
        const verdict = ltGateMap[row.symbol.toUpperCase()];
        if (verdict && !verdict.passed) return false;
      }
      if (!q) return true;
      return (
        row.symbol.toLowerCase().includes(q) ||
        row.companyName.toLowerCase().includes(q) ||
        row.issueType.toLowerCase().includes(q)
      );
    });
  }, [ipoData, ipoSearch, ipoFilter, longTermGateOn, ltGateMap]);

  const ltGateStats = useMemo(() => {
    const pool =
      multibaggerSubTab === 'ipo'
        ? (ipoData?.candidates || []).map((c) => c.symbol.toUpperCase())
        : allFutureCandidates.map((c) => c.symbol.toUpperCase());
    let checked = 0;
    let passed = 0;
    let avoided = 0;
    for (const sym of pool) {
      const v = ltGateMap[sym];
      if (!v) continue;
      checked += 1;
      if (v.passed) passed += 1;
      else avoided += 1;
    }
    return { total: pool.length, checked, passed, avoided };
  }, [multibaggerSubTab, ipoData, allFutureCandidates, ltGateMap]);

  const futureSummary = futureData?.summary;
  const backtestSummary = backtestData?.summary;
  const ipoSummary = ipoData?.summary;

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-5 lg:px-8 py-3 sm:py-5 space-y-3">
      {/* Header, Mode Switcher, KPI Row & SQGLP Filter Controls */}
      <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3 sm:p-4 space-y-3 overflow-hidden">
        <div className="space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white font-display">
                Multibagger
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {multibaggerSubTab === 'ipo'
                  ? 'Mainboard IPO Multibagger (<365 Days) · 90-Day Stabilization + Hype Trap + SQGLP Gate'
                  : viewMode === 'future'
                    ? 'SQGLP Live Forward Scanner · Audited FY25/FY26 + live CMP candidates (3–5Y horizon)'
                    : 'SQGLP (Size, Quality, Growth, Longevity, Price) · 10-Year Point-in-Time NSE/BSE Backtest'}
              </p>
            </div>

            {/* Sub-tab Toggle: SQGLP (Proven) [Default] vs IPO Multibagger */}
            <div
              role="tablist"
              aria-label="Multibagger screener section"
              className="grid grid-cols-2 sm:inline-flex items-center rounded-lg bg-slate-100 dark:bg-[#0B0F17] p-1 border border-slate-200/80 dark:border-slate-800 w-full sm:w-auto shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={multibaggerSubTab === 'proven'}
                onClick={() => handleSwitchSubTab('proven')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 rounded-md text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation ${
                  multibaggerSubTab === 'proven'
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Compass className="w-3.5 h-3.5 shrink-0" />
                <span>SQGLP (Proven)</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={multibaggerSubTab === 'ipo'}
                onClick={() => handleSwitchSubTab('ipo')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 rounded-md text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation ${
                  multibaggerSubTab === 'ipo'
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Rocket className="w-3.5 h-3.5 shrink-0" />
                <span>IPO Multibagger</span>
                {ipoSummary && (
                  <span
                    className={`text-[10.5px] font-bold px-1.5 py-0.5 rounded tabular-nums ${
                      multibaggerSubTab === 'ipo'
                        ? 'bg-blue-800/80 text-white'
                        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {ipoSummary.candidatesCount}
                  </span>
                )}
              </button>
            </div>
          </div>
          </div>

          {multibaggerSubTab === 'proven' ? (
          <>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            {/* Mode Switcher: Future Picks (Live) vs 10-Year Backtest */}
            <div
              role="tablist"
              aria-label="Multibagger view mode"
              className="grid grid-cols-2 md:inline-flex items-center rounded-lg bg-slate-100 dark:bg-[#0B0F17] p-1 border border-slate-200/80 dark:border-slate-800 w-full md:w-auto"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'future'}
                onClick={() => handleSwitchMode('future')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-2.5 sm:px-3.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation ${
                  viewMode === 'future'
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Compass className="w-3.5 h-3.5 shrink-0" />
                <span>Future Picks</span>
                {futureSummary && (
                  <span
                    className={`text-[10.5px] font-bold px-1.5 py-0.5 rounded tabular-nums ${
                      viewMode === 'future'
                        ? 'bg-blue-800/80 text-white'
                        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {futureSummary.strongPicksCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'backtest'}
                onClick={() => handleSwitchMode('backtest')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-2.5 sm:px-3.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation ${
                  viewMode === 'backtest'
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <History className="w-3.5 h-3.5 shrink-0" />
                <span className="sm:hidden">10Y Backtest</span>
                <span className="hidden sm:inline">10-Year Backtest</span>
                {backtestSummary && (
                  <span
                    className={`text-[10.5px] font-bold px-1.5 py-0.5 rounded tabular-nums ${
                      viewMode === 'backtest'
                        ? 'bg-blue-800/80 text-white'
                        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {backtestSummary.totalStocksPassed}
                  </span>
                )}
              </button>
            </div>

            {/* Frame-aligned Filter & Primary Scan Actions */}
            <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 w-full md:w-auto shrink-0">
              <button
                type="button"
                aria-expanded={showFilters}
                onClick={() => setShowFilters((v) => !v)}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 sm:px-3.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation ${
                  showFilters
                    ? 'border-blue-600/70 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                <span>{showFilters ? 'Hide Filters' : 'Filters'}</span>
                {hasPendingFilterChanges && !showFilters && (
                  <span
                    aria-label="Modified filters pending"
                    className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                  />
                )}
                {showFilters ? (
                  <ChevronUp className="w-3.5 h-3.5 opacity-75 shrink-0" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 opacity-75 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={handleRunActiveMode}
                disabled={activeLoading}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 sm:px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation"
              >
                {activeLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Play className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="truncate">
                  {viewMode === 'future'
                    ? activeLoading
                      ? 'Scanning...'
                      : 'Scan Future Picks'
                    : activeLoading
                      ? 'Running...'
                      : 'Run 10Y Backtest'}
                </span>
              </button>
            </div>
          </div>

        {/* Compact 4-Column Summary KPI Row */}
        {viewMode === 'future' ? (
          <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Strong
              </div>
              <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-none truncate">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary
                    ? futureSummary.strongPicksCount
                    : 0}
              </div>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Watch
              </div>
              <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-amber-700 dark:text-amber-400 leading-none truncate">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary
                    ? futureSummary.watchlistCount
                    : 0}
              </div>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Avg ROCE
              </div>
              <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-none truncate">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary && futureSummary.strongPicksCount > 0
                    ? `${futureSummary.avgRoceStrongPct.toFixed(1)}%`
                    : '—'}
              </div>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Avg PAT
              </div>
              <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-none truncate">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary && futureSummary.strongPicksCount > 0
                    ? `${fmtSignedPct(futureSummary.avgPatCagrStrongPct)}`
                    : '—'}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Passed
              </div>
              <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white leading-none truncate">
                {isBacktestLoading && !backtestSummary
                  ? '—'
                  : backtestSummary
                    ? backtestSummary.totalStocksPassed
                    : 0}
              </div>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                2x+ Multi
              </div>
              <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-none truncate">
                {isBacktestLoading && !backtestSummary
                  ? '—'
                  : backtestSummary
                    ? backtestSummary.activeMultibaggersCount
                    : 0}
              </div>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Win Rate
              </div>
              <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-none truncate">
                {isBacktestLoading && !backtestSummary
                  ? '—'
                  : backtestSummary
                    ? `${backtestSummary.overallWinRatePct.toFixed(1)}%`
                    : '0.0%'}
              </div>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
              <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Avg CAGR
              </div>
              <div
                className={`mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums leading-none truncate ${
                  !backtestSummary
                    ? 'text-slate-900 dark:text-white'
                    : backtestSummary.averageCagrPct >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                }`}
              >
                {isBacktestLoading && !backtestSummary
                  ? '—'
                  : backtestSummary
                    ? fmtSignedPct(backtestSummary.averageCagrPct)
                    : '0.0%'}
              </div>
            </div>
          </div>
        )}

        {/* Interactive SQGLP Filter Controls Bar (Shared across Future Picks & 10-Year Backtest) */}
        {showFilters && (
          <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  SQGLP Threshold Controls
                </div>
                {hasPendingFilterChanges ? (
                  <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 mt-0.5">
                    Thresholds modified — click &ldquo;Apply &amp;{' '}
                    {viewMode === 'future' ? 'Scan' : 'Run Backtest'}&rdquo; below
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {viewMode === 'future'
                      ? 'Evaluates latest FY25/FY26 audited filings + live NSE/BSE CMP & Market Cap'
                      : 'Point-in-time annual filings · First qualification date per stock · No look-ahead bias'}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleResetDefaults}
                  disabled={activeLoading}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation"
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span>Reset Defaults</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowFilters(false);
                    handleRunActiveMode();
                  }}
                  disabled={activeLoading}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation"
                >
                  {activeLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Play className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{viewMode === 'future' ? 'Apply & Scan' : 'Apply & Run'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
              {/* S — Size */}
              <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-2.5">
                <div className="flex items-center justify-between pb-1 border-b border-slate-200/70 dark:border-slate-800">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    S · Size
                  </span>
                  <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                    Market Cap
                  </span>
                </div>
                <FilterSliderField
                  label="Min Market Cap"
                  comparator="≥"
                  value={filters.minMarketCapCr}
                  unit="Cr"
                  min={100}
                  max={20000}
                  step={100}
                  onChange={(v) => setFilters((prev) => ({ ...prev, minMarketCapCr: v }))}
                />
                <FilterSliderField
                  label="Max Market Cap"
                  comparator="≤"
                  value={filters.maxMarketCapCr}
                  unit="Cr"
                  min={1000}
                  max={100000}
                  step={500}
                  onChange={(v) => setFilters((prev) => ({ ...prev, maxMarketCapCr: v }))}
                />
              </div>

              {/* Q — Quality */}
              <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-2.5 md:col-span-2 lg:col-span-2">
                <div className="flex items-center justify-between pb-1 border-b border-slate-200/70 dark:border-slate-800">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    Q · Quality
                  </span>
                  <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                    Returns, Balance Sheet &amp; Governance
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2.5">
                  <FilterSliderField
                    label="3Y Avg ROCE"
                    comparator=">"
                    value={filters.minAvgRoce3Yr}
                    unit="%"
                    min={5}
                    max={45}
                    step={1}
                    onChange={(v) => setFilters((prev) => ({ ...prev, minAvgRoce3Yr: v }))}
                  />
                  <FilterSliderField
                    label="3Y Avg ROE"
                    comparator=">"
                    value={filters.minAvgRoe3Yr}
                    unit="%"
                    min={5}
                    max={45}
                    step={1}
                    onChange={(v) => setFilters((prev) => ({ ...prev, minAvgRoe3Yr: v }))}
                  />
                  <FilterSliderField
                    label="Debt-to-Equity"
                    comparator="<"
                    value={filters.maxDebtToEquity}
                    unit="x"
                    min={0.1}
                    max={2.0}
                    step={0.1}
                    onChange={(v) => setFilters((prev) => ({ ...prev, maxDebtToEquity: v }))}
                  />
                  <FilterSliderField
                    label="Promoter Holding"
                    comparator=">"
                    value={filters.minPromoterHoldingPct}
                    unit="%"
                    min={20}
                    max={75}
                    step={1}
                    onChange={(v) => setFilters((prev) => ({ ...prev, minPromoterHoldingPct: v }))}
                  />
                  <div className="sm:col-span-2">
                    <FilterSliderField
                      label="Pledged Shares"
                      comparator="<"
                      value={filters.maxPledgedPct}
                      unit="%"
                      min={0}
                      max={30}
                      step={1}
                      onChange={(v) => setFilters((prev) => ({ ...prev, maxPledgedPct: v }))}
                    />
                  </div>
                </div>
              </div>

              {/* G — Growth */}
              <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-2.5">
                <div className="flex items-center justify-between pb-1 border-b border-slate-200/70 dark:border-slate-800">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    G · Growth
                  </span>
                  <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                    3Y CAGR
                  </span>
                </div>
                <FilterSliderField
                  label="3Y Sales CAGR"
                  comparator=">"
                  value={filters.minSalesCagr3Yr}
                  unit="%"
                  min={0}
                  max={45}
                  step={1}
                  onChange={(v) => setFilters((prev) => ({ ...prev, minSalesCagr3Yr: v }))}
                />
                <FilterSliderField
                  label="3Y PAT CAGR"
                  comparator=">"
                  value={filters.minPatCagr3Yr}
                  unit="%"
                  min={0}
                  max={60}
                  step={1}
                  onChange={(v) => setFilters((prev) => ({ ...prev, minPatCagr3Yr: v }))}
                />
              </div>

              {/* L & P — Longevity + Price */}
              <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-2.5">
                <div className="flex items-center justify-between pb-1 border-b border-slate-200/70 dark:border-slate-800">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    L &amp; P · Longevity &amp; Price
                  </span>
                </div>
                <FilterSliderField
                  label="3Y Cum CFO / PAT"
                  comparator="≥"
                  value={filters.minCumCfoToPat3Yr}
                  unit="x"
                  min={0.8}
                  max={1.5}
                  step={0.05}
                  onChange={(v) => setFilters((prev) => ({ ...prev, minCumCfoToPat3Yr: v }))}
                />
                <FilterSliderField
                  label="Profitable / 5 Yrs"
                  comparator="≥"
                  value={filters.minProfitableYears5Yr}
                  unit="yrs"
                  min={1}
                  max={5}
                  step={1}
                  onChange={(v) => setFilters((prev) => ({ ...prev, minProfitableYears5Yr: v }))}
                />
                <FilterSliderField
                  label="PEG Ratio (PE/PAT Gr)"
                  comparator="<"
                  value={filters.maxPegRatio}
                  unit="x"
                  min={0.3}
                  max={4.0}
                  step={0.1}
                  onChange={(v) => setFilters((prev) => ({ ...prev, maxPegRatio: v }))}
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowFilters(false)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation"
              >
                <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                <span>Hide Filters</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowFilters(false);
                  handleRunActiveMode();
                }}
                disabled={activeLoading}
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation"
              >
                {activeLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Play className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{viewMode === 'future' ? 'Apply & Scan Picks' : 'Apply & Run Backtest'}</span>
              </button>
            </div>
          </div>
        )}
          </>
          ) : (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Exclusively newly listed Mainboard IPOs (<strong className="text-slate-700 dark:text-slate-200">Days Listed &lt; 365</strong>) · Live NSE/BSE bars &amp; post-listing SQGLP quality
                </div>
                <button
                  type="button"
                  onClick={() => void runIpoScan(true)}
                  disabled={isIpoLoading}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap touch-manipulation shrink-0"
                >
                  {isIpoLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Play className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{isIpoLoading ? 'Scanning IPOs...' : 'Refresh'}</span>
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
                <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
                  <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                    Ready
                  </div>
                  <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-none truncate">
                    {isIpoLoading && !ipoSummary ? '—' : ipoSummary ? ipoSummary.candidatesCount : 0}
                  </div>
                </div>

                <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
                  <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                    90D Safe
                  </div>
                  <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-none truncate">
                    {isIpoLoading && !ipoSummary ? '—' : ipoSummary ? ipoSummary.stabilizedCount : 0}
                  </div>
                </div>

                <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
                  <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                    Wait 90D
                  </div>
                  <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white leading-none truncate">
                    {isIpoLoading && !ipoSummary ? '—' : ipoSummary ? ipoSummary.wait90DaysCount : 0}
                  </div>
                </div>

                <div className="min-w-0 overflow-hidden rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-1.5 py-1.5 sm:px-3 sm:py-2 text-center sm:text-left">
                  <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                    Risk/Trap
                  </div>
                  <div className="mt-1 text-[13px] sm:text-lg font-extrabold font-display tabular-nums text-red-600 dark:text-red-400 leading-none truncate">
                    {isIpoLoading && !ipoSummary
                      ? '—'
                      : ipoSummary
                        ? `${ipoSummary.bigFailureRiskCount}/${ipoSummary.hypeTrapCount}`
                        : 0}
                  </div>
                </div>
              </div>
            </>
          )}
      </section>

      {/* Error Banner (Proven) */}
      {multibaggerSubTab === 'proven' && activeError && (
        <div className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-red-800 dark:text-red-300">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="truncate">{activeError}</span>
          </div>
          <button
            type="button"
            onClick={handleRunActiveMode}
            className="px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-semibold whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* ===================================================================== */}
      {/* IPO MULTIBAGGER SUB-TAB SECTION                                       */}
      {/* ===================================================================== */}
      {multibaggerSubTab === 'ipo' && (
        <>
          {ipoError && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-red-800 dark:text-red-300">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="truncate">{ipoError}</span>
              </div>
              <button
                type="button"
                onClick={() => void runIpoScan(true)}
                className="px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-semibold whitespace-nowrap shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="p-3 sm:px-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="relative w-full sm:flex-1 sm:min-w-[200px] sm:max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={ipoSearch}
                  onChange={(e) => setIpoSearch(e.target.value)}
                  placeholder="Search IPO symbol, company, or issue type..."
                  aria-label="Search IPO Multibagger candidates"
                  className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
                {ipoSearch && (
                  <button
                    type="button"
                    onClick={() => setIpoSearch('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'ALL', label: `All IPOs (${ipoData?.candidates.length ?? 0})` },
                    { id: 'CANDIDATES', label: `Multibagger Candidates (${ipoSummary?.candidatesCount ?? 0})` },
                    { id: 'STABILIZED', label: `Stabilized (${ipoSummary?.stabilizedCount ?? 0})` },
                    { id: 'WAIT_90', label: `Wait 90D (${ipoSummary?.wait90DaysCount ?? 0})` },
                    { id: 'FAILURE', label: `Failure Risk (${ipoSummary?.bigFailureRiskCount ?? 0})` },
                  ] as Array<{ id: IpoFilterTab; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setIpoFilter(tab.id)}
                    className={`min-h-[32px] px-2.5 rounded-lg text-[11.5px] font-semibold whitespace-nowrap transition-colors ${
                      ipoFilter === tab.id
                        ? 'bg-slate-900 dark:bg-blue-700 text-white'
                        : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <LongTermGateSwitch
              enabled={longTermGateOn}
              loading={isLtGateLoading}
              stats={ltGateStats}
              onToggle={handleToggleLongTermGate}
              error={ltGateError}
            />

            {isIpoLoading && !ipoData ? (
              <div className="p-4 space-y-2.5">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse"
                  />
                ))}
              </div>
            ) : visibleIpoRows.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  No Mainboard IPOs matched this filter
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  Switch to All IPOs or clear search to view newly listed Mainboard IPOs under 365 days.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 p-2.5 sm:p-3">
                {visibleIpoRows.map((row) => (
                  <div
                    key={row.symbol}
                    onClick={() => setSelectedIpoRow(row)}
                    className={`min-w-0 overflow-hidden rounded-xl border transition-colors cursor-pointer divide-y divide-slate-200/70 dark:divide-slate-800/80 ${
                      row.isCandidate
                        ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-200 dark:border-emerald-900/60 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/25'
                        : 'bg-slate-50/70 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/70 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="px-3 py-2 space-y-1.5 min-w-0">
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenDeepResearch(row.symbol);
                              }}
                              title={`Open ${row.symbol} in HD Research`}
                              className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-white hover:text-blue-700 dark:hover:text-blue-400 font-display inline-flex items-center gap-1 min-w-0 truncate"
                            >
                              <span className="truncate">{row.symbol}</span>
                              <ExternalLink className="w-3 h-3 opacity-50 shrink-0" />
                            </button>
                            <span className="text-[10.5px] font-medium text-slate-400 dark:text-slate-500 shrink-0">
                              {row.exchange}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate mt-0.5">
                            {row.companyName}
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-sm font-extrabold leading-tight text-slate-900 dark:text-white">
                            {row.currentPrice !== null ? fmtInr(row.currentPrice) : '—'}
                          </div>
                          <div className="text-[10.5px] font-medium leading-tight text-slate-500 dark:text-slate-400 mt-0.5">
                            {row.marketCapCr !== null ? fmtCrore(row.marketCapCr) : '—'}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <IpoBadgePill badge={row.ipoBadge} />
                        {(longTermGateOn || ltGateMap[row.symbol.toUpperCase()]) && (
                          <LongTermGateBadge
                            verdict={ltGateMap[row.symbol.toUpperCase()]}
                            showWhenPending={longTermGateOn && isLtGateLoading}
                          />
                        )}
                        {row.hypeTrapRisk && (
                          <span
                            title={row.hypeTrapReason || 'Avoid chasing before 90-day stabilization.'}
                            className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full"
                          >
                            <ShieldAlert className="w-3 h-3 shrink-0" />
                            <span className="break-words">Hype Trap Risk</span>
                          </span>
                        )}
                        {row.alreadyRunFlag && (
                          <span
                            title={row.alreadyRunReason || 'Rallied sharply without a tight base.'}
                            className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold max-w-full"
                          >
                            <TrendingUp className="w-3 h-3 shrink-0" />
                            <span className="break-words">Already Run</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-px bg-slate-200/65 dark:bg-slate-800/75 text-[11px] tabular-nums">
                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">Listing · Type</div>
                        <div className="font-mono font-bold leading-snug text-slate-900 dark:text-white truncate">
                          {row.listingDate}
                        </div>
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">
                          {row.issueType}
                        </div>
                      </div>
                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">Days Listed</div>
                        <div className="font-bold leading-snug text-slate-900 dark:text-white truncate">
                          {row.daysListed}d{' '}
                          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            ({row.tradingDaysListed}td)
                          </span>
                        </div>
                      </div>

                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">D1 Gain %</div>
                        <div
                          className={`font-extrabold leading-snug truncate ${
                            row.d1GainPct === null
                              ? 'text-slate-500'
                              : row.d1GainPct >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {row.d1GainPct !== null ? fmtSignedPct(row.d1GainPct) : '—'}
                        </div>
                      </div>
                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">90D vs D1 %</div>
                        <div
                          className={`font-extrabold leading-snug truncate ${
                            row.return90dVsD1ClosePct === null
                              ? 'text-slate-500 dark:text-slate-400'
                              : row.return90dVsD1ClosePct >= -5
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : row.return90dVsD1ClosePct <= -14
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {row.return90dVsD1ClosePct !== null
                            ? fmtSignedPct(row.return90dVsD1ClosePct)
                            : 'Pending'}
                        </div>
                      </div>
                    </div>

                    <div className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px]">
                      <div className="font-semibold text-slate-700 dark:text-slate-200">
                        SQGLP:{' '}
                        <span
                          className={
                            row.isCandidate
                              ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                              : 'text-slate-600 dark:text-slate-300'
                          }
                        >
                          {row.sqglpStatus}
                        </span>
                      </div>
                      {row.hypeTrapRisk && (
                        <span className="text-[10px] text-amber-700 dark:text-amber-400 font-medium">
                          Avoid chasing before 90-day stabilization.
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="px-3 sm:px-4 py-2.5 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-[#0B0F17]/60 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-1.5 min-w-0">
                <Info className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>
                  {ipoData?.executionNote ||
                    'Execution Rule: Calm entry via GTT Limit order or 3:00–3:15 PM IST | Hard Invalidation SL: -25% to -30%.'}
                </span>
              </div>
              {ipoData && (
                <div className="tabular-nums shrink-0">
                  Showing {visibleIpoRows.length} of {ipoData.candidates.length} · As of{' '}
                  {ipoData.summary.asOfDate}
                </div>
              )}
            </div>
          </section>
        </>
      )}

      {/* ===================================================================== */}
      {/* MODE 1: LIVE FUTURE MULTIBAGGER PICKS TABLE                           */}
      {/* ===================================================================== */}
      {multibaggerSubTab === 'proven' && viewMode === 'future' && (
        <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-3 sm:px-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative w-full sm:flex-1 sm:min-w-[200px] sm:max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={futureSearch}
                onChange={(e) => setFutureSearch(e.target.value)}
                placeholder="Search symbol, company, or sector..."
                aria-label="Search future multibagger picks"
                className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
              {futureSearch && (
                <button
                  type="button"
                  onClick={() => setFutureSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {
                    id: 'ALL',
                    label: `All Candidates (${allFutureCandidates.length})`,
                  },
                  {
                    id: 'STRONG',
                    label: `Strong Picks 11/11 (${futureData?.strongPicks.length ?? 0})`,
                  },
                  {
                    id: 'WATCHLIST',
                    label: `Watchlist 9–10/11 (${futureData?.watchlist.length ?? 0})`,
                  },
                ] as Array<{ id: FutureTierFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFutureTierFilter(tab.id)}
                  className={`min-h-[32px] px-2.5 rounded-lg text-[11.5px] font-semibold whitespace-nowrap transition-colors ${
                    futureTierFilter === tab.id
                      ? 'bg-slate-900 dark:bg-blue-700 text-white'
                      : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              <select
                value={futureSortField}
                onChange={(e) => handleFutureSort(e.target.value as FutureSortField)}
                aria-label="Sort future picks"
                className="h-[32px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-700 dark:text-slate-200"
              >
                <option value="checksPassedCount">Sort: Verdict</option>
                <option value="livePegRatio">Sort: PEG</option>
                <option value="avgRoce3YrPct">Sort: ROCE</option>
                <option value="patCagr3YrPct">Sort: PAT CAGR</option>
                <option value="liveMarketCapCr">Sort: MCap</option>
                <option value="passedDate">Sort: 1st Pass</option>
                <option value="symbol">Sort: A–Z</option>
              </select>
            </div>
          </div>

          <LongTermGateSwitch
            enabled={longTermGateOn}
            loading={isLtGateLoading}
            stats={ltGateStats}
            onToggle={handleToggleLongTermGate}
            error={ltGateError}
          />

          {isFutureLoading && !futureData ? (
            <div className="p-4 space-y-2.5">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-12 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse"
                />
              ))}
            </div>
          ) : visibleFutureRows.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                No live future candidates matched these exact SQGLP thresholds
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Try slightly relaxing PEG Ratio (e.g. 1.5–2.0x), Market Cap upper bound, or PAT
                CAGR, or switch to All Candidates to inspect near-miss watchlist stocks.
              </p>
              <button
                type="button"
                onClick={handleResetDefaults}
                className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Defaults</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 p-2.5 sm:p-3">
              {visibleFutureRows.map((row) => {
                const isStrong = row.isStrongPick;
                const pegPassed = row.checks.find((c) => c.key === 'peg')?.passed ?? false;
                const peHigh = row.livePeRatio !== null && row.livePeRatio >= 35;
                const missedList = [
                  ...row.checks.filter((c) => !c.passed).map((c) => c.label),
                  ...(peHigh ? [`P/E ${row.livePeRatio?.toFixed(1)}x`] : []),
                  ...(row.moveSinceFirstPassPct !== null && row.moveSinceFirstPassPct > 200
                    ? [`Run +${row.moveSinceFirstPassPct.toFixed(0)}%`]
                    : []),
                ];
                const missedNames = missedList.join(', ');
                return (
                  <div
                    key={row.symbol}
                    onClick={() => setSelectedFutureRow(row)}
                    className={`min-w-0 overflow-hidden rounded-xl border transition-colors cursor-pointer divide-y divide-slate-200/70 dark:divide-slate-800/80 ${
                      isStrong
                        ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-200 dark:border-emerald-900/60 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/25'
                        : 'bg-slate-50/70 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/70 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="px-3 py-2 space-y-1.5 min-w-0">
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenDeepResearch(row.symbol);
                              }}
                              title={`Open ${row.symbol} in HD Research`}
                              className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-white hover:text-blue-700 dark:hover:text-blue-400 font-display inline-flex items-center gap-1 min-w-0 truncate"
                            >
                              <span className="truncate">{row.symbol}</span>
                              <ExternalLink className="w-3 h-3 opacity-50 shrink-0" />
                            </button>
                            <span className="text-[10.5px] font-medium text-slate-400 dark:text-slate-500 shrink-0">
                              {row.exchange}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate mt-0.5">
                            {row.companyName}
                            {row.sector && (
                              <span className="text-slate-400 dark:text-slate-500"> · {row.sector}</span>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-sm font-extrabold leading-tight text-slate-900 dark:text-white">
                            {fmtInr(row.currentPrice)}
                          </div>
                          <div className="text-[10.5px] font-medium leading-tight text-slate-500 dark:text-slate-400 mt-0.5">
                            {fmtCrore(row.liveMarketCapCr)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <FutureTierBadge row={row} alignRight={false} />
                        {(longTermGateOn || ltGateMap[row.symbol.toUpperCase()]) && (
                          <LongTermGateBadge
                            verdict={ltGateMap[row.symbol.toUpperCase()]}
                            showWhenPending={longTermGateOn && isLtGateLoading}
                          />
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-px bg-slate-200/65 dark:bg-slate-800/75 text-[11px] tabular-nums">
                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">ROCE / ROE</div>
                        <div className="font-bold leading-snug text-slate-900 dark:text-white truncate">
                          {row.avgRoce3YrPct.toFixed(1)}% / {row.avgRoe3YrPct.toFixed(1)}%
                        </div>
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">
                          D/E {row.debtToEquity.toFixed(2)}x · P {row.promoterHoldingPct.toFixed(0)}%
                        </div>
                      </div>

                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">PEG / P/E</div>
                        <div
                          className={`font-extrabold leading-snug truncate ${
                            pegPassed
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {row.livePegRatio !== null ? `${row.livePegRatio.toFixed(2)}x` : '—'}
                        </div>
                        <div
                          className={`text-[10px] leading-tight truncate ${
                            peHigh
                              ? 'text-amber-700 dark:text-amber-400 font-semibold'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          P/E {row.livePeRatio !== null ? `${row.livePeRatio.toFixed(1)}x` : '—'}
                        </div>
                      </div>

                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">Sales / PAT 3Y</div>
                        <div className="font-bold leading-snug text-slate-900 dark:text-white truncate">
                          {row.salesCagr3YrPct !== null ? `${row.salesCagr3YrPct.toFixed(0)}%` : '—'} /{' '}
                          <span className="text-emerald-700 dark:text-emerald-400">
                            {row.patCagr3YrPct !== null ? `${row.patCagr3YrPct.toFixed(0)}%` : '—'}
                          </span>
                        </div>
                      </div>

                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">CFO/PAT · FY</div>
                        <div className="font-bold leading-snug text-slate-900 dark:text-white truncate">
                          {row.cumCfoToPat3Yr !== null ? `${row.cumCfoToPat3Yr.toFixed(2)}x` : '—'}{' '}
                          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            ({row.profitableYears5Yr}/5)
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] tabular-nums">
                      <div className="text-slate-500 dark:text-slate-400 min-w-0 truncate">
                        {row.passedDate ? `1st ${row.passedDate} · ` : ''}
                        {row.latestPeriod} · Filed {row.latestFilingDate}
                      </div>
                      {isStrong ? (
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          Score {row.convictionScore}/100 · {row.targetHorizonLabel}
                        </span>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-400 min-w-0 break-words">
                          {row.checksPassedCount}/{row.totalChecks}
                          {missedNames ? ` · Miss: ${missedNames}` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {futureData && (
            <div className="px-3 sm:px-4 py-2.5 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-[#0B0F17]/60 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-1.5 min-w-0">
                <Info className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="truncate">{futureData.methodologyNote}</span>
              </div>
              <div className="tabular-nums shrink-0">
                Showing {visibleFutureRows.length} of {allFutureCandidates.length} · As of{' '}
                {futureData.summary.asOfDate}
              </div>
            </div>
          )}
        </section>
      )}

      {/* ===================================================================== */}
      {/* MODE 2: 10-YEAR HISTORICAL BACKTEST RESULTS TABLE                     */}
      {/* ===================================================================== */}
      {multibaggerSubTab === 'proven' && viewMode === 'backtest' && (
        <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-3 sm:px-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative w-full sm:flex-1 sm:min-w-[200px] sm:max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={backtestSearch}
                onChange={(e) => setBacktestSearch(e.target.value)}
                placeholder="Search symbol, company, or sector..."
                aria-label="Search backtest results"
                className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
              {backtestSearch && (
                <button
                  type="button"
                  onClick={() => setBacktestSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: `All (${backtestStatusCounts.all})` },
                  {
                    id: 'Active Multibagger 2x+',
                    label: `2x+ (${backtestStatusCounts.multibagger})`,
                  },
                  { id: 'Outperformer', label: `Outperformer (${backtestStatusCounts.outperformer})` },
                  {
                    id: 'Underperformer',
                    label: `Underperformer (${backtestStatusCounts.underperformer})`,
                  },
                ] as Array<{ id: BacktestStatusFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setBacktestStatusFilter(tab.id)}
                  className={`min-h-[32px] px-2.5 rounded-lg text-[11.5px] font-semibold whitespace-nowrap transition-colors ${
                    backtestStatusFilter === tab.id
                      ? 'bg-slate-900 dark:bg-blue-700 text-white'
                      : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              <select
                value={backtestSortField}
                onChange={(e) => handleBacktestSort(e.target.value as BacktestSortField)}
                aria-label="Sort backtest results"
                className="h-[32px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-700 dark:text-slate-200"
              >
                <option value="totalReturnPct">Sort: Return %</option>
                <option value="cagrPct">Sort: CAGR %</option>
                <option value="passedDate">Sort: Passed Date</option>
                <option value="entryMarketCapCr">Sort: Entry MCap</option>
                <option value="currentPrice">Sort: CMP</option>
                <option value="status">Sort: Status</option>
                <option value="symbol">Sort: A–Z</option>
              </select>
            </div>
          </div>

          {isBacktestLoading && !backtestData ? (
            <div className="p-4 space-y-2.5">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-12 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse"
                />
              ))}
            </div>
          ) : visibleBacktestRows.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                No stocks matched these SQGLP thresholds
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Try relaxing the PEG Ratio, Market Cap band, ROCE/ROE, or CAGR criteria, or reset to
                the default SQGLP parameters.
              </p>
              <button
                type="button"
                onClick={handleResetDefaults}
                className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Defaults</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 p-2.5 sm:p-3">
              {visibleBacktestRows.map((row) => {
                const isGain = row.totalReturnPct >= 0;
                const isMulti = row.status === 'Active Multibagger 2x+';
                return (
                  <div
                    key={`${row.symbol}_${row.passedDate}`}
                    onClick={() => setSelectedBacktestRow(row)}
                    className={`min-w-0 overflow-hidden rounded-xl border transition-colors cursor-pointer divide-y divide-slate-200/70 dark:divide-slate-800/80 ${
                      isMulti
                        ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-200 dark:border-emerald-900/60 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/25'
                        : 'bg-slate-50/70 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800 hover:bg-slate-100/70 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="px-3 py-2 space-y-1.5 min-w-0">
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenDeepResearch(row.symbol);
                              }}
                              title={`Open ${row.symbol} in HD Research`}
                              className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-white hover:text-blue-700 dark:hover:text-blue-400 font-display inline-flex items-center gap-1 min-w-0 truncate"
                            >
                              <span className="truncate">{row.symbol}</span>
                              <ExternalLink className="w-3 h-3 opacity-50 shrink-0" />
                            </button>
                            <span className="text-[10.5px] font-medium text-slate-400 dark:text-slate-500 shrink-0">
                              {row.exchange}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate mt-0.5">
                            {row.companyName}
                            {row.sector && (
                              <span className="text-slate-400 dark:text-slate-500"> · {row.sector}</span>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-sm font-extrabold leading-tight text-slate-900 dark:text-white">
                            {fmtInr(row.currentPrice)}
                          </div>
                          <div className="text-[10.5px] font-medium leading-tight text-slate-500 dark:text-slate-400 mt-0.5">
                            {row.multipleX.toFixed(2)}x entry
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <StatusBadge status={row.status} />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-px bg-slate-200/65 dark:bg-slate-800/75 text-[11px] tabular-nums">
                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">Entry / MCap</div>
                        <div className="font-bold leading-snug text-slate-900 dark:text-white truncate">
                          {fmtInr(row.entryPrice)}
                        </div>
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">
                          {fmtCrore(row.entryMarketCapCr)}
                        </div>
                      </div>

                      <div className="min-w-0 px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">Return / CAGR</div>
                        <div
                          className={`font-extrabold leading-snug truncate ${
                            isGain
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {fmtSignedPct(row.totalReturnPct)}
                        </div>
                        <div
                          className={`text-[10px] leading-tight font-semibold truncate ${
                            row.cagrPct >= 0
                              ? 'text-emerald-700/85 dark:text-emerald-400/85'
                              : 'text-red-600/85 dark:text-red-400/85'
                          }`}
                        >
                          {fmtSignedPct(row.cagrPct)} CAGR
                        </div>
                      </div>
                    </div>

                    <div className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] tabular-nums">
                      <span className="text-slate-500 dark:text-slate-400 min-w-0">
                        <strong className="font-mono text-slate-800 dark:text-slate-200">
                          {row.passedDate}
                        </strong>{' '}
                        · {row.fiscalPeriod} · {row.holdingYears.toFixed(1)}y held
                      </span>
                      <span className="text-slate-500 dark:text-slate-400 min-w-0">
                        ROCE <strong className="text-slate-800 dark:text-slate-200">{row.entryRoce3YrPct.toFixed(1)}%</strong> · PEG{' '}
                        <strong className="text-slate-800 dark:text-slate-200">{row.entryPegRatio.toFixed(2)}</strong>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {backtestData && (
            <div className="px-3 sm:px-4 py-2.5 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-[#0B0F17]/60 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-1.5 min-w-0">
                <Info className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="truncate">{backtestData.methodologyNote}</span>
              </div>
              <div className="tabular-nums shrink-0">
                Showing {visibleBacktestRows.length} of {backtestData.results.length} · Window{' '}
                {backtestData.summary.lookbackStartDate} to {backtestData.summary.asOfDate}
              </div>
            </div>
          )}
        </section>
      )}

      {/* ===================================================================== */}
      {/* MODAL 1: LIVE FUTURE PICK 11-POINT SQGLP CHECKLIST                    */}
      {/* ===================================================================== */}
      {selectedFutureRow && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedFutureRow.symbol} Live SQGLP Checklist`}
        >
          <button
            type="button"
            aria-label="Close future checklist modal"
            onClick={() => setSelectedFutureRow(null)}
            className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 md:backdrop-blur-[2px] touch-none"
          />

          <div className="relative z-10 w-full sm:max-w-2xl max-h-[88vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white font-display">
                    {selectedFutureRow.symbol}
                  </h2>
                  <FutureTierBadge row={selectedFutureRow} alignRight={false} />
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedFutureRow.companyName} · {selectedFutureRow.sector} ·{' '}
                  {selectedFutureRow.exchange}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFutureRow(null)}
                aria-label="Close"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3.5 text-xs tabular-nums">
              {/* Top Snapshot Bar */}
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Live CMP</div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {fmtInr(selectedFutureRow.currentPrice)}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Live Market Cap
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {fmtCrore(selectedFutureRow.liveMarketCapCr)}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Conviction Score
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold text-blue-700 dark:text-blue-400">
                    {selectedFutureRow.convictionScore} / 100
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Filter Passed Date
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold text-emerald-700 dark:text-emerald-400 font-mono">
                    {selectedFutureRow.passedDate ?? 'Not Yet'}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    {selectedFutureRow.passedDate && selectedFutureRow.passedEntryPrice
                      ? `Entry ${fmtInr(selectedFutureRow.passedEntryPrice)} · FY ${selectedFutureRow.latestPeriod}`
                      : `FY ${selectedFutureRow.latestPeriod}`}
                  </div>
                </div>
              </div>

              <LongTermPlanCard
                symbol={selectedFutureRow.symbol}
                verdict={ltGateMap[selectedFutureRow.symbol.toUpperCase()]}
                loading={ltModalLoadingSym === selectedFutureRow.symbol.toUpperCase()}
                onRetry={() =>
                  void fetchLongTermGate(
                    [
                      {
                        symbol: selectedFutureRow.symbol,
                        exchange: selectedFutureRow.exchange,
                        companyName: selectedFutureRow.companyName,
                        sector: selectedFutureRow.sector,
                      },
                    ],
                    { forceRefresh: true, modalSymbol: selectedFutureRow.symbol }
                  )
                }
              />

              {/* 11-Point Live SQGLP Checklist */}
              <div>
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-2">
                  Live 11-Point SQGLP Verification ({selectedFutureRow.checksPassedCount}/
                  {selectedFutureRow.totalChecks} Passed)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {selectedFutureRow.checks.map((chk) => (
                    <div
                      key={chk.key}
                      className={`rounded-lg border px-2.5 py-2 flex items-start justify-between gap-2 ${
                        chk.passed
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-200/70 dark:border-emerald-900/50'
                          : 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-900/60'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {chk.passed ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                          )}
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {chk.label}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 pl-5">
                          Rule: {chk.targetText}
                        </div>
                      </div>
                      <div
                        className={`text-xs font-extrabold whitespace-nowrap ${
                          chk.passed
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {chk.actualText}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {selectedFutureRow.guardTags && selectedFutureRow.guardTags.length > 0 && (
                <div className="rounded-lg bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-900/60 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                  <div className="font-bold">
                    Safety Guard Triggered ({selectedFutureRow.guardTags.join(' · ')})
                  </div>
                  <div className="text-[10.5px]">
                    {selectedFutureRow.failedCheckLabels.join(' · ')}
                  </div>
                </div>
              )}

              <div className="rounded-lg bg-blue-50/70 dark:bg-blue-950/25 border border-blue-200/70 dark:border-blue-900/50 px-3 py-2 text-[11px] text-blue-900 dark:text-blue-200 leading-relaxed">
                SQGLP Future Picks are built for a <strong>3–5 year compounding horizon</strong>.
                Review business moat, order book, and latest quarterly trend in{' '}
                <strong>HD Research</strong> before making an allocation.
              </div>
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSelectedFutureRow(null)}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-200 text-xs font-semibold"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const sym = selectedFutureRow.symbol;
                  setSelectedFutureRow(null);
                  onOpenDeepResearch(sym);
                }}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
              >
                <Search className="w-3.5 h-3.5" />
                <span>HD Research</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: HISTORICAL POINT-IN-TIME SQGLP AUDIT                         */}
      {/* ===================================================================== */}
      {selectedBacktestRow && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedBacktestRow.symbol} SQGLP Point-in-Time Audit`}
        >
          <button
            type="button"
            aria-label="Close audit modal"
            onClick={() => setSelectedBacktestRow(null)}
            className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 md:backdrop-blur-[2px] touch-none"
          />

          <div className="relative z-10 w-full sm:max-w-xl max-h-[88vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white font-display">
                    {selectedBacktestRow.symbol}
                  </h2>
                  <StatusBadge status={selectedBacktestRow.status} />
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedBacktestRow.companyName} · {selectedBacktestRow.sector} ·{' '}
                  {selectedBacktestRow.exchange}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBacktestRow(null)}
                aria-label="Close"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3.5 text-xs tabular-nums">
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 grid grid-cols-3 gap-2">
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Entry ({selectedBacktestRow.passedDate})
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {fmtInr(selectedBacktestRow.entryPrice)}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Current Price (CMP)
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {fmtInr(selectedBacktestRow.currentPrice)}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Return / CAGR
                  </div>
                  <div
                    className={`mt-0.5 text-sm font-extrabold ${
                      selectedBacktestRow.totalReturnPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {fmtSignedPct(selectedBacktestRow.totalReturnPct)} (
                    {fmtSignedPct(selectedBacktestRow.cagrPct)})
                  </div>
                </div>
              </div>

              <div>
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-2">
                  Point-in-Time SQGLP Snapshot on {selectedBacktestRow.filingDate} (
                  {selectedBacktestRow.fiscalPeriod})
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {[
                    { label: 'Market Cap', value: fmtCrore(selectedBacktestRow.entryMarketCapCr) },
                    {
                      label: '3Y Avg ROCE',
                      value: `${selectedBacktestRow.entryRoce3YrPct.toFixed(1)}%`,
                    },
                    {
                      label: '3Y Avg ROE',
                      value: `${selectedBacktestRow.entryRoe3YrPct.toFixed(1)}%`,
                    },
                    {
                      label: 'Debt / Equity',
                      value: `${selectedBacktestRow.entryDebtToEquity.toFixed(2)}x`,
                    },
                    {
                      label: 'Promoter Holding',
                      value: `${selectedBacktestRow.entryPromoterHoldingPct.toFixed(1)}%`,
                    },
                    {
                      label: 'Pledged Shares',
                      value: `${selectedBacktestRow.entryPledgedPct.toFixed(1)}%`,
                    },
                    {
                      label: '3Y Sales CAGR',
                      value: `${selectedBacktestRow.entrySalesCagr3YrPct.toFixed(1)}%`,
                    },
                    {
                      label: '3Y PAT CAGR',
                      value: `${selectedBacktestRow.entryPatCagr3YrPct.toFixed(1)}%`,
                    },
                    {
                      label: '3Y Cum CFO / PAT',
                      value: `${selectedBacktestRow.entryCumCfoToPat3Yr.toFixed(2)}x`,
                    },
                    {
                      label: 'Profitable Years',
                      value: `${selectedBacktestRow.entryProfitableYears5Yr} / 5 yrs`,
                    },
                    {
                      label: 'Entry P/E',
                      value: `${selectedBacktestRow.entryPeRatio.toFixed(1)}x`,
                    },
                    {
                      label: 'Entry PEG Ratio',
                      value: selectedBacktestRow.entryPegRatio.toFixed(2),
                    },
                  ].map((m) => (
                    <div
                      key={m.label}
                      className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2"
                    >
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">{m.label}</div>
                      <div className="mt-0.5 text-xs font-bold text-slate-900 dark:text-white">
                        {m.value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSelectedBacktestRow(null)}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-200 text-xs font-semibold"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const sym = selectedBacktestRow.symbol;
                  setSelectedBacktestRow(null);
                  onOpenDeepResearch(sym);
                }}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
              >
                <Search className="w-3.5 h-3.5" />
                <span>HD Research</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 3: IPO MULTIBAGGER 90-DAY STABILIZATION & SQGLP DETAIL          */}
      {/* ===================================================================== */}
      {selectedIpoRow && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedIpoRow.symbol} IPO Multibagger Audit`}
        >
          <button
            type="button"
            aria-label="Close IPO detail modal"
            onClick={() => setSelectedIpoRow(null)}
            className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 md:backdrop-blur-[2px] touch-none"
          />

          <div className="relative z-10 w-full sm:max-w-xl max-h-[88vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white font-display">
                    {selectedIpoRow.symbol}
                  </h2>
                  <IpoBadgePill badge={selectedIpoRow.ipoBadge} />
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedIpoRow.companyName} · {selectedIpoRow.issueType} · Listed{' '}
                  {selectedIpoRow.listingDate} ({selectedIpoRow.daysListed}d /{' '}
                  {selectedIpoRow.tradingDaysListed}td)
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedIpoRow(null)}
                aria-label="Close"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3.5 text-xs tabular-nums">
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Issue Price</div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {fmtInr(selectedIpoRow.issuePrice)}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">D1 Gain %</div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {selectedIpoRow.d1GainPct !== null ? fmtSignedPct(selectedIpoRow.d1GainPct) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">90D vs D1 Close</div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {selectedIpoRow.return90dVsD1ClosePct !== null
                      ? fmtSignedPct(selectedIpoRow.return90dVsD1ClosePct)
                      : 'Pending (<90td)'}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">Live CMP</div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white">
                    {selectedIpoRow.currentPrice !== null ? fmtInr(selectedIpoRow.currentPrice) : '—'}
                  </div>
                </div>
              </div>

              {(selectedIpoRow.hypeTrapRisk || selectedIpoRow.alreadyRunFlag) && (
                <div className="rounded-lg bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-900/60 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                  {selectedIpoRow.hypeTrapReason && (
                    <div>
                      <strong>Hype Trap Risk:</strong> {selectedIpoRow.hypeTrapReason}
                    </div>
                  )}
                  {selectedIpoRow.alreadyRunReason && (
                    <div>
                      <strong>Already Run:</strong> {selectedIpoRow.alreadyRunReason}
                    </div>
                  )}
                </div>
              )}

              <LongTermPlanCard
                symbol={selectedIpoRow.symbol}
                verdict={ltGateMap[selectedIpoRow.symbol.toUpperCase()]}
                loading={ltModalLoadingSym === selectedIpoRow.symbol.toUpperCase()}
                onRetry={() =>
                  void fetchLongTermGate(
                    [
                      {
                        symbol: selectedIpoRow.symbol,
                        exchange: selectedIpoRow.exchange,
                        companyName: selectedIpoRow.companyName,
                        sector: 'Equities',
                      },
                    ],
                    { forceRefresh: true, modalSymbol: selectedIpoRow.symbol }
                  )
                }
              />

              <div>
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-2">
                  Post-90D SQGLP Quality Gate ({selectedIpoRow.sqglpStatus})
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {selectedIpoRow.sqglpChecks.map((chk) => (
                    <div
                      key={chk.label}
                      className={`rounded-lg border px-2.5 py-2 flex items-start justify-between gap-2 ${
                        chk.passed === true
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-200/70 dark:border-emerald-900/50'
                          : chk.passed === false
                            ? 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-900/60'
                            : 'bg-slate-50 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800'
                      }`}
                    >
                      <div>
                        <div className="font-semibold text-slate-800 dark:text-slate-200">
                          {chk.label}
                        </div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          Rule: {chk.targetText}
                        </div>
                      </div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                        {chk.actualText}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-lg bg-blue-50/70 dark:bg-blue-950/25 border border-blue-200/70 dark:border-blue-900/50 px-3 py-2 text-[11px] text-blue-900 dark:text-blue-200">
                Execution Rule: Calm entry via GTT Limit order or 3:00–3:15 PM IST | Hard Invalidation SL: -25% to -30%.
              </div>
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSelectedIpoRow(null)}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-700 dark:text-slate-200 text-xs font-semibold"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const sym = selectedIpoRow.symbol;
                  setSelectedIpoRow(null);
                  onOpenDeepResearch(sym);
                }}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
              >
                <Search className="w-3.5 h-3.5" />
                <span>HD Research</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
