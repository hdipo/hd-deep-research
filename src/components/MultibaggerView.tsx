import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  History,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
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

type ViewMode = 'future' | 'backtest';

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
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap">
        <TrendingUp className="w-3 h-3 shrink-0" />
        <span>Active Multibagger 2x+</span>
      </span>
    );
  }
  if (status === 'Outperformer') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200/80 dark:border-blue-900/60 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap">
        <TrendingUp className="w-3 h-3 shrink-0" />
        <span>Outperformer</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200/80 dark:border-red-900/60 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap">
      <TrendingDown className="w-3 h-3 shrink-0" />
      <span>Underperformer</span>
    </span>
  );
}

function FutureTierBadge({ row }: { row: SqglpFutureCandidateRow }) {
  if (row.checksPassedCount === row.totalChecks) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span>
          {row.checksPassedCount}/{row.totalChecks} Strong Pick
        </span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-900/60 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap">
      <AlertTriangle className="w-3 h-3 shrink-0" />
      <span>
        {row.checksPassedCount}/{row.totalChecks} Watchlist
      </span>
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

export const MultibaggerView: React.FC<MultibaggerViewProps> = ({
  remoteConfig,
  onOpenDeepResearch,
}) => {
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

  useBodyScrollLock(Boolean(selectedBacktestRow || selectedFutureRow));

  useEffect(() => {
    if (!selectedBacktestRow && !selectedFutureRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedBacktestRow(null);
        setSelectedFutureRow(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedBacktestRow, selectedFutureRow]);

  const futureReqSeqRef = useRef(0);
  const backtestReqSeqRef = useRef(0);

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

  // Auto-run Live Future Picks on initial open with default SQGLP parameters
  useEffect(() => {
    void runFutureScan(DEFAULT_FILTERS);
  }, [runFutureScan]);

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
      if (futureTierFilter === 'STRONG' && row.checksPassedCount < row.totalChecks) return false;
      if (futureTierFilter === 'WATCHLIST' && row.checksPassedCount === row.totalChecks) {
        return false;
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
        default:
          if (a.checksPassedCount !== b.checksPassedCount) {
            return (a.checksPassedCount - b.checksPassedCount) * dir;
          }
          return (a.convictionScore - b.convictionScore) * dir;
      }
    });
  }, [allFutureCandidates, futureSearch, futureTierFilter, futureSortField, futureSortDir]);

  const handleFutureSort = (field: FutureSortField) => {
    if (futureSortField === field) {
      setFutureSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setFutureSortField(field);
      setFutureSortDir(field === 'symbol' || field === 'livePegRatio' ? 'asc' : 'desc');
    }
  };

  const renderFutureSortIcon = (field: FutureSortField) => {
    if (futureSortField !== field) {
      return <ArrowUpDown className="w-3 h-3 opacity-45 shrink-0" />;
    }
    return futureSortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-blue-700 dark:text-blue-400 shrink-0" />
    ) : (
      <ArrowDown className="w-3 h-3 text-blue-700 dark:text-blue-400 shrink-0" />
    );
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

  const renderBacktestSortIcon = (field: BacktestSortField) => {
    if (backtestSortField !== field) {
      return <ArrowUpDown className="w-3 h-3 opacity-45 shrink-0" />;
    }
    return backtestSortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-blue-700 dark:text-blue-400 shrink-0" />
    ) : (
      <ArrowDown className="w-3 h-3 text-blue-700 dark:text-blue-400 shrink-0" />
    );
  };

  const futureSummary = futureData?.summary;
  const backtestSummary = backtestData?.summary;

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-5 lg:px-8 py-3 sm:py-5 space-y-3">
      {/* Header, Mode Switcher, KPI Row & SQGLP Filter Controls */}
      <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3 sm:p-4 space-y-3 overflow-hidden">
        <div className="space-y-2.5">
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white font-display">
              Multibagger
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
              {viewMode === 'future'
                ? 'SQGLP Live Forward Scanner · Audited FY25/FY26 + live CMP candidates (3–5Y horizon)'
                : 'SQGLP (Size, Quality, Growth, Longevity, Price) · 10-Year Point-in-Time NSE/BSE Backtest'}
            </p>
          </div>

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

            {/* Frame-aligned Filter Toggle & Primary Scan Action */}
            <div className="grid grid-cols-2 md:flex md:items-center gap-2 w-full md:w-auto shrink-0">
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
        </div>

        {/* Summary KPI Cards — Dynamically tailored to Future Picks vs 10-Year Backtest */}
        {viewMode === 'future' ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Strong Future Picks (11/11)
              </div>
              <div className="mt-1 text-xl sm:text-2xl font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-tight">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary
                    ? futureSummary.strongPicksCount
                    : 0}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {futureSummary
                  ? `of ${futureSummary.freshFinancialsCount} fresh FY25/26 stocks`
                  : 'All 11 SQGLP checks passed'}
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Near-Miss Watchlist (9–10/11)
              </div>
              <div className="mt-1 text-xl sm:text-2xl font-extrabold font-display tabular-nums text-amber-700 dark:text-amber-400 leading-tight">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary
                    ? futureSummary.watchlistCount
                    : 0}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Inside Size band · 1–2 checks away
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Avg 3Y ROCE % (Strong)
              </div>
              <div className="mt-1 text-xl sm:text-2xl font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-tight">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary && futureSummary.strongPicksCount > 0
                    ? `${futureSummary.avgRoceStrongPct.toFixed(1)}%`
                    : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Capital efficiency on live qualifiers
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Avg PAT CAGR &amp; Live PEG
              </div>
              <div className="mt-1 text-xl sm:text-2xl font-extrabold font-display tabular-nums text-emerald-700 dark:text-emerald-400 leading-tight">
                {isFutureLoading && !futureSummary
                  ? '—'
                  : futureSummary && futureSummary.strongPicksCount > 0
                    ? fmtSignedPct(futureSummary.avgPatCagrStrongPct)
                    : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {futureSummary && futureSummary.strongPicksCount > 0
                  ? `Mean Live PEG ${futureSummary.avgPegStrong.toFixed(2)}x · 3–5Y horizon`
                  : '3Y earnings growth & valuation'}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Total Stocks Passed
              </div>
              <div className="mt-1 text-xl sm:text-2xl font-extrabold font-display tabular-nums text-slate-900 dark:text-white leading-tight">
                {isBacktestLoading && !backtestSummary
                  ? '—'
                  : backtestSummary
                    ? backtestSummary.totalStocksPassed
                    : 0}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {backtestSummary
                  ? `of ${backtestSummary.universeScanned} NSE/BSE stocks (10Y)`
                  : 'Unique NSE/BSE qualifiers'}
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Active Multibaggers (2x+)
              </div>
              <div className="mt-1 flex items-baseline gap-1.5 tabular-nums leading-tight">
                <span className="text-xl sm:text-2xl font-extrabold font-display text-emerald-700 dark:text-emerald-400">
                  {isBacktestLoading && !backtestSummary
                    ? '—'
                    : backtestSummary
                      ? backtestSummary.activeMultibaggersCount
                      : 0}
                </span>
                {backtestSummary && (
                  <span className="text-xs font-bold text-emerald-700/90 dark:text-emerald-400/90">
                    ({backtestSummary.activeMultibaggersPct.toFixed(1)}%)
                  </span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Delivered 100%+ (2x or more)
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Overall Win-Rate %
              </div>
              <div className="mt-1 text-xl sm:text-2xl font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-tight">
                {isBacktestLoading && !backtestSummary
                  ? '—'
                  : backtestSummary
                    ? `${backtestSummary.overallWinRatePct.toFixed(1)}%`
                    : '0.0%'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Trading above qualification price
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Average CAGR %
              </div>
              <div
                className={`mt-1 text-xl sm:text-2xl font-extrabold font-display tabular-nums leading-tight ${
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
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {backtestSummary
                  ? `Mean total ${fmtSignedPct(backtestSummary.averageTotalReturnPct)}`
                  : 'Mean annualized return'}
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
                  comparator=">"
                  value={filters.minCumCfoToPat3Yr}
                  unit="x"
                  min={0.2}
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
      </section>

      {/* Error Banner */}
      {activeError && (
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
      {/* MODE 1: LIVE FUTURE MULTIBAGGER PICKS TABLE                           */}
      {/* ===================================================================== */}
      {viewMode === 'future' && (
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
            </div>
          </div>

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
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[960px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 sm:px-4">
                      <button
                        type="button"
                        onClick={() => handleFutureSort('symbol')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Stock</span>
                        {renderFutureSortIcon('symbol')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => handleFutureSort('passedDate')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Passed Date</span>
                        {renderFutureSortIcon('passedDate')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => handleFutureSort('liveMarketCapCr')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Live CMP &amp; Size</span>
                        {renderFutureSortIcon('liveMarketCapCr')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => handleFutureSort('avgRoce3YrPct')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Quality (3Y)</span>
                        {renderFutureSortIcon('avgRoce3YrPct')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => handleFutureSort('patCagr3YrPct')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Growth &amp; Cash (3Y)</span>
                        {renderFutureSortIcon('patCagr3YrPct')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleFutureSort('livePegRatio')}
                        className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap ml-auto"
                      >
                        <span>Live PEG / P/E</span>
                        {renderFutureSortIcon('livePegRatio')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3 sm:px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleFutureSort('checksPassedCount')}
                        className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap ml-auto"
                      >
                        <span>SQGLP Verdict</span>
                        {renderFutureSortIcon('checksPassedCount')}
                      </button>
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                  {visibleFutureRows.map((row) => {
                    const isStrong = row.checksPassedCount === row.totalChecks;
                    const pegPassed = row.checks.find((c) => c.key === 'peg')?.passed ?? false;
                    const missedNames = row.checks
                      .filter((c) => !c.passed)
                      .map((c) => c.label)
                      .join(', ');
                    return (
                      <tr
                        key={row.symbol}
                        onClick={() => setSelectedFutureRow(row)}
                        className={`hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors cursor-pointer ${
                          isStrong ? 'bg-emerald-50/25 dark:bg-emerald-950/10' : ''
                        }`}
                      >
                        {/* Stock */}
                        <td className="py-2.5 px-3 sm:px-4 align-top">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenDeepResearch(row.symbol);
                              }}
                              title={`Open ${row.symbol} in HD Check`}
                              className="text-[13px] font-extrabold tracking-tight text-slate-900 dark:text-white hover:text-blue-700 dark:hover:text-blue-400 font-display inline-flex items-center gap-1"
                            >
                              <span>{row.symbol}</span>
                              <ExternalLink className="w-3 h-3 opacity-50" />
                            </button>
                            <span className="text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                              {row.exchange}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-[220px]">
                            {row.companyName}
                          </div>
                          <div className="text-[10.5px] text-slate-400 dark:text-slate-500 truncate max-w-[220px]">
                            {row.sector}
                          </div>
                        </td>

                        {/* Filter Passed Date */}
                        <td className="py-2.5 px-3 align-top tabular-nums whitespace-nowrap">
                          {row.passedDate ? (
                            <>
                              <div
                                className={`font-bold font-mono text-[12px] ${
                                  row.passedDateSource === 'historical' ||
                                  row.passedDateSource === 'live'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-slate-800 dark:text-slate-200'
                                }`}
                              >
                                {row.passedDate}
                              </div>
                              <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                                {row.passedDateSource === 'live' ? (
                                  <span>New Live 11/11</span>
                                ) : row.passedEntryPrice && row.passedEntryPrice > 0 ? (
                                  <span>
                                    {row.passedDateSource === 'previous' ? 'Prev @ ' : '@ '}
                                    {fmtInr(row.passedEntryPrice)} (
                                    {fmtSignedPct(
                                      ((row.currentPrice - row.passedEntryPrice) /
                                        row.passedEntryPrice) *
                                        100
                                    )}
                                    )
                                  </span>
                                ) : (
                                  <span>
                                    {row.passedDateSource === 'previous'
                                      ? 'Prev 11/11 Pass'
                                      : 'First 11/11 Pass'}
                                  </span>
                                )}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="font-semibold text-[11.5px] text-slate-500 dark:text-slate-400">
                                Not Yet
                              </div>
                              <div className="mt-0.5 text-[10.5px] text-slate-400 dark:text-slate-500">
                                {row.checksPassedCount}/{row.totalChecks} Watchlist
                              </div>
                            </>
                          )}
                        </td>

                        {/* Live CMP & Market Cap */}
                        <td className="py-2.5 px-3 align-top tabular-nums whitespace-nowrap">
                          <div className="text-[13px] font-extrabold text-slate-900 dark:text-white font-display">
                            {fmtInr(row.currentPrice)}
                          </div>
                          <div className="mt-0.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                            {fmtCrore(row.liveMarketCapCr)}
                          </div>
                        </td>

                        {/* Quality */}
                        <td className="py-2.5 px-3 align-top tabular-nums whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span className="text-slate-500 dark:text-slate-400">
                              ROCE{' '}
                              <strong className="text-slate-900 dark:text-white">
                                {row.avgRoce3YrPct.toFixed(1)}%
                              </strong>
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-slate-500 dark:text-slate-400">
                              ROE{' '}
                              <strong className="text-slate-900 dark:text-white">
                                {row.avgRoe3YrPct.toFixed(1)}%
                              </strong>
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                            <span>
                              D/E{' '}
                              <strong className="text-slate-700 dark:text-slate-200">
                                {row.debtToEquity.toFixed(2)}x
                              </strong>
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span>
                              Prom{' '}
                              <strong className="text-slate-700 dark:text-slate-200">
                                {row.promoterHoldingPct.toFixed(1)}%
                              </strong>
                            </span>
                          </div>
                        </td>

                        {/* Growth & Cash */}
                        <td className="py-2.5 px-3 align-top tabular-nums whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span className="text-slate-500 dark:text-slate-400">
                              Sales{' '}
                              <strong className="text-slate-900 dark:text-white">
                                {row.salesCagr3YrPct !== null
                                  ? `${row.salesCagr3YrPct.toFixed(1)}%`
                                  : '—'}
                              </strong>
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-slate-500 dark:text-slate-400">
                              PAT{' '}
                              <strong className="text-emerald-700 dark:text-emerald-400">
                                {row.patCagr3YrPct !== null
                                  ? `${row.patCagr3YrPct.toFixed(1)}%`
                                  : '—'}
                              </strong>
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                            <span>
                              CFO/PAT{' '}
                              <strong className="text-slate-700 dark:text-slate-200">
                                {row.cumCfoToPat3Yr !== null
                                  ? `${row.cumCfoToPat3Yr.toFixed(2)}x`
                                  : '—'}
                              </strong>
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span>{row.profitableYears5Yr}/5 profitable</span>
                          </div>
                        </td>

                        {/* Live Valuation */}
                        <td className="py-2.5 px-3 align-top text-right tabular-nums whitespace-nowrap">
                          <div
                            className={`text-[13px] font-extrabold font-display ${
                              pegPassed
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {row.livePegRatio !== null ? `${row.livePegRatio.toFixed(2)}x` : '—'}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            P/E {row.livePeRatio !== null ? `${row.livePeRatio.toFixed(1)}x` : '—'}
                          </div>
                        </td>

                        {/* SQGLP Verdict */}
                        <td className="py-2.5 px-3 sm:px-4 align-top text-right">
                          <div className="flex flex-col items-end gap-1">
                            <FutureTierBadge row={row} />
                            {isStrong ? (
                              <span className="text-[10.5px] font-semibold text-emerald-700/90 dark:text-emerald-400/90 tabular-nums">
                                Score {row.convictionScore}/100 · {row.targetHorizonLabel}
                              </span>
                            ) : (
                              <span className="text-[10.5px] text-amber-700 dark:text-amber-400 max-w-[190px] truncate">
                                Miss: {missedNames}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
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
      {viewMode === 'backtest' && (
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
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[820px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 sm:px-4">
                      <button
                        type="button"
                        onClick={() => handleBacktestSort('symbol')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Stock</span>
                        {renderBacktestSortIcon('symbol')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => handleBacktestSort('passedDate')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Passed Date</span>
                        {renderBacktestSortIcon('passedDate')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => handleBacktestSort('entryMarketCapCr')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                      >
                        <span>Entry Metrics</span>
                        {renderBacktestSortIcon('entryMarketCapCr')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleBacktestSort('currentPrice')}
                        className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap ml-auto"
                      >
                        <span>Current Price (CMP)</span>
                        {renderBacktestSortIcon('currentPrice')}
                      </button>
                    </th>
                    <th className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center justify-end gap-2 ml-auto">
                        <button
                          type="button"
                          onClick={() => handleBacktestSort('totalReturnPct')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Total Return %</span>
                          {renderBacktestSortIcon('totalReturnPct')}
                        </button>
                        <span className="text-slate-300 dark:text-slate-700">/</span>
                        <button
                          type="button"
                          onClick={() => handleBacktestSort('cagrPct')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>CAGR %</span>
                          {renderBacktestSortIcon('cagrPct')}
                        </button>
                      </div>
                    </th>
                    <th className="py-2.5 px-3 sm:px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleBacktestSort('status')}
                        className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-white whitespace-nowrap ml-auto"
                      >
                        <span>Current Status</span>
                        {renderBacktestSortIcon('status')}
                      </button>
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                  {visibleBacktestRows.map((row) => {
                    const isGain = row.totalReturnPct >= 0;
                    return (
                      <tr
                        key={`${row.symbol}_${row.passedDate}`}
                        onClick={() => setSelectedBacktestRow(row)}
                        className="hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                      >
                        <td className="py-2.5 px-3 sm:px-4 align-top">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenDeepResearch(row.symbol);
                              }}
                              title={`Open ${row.symbol} in HD Check`}
                              className="text-[13px] font-extrabold tracking-tight text-slate-900 dark:text-white hover:text-blue-700 dark:hover:text-blue-400 font-display inline-flex items-center gap-1"
                            >
                              <span>{row.symbol}</span>
                              <ExternalLink className="w-3 h-3 opacity-50" />
                            </button>
                            <span className="text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                              {row.exchange}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-[230px]">
                            {row.companyName}
                          </div>
                          <div className="text-[10.5px] text-slate-400 dark:text-slate-500 truncate max-w-[230px]">
                            {row.sector}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top tabular-nums whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900 dark:text-white">
                            {row.passedDate}
                          </div>
                          <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                            {row.fiscalPeriod} · {row.holdingYears.toFixed(1)}y held
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top tabular-nums">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="font-bold text-slate-900 dark:text-white">
                              {fmtInr(row.entryPrice)}
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                              {fmtCrore(row.entryMarketCapCr)}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <span>
                              ROCE{' '}
                              <strong className="text-slate-800 dark:text-slate-200">
                                {row.entryRoce3YrPct.toFixed(1)}%
                              </strong>
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span>
                              PEG{' '}
                              <strong className="text-slate-800 dark:text-slate-200">
                                {row.entryPegRatio.toFixed(2)}
                              </strong>
                            </span>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top text-right tabular-nums whitespace-nowrap">
                          <div className="text-[13px] font-extrabold text-slate-900 dark:text-white font-display">
                            {fmtInr(row.currentPrice)}
                          </div>
                          <div className="mt-0.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                            {row.multipleX.toFixed(2)}x entry
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top text-right tabular-nums whitespace-nowrap">
                          <div
                            className={`text-[13px] font-extrabold ${
                              isGain
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {fmtSignedPct(row.totalReturnPct)}
                          </div>
                          <div
                            className={`mt-0.5 text-[11px] font-semibold ${
                              row.cagrPct >= 0
                                ? 'text-emerald-700/85 dark:text-emerald-400/85'
                                : 'text-red-600/85 dark:text-red-400/85'
                            }`}
                          >
                            {fmtSignedPct(row.cagrPct)} CAGR
                          </div>
                        </td>

                        <td className="py-2.5 px-3 sm:px-4 align-top text-right whitespace-nowrap">
                          <StatusBadge status={row.status} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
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
            className="fixed inset-0 bg-slate-900/50 dark:bg-black/70 backdrop-blur-[2px] touch-none"
          />

          <div className="relative z-10 w-full sm:max-w-2xl max-h-[88vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white font-display">
                    {selectedFutureRow.symbol}
                  </h2>
                  <FutureTierBadge row={selectedFutureRow} />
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

              <div className="rounded-lg bg-blue-50/70 dark:bg-blue-950/25 border border-blue-200/70 dark:border-blue-900/50 px-3 py-2 text-[11px] text-blue-900 dark:text-blue-200 leading-relaxed">
                SQGLP Future Picks are built for a <strong>3–5 year compounding horizon</strong>.
                Review business moat, order book, and latest quarterly trend in{' '}
                <strong>HD Check</strong> before making an allocation.
              </div>
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex items-center justify-between gap-2">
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
                <span>Open in HD Check</span>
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
            className="fixed inset-0 bg-slate-900/50 dark:bg-black/70 backdrop-blur-[2px] touch-none"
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

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex items-center justify-between gap-2">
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
                <span>Open in HD Check</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
