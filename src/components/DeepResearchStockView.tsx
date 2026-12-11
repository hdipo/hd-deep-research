import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  FileText,
  History,
  Info,
  Loader2,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  ResearchLanguage,
  PortfolioPurpose,
  StockDeepReport,
  SwingMarket,
  TradingSection,
  UserAppSettings,
} from '../types';
import { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';
import { downloadDeepReportPdf } from '../utils/pdfExport';
import { getIstDateIso, toSafeHttpUrl } from '../utils/safeHelpers';
import { ParameterAuditList, SectionRulesModal } from './ParameterChecklist';

interface DeepResearchStockViewProps {
  reports: StockDeepReport[];
  pendingSymbol: string | null;
  remoteConfig: RemoteAppConfig | null;
  userSettings?: UserAppSettings;
  onConsumePendingSymbol: () => void;
  onSaveReport: (report: StockDeepReport) => void;
  onDeleteReport: (id: string) => void;
  onAddToPortfolio: (prefill: {
    symbol: string;
    companyName: string;
    market: SwingMarket;
    entryPrice: number;
    purpose: PortfolioPurpose;
    buyDate?: string;
  }) => void;
}

const SECTION_LABELS: Record<TradingSection | 'avoid', string> = {
  swing: 'Swing',
  short_term: 'Swing',
  long_term: 'Long Term',
  mtf: 'Swing',
  avoid: 'Avoid / Wait',
};

const QUICK_SYMBOLS = ['TATASTEEL', 'TRENT', 'BEL', 'HAL', 'HDFCBANK'];

interface StockSearchSuggestionItem {
  symbol: string;
  bseCode?: string;
  name: string;
  sector: string;
  exchange: 'NSE' | 'BSE';
  mktCapCr: number;
  matchType: 'exact' | 'prefix' | 'alias' | 'contains' | 'spelling';
  matchedVia?: string;
  score: number;
}

interface StockSearchApiResponse {
  query: string;
  totalUniverseCount: number;
  didYouMean: StockSearchSuggestionItem | null;
  suggestions: StockSearchSuggestionItem[];
}

function formatPrice(val: number, _currency: '₹' = '₹'): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: val < 100 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

function fmtCompactPrice(val: number, _currency: '₹' = '₹'): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: val >= 500 ? 0 : 1,
  })}`;
}

function pctDiff(from: number, to: number): string {
  if (!from || !to) return '';
  const pct = ((to - from) / from) * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function ratingColorClass(score: number): string {
  if (score >= 7.5) return 'text-emerald-700 dark:text-emerald-400';
  if (score >= 5.5) return 'text-amber-700 dark:text-amber-400';
  return 'text-red-600 dark:text-red-400';
}

function barColorClass(score: number): string {
  if (score >= 7.5) return 'bg-emerald-600 dark:bg-emerald-500';
  if (score >= 5.5) return 'bg-amber-500 dark:bg-amber-400';
  return 'bg-red-600 dark:bg-red-500';
}

function techSignalColor(signal: string): string {
  const s = signal.toLowerCase();
  if (s.includes('buy')) return 'text-emerald-700 dark:text-emerald-400';
  if (s.includes('sell')) return 'text-red-600 dark:text-red-400';
  return 'text-amber-700 dark:text-amber-400';
}

function momentumColor(val: string): string {
  const trimmed = val.trim();
  if (trimmed.startsWith('-')) return 'text-red-600 dark:text-red-400';
  if (trimmed.startsWith('+') || parseFloat(trimmed) > 0) {
    return 'text-emerald-700 dark:text-emerald-400';
  }
  return 'text-slate-700 dark:text-slate-300';
}

function downloadDeepReportFile(report: StockDeepReport) {
  const lines = [
    `HD DEEP RESEARCH — PRO STOCK REPORT`,
    `======================================`,
    `Stock       : ${report.companyName} (${report.exchange}:${report.symbol})`,
    `Sector      : ${report.sector}`,
    `Data Date   : ${report.asOfDate}`,
    `Suitability : ${report.suitabilityTag || SECTION_LABELS[report.bestFitSection]}`,
    `Action      : ${report.actionLabel || report.verdict}`,
    `HD Rating   : ${report.hdRating.toFixed(1)} / 10 (${report.verdict})`,
    ...(report.dataIntegrity?.isStale && report.dataIntegrity.staleWarning
      ? [`Stale Alert : ${report.dataIntegrity.staleWarning}`]
      : []),
    ``,
    `PRICE & ACTION LEVELS`,
    `--------------------------------------`,
    `Live Price  : ${formatPrice(report.currentPrice, report.currency)} (Prev Close ${formatPrice(report.prevClose, report.currency)})`,
    `Fair Value  : ${report.fairValue && report.fairValue > 0 ? formatPrice(report.fairValue, report.currency) : 'DATA NOT AVAILABLE'}`,
    `Entry Zone  : ${formatPrice(report.entryMin, report.currency)} – ${formatPrice(report.entryMax, report.currency)}`,
    `Stoploss    : ${formatPrice(report.stopLoss, report.currency)}`,
    `Target 1    : ${formatPrice(report.target1, report.currency)} (Book 30%)`,
    `Target 2    : ${formatPrice(report.target2, report.currency)} · R:R ${report.riskReward}`,
    `Holding     : ${report.holdingWindow}`,
    ...(report.shortTermAnalysis && report.longTermAnalysis
      ? [
          ``,
          `INDEPENDENT HORIZON ANALYSIS`,
          `--------------------------------------`,
          `Short-Term (${report.shortTermAnalysis.timeframe}): ${report.shortTermAnalysis.rating.toFixed(1)}/10 · ${report.shortTermAnalysis.recommendation} · ${report.shortTermAnalysis.actionLabel}`,
          `  Entry ${formatPrice(report.shortTermAnalysis.entryMin, report.currency)}–${formatPrice(report.shortTermAnalysis.entryMax, report.currency)} | SL ${formatPrice(report.shortTermAnalysis.stopLoss, report.currency)} | T1 ${formatPrice(report.shortTermAnalysis.target1, report.currency)} | T2 ${formatPrice(report.shortTermAnalysis.target2, report.currency)} | R:R ${report.shortTermAnalysis.riskReward}`,
          `Long-Term (${report.longTermAnalysis.timeframe}): ${report.longTermAnalysis.rating.toFixed(1)}/10 · ${report.longTermAnalysis.recommendation} · ${report.longTermAnalysis.actionLabel}`,
          `  Entry ${formatPrice(report.longTermAnalysis.entryMin, report.currency)}–${formatPrice(report.longTermAnalysis.entryMax, report.currency)} | SL ${formatPrice(report.longTermAnalysis.stopLoss, report.currency)} | T1 ${formatPrice(report.longTermAnalysis.target1, report.currency)} | T2 ${formatPrice(report.longTermAnalysis.target2, report.currency)} | R:R ${report.longTermAnalysis.riskReward}`,
        ]
      : []),
    ...(report.trendBreakdown
      ? [
          ``,
          `TREND, MOMENTUM & VOLUME`,
          `--------------------------------------`,
          `Short-Term Trend : ${report.trendBreakdown.shortTermTrend}`,
          `Long-Term Trend  : ${report.trendBreakdown.longTermTrend}`,
          `Momentum         : ${report.trendBreakdown.momentumStatus}`,
          `Volume           : ${report.trendBreakdown.volumeConfirmation}`,
        ]
      : []),
    ``,
    `EXECUTIVE SUMMARY`,
    `--------------------------------------`,
    report.simpleSummary,
    ...(report.trapAlert ? [`\nTRAP & SAFETY ALERT: ${report.trapAlert}`] : []),
    ``,
    `ENTRY & EXIT RULES`,
    `--------------------------------------`,
    `Kab Entry   : ${report.entryRule}`,
    `Kab Exit    : ${report.exitRule}`,
    ...(report.sectorFundamentals && report.sectorFundamentals.items.length > 0
      ? [
          ``,
          `SECTOR FUNDAMENTALS (${report.sectorFundamentals.mode === 'banking' ? 'BANKING / FINANCIAL' : 'NON-BANKING'})`,
          `--------------------------------------`,
          ...report.sectorFundamentals.items.map(
            (it) => `${it.label}: ${it.value} [${it.status}] — ${it.note}`
          ),
        ]
      : []),
    ``,
    `KEY INDICATORS`,
    `--------------------------------------`,
    ...(report.keyIndicators || []).map((k) => `${k.label}: ${k.value}`),
    ``,
    `STRENGTHS`,
    `--------------------------------------`,
    ...(report.strengths || []).map((s) => `- ${s}`),
    ``,
    `WARNINGS / WEAKNESSES`,
    `--------------------------------------`,
    ...(report.weaknesses || []).map((w) => `- ${w}`),
    ``,
    `PARAMETERS AUDIT`,
    `--------------------------------------`,
    ...(report.parameters || []).map(
      (p, idx) => `${idx + 1}. [${p.status}] ${p.name}: ${p.value} — ${p.note}`
    ),
    ``,
    `Disclaimer: Educational stock research report only (not SEBI advisory).`,
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `HD-Pro-Report-${report.symbol}-${report.asOfDate}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

export const DeepResearchStockView: React.FC<DeepResearchStockViewProps> = ({
  reports,
  pendingSymbol,
  remoteConfig,
  userSettings,
  onConsumePendingSymbol,
  onSaveReport,
  onDeleteReport,
  onAddToPortfolio,
}) => {
  const [query, setQuery] = useState('');
  const market: SwingMarket = 'NSE';
  const [language, setLanguage] = useState<ResearchLanguage>(userSettings?.language || 'hinglish');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeReportId, setActiveReportId] = useState<string | null>(reports[0]?.id || null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [addedFeedback, setAddedFeedback] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<StockSearchSuggestionItem[]>([]);
  const [didYouMean, setDidYouMean] = useState<StockSearchSuggestionItem | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searchingList, setSearchingList] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [autoCorrectedNote, setAutoCorrectedNote] = useState<string | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const suppressNextSearchRef = useRef(false);

  useEffect(() => {
    if (userSettings?.language) setLanguage(userSettings.language);
  }, [userSettings?.language]);

  useEffect(() => {
    if (!detailOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDetailOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [detailOpen]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
        setHighlightedIndex(-1);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (suppressNextSearchRef.current) {
      suppressNextSearchRef.current = false;
      return;
    }
    if (trimmed.length < 2) {
      setSuggestions([]);
      setDidYouMean(null);
      setSearchingList(false);
      setHighlightedIndex(-1);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearchingList(true);
      try {
        const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
        const res = await authFetch(
          `${apiBase}/api/stocks/search?q=${encodeURIComponent(trimmed)}&limit=8`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const data = (await res.json()) as StockSearchApiResponse;
        if (controller.signal.aborted) return;
        setSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
        setDidYouMean(data.didYouMean || null);
        setHighlightedIndex(-1);
        setDropdownOpen(true);
      } catch {
        // Ignore aborted or transient search errors
      } finally {
        if (!controller.signal.aborted) setSearchingList(false);
      }
    }, 150);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, remoteConfig?.apiBaseUrl]);

  const activeReport =
    reports.find((r) => r.id === activeReportId) || reports[0] || null;

  const runDeepResearch = async (targetQuery: string, originalTyped?: string) => {
    const clean = targetQuery.trim();
    if (!clean || isLoading) return;

    setDropdownOpen(false);
    setHighlightedIndex(-1);
    setIsLoading(true);
    setError(null);
    setAddedFeedback(null);
    setAutoCorrectedNote(null);
    setDetailOpen(false);

    try {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const res = await authFetch(`${apiBase}/api/stocks/deep-research`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: clean,
          market,
          language,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Deep research failed (${res.status}).`);
      }

      const report = data as StockDeepReport;
      onSaveReport(report);
      setActiveReportId(report.id);
      suppressNextSearchRef.current = true;
      setQuery(report.symbol);

      const typedNorm = (originalTyped || clean).trim().toUpperCase();
      const resolvedNorm = report.symbol.trim().toUpperCase();
      if (
        typedNorm &&
        resolvedNorm &&
        typedNorm !== resolvedNorm &&
        !report.companyName.toUpperCase().startsWith(typedNorm)
      ) {
        setAutoCorrectedNote(`Spelling corrected: "${originalTyped || clean}" → ${report.symbol} (${report.companyName})`);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Stock research fetch nahi ho paya. Thodi der baad retry karein.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!pendingSymbol) return;
    const sym = pendingSymbol.trim();
    onConsumePendingSymbol();
    if (sym) {
      setQuery(sym);
      const todayIst = getIstDateIso();
      const existingToday = reports.find(
        (r) =>
          r.symbol.toUpperCase() === sym.toUpperCase() &&
          getIstDateIso(new Date(r.createdAt)) === todayIst
      );
      if (existingToday) {
        setActiveReportId(existingToday.id);
        setDetailOpen(false);
      } else {
        void runDeepResearch(sym);
      }
    }
  }, [pendingSymbol]);

  const handleSelectSuggestion = (item: StockSearchSuggestionItem) => {
    const typedBefore = query.trim();
    const chosen =
      item.exchange === 'BSE' && item.bseCode && !/^[A-Z0-9&-]{2,}$/.test(item.symbol)
        ? item.bseCode
        : item.symbol;
    suppressNextSearchRef.current = true;
    setQuery(chosen);
    setDropdownOpen(false);
    setHighlightedIndex(-1);
    void runDeepResearch(chosen, typedBefore);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Escape') {
      setDropdownOpen(false);
      setHighlightedIndex(-1);
    } else if (e.key === 'Enter' && highlightedIndex >= 0 && suggestions[highlightedIndex]) {
      e.preventDefault();
      handleSelectSuggestion(suggestions[highlightedIndex]);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (highlightedIndex >= 0 && dropdownOpen && suggestions[highlightedIndex]) {
      handleSelectSuggestion(suggestions[highlightedIndex]);
      return;
    }
    void runDeepResearch(query);
  };

  const handleAddPortfolioClick = (report: StockDeepReport, purpose: PortfolioPurpose) => {
    const todayIso = getIstDateIso();
    onAddToPortfolio({
      symbol: report.symbol,
      companyName: report.companyName,
      market: report.market,
      entryPrice: report.currentPrice,
      purpose,
      buyDate: todayIso,
    });
    setAddedFeedback(
      `Opened ${report.symbol} in Portfolio (${purpose === 'long_term' ? 'Long Term' : 'Swing'})`
    );
    setTimeout(() => setAddedFeedback(null), 2600);
  };

  const angleRows = activeReport
    ? [
        {
          key: 'technical',
          title: 'Technical Indicators (EMA, RSI, MACD, Volume)',
          data: activeReport.angles.technical,
        },
        {
          key: 'priceAction',
          title: 'Price Action & Chart Structure',
          data: activeReport.angles.priceAction,
        },
        {
          key: 'fundamentals',
          title: 'Fundamental Strength & Valuation',
          data: activeReport.angles.fundamentals,
        },
        {
          key: 'safety',
          title: 'Trap Protection & Daily Liquidity',
          data: activeReport.angles.safety,
        },
      ]
    : [];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4">
      {/* Compact Header & Search Card */}
      <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              HD Check
            </h1>
            <button
              type="button"
              onClick={() => setRulesModalOpen(true)}
              aria-label="HD Check Selection Rules"
              title="HD Check Rules"
              className="w-7 h-7 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:border-blue-300 dark:hover:border-blue-700 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 flex items-center justify-center transition-colors shrink-0"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-[#0B0F17] px-3 py-1.5 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 shrink-0">
            NSE + BSE
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2">
            <div ref={searchBoxRef} className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setAutoCorrectedNote(null);
                  if (e.target.value.trim().length >= 2) setDropdownOpen(true);
                }}
                onFocus={() => {
                  if (suggestions.length > 0 && query.trim().length >= 2) {
                    setDropdownOpen(true);
                  }
                }}
                onKeyDown={handleSearchKeyDown}
                autoComplete="off"
                spellCheck={false}
                placeholder="Search NSE/BSE stock or 6-digit code (e.g. HDFCBANK, TCS, 500180)"
                className="w-full min-h-[44px] pl-10 pr-9 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              {query.length > 0 && !isLoading && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setSuggestions([]);
                    setDidYouMean(null);
                    setDropdownOpen(false);
                    setAutoCorrectedNote(null);
                  }}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}

              {dropdownOpen && (suggestions.length > 0 || searchingList) && (
                <div
                  role="listbox"
                  aria-label="Stock suggestions"
                  className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 shadow-lg overflow-hidden"
                >
                  {didYouMean && (
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectSuggestion(didYouMean);
                      }}
                      className="w-full px-3.5 py-2 text-left bg-amber-50/90 dark:bg-amber-950/40 hover:bg-amber-100/80 dark:hover:bg-amber-950/60 border-b border-amber-200/70 dark:border-amber-900/50 flex items-center justify-between gap-2 transition-colors"
                    >
                      <span className="text-xs text-amber-900 dark:text-amber-200 truncate">
                        Did you mean{' '}
                        <strong className="font-bold text-amber-950 dark:text-white">
                          {didYouMean.symbol}
                        </strong>{' '}
                        ({didYouMean.name})?
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300 shrink-0">
                        Use
                      </span>
                    </button>
                  )}

                  {searchingList && suggestions.length === 0 ? (
                    <div className="px-3.5 py-3 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Searching NSE & BSE stocks...</span>
                    </div>
                  ) : (
                    <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
                      {suggestions.map((item, idx) => {
                        const isActive = idx === highlightedIndex;
                        return (
                          <li key={`${item.exchange}-${item.symbol}-${item.bseCode || idx}`}>
                            <button
                              type="button"
                              role="option"
                              aria-selected={isActive}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                handleSelectSuggestion(item);
                              }}
                              onMouseEnter={() => setHighlightedIndex(idx)}
                              className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors ${
                                isActive
                                  ? 'bg-blue-50 dark:bg-blue-950/50'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-sm font-bold text-slate-900 dark:text-white">
                                    {item.symbol}
                                  </span>
                                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                    {item.exchange}
                                  </span>
                                  {item.bseCode && (
                                    <span className="text-[10px] tabular-nums text-slate-400 dark:text-slate-500">
                                      {item.bseCode}
                                    </span>
                                  )}
                                  {item.matchType === 'spelling' && (
                                    <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                                      Spelling match
                                    </span>
                                  )}
                                  {item.matchType === 'alias' && item.matchedVia && (
                                    <span className="text-[10px] font-medium text-blue-700 dark:text-blue-400">
                                      {item.matchedVia}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                  {item.name}
                                  {item.sector && item.sector !== 'Equities'
                                    ? ` · ${item.sector}`
                                    : ''}
                                </div>
                              </div>
                              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={isLoading || !query.trim()}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Checking...</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  <span>Run Check</span>
                </>
              )}
            </button>
          </div>

          {autoCorrectedNote && (
            <div className="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
              {autoCorrectedNote}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span className="text-[11px] font-medium">Quick:</span>
            {QUICK_SYMBOLS.map((sym) => (
              <button
                key={sym}
                type="button"
                disabled={isLoading}
                onClick={() => {
                  suppressNextSearchRef.current = true;
                  setQuery(sym);
                  void runDeepResearch(sym);
                }}
                className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[28px]"
              >
                {sym}
              </button>
            ))}
          </div>
        </form>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 p-3 text-xs sm:text-sm text-red-700 dark:text-red-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
      </section>

      {/* Loading State */}
      {isLoading && (
        <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
          <Loader2 className="w-6 h-6 animate-spin text-blue-700 dark:text-blue-400 mx-auto" />
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Analyzing {query.toUpperCase()}...
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Fair Value, Indicators, Technicals aur 8-point safety checks verify ho rahe hain.
          </p>
        </section>
      )}

      {/* FRONT COMPACT SQUARE-STYLE COLOR-CODED CARD — Click Stock for Full Inside Report */}
      {!isLoading && activeReport && (
        <article
          className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:border-blue-400/80 dark:hover:border-blue-700 transition-all p-4 sm:p-5 space-y-3.5 shadow-2xs"
        >
          {/* Clickable Header — Tap Stock Name / Header for Full Separated Inside Report */}
          <button
            type="button"
            onClick={() => setDetailOpen(true)}
            className="w-full text-left space-y-3 group focus-visible:outline-2 focus-visible:outline-blue-600 rounded-xl"
          >
            {/* Row 1: Symbol + Verdict Left | Live Price + Day % Right */}
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-[20px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                    {activeReport.symbol}
                  </h2>
                  <span
                    className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-bold ${
                      activeReport.bestFitSection === 'avoid'
                        ? 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
                        : activeReport.hdRating >= 7.5
                          ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                          : 'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300'
                    }`}
                  >
                    {activeReport.verdict}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                  {activeReport.companyName} · {activeReport.exchange}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className={`font-bold tabular-nums ${ratingColorClass(activeReport.hdRating)}`}>
                    HD {activeReport.hdRating.toFixed(1)}/10
                  </span>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="text-slate-500 dark:text-slate-400">{activeReport.sector}</span>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="text-slate-400 dark:text-slate-500 tabular-nums">{activeReport.asOfDate}</span>
                </div>
              </div>

              <div className="text-right shrink-0">
                <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">
                  Live Price
                </div>
                <div className="text-[20px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display tabular-nums leading-tight">
                  {formatPrice(activeReport.currentPrice, activeReport.currency)}
                </div>
                {typeof activeReport.dayChangePct === 'number' && (
                  <div
                    className={`mt-0.5 inline-flex items-center justify-end gap-0.5 text-xs font-bold tabular-nums ${
                      activeReport.dayChangePct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {activeReport.dayChangePct >= 0 ? (
                      <TrendingUp className="w-3.5 h-3.5" />
                    ) : (
                      <TrendingDown className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {activeReport.dayChangePct >= 0 ? '+' : ''}
                      {activeReport.dayChangePct.toFixed(2)}%
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Row 2: Color-Highlighted Strip (Fair Value · Suitability · Action Label) */}
            <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/50 px-3 py-2 space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div className="flex items-center gap-1.5 tabular-nums">
                  <span className="text-slate-500 dark:text-slate-400 font-medium">Fair Value:</span>
                  <span className="font-bold text-slate-900 dark:text-white">
                    {activeReport.fairValue && activeReport.fairValue > 0
                      ? formatPrice(activeReport.fairValue, activeReport.currency)
                      : 'DATA NOT AVAILABLE'}
                  </span>
                  {typeof activeReport.fairValueUpsidePct === 'number' && (
                    <span
                      className={`text-[11px] font-bold ${
                        activeReport.fairValueUpsidePct >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      ({activeReport.fairValueUpsidePct >= 0 ? '+' : ''}
                      {activeReport.fairValueUpsidePct.toFixed(1)}%)
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    <strong className="text-blue-700 dark:text-blue-400">
                      {activeReport.suitabilityTag || SECTION_LABELS[activeReport.bestFitSection]}
                    </strong>
                  </span>
                  {activeReport.technicalSummary && (
                    <span className={`font-bold ${techSignalColor(activeReport.technicalSummary.overall)}`}>
                      {activeReport.technicalSummary.overall}
                    </span>
                  )}
                </div>
              </div>

              {(activeReport.actionLabel || (activeReport.shortTermAnalysis && activeReport.longTermAnalysis)) && (
                <div className="pt-1 border-t border-blue-200/60 dark:border-blue-900/40 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  {activeReport.actionLabel && (
                    <span
                      className={`font-bold ${
                        activeReport.buySignalAllowed === false
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      Action: {activeReport.actionLabel}
                    </span>
                  )}
                  {activeReport.shortTermAnalysis && activeReport.longTermAnalysis && (
                    <span className="font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                      ST: {activeReport.shortTermAnalysis.rating.toFixed(1)}/10 ({activeReport.shortTermAnalysis.recommendation}) · LT:{' '}
                      {activeReport.longTermAnalysis.rating.toFixed(1)}/10 ({activeReport.longTermAnalysis.recommendation})
                    </span>
                  )}
                </div>
              )}
            </div>
          </button>

          {activeReport.dataIntegrity?.isStale && activeReport.dataIntegrity.staleWarning && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 px-3 py-2 flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
              <span>
                <strong>Stale Data Warning:</strong> {activeReport.dataIntegrity.staleWarning}
              </span>
            </div>
          )}

          {(activeReport.bestFitSection === 'avoid' || activeReport.levelsValid === false) && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-3 py-2 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                <strong>{activeReport.levelsValid === false ? 'Invalid Levels — No Buy:' : 'Avoid:'}</strong>{' '}
                {activeReport.entryRule}
              </span>
            </div>
          )}

          {/* Row 3: Compact Color-Coded 2x2 Levels Grid (Matching Swing Square Style) */}
          <div
            className={`rounded-xl bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden ${
              activeReport.bestFitSection === 'avoid' || activeReport.levelsValid === false ? 'opacity-70' : ''
            }`}
          >
            <div className="px-2.5 py-2">
              <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                Entry Zone
              </div>
              <div className="mt-0.5 text-[12.5px] font-bold text-blue-700 dark:text-blue-400 tabular-nums whitespace-nowrap">
                {activeReport.entryMin === activeReport.entryMax
                  ? formatPrice(activeReport.entryMin, activeReport.currency)
                  : `${fmtCompactPrice(activeReport.entryMin, activeReport.currency)}–${fmtCompactPrice(activeReport.entryMax, activeReport.currency)}`}
              </div>
            </div>

            <div className="px-2.5 py-2">
              <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                Strict Stoploss
              </div>
              <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
                <span className="text-[12.5px] font-bold text-red-600 dark:text-red-400">
                  {formatPrice(activeReport.stopLoss, activeReport.currency)}
                </span>
                <span className="text-[10.5px] font-semibold text-red-500/85 dark:text-red-400/80">
                  {pctDiff((activeReport.entryMin + activeReport.entryMax) / 2, activeReport.stopLoss)}
                </span>
              </div>
            </div>

            <div className="px-2.5 py-2">
              <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                Target 1 (30%)
              </div>
              <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
                <span className="text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400">
                  {formatPrice(activeReport.target1, activeReport.currency)}
                </span>
                <span className="text-[10.5px] font-semibold text-emerald-600/85 dark:text-emerald-400/80">
                  {pctDiff((activeReport.entryMin + activeReport.entryMax) / 2, activeReport.target1)}
                </span>
              </div>
            </div>

            <div className="px-2.5 py-2">
              <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between gap-1">
                <span>Target 2</span>
                <span className="text-[10px] text-slate-400 dark:text-slate-500">
                  R:R {activeReport.riskReward}
                </span>
              </div>
              <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
                <span className="text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400">
                  {formatPrice(activeReport.target2, activeReport.currency)}
                </span>
                <span className="text-[10.5px] font-semibold text-emerald-600/85 dark:text-emerald-400/80">
                  {pctDiff((activeReport.entryMin + activeReport.entryMax) / 2, activeReport.target2)}
                </span>
              </div>
            </div>
          </div>

          {/* Row 4: Compact Color-Tinted Key Indicators Strip */}
          {activeReport.keyIndicators && activeReport.keyIndicators.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {activeReport.keyIndicators.slice(0, 6).map((ind, i) => (
                <div
                  key={`${ind.label}-${i}`}
                  className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/60 dark:border-slate-800/80 px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {ind.label}
                  </span>
                  <span className="font-bold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {ind.value}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Row 5: Short Hinglish Summary + Trap Warning */}
          <div className="space-y-2">
            <p className="text-xs sm:text-[13px] text-slate-700 dark:text-slate-300 leading-relaxed line-clamp-2">
              {activeReport.simpleSummary}
            </p>
            {activeReport.trapAlert && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 px-3 py-2 flex items-start gap-2">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-900 dark:text-amber-200 leading-snug line-clamp-2">
                  <strong>Alert:</strong> {activeReport.trapAlert}
                </div>
              </div>
            )}
          </div>

          {/* Row 6: Single-Row Action Footer */}
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setDetailOpen(true)}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-xl bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 text-xs font-semibold transition-colors"
            >
              <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Full Report</span>
              <ChevronRight className="w-3.5 h-3.5 opacity-70" />
            </button>

            <div className="flex items-center gap-1.5">
              {(['swing', 'long_term'] as PortfolioPurpose[]).map((purposeKey) => (
                <button
                  key={purposeKey}
                  type="button"
                  onClick={() => handleAddPortfolioClick(activeReport, purposeKey)}
                  className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{purposeKey === 'long_term' ? 'Long' : 'Swing'}</span>
                </button>
              ))}
            </div>
          </div>

          {addedFeedback && (
            <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
              <Check className="w-3.5 h-3.5" />
              <span>{addedFeedback}</span>
            </div>
          )}
        </article>
      )}

      {/* INSIDE FULL DEEP RESEARCH MODAL (Opens when clicking the stock card) */}
      {detailOpen && activeReport && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`${activeReport.companyName} Full Deep Report`}
        >
          <button
            type="button"
            aria-label="Close full report"
            onClick={() => setDetailOpen(false)}
            className="fixed inset-0 bg-slate-900/55 dark:bg-black/70 backdrop-blur-[2px]"
          />

          <div className="relative z-10 w-full max-w-4xl max-h-[92vh] rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
            {/* Sticky Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-white dark:bg-[#131A26]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100 truncate">
                    {activeReport.companyName}
                  </h2>
                  <span className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                    {activeReport.exchange}:{activeReport.symbol}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  <span className="font-bold text-slate-900 dark:text-slate-100">
                    {formatPrice(activeReport.currentPrice, activeReport.currency)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className={`font-bold ${ratingColorClass(activeReport.hdRating)}`}>
                    {activeReport.hdRating.toFixed(1)}/10
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-sans">{activeReport.verdict}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => downloadDeepReportPdf(activeReport)}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadDeepReportFile(activeReport)}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">.txt</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailOpen(false)}
                  aria-label="Close full report"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Scrollable Deep Report Body */}
            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
              {/* Executive Summary & Trap Alert */}
              <section className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Executive Summary (Aasan Bhasha)
                </h3>
                <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                  {activeReport.simpleSummary}
                </p>

                {activeReport.trapAlert && (
                  <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3.5 flex items-start gap-2.5">
                    <ShieldAlert className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="text-xs sm:text-sm text-amber-900 dark:text-amber-200 leading-relaxed">
                      <strong>Trap &amp; Safety Alert:</strong> {activeReport.trapAlert}
                    </div>
                  </div>
                )}

                {activeReport.dataIntegrity && (
                  <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-600 dark:text-slate-300">
                    <span className="font-mono">
                      Exchange: <strong>{activeReport.dataIntegrity.resolvedExchange}</strong> · Ticker:{' '}
                      <strong>{activeReport.dataIntegrity.yahooSymbol}</strong> · Date:{' '}
                      <strong>{activeReport.dataIntegrity.asOfDate}</strong>
                    </span>
                    {activeReport.dataIntegrity.marketCapCrossCheckNote && (
                      <span className="text-slate-500 dark:text-slate-400">
                        {activeReport.dataIntegrity.marketCapCrossCheckNote}
                      </span>
                    )}
                  </div>
                )}
              </section>

              {/* Independent Short-Term (1W-2M) vs Long-Term (6M-5Y) Analysis & Suitability Tag */}
              {activeReport.shortTermAnalysis && activeReport.longTermAnalysis && (
                <section className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      Short-Term vs Long-Term Independent Analysis
                    </h3>
                    {activeReport.suitabilityTag && (
                      <span
                        className={`inline-flex items-center rounded-md px-2.5 py-1 text-[11px] font-bold ${
                          activeReport.suitabilityTag.includes('Avoid')
                            ? 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
                            : activeReport.suitabilityTag.includes('Both')
                              ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                              : 'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300'
                        }`}
                      >
                        {activeReport.suitabilityTag}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {[activeReport.shortTermAnalysis, activeReport.longTermAnalysis].map((h) => (
                      <div
                        key={h.horizon}
                        className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-slate-900 dark:text-white">
                              {h.label}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {h.timeframe}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className={`text-xs font-extrabold tabular-nums ${ratingColorClass(h.rating)}`}>
                              {h.rating.toFixed(1)}/10
                            </span>
                            <span
                              className={`rounded-md px-2 py-0.5 text-[10.5px] font-bold ${
                                h.recommendation === 'BUY'
                                  ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                                  : h.recommendation === 'WAIT'
                                    ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
                                    : 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
                              }`}
                            >
                              {h.recommendation}
                            </span>
                          </div>
                        </div>

                        <div className="text-[11.5px] font-semibold text-blue-700 dark:text-blue-400">
                          {h.actionLabel}
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
                          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2 py-1.5">
                            <span className="text-slate-400 block font-sans text-[10px]">Entry</span>
                            <span className="font-bold text-blue-700 dark:text-blue-400">
                              {fmtCompactPrice(h.entryMin, activeReport.currency)}–{fmtCompactPrice(h.entryMax, activeReport.currency)}
                            </span>
                          </div>
                          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2 py-1.5">
                            <span className="text-slate-400 block font-sans text-[10px]">Strict SL</span>
                            <span className="font-bold text-red-600 dark:text-red-400">
                              {formatPrice(h.stopLoss, activeReport.currency)}
                            </span>
                          </div>
                          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2 py-1.5">
                            <span className="text-slate-400 block font-sans text-[10px]">Target 1 (30%)</span>
                            <span className="font-bold text-emerald-700 dark:text-emerald-400">
                              {formatPrice(h.target1, activeReport.currency)}
                            </span>
                          </div>
                          <div className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2 py-1.5">
                            <span className="text-slate-400 block font-sans text-[10px]">T2 · R:R {h.riskReward}</span>
                            <span className="font-bold text-emerald-700 dark:text-emerald-400">
                              {formatPrice(h.target2, activeReport.currency)}
                            </span>
                          </div>
                        </div>

                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {h.summary}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Separate Short-Term Trend, Long-Term Trend, Momentum & Volume Confirmation */}
              {activeReport.trendBreakdown && (
                <section className="space-y-2.5 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Trend, Momentum &amp; Volume Confirmation
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 p-3 space-y-0.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Short-Term Trend (EMA 20 / 50)
                      </div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {activeReport.trendBreakdown.shortTermTrend}
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 p-3 space-y-0.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Long-Term Trend (EMA 50 / 200)
                      </div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {activeReport.trendBreakdown.longTermTrend}
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 p-3 space-y-0.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Momentum (RSI &amp; MACD)
                      </div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {activeReport.trendBreakdown.momentumStatus}
                      </div>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 p-3 space-y-0.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Volume Confirmation
                      </div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {activeReport.trendBreakdown.volumeConfirmation}
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {/* Sector-Specific Fundamentals (Banking/Finance vs Non-Banking) */}
              {activeReport.sectorFundamentals && activeReport.sectorFundamentals.items.length > 0 && (
                <section className="space-y-2.5 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      Sector Fundamental Check
                    </h3>
                    <span className="rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 px-2 py-0.5 text-[11px] font-semibold">
                      {activeReport.sectorFundamentals.mode === 'banking'
                        ? 'Banking / Financial Services Filter'
                        : 'Non-Banking Fundamental Filter'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {activeReport.sectorFundamentals.items.map((item, idx) => (
                      <div
                        key={`${item.label}-${idx}`}
                        className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 p-3 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            {item.label}
                          </span>
                          <span
                            className={`text-[10.5px] font-bold uppercase ${
                              item.value === 'DATA NOT AVAILABLE'
                                ? 'text-slate-400 dark:text-slate-500'
                                : item.status === 'pass'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : item.status === 'fail'
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {item.value === 'DATA NOT AVAILABLE' ? 'N/A' : item.status}
                          </span>
                        </div>
                        <div
                          className={`text-xs font-bold font-mono tabular-nums ${
                            item.value === 'DATA NOT AVAILABLE'
                              ? 'text-slate-400 dark:text-slate-500'
                              : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {item.value}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                          {item.note}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Entry & Exit Rules */}
              <section className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-4 border-t border-slate-100 dark:border-slate-800/80 text-xs sm:text-sm">
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">Kab Entry Karein</div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {activeReport.entryRule}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">Kab Exit Karein</div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {activeReport.exitRule}
                  </p>
                </div>
              </section>

              {/* Technical Summary & Price Momentum */}
              {(activeReport.technicalSummary ||
                (activeReport.momentum && activeReport.momentum.length > 0)) && (
                <section className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                  {activeReport.technicalSummary && (
                    <div className="space-y-2.5">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        Technical Summary
                      </h3>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] divide-y divide-slate-200/70 dark:divide-slate-800 px-3.5 text-sm">
                        <div className="py-2.5 flex items-center justify-between">
                          <span className="text-slate-600 dark:text-slate-400">Overall</span>
                          <span className={`font-semibold ${techSignalColor(activeReport.technicalSummary.overall)}`}>
                            {activeReport.technicalSummary.overall}
                          </span>
                        </div>
                        <div className="py-2.5 flex items-center justify-between">
                          <span className="text-slate-600 dark:text-slate-400">Moving Averages</span>
                          <span className={`font-semibold ${techSignalColor(activeReport.technicalSummary.movingAverages)}`}>
                            {activeReport.technicalSummary.movingAverages}
                          </span>
                        </div>
                        <div className="py-2.5 flex items-center justify-between">
                          <span className="text-slate-600 dark:text-slate-400">Technical Indicators</span>
                          <span className={`font-semibold ${techSignalColor(activeReport.technicalSummary.indicators)}`}>
                            {activeReport.technicalSummary.indicators}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeReport.momentum && activeReport.momentum.length > 0 && (
                    <div className="space-y-2.5">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        Price Momentum
                      </h3>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] divide-y divide-slate-200/70 dark:divide-slate-800 px-3.5 text-sm">
                        {activeReport.momentum.map((m, idx) => (
                          <div key={`${m.period}-${idx}`} className="py-2.5 flex items-center justify-between">
                            <span className="text-slate-600 dark:text-slate-400">{m.period}</span>
                            <span className={`font-mono font-semibold tabular-nums ${momentumColor(m.returnPct)}`}>
                              {m.returnPct}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Pro Tips — Positives vs Warnings */}
              <section className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Pro Tips — Kya Strong Hai</span>
                  </div>
                  <ul className="space-y-1.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300 list-disc pl-5">
                    {activeReport.strengths.map((item, i) => (
                      <li key={i} className="leading-relaxed">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-red-600 dark:text-red-400">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>Warnings — Kya Weak Hai</span>
                  </div>
                  <ul className="space-y-1.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300 list-disc pl-5">
                    {activeReport.weaknesses.map((item, i) => (
                      <li key={i} className="leading-relaxed">
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              </section>

              {/* Bull Case vs Bear Case */}
              {((activeReport.bullCase && activeReport.bullCase.length > 0) ||
                (activeReport.bearCase && activeReport.bearCase.length > 0)) && (
                <section className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                  {activeReport.bullCase && activeReport.bullCase.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-sm font-bold text-emerald-700 dark:text-emerald-400">
                        <TrendingUp className="w-4 h-4" />
                        <span>Bull Case</span>
                      </div>
                      <ul className="space-y-1.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300 list-disc pl-5">
                        {activeReport.bullCase.map((pt, i) => (
                          <li key={i} className="leading-relaxed">
                            {pt}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeReport.bearCase && activeReport.bearCase.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-sm font-bold text-red-600 dark:text-red-400">
                        <TrendingDown className="w-4 h-4" />
                        <span>Bear Case</span>
                      </div>
                      <ul className="space-y-1.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300 list-disc pl-5">
                        {activeReport.bearCase.map((pt, i) => (
                          <li key={i} className="leading-relaxed">
                            {pt}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {/* SWOT Analysis 4-Quadrant Grid */}
              {activeReport.swot &&
                (activeReport.swot.opportunities.length > 0 || activeReport.swot.threats.length > 0) && (
                  <section className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      SWOT Analysis
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1.5">
                        <div className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                          Strengths
                        </div>
                        <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                          {activeReport.swot.strengths.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1.5">
                        <div className="text-xs font-bold text-amber-700 dark:text-amber-400">
                          Weaknesses
                        </div>
                        <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                          {activeReport.swot.weaknesses.map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1.5">
                        <div className="text-xs font-bold text-blue-700 dark:text-blue-400">
                          Opportunities
                        </div>
                        <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                          {activeReport.swot.opportunities.map((o, i) => (
                            <li key={i}>{o}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-3.5 space-y-1.5">
                        <div className="text-xs font-bold text-red-600 dark:text-red-400">
                          Threats
                        </div>
                        <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                          {activeReport.swot.threats.map((t, i) => (
                            <li key={i}>{t}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </section>
                )}

              {/* All 4 Core Angles Detailed Health Ratings (/10) */}
              <section className="pt-4 border-t border-slate-100 dark:border-slate-800/80 space-y-3.5">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  All 4 Core Angles Health Ratings (/10)
                </h3>
                <div className="space-y-3.5">
                  {angleRows.map((row) => (
                    <div
                      key={row.key}
                      className="pb-3.5 border-b last:border-b-0 last:pb-0 border-slate-100 dark:border-slate-800/80 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {row.title}
                        </span>
                        <span className={`text-xs sm:text-sm font-bold font-mono tabular-nums ${ratingColorClass(row.data.score)}`}>
                          {row.data.score.toFixed(1)} / 10
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${barColorClass(row.data.score)}`}
                          style={{ width: `${Math.min(100, Math.max(5, row.data.score * 10))}%` }}
                        />
                      </div>
                      <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                        {row.data.summary}
                      </p>
                      {row.data.highlights.length > 0 && (
                        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400 list-disc pl-4">
                          {row.data.highlights.map((pt, i) => (
                            <li key={i}>{pt}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              {/* Daily Parameters Audit Table */}
              {activeReport.parameters && activeReport.parameters.length > 0 && (
                <ParameterAuditList
                  parameters={activeReport.parameters}
                  title={`Daily Parameters Audit — ${activeReport.symbol}`}
                  defaultOpen={true}
                />
              )}

              {/* Verified Sources */}
              {activeReport.sources && activeReport.sources.length > 0 && (
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span>Sources:</span>
                  {activeReport.sources.slice(0, 6).map((src) => {
                    const safeHref = toSafeHttpUrl(src.uri);
                    if (!safeHref) return null;
                    return (
                      <a
                        key={`${activeReport.id}-${src.index}`}
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline"
                      >
                        <span className="truncate max-w-[160px]">{src.domain}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Sticky Modal Footer Actions */}
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDetailOpen(false);
                    handleAddPortfolioClick(activeReport, 'swing');
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Swing</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDetailOpen(false);
                    handleAddPortfolioClick(activeReport, 'long_term');
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131A26] text-slate-800 dark:text-slate-100 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Long Term</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setDetailOpen(false)}
                className="min-h-[38px] px-4 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Compact 1-Click Collapsible Recent Research Section (Clean, Zero Page Clutter) */}
      {reports.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
          <button
            type="button"
            onClick={() => setRecentOpen((v) => !v)}
            className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-[#0B0F17] text-blue-700 dark:text-blue-400 flex items-center justify-center shrink-0">
                <History className="w-4 h-4" />
              </span>
              <span className="text-sm font-bold text-slate-900 dark:text-white">
                Recent Research
              </span>
              <span className="rounded-md bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 px-2 py-0.5 text-[11px] font-bold tabular-nums">
                {reports.length}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!recentOpen && (
                <span className="hidden sm:inline text-xs text-slate-400 dark:text-slate-500 truncate max-w-[220px]">
                  {reports.slice(0, 3).map((r) => r.symbol).join(' · ')}
                </span>
              )}
              {recentOpen ? (
                <ChevronUp className="w-4 h-4 text-slate-500" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500" />
              )}
            </div>
          </button>

          {recentOpen && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {reports.map((rep) => {
                const isSelected = activeReport?.id === rep.id;
                return (
                  <div
                    key={rep.id}
                    className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                      isSelected
                        ? 'bg-blue-50/50 dark:bg-blue-950/25 border-blue-500 dark:border-blue-600'
                        : 'bg-slate-50/70 dark:bg-[#0B0F17] border-slate-200/80 dark:border-slate-800'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveReportId(rep.id);
                        setDetailOpen(false);
                        setRecentOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-display font-bold text-sm text-slate-900 dark:text-white truncate">
                          {rep.symbol}
                        </span>
                        <span className={`text-xs font-bold tabular-nums ${ratingColorClass(rep.hdRating)}`}>
                          {rep.hdRating.toFixed(1)}/10
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {SECTION_LABELS[rep.bestFitSection]} · {rep.asOfDate}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteReport(rep.id)}
                      aria-label={`Delete ${rep.symbol}`}
                      className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Color-Coded HD Check Rules Info Modal */}
      <SectionRulesModal
        open={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
        section="deep_research"
        title="HD Check Parameters"
        subtitle="Har stock ko 8 strict technical, valuation aur safety checks par verify kiya jata hai."
        highlights={[
          { label: 'Coverage', value: 'NSE & BSE', tone: 'blue' },
          { label: 'Core Checks', value: '8 Parameters', tone: 'emerald' },
          { label: 'Safety Guard', value: 'Trap Detection', tone: 'amber' },
        ]}
        footerNote="Educational research tool only. Order se pehle live chart verify karein."
      />
    </div>
  );
};
