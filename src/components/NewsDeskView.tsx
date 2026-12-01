import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Info,
  Loader2,
  Newspaper,
  RefreshCw,
  Search,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import {
  NewsCallStatus,
  NewsCatalystSetup,
  NewsDeskScanResponse,
  ResearchLanguage,
  SwingMarket,
  UserAppSettings,
} from '../types';
import { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';
import { downloadNewsCallPdf } from '../utils/pdfExport';
import { ParameterAuditList, SectionRulesModal } from './ParameterChecklist';

interface NewsDeskViewProps {
  remoteConfig: RemoteAppConfig | null;
  userSettings?: UserAppSettings;
  onOpenDeepResearch: (symbol: string) => void;
  onAddToPortfolio: (setup: NewsCatalystSetup) => void;
}

function fmtPrice(val: number, currency: '₹' | '$'): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  const locale = currency === '₹' ? 'en-IN' : 'en-US';
  return `${currency}${val.toLocaleString(locale, {
    minimumFractionDigits: val >= 1000 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtCompactPrice(val: number, currency: '₹' | '$'): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  const locale = currency === '₹' ? 'en-IN' : 'en-US';
  return `${currency}${val.toLocaleString(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: val >= 500 ? 0 : 1,
  })}`;
}

function fmtSignedPct(val: number): string {
  if (!Number.isFinite(val)) return '0.00%';
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function pctDiff(from: number, to: number): string {
  if (!from || !to) return '';
  const pct = ((to - from) / from) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function fmtDateTimeClean(iso?: string, fallback?: string): string {
  if (!iso) return fallback || '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback || iso;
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
    return fallback || iso;
  }
}

function stripIstLabel(text?: string): string {
  if (!text) return '';
  return text.replace(/\s*IST\b/gi, '').trim();
}

const CACHE_KEY = 'hd_news_ledger_cache_v4_INDIA';

function loadLedgerCache(): NewsDeskScanResponse | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NewsDeskScanResponse;
    if (parsed && (Array.isArray(parsed.liveCalls) || Array.isArray(parsed.setups))) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveLedgerCache(data: NewsDeskScanResponse): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    // ignore quota errors
  }
}

/**
 * Sync market-hours status on client clock using server-calculated `autoCloseAt`
 * and `entryWindowStartAt`. Never counts off-market hours / weekends.
 */
function syncNewsCallWithClock(call: NewsCatalystSetup, nowMs: number): NewsCatalystSetup {
  if (call.isClosed) return call;

  const autoCloseMs = call.autoCloseAt ? Date.parse(call.autoCloseAt) : NaN;
  const startMs = call.entryWindowStartAt ? Date.parse(call.entryWindowStartAt) : NaN;

  if (!Number.isNaN(autoCloseMs) && nowMs >= autoCloseMs) {
    return {
      ...call,
      callStatus: 'CLOSED',
      isClosed: true,
      impactStatus: 'NO_ENTRY_EFFECT_OVER',
      marketSessionStatus: 'SESSION_CLOSED',
      closedReason:
        call.closedReason ||
        'Market close (03:30 PM) par session complete hua — call auto CLOSED ho gaya.',
      noEntryReason:
        call.noEntryReason ||
        'Market close (03:30 PM) par session complete hua — call CLOSED ho gaya.',
      impactWindowLabel: 'Closed · 03:30 PM Exit Complete',
    };
  }

  if (!Number.isNaN(startMs) && nowMs < startMs) {
    return {
      ...call,
      callStatus: 'UPCOMING_OPEN',
      marketSessionStatus: 'NEXT_MARKET_OPEN',
      t1HitAt: undefined,
      trailedSl: undefined,
      liveReturnPct: 0,
    };
  }

  if (
    !Number.isNaN(startMs) &&
    nowMs >= startMs &&
    call.callStatus === 'UPCOMING_OPEN'
  ) {
    return {
      ...call,
      callStatus: 'ACTIVE',
      marketSessionStatus: 'LIVE_MARKET_ENTRY',
    };
  }

  return call;
}

function resolveDisplayStatus(call: NewsCatalystSetup): NewsCallStatus {
  if (call.callStatus) return call.callStatus;
  if (call.isClosed || call.impactStatus === 'NO_ENTRY_EFFECT_OVER') return 'CLOSED';
  if (call.marketSessionStatus === 'NEXT_MARKET_OPEN') return 'UPCOMING_OPEN';
  return 'ACTIVE';
}

function renderNewsStatusBadge(call: NewsCatalystSetup) {
  const status = resolveDisplayStatus(call);
  switch (status) {
    case 'TARGET_2_HIT':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-bold">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>TARGET 2 HIT</span>
        </span>
      );
    case 'T1_CLOSED_PROFIT':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-bold">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>T1 PROFIT CLOSED</span>
        </span>
      );
    case 'SL_HIT':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 px-2 py-0.5 text-[11px] font-bold">
          <XCircle className="w-3.5 h-3.5" />
          <span>SL HIT</span>
        </span>
      );
    case 'CLOSED':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 text-[11px] font-bold">
          <Clock className="w-3.5 h-3.5" />
          <span>CLOSED</span>
        </span>
      );
    case 'TARGET_1_HIT':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 text-white px-2 py-0.5 text-[11px] font-bold">
          <Target className="w-3.5 h-3.5" />
          <span>T1 HIT · 30% BOOKED</span>
        </span>
      );
    case 'UPCOMING_OPEN':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 px-2 py-0.5 text-[11px] font-bold">
          <Clock className="w-3.5 h-3.5" />
          <span>OPEN 09:15 AM</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 px-2 py-0.5 text-[11px] font-bold">
          <span>LIVE</span>
        </span>
      );
  }
}

function downloadNewsCallFile(call: NewsCatalystSetup) {
  const refMid = call.entryPriceRef || (call.entryMin + call.entryMax) / 2;
  const entryWindow = stripIstLabel(call.entryWindowLabel) || '09:15 AM – 03:30 PM';
  const lines = [
    `HD DEEP RESEARCH — NEWS CALL REPORT`,
    `======================================`,
    `Stock       : ${call.symbol} (${call.companyName})`,
    `Exchange    : ${call.exchange} · Sector: ${call.sector}`,
    `Catalyst    : ${call.catalystType}`,
    `Entry Time  : ${entryWindow}`,
    `Status      : ${resolveDisplayStatus(call)}`,
    `HD Rating   : ${call.hdRating.toFixed(1)}/10 (${call.passCount}/${call.totalChecks} Checks Passed)`,
    ``,
    `BREAKING NEWS`,
    `--------------------------------------`,
    `Headline    : ${call.newsHeadline}`,
    `Source      : ${call.newsSource}`,
    `News Time   : ${fmtDateTimeClean(call.newsPublishedAt)}`,
    `Verified At : ${fmtDateTimeClean(call.calledAt || call.newsPublishedAt)}`,
    ...(call.newsUrl ? [`Link        : ${call.newsUrl}`] : []),
    ``,
    `PRICE LEVELS`,
    `--------------------------------------`,
    `Entry Zone  : ${fmtPrice(call.entryMin, call.currency)} – ${fmtPrice(call.entryMax, call.currency)} (Ref ${fmtPrice(refMid, call.currency)})`,
    `Strict SL   : ${fmtPrice(call.stopLoss, call.currency)} (${pctDiff(refMid, call.stopLoss)})`,
    `Target 1    : ${fmtPrice(call.target1, call.currency)} (${pctDiff(refMid, call.target1)}) [Book 30%]`,
    `Target 2    : ${fmtPrice(call.target2, call.currency)} (${pctDiff(refMid, call.target2)}) · R:R ${call.riskReward}`,
    `Live/Exit   : ${fmtPrice(call.isClosed && call.closedPrice ? call.closedPrice : call.currentPrice, call.currency)} (${fmtSignedPct(call.liveReturnPct ?? call.dayChangePct)})`,
    ``,
    `ENTRY & EXIT RULES`,
    `--------------------------------------`,
    `Why Selected: ${call.rationale}`,
    `Kab Entry   : ${call.entryRule}`,
    `Kab Exit    : ${call.exitRule}`,
    `SL Logic    : ${call.slLogic}`,
    `Target Logic: ${call.targetLogic}`,
    ``,
    `8-POINT AUDIT CHECKS`,
    `--------------------------------------`,
    ...(call.parameters || []).map(
      (p, idx) => `${idx + 1}. [${p.status}] ${p.name}: ${p.value} — ${p.note}`
    ),
    ``,
    `Disclaimer: Educational stock research report only (not SEBI advisory).`,
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `HD-News-Call-${call.symbol}-${(call.calledAt || call.newsPublishedAt).slice(0, 10)}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

export const NewsDeskView: React.FC<NewsDeskViewProps> = ({
  remoteConfig,
  userSettings,
  onOpenDeepResearch,
  onAddToPortfolio,
}) => {
  const market: SwingMarket = 'NSE';
  const language: ResearchLanguage = userSettings?.language || 'hinglish';
  const [data, setData] = useState<NewsDeskScanResponse | null>(() => loadLedgerCache());
  const [subTab, setSubTab] = useState<'live' | 'closed'>('live');
  const [symbolQuery, setSymbolQuery] = useState('');
  const [selectedCall, setSelectedCall] = useState<NewsCatalystSetup | null>(null);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [isLoadingLedger, setIsLoadingLedger] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isRechecking, setIsRechecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addedSymbol, setAddedSymbol] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedCall) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedCall(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedCall]);

  const fetchLedger = useCallback(async () => {
    setIsLoadingLedger(true);
    setError(null);
    try {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const res = await authFetch(
        `${apiBase}/api/news/calls?market=${market}&language=${language}`
      );
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || `News calls sync failed (${res.status}).`);
      }
      const typed = json as NewsDeskScanResponse;
      setData(typed);
      saveLedgerCache(typed);
      setNowTick(Date.now());
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'News calls record load nahi ho paya. Internet check karke retry karein.'
      );
    } finally {
      setIsLoadingLedger(false);
    }
  }, [remoteConfig?.apiBaseUrl, language]);

  useEffect(() => {
    setData(loadLedgerCache());
    setSubTab('live');
    setSelectedCall(null);
    void fetchLedger();
  }, [fetchLedger]);

  const handleScanNews = async (overrideSymbol?: string) => {
    if (isScanning) return;
    setIsScanning(true);
    setError(null);

    const targetSymbol =
      typeof overrideSymbol === 'string' ? overrideSymbol : symbolQuery.trim();

    try {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const res = await authFetch(`${apiBase}/api/news/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          market,
          language,
          symbolQuery: targetSymbol,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || `News scan failed (${res.status}).`);
      }
      const typed = json as NewsDeskScanResponse;
      setData(typed);
      saveLedgerCache(typed);
      setNowTick(Date.now());
      if ((typed.liveCalls?.length || 0) > 0) {
        setSubTab('live');
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Breaking news scan fail ho gaya. Internet check karke retry karein.'
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleRecheckLive = async () => {
    if (isRechecking || isScanning) return;
    setIsRechecking(true);
    setError(null);

    try {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const res = await authFetch(`${apiBase}/api/news/recheck`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          market,
          language,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || `Recheck failed (${res.status}).`);
      }
      if (Array.isArray(json.liveCalls) || Array.isArray(json.closedCalls)) {
        const typed = json as NewsDeskScanResponse;
        setData(typed);
        saveLedgerCache(typed);
      } else {
        await fetchLedger();
      }
      setNowTick(Date.now());
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Live news calls sync nahi ho paya. Thodi der baad retry karein.'
      );
    } finally {
      setIsRechecking(false);
    }
  };

  // Merge liveCalls + closedCalls cleanly and sync with client clock (market-hours autoCloseAt only)
  const { liveCalls, closedCalls } = useMemo(() => {
    const rawLive = data?.liveCalls ?? (data?.setups || []).filter((s) => !s.isClosed);
    const rawClosed = data?.closedCalls ?? (data?.setups || []).filter((s) => Boolean(s.isClosed));

    const nextLive: NewsCatalystSetup[] = [];
    const nextClosed: NewsCatalystSetup[] = [...rawClosed];
    const closedIds = new Set(nextClosed.map((c) => c.id));

    for (const item of rawLive) {
      const synced = syncNewsCallWithClock(item, nowTick);
      if (synced.isClosed) {
        if (!closedIds.has(synced.id)) {
          nextClosed.unshift(synced);
          closedIds.add(synced.id);
        }
      } else {
        nextLive.push(synced);
      }
    }

    return { liveCalls: nextLive, closedCalls: nextClosed };
  }, [data, nowTick]);

  const summary = useMemo(() => {
    if (data?.recordSummary) {
      return {
        ...data.recordSummary,
        liveCount: liveCalls.length,
        closedCount: closedCalls.length,
      };
    }
    const wins = closedCalls.filter((c) => c.outcome === 'WIN').length;
    const losses = closedCalls.filter((c) => c.outcome === 'LOSS').length;
    const slHits = closedCalls.filter((c) => c.callStatus === 'SL_HIT').length;
    const decided = wins + losses;
    return {
      liveCount: liveCalls.length,
      closedCount: closedCalls.length,
      winsCount: wins,
      lossesCount: losses,
      t2HitCount: closedCalls.filter((c) => c.callStatus === 'TARGET_2_HIT').length,
      t1BookedCount: closedCalls.filter((c) => c.callStatus === 'T1_CLOSED_PROFIT').length,
      slHitCount: slHits,
      winRatePct: decided > 0 ? Math.round((wins / decided) * 100) : null,
      avgClosedReturnPct: null,
      retentionDays: 90,
    };
  }, [data?.recordSummary, liveCalls.length, closedCalls]);

  const visibleCalls = subTab === 'live' ? liveCalls : closedCalls;

  const handleBoughtClick = (call: NewsCatalystSetup) => {
    onAddToPortfolio(call);
    setAddedSymbol(call.symbol);
    setSelectedCall(null);
    window.setTimeout(() => setAddedSymbol(null), 2200);
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleScanNews();
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4">
      {/* Header, Record Summary & Controls (Matches LockedDeskView 1:1) */}
      <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3.5 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              News
            </h1>
            <button
              type="button"
              onClick={() => setRulesModalOpen(true)}
              aria-label="News Market-Hours Rules"
              title="Market-Hours News & Call Record Rules"
              className="w-7 h-7 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:border-blue-300 dark:hover:border-blue-700 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 flex items-center justify-center transition-colors shrink-0"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-[#0B0F17] px-3 py-1.5 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 shrink-0">
            NSE + BSE
          </span>
        </div>

        {/* 4-Box Call Record Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Live Calls
            </div>
            <div className="mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400">
              {summary.liveCount}
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Closed ({summary.retentionDays}d)
            </div>
            <div className="mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white">
              {summary.closedCount}
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Accuracy
            </div>
            <div
              className={`mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums ${
                summary.winRatePct === null
                  ? 'text-slate-500 dark:text-slate-400'
                  : summary.winRatePct >= 65
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : summary.winRatePct >= 50
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-red-600 dark:text-red-400'
              }`}
            >
              {summary.winRatePct !== null ? `${summary.winRatePct.toFixed(0)}%` : 'Tracking'}
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Wins vs SL
            </div>
            <div className="mt-0.5 text-sm sm:text-base font-extrabold font-display tabular-nums flex items-center gap-1.5">
              <span className="text-emerald-700 dark:text-emerald-400">
                {summary.winsCount}W
              </span>
              <span className="text-slate-400">/</span>
              <span className="text-red-600 dark:text-red-400">
                {summary.slHitCount}SL
              </span>
            </div>
          </div>
        </div>

        {/* Search + Scan News + Sync Live */}
        <form onSubmit={handleFormSubmit} className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={symbolQuery}
                onChange={(e) => setSymbolQuery(e.target.value)}
                placeholder="Search stock news (e.g. BEL, HAL) ya blank chhodein"
                className="w-full min-h-[42px] pl-10 pr-4 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleRecheckLive()}
                disabled={isRechecking || isScanning || isLoadingLedger}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isRechecking || isLoadingLedger ? 'animate-spin' : ''}`}
                />
                <span>{isRechecking ? 'Syncing...' : 'Sync'}</span>
              </button>

              <button
                type="submit"
                disabled={isScanning}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap"
              >
                {isScanning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Scanning...</span>
                  </>
                ) : (
                  <>
                    <Newspaper className="w-4 h-4" />
                    <span>{symbolQuery.trim() ? 'Check Stock' : 'Scan News'}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {data?.marketNote && (
            <div className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
              <span className="leading-snug">{stripIstLabel(data.marketNote)}</span>
            </div>
          )}
        </form>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Live vs Closed (Record) Sub-Tabs */}
        <div className="flex items-center gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => setSubTab('live')}
            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 sm:px-4 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors ${
              subTab === 'live'
                ? 'bg-slate-900 dark:bg-blue-700 text-white'
                : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5 shrink-0" />
            <span>Live ({liveCalls.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab('closed')}
            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 sm:px-4 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors ${
              subTab === 'closed'
                ? 'bg-slate-900 dark:bg-blue-700 text-white'
                : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>Closed (Record) ({closedCalls.length})</span>
          </button>
        </div>
      </section>

      {/* Loading / Scanning State */}
      {(isScanning || (isLoadingLedger && !data)) && (
        <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
          <Loader2 className="w-6 h-6 animate-spin text-blue-700 dark:text-blue-400 mx-auto" />
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {isScanning
              ? 'Scanning After-Close & Market News (NSE + BSE)...'
              : 'News calls record load ho raha hai...'}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Static Open-to-Close calls (09:15 AM Entry → 03:30 PM Exit) aur #1 Accuracy ranking check ho rahi hai.
          </p>
        </section>
      )}

      {/* Empty State */}
      {!isScanning && !(isLoadingLedger && !data) && visibleCalls.length === 0 && (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2.5">
          <div className="text-base font-semibold text-slate-900 dark:text-white">
            {subTab === 'live'
              ? 'Abhi koi active Live News Call nahi hai'
              : `Abhi koi Closed News Record nahi hai (${summary.retentionDays}d)`}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            {subTab === 'live'
              ? 'After-close aur verified positive news par static high-accuracy calls lock hote hain (Entry 09:15 AM → Exit 03:30 PM). "Scan News" dabakar check karein.'
              : '03:30 PM market close, Target 2 hit ya SL hit hone par calls automatically yahan record ho jate hain.'}
          </p>
          {subTab === 'live' && (
            <button
              type="button"
              onClick={() => void handleScanNews()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
            >
              <Newspaper className="w-3.5 h-3.5" />
              <span>Scan News Now</span>
            </button>
          )}
        </div>
      )}

      {/* Square-Box Cards Grid (Matches Swing & Long Term 1:1) */}
      {!isScanning && visibleCalls.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {visibleCalls.map((call) => {
            const refMid = call.entryPriceRef || (call.entryMin + call.entryMax) / 2;
            const displayPrice =
              call.isClosed && call.closedPrice ? call.closedPrice : call.currentPrice;
            const retPct =
              typeof call.liveReturnPct === 'number'
                ? call.liveReturnPct
                : call.dayChangePct;
            const isWin = retPct >= 0;
            const entryWindowClean =
              stripIstLabel(call.entryWindowLabel) || '09:15 AM – 03:30 PM';
            const status = resolveDisplayStatus(call);
            const trailedSl =
              Math.round((call.stopLoss + 0.5 * (refMid - call.stopLoss)) * 100) / 100;

            return (
              <article
                key={call.id}
                className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:border-blue-400/80 dark:hover:border-blue-700 transition-all p-4 flex flex-col justify-between gap-3 shadow-2xs"
              >
                {/* Clickable Header — Opens Full Separated Detail Modal */}
                <button
                  type="button"
                  onClick={() => setSelectedCall(call)}
                  className="w-full text-left space-y-2.5 group focus-visible:outline-2 focus-visible:outline-blue-600 rounded-xl"
                >
                  {/* Row 1: Rank + Symbol + Status Left | Live/Exit Price + % Right */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!call.isClosed && typeof call.rank === 'number' && (
                          <span
                            className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${
                              call.rank === 1
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-900 dark:bg-slate-700 text-white'
                            }`}
                          >
                            {call.rank === 1 ? '#1 Top Pick' : `#${call.rank}`}
                          </span>
                        )}
                        <h2 className="text-[19px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                          {call.symbol}
                        </h2>
                        {renderNewsStatusBadge(call)}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                        {call.companyName} · {call.exchange}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          {typeof call.accuracyScore === 'number' && (
                            <>
                              <span className="text-[11px] font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                                {call.accuracyScore}% Accuracy
                              </span>
                              <span className="text-slate-300 dark:text-slate-700">·</span>
                            </>
                          )}
                          <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            HD {call.hdRating.toFixed(1)}/10
                          </span>
                        </div>
                        <span className="inline-flex items-center rounded-md bg-slate-100 dark:bg-slate-800/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {call.catalystType}
                        </span>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">
                        {call.isClosed ? 'Exit' : status === 'UPCOMING_OPEN' ? 'Pre-Open' : 'Live'}
                      </div>
                      <div className="text-[19px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display tabular-nums leading-tight">
                        {fmtPrice(displayPrice, call.currency)}
                      </div>
                      {status === 'UPCOMING_OPEN' ? (
                        <div className="mt-0.5 inline-flex items-center justify-end gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                          <Clock className="w-3 h-3" />
                          <span>09:15 Open</span>
                        </div>
                      ) : (
                        <div
                          className={`mt-0.5 inline-flex items-center justify-end gap-0.5 text-xs font-bold tabular-nums ${
                            isWin
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {isWin ? (
                            <TrendingUp className="w-3.5 h-3.5" />
                          ) : (
                            <TrendingDown className="w-3.5 h-3.5" />
                          )}
                          <span>{fmtSignedPct(retPct)}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Row 2: Prominent Static Open-to-Close Session Strip (ZERO IST text) */}
                  <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/50 px-3 py-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <div className="inline-flex items-center gap-1.5 text-[12px] sm:text-[12.5px] font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                      <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>{entryWindowClean}</span>
                    </div>
                    <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                      {call.sector}
                    </span>
                  </div>

                  {/* Row 3: Clean 2-line News Headline Preview + Exact Verified Time */}
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300 leading-snug line-clamp-2">
                      {call.newsHeadline}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                        <ShieldCheck className="w-3 h-3 shrink-0" />
                        <span>Verified: {fmtDateTimeClean(call.calledAt || call.newsPublishedAt)}</span>
                      </span>
                      {call.newsSource && (
                        <>
                          <span className="text-slate-300 dark:text-slate-700">·</span>
                          <span className="truncate">{call.newsSource}</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                {/* Compact 2x2 Levels Box */}
                <div className="rounded-xl bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
                  <div className="px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                      Entry Zone
                    </div>
                    <div className="mt-0.5 text-[12.5px] font-bold text-blue-700 dark:text-blue-400 tabular-nums whitespace-nowrap">
                      {fmtCompactPrice(call.entryMin, call.currency)}–
                      {fmtCompactPrice(call.entryMax, call.currency)}
                    </div>
                  </div>

                  <div className="px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                      Stoploss
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
                      <span className="text-[12.5px] font-bold text-red-600 dark:text-red-400">
                        {fmtPrice(call.stopLoss, call.currency)}
                      </span>
                      <span className="text-[10.5px] font-semibold text-red-500/85 dark:text-red-400/80">
                        {pctDiff(refMid, call.stopLoss)}
                      </span>
                    </div>
                  </div>

                  <div className="px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between">
                      <span>Target 1 (30%)</span>
                      {call.t1HitAt && (
                        <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
                      <span className="text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400">
                        {fmtPrice(call.target1, call.currency)}
                      </span>
                      <span className="text-[10.5px] font-semibold text-emerald-600/85 dark:text-emerald-400/80">
                        {pctDiff(refMid, call.target1)}
                      </span>
                    </div>
                  </div>

                  <div className="px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between gap-1">
                      <span>Target 2</span>
                      <span className="text-[10px] text-slate-400 dark:text-slate-500">
                        R:R {call.riskReward}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
                      <span className="text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400">
                        {fmtPrice(call.target2, call.currency)}
                      </span>
                      <span className="text-[10.5px] font-semibold text-emerald-600/85 dark:text-emerald-400/80">
                        {pctDiff(refMid, call.target2)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Compact Outcome / T1 Hit Strip */}
                {call.isClosed && (call.closedReason || call.noEntryReason) && (
                  <div
                    className={`rounded-xl px-2.5 py-2 text-[11.5px] font-medium leading-snug border ${
                      call.outcome === 'WIN'
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                        : call.outcome === 'LOSS'
                          ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
                          : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <strong>Closed{call.closedDateLabel ? ` (${call.closedDateLabel})` : ''}:</strong>{' '}
                    {stripIstLabel(call.closedReason || call.noEntryReason)}
                  </div>
                )}

                {!call.isClosed && status === 'TARGET_1_HIT' && (
                  <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-2.5 py-2 text-[11.5px] text-emerald-900 dark:text-emerald-200 font-medium leading-snug">
                    T1 hit{call.t1HitDateLabel ? ` (${call.t1HitDateLabel})` : ''} — 30% book karke SL ko 50% upar Entry ki taraf ({fmtPrice(trailedSl, call.currency)}) trail rakhein.
                  </div>
                )}

                {/* Single-Row Clean Action Footer */}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCall(call)}
                    className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Details ({call.passCount}/{call.totalChecks})</span>
                    <ChevronRight className="w-3.5 h-3.5 opacity-70" />
                  </button>

                  {!call.isClosed ? (
                    <button
                      type="button"
                      onClick={() => handleBoughtClick(call)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition-colors shrink-0"
                    >
                      {addedSymbol === call.symbol ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Added</span>
                        </>
                      ) : (
                        <>
                          <Briefcase className="w-3.5 h-3.5" />
                          <span>Bought</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenDeepResearch(call.symbol)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[34px] px-1"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>HD Check</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Full Separated Detail Modal (Tap Card or Details to Open) */}
      {selectedCall && (() => {
        const refMid =
          selectedCall.entryPriceRef ||
          (selectedCall.entryMin + selectedCall.entryMax) / 2;
        const displayPrice =
          selectedCall.isClosed && selectedCall.closedPrice
            ? selectedCall.closedPrice
            : selectedCall.currentPrice;
        const retPct =
          typeof selectedCall.liveReturnPct === 'number'
            ? selectedCall.liveReturnPct
            : selectedCall.dayChangePct;
        const entryWindowClean =
          stripIstLabel(selectedCall.entryWindowLabel) || '09:15 AM – 03:30 PM';
        const trailedSl =
          Math.round((selectedCall.stopLoss + 0.5 * (refMid - selectedCall.stopLoss)) * 100) /
          100;

        return (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label={`${selectedCall.symbol} News Call Details`}
          >
            <button
              type="button"
              aria-label="Close news details"
              onClick={() => setSelectedCall(null)}
              className="fixed inset-0 bg-slate-900/50 dark:bg-black/70 backdrop-blur-[2px]"
            />

            <div className="relative z-10 w-full sm:max-w-2xl max-h-[90vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
              {/* Modal Header */}
              <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!selectedCall.isClosed && typeof selectedCall.rank === 'number' && (
                      <span
                        className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${
                          selectedCall.rank === 1
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-900 dark:bg-slate-700 text-white'
                        }`}
                      >
                        {selectedCall.rank === 1 ? '#1 Top Pick' : `#${selectedCall.rank}`}
                      </span>
                    )}
                    <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white font-display">
                      {selectedCall.symbol}
                    </h2>
                    {renderNewsStatusBadge(selectedCall)}
                    {typeof selectedCall.accuracyScore === 'number' && (
                      <span className="text-xs font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                        {selectedCall.accuracyScore}% Acc
                      </span>
                    )}
                    <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      HD {selectedCall.hdRating.toFixed(1)}/10
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedCall.companyName} · {selectedCall.exchange} · {selectedCall.sector}
                  </div>
                  <div className="pt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                      <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>{entryWindowClean}</span>
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedCall(null)}
                  aria-label="Close"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Scrollable Clean Separated Sections */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3.5">
                {/* Section 1: Live/Exit Price & 4 Exact Price Levels */}
                <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70 dark:border-slate-800">
                    <div>
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        {selectedCall.isClosed
                          ? 'Exit Price'
                          : resolveDisplayStatus(selectedCall) === 'UPCOMING_OPEN'
                            ? 'Pre-Open CMP'
                            : 'Live Market Price'}
                      </div>
                      <div className="text-xl font-extrabold text-slate-900 dark:text-white font-display tabular-nums">
                        {fmtPrice(displayPrice, selectedCall.currency)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        {resolveDisplayStatus(selectedCall) === 'UPCOMING_OPEN'
                          ? 'Session Status'
                          : 'Call Return'}
                      </div>
                      {resolveDisplayStatus(selectedCall) === 'UPCOMING_OPEN' ? (
                        <div className="text-sm font-extrabold text-amber-700 dark:text-amber-400 tabular-nums">
                          Entry 09:15 AM
                        </div>
                      ) : (
                        <div
                          className={`text-base font-extrabold tabular-nums ${
                            retPct >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {fmtSignedPct(retPct)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                      <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                        Entry Zone
                      </div>
                      <div className="mt-0.5 text-[12.5px] font-bold text-blue-700 dark:text-blue-400 tabular-nums">
                        {fmtPrice(selectedCall.entryMin, selectedCall.currency)} –{' '}
                        {fmtPrice(selectedCall.entryMax, selectedCall.currency)}
                      </div>
                      <div className="text-[10.5px] text-slate-400 dark:text-slate-500 tabular-nums">
                        Ref {fmtPrice(refMid, selectedCall.currency)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                      <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                        Strict SL
                      </div>
                      <div className="mt-0.5 text-[12.5px] font-bold text-red-600 dark:text-red-400 tabular-nums">
                        {fmtPrice(selectedCall.stopLoss, selectedCall.currency)}
                      </div>
                      <div className="text-[10.5px] font-semibold text-red-500/80 dark:text-red-400/80 tabular-nums">
                        {pctDiff(refMid, selectedCall.stopLoss)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                      <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                        Target 1 (30%)
                      </div>
                      <div className="mt-0.5 text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {fmtPrice(selectedCall.target1, selectedCall.currency)}
                      </div>
                      <div className="text-[10.5px] font-semibold text-emerald-600/80 dark:text-emerald-400/80 tabular-nums">
                        {pctDiff(refMid, selectedCall.target1)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                      <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                        Target 2 · R:R {selectedCall.riskReward}
                      </div>
                      <div className="mt-0.5 text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {fmtPrice(selectedCall.target2, selectedCall.currency)}
                      </div>
                      <div className="text-[10.5px] font-semibold text-emerald-600/80 dark:text-emerald-400/80 tabular-nums">
                        {pctDiff(refMid, selectedCall.target2)}
                      </div>
                    </div>
                  </div>

                  {selectedCall.t1HitAt && (
                    <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">
                      <strong>T1 Hit:</strong> 30% booked · Trailed SL at{' '}
                      <strong className="tabular-nums">
                        {fmtPrice(trailedSl, selectedCall.currency)}
                      </strong>{' '}
                      for remaining 70%.
                    </div>
                  )}
                </div>

                {/* Section 2: Breaking News Catalyst */}
                <div className="rounded-2xl bg-blue-50/50 dark:bg-blue-950/20 border border-blue-200/70 dark:border-blue-900/50 p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                    <span>
                      Breaking News · {selectedCall.catalystType}
                    </span>
                    <span className="font-mono font-semibold normal-case text-slate-500 dark:text-slate-400">
                      {selectedCall.newsSource}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums">
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      <span>Verified: {fmtDateTimeClean(selectedCall.calledAt || selectedCall.newsPublishedAt)}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>News: {fmtDateTimeClean(selectedCall.newsPublishedAt)}</span>
                    </span>
                  </div>
                  <p className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {selectedCall.newsHeadline}
                  </p>
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                    {selectedCall.rationale}
                  </p>
                  {selectedCall.newsUrl && (
                    <a
                      href={selectedCall.newsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline pt-0.5"
                    >
                      <span>Read Full News Source</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                {/* Section 3: Entry Plan & Exit Plan */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Kab Entry Karein
                    </div>
                    <p className="text-[12.5px] text-slate-700 dark:text-slate-300 leading-relaxed">
                      {stripIstLabel(selectedCall.entryRule)}
                    </p>
                  </div>

                  <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                      Kab Exit Karein
                    </div>
                    <p className="text-[12.5px] text-slate-700 dark:text-slate-300 leading-relaxed">
                      {selectedCall.exitRule}
                    </p>
                  </div>
                </div>

                {/* Section 4: SL Logic & Target Logic */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-red-600 dark:text-red-400">
                      Stoploss Basis
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      {selectedCall.slLogic}
                    </p>
                  </div>

                  <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Target Basis
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      {selectedCall.targetLogic}
                    </p>
                  </div>
                </div>

                {/* Section 5: Complete 8-Point Audit */}
                {selectedCall.parameters && selectedCall.parameters.length > 0 && (
                  <ParameterAuditList
                    parameters={selectedCall.parameters}
                    title={`Complete 8-Point News Audit (${selectedCall.passCount}/${selectedCall.totalChecks} Passed)`}
                    defaultOpen={true}
                  />
                )}
              </div>

              {/* Sticky Modal Action Bar */}
              <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2 pb-safe shrink-0">
                <div className="flex flex-wrap items-center gap-2">
                  {!selectedCall.isClosed && (
                    <button
                      type="button"
                      onClick={() => handleBoughtClick(selectedCall)}
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
                    >
                      <Briefcase className="w-3.5 h-3.5" />
                      <span>Bought · Add Portfolio</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      const sym = selectedCall.symbol;
                      setSelectedCall(null);
                      onOpenDeepResearch(sym);
                    }}
                    className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>Full HD Check</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => downloadNewsCallPdf(selectedCall)}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadNewsCallFile(selectedCall)}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>.txt</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
        Sirf educational aur risk-discipline tool hai (SEBI advisory nahi). Order lagane se pehle broker chart par live price verify karein.
      </p>

      {/* Market-Hours News Rules Modal */}
      <SectionRulesModal
        open={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
        section="news_desk"
        title="News Static & Open-to-Close Rules"
        subtitle="NSE + BSE unified after-close news batch (03:30 PM → 09:00 AM) — subah 09:00 AM par sab Intraday calls ranked (#1 Top Pick first) lock ho jate hain; live market me naye call nahi liye jate."
        highlights={[
          { label: 'News Batch', value: '03:30 PM → 09:00 AM', tone: 'blue' },
          { label: 'Live Freeze', value: 'No New Call 09:00–03:30', tone: 'amber' },
          { label: 'Ranking', value: '#1 Top Accuracy First', tone: 'emerald' },
        ]}
        footerNote="Market close (03:30 PM) ke baad subah 09:00 AM tak real corporate news par Intraday calls lock hote hain (Entry 09:15 AM → Exit 03:30 PM); market open me sirf subah ke locked calls live track hote hain."
      />
    </div>
  );
};
