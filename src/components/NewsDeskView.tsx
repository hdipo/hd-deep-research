import React, { Component, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  ExternalLink,
  FileDown,
  FileText,
  Info,
  LayoutGrid,
  Loader2,
  LogOut,
  Search,
  ShieldCheck,
  Table as TableIcon,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  NewsCatalystSetup,
  NewsIntradayCall,
  NewsIntradayDeskResponse,
  NewsIntradayStatus,
  UserAppSettings,
} from '../types';
import type { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';
import {
  deleteUnlockedWatchlistFromFirestore,
  loadNewsCallsFromFirestore,
  signInFirebaseWithGoogle,
  signOutFirebase,
  subscribeFirebaseUser,
  syncNewsCallsToFirestore,
} from '../lib/firebaseNewsClient';
import { downloadNewsDeskRulesV3Pdf } from '../utils/pdfExport';
import { downloadNewsDeskRulesV2Pdf } from '../utils/newsDeskPdfV2';
import { toSafeHttpUrl } from '../utils/safeHelpers';
import { NEWS_DESK_CONFIG } from '../../server/newsDeskConfig';
import { getLifecycleCardGuidanceTextV2 } from '../../server/newsLifecycleV2';
import { NewsPipelineStatusPanel } from './NewsPipelineStatusPanel';
import { NewsWaitListPanel, WAIT_LIST_UI_CONTRACT } from './NewsWaitListPanel';
import { NewsDeskUiV2 } from './NewsDeskUiV2';
import { isUiV2Enabled } from '../utils/newsUiV2Config';
import { buildSimpleNewsSummaryHinglish } from '../utils/newsSimpleSummary';

const IS_PIPELINE_STATUS_PANEL_ENABLED =
  String(import.meta.env.VITE_PIPELINE_STATUS_PANEL_ENABLED || '')
    .trim()
    .toLowerCase() === 'true';

const IS_WATCHLIST_VISIBLE_ENABLED =
  String(import.meta.env.VITE_WATCHLIST_VISIBLE_ENABLED || '')
    .trim()
    .toLowerCase() === 'true';

const IS_ENTRY_ONLY_LEDGER_ENABLED =
  String(import.meta.env.VITE_ENTRY_ONLY_LEDGER_ENABLED || '')
    .trim()
    .toLowerCase() === 'true';

const IS_WAIT_LIST_1DAY_ENABLED =
  String(import.meta.env.VITE_WAIT_LIST_1DAY_ENABLED || '')
    .trim()
    .toLowerCase() === 'true';

const IS_PDF_V2_SINGLE_SOURCE_ENABLED =
  String(import.meta.env.VITE_PDF_V2_SINGLE_SOURCE_ENABLED || '')
    .trim()
    .toLowerCase() === 'true';

const IS_UI_V2_ENABLED = isUiV2Enabled();

function handleDownloadNewsDeskRulesPdf(): void {
  if (IS_PDF_V2_SINGLE_SOURCE_ENABLED) {
    downloadNewsDeskRulesV2Pdf();
  } else {
    downloadNewsDeskRulesV3Pdf();
  }
}

interface NewsDeskViewProps {
  remoteConfig: RemoteAppConfig | null;
  userSettings?: UserAppSettings;
  onOpenDeepResearch: (symbol: string) => void;
  onAddToPortfolio: (setup: NewsCatalystSetup) => void;
}

type DeskTab = 'morning' | 'live' | 'closed' | 'wait';
type SortMode = 'rank' | 'newest';
type ViewMode = 'cards' | 'table';

const STORAGE_CAPITAL_KEY = 'hd_news_v3_capital_inr';
const STORAGE_RISK_PCT_KEY = 'hd_news_v3_risk_pct';
const DEFAULT_CAPITAL = 100_000;
const DEFAULT_RISK_PCT = NEWS_DESK_CONFIG.DEFAULT_RISK_PCT;
const MAX_RISK_PCT = NEWS_DESK_CONFIG.MAX_RISK_PCT;

const EXECUTION_NOTE =
  'Trigger entry at Entry. Fill hote hi SL-M aur Target limit dono saath lagao.';

function formatIstDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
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
    return iso;
  }
}

function formatIstShortTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return iso;
  }
}

function formatInr(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—';
  return `₹${value.toLocaleString('en-IN', {
    minimumFractionDigits: value >= 1000 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatPctDiff(base: number | null | undefined, target: number | null | undefined): string {
  if (
    typeof base !== 'number' ||
    typeof target !== 'number' ||
    !Number.isFinite(base) ||
    !Number.isFinite(target) ||
    base <= 0
  ) {
    return '';
  }
  const pct = ((target - base) / base) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function formatSignedR(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}R`;
}

function formatCategoryLabel(category: NewsIntradayCall['category']): string {
  switch (category) {
    case 'RESULTS':
      return 'Results';
    case 'ORDER_WIN':
      return 'Order Win';
    case 'MA_DEMERGER':
      return 'M&A / Demerger';
    case 'BULK_BLOCK_DEAL':
      return 'Bulk / Block Deal';
    case 'REGULATORY':
      return 'Regulatory';
    case 'BROKERAGE_GUIDANCE':
      return 'Brokerage / Guidance';
    case 'CORPORATE_ACTION':
      return 'Corporate Action';
    default:
      return category;
  }
}

function formatImpactTag(tag: NewsIntradayCall['impactTag']): {
  label: string;
  className: string;
} {
  if (tag === 'IMPACT_LEFT') {
    return {
      label: 'IMPACT LEFT',
      className:
        'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900',
    };
  }
  if (tag === 'PARTLY_PRICED') {
    return {
      label: 'PARTLY PRICED (½ QTY)',
      className:
        'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900',
    };
  }
  return {
    label: 'PRE-OPEN CHECK',
    className:
      'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700',
  };
}

function mapStatusDisplay(status: NewsIntradayStatus): {
  label: string;
  className: string;
  kind: 'win' | 'loss' | 'active' | 'waiting' | 'neutral';
} {
  switch (status) {
    case 'WATCHLIST':
      return {
        label: 'WATCHLIST',
        className:
          'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
        kind: 'waiting',
      };
    case 'PENDING':
      return {
        label: 'WAIT ENTRY',
        className:
          'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300',
        kind: 'waiting',
      };
    case 'TRIGGERED':
      return {
        label: 'ENTRY ACTIVE',
        className:
          'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300',
        kind: 'active',
      };
    case 'TARGET_HIT':
      return {
        label: 'TARGET HIT',
        className:
          'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300',
        kind: 'win',
      };
    case 'SL_HIT':
      return {
        label: 'SL HIT',
        className:
          'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300',
        kind: 'loss',
      };
    case 'NOT_TRIGGERED':
    case 'MISSED_MOVE':
      return {
        label: 'NO ENTRY',
        className:
          'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
        kind: 'neutral',
      };
    case 'CLOSED_1515':
      return {
        label: 'CLOSED 03:15',
        className:
          'bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200',
        kind: 'neutral',
      };
    default:
      return {
        label: status,
        className:
          'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
        kind: 'neutral',
      };
  }
}

function renderStatusPill(status: NewsIntradayStatus) {
  const s = mapStatusDisplay(status);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${s.className}`}
    >
      {s.kind === 'win' && <CheckCircle2 className="w-3.5 h-3.5" />}
      {s.kind === 'loss' && <XCircle className="w-3.5 h-3.5" />}
      {s.kind === 'active' && <TrendingUp className="w-3.5 h-3.5" />}
      {s.kind === 'waiting' && <Clock className="w-3.5 h-3.5" />}
      <span>{s.label}</span>
    </span>
  );
}

function formatStageLabel(stage?: NewsIntradayDeskResponse['stage']): string {
  switch (stage) {
    case 'NIGHT':
      return 'Night Watchlist (15:30–08:45)';
    case 'STAGE1_DRAFT':
      return 'Stage 1 Shortlist (08:45–09:10)';
    case 'STAGE2_LOCK':
      return 'Stage 2 Pre-Open Lock (09:12–09:14)';
    case 'FALLBACK_0916':
      return '09:16 Fallback & Cleanup';
    case 'MARKET_LIVE':
      return 'Market Live (09:20–15:15)';
    case 'POST_CLOSE':
      return 'Post-Close Audit (15:15+)';
    default:
      return 'Auto-Scheduled IST';
  }
}

function computeClientQtyGuide(
  call: NewsIntradayCall,
  capitalInr: number,
  riskPct: number
): { shares: number; riskRupees: number; isHalfQty: boolean } | null {
  if (call.status === 'WATCHLIST' || call.entry === null || call.sl === null) return null;
  const riskPerShare = Math.abs(call.entry - call.sl);
  if (!Number.isFinite(riskPerShare) || riskPerShare <= 0) return null;
  const safeCap = Number.isFinite(capitalInr) && capitalInr > 0 ? capitalInr : DEFAULT_CAPITAL;
  const safeRiskPct = Math.min(
    MAX_RISK_PCT,
    Math.max(0.05, Number.isFinite(riskPct) && riskPct > 0 ? riskPct : DEFAULT_RISK_PCT)
  );
  const multiplier =
    typeof call.qtyMultiplier === 'number' && call.qtyMultiplier > 0 ? call.qtyMultiplier : 1;
  const riskBudget = safeCap * (safeRiskPct / 100) * multiplier;
  const shares = Math.max(0, Math.floor(riskBudget / riskPerShare));
  return {
    shares,
    riskRupees: Math.round(shares * riskPerShare),
    isHalfQty: multiplier < 0.99,
  };
}

function buildPortfolioSetupFromCall(call: NewsIntradayCall): NewsCatalystSetup {
  const entry = call.entry ?? call.preOpenPrice ?? call.prevClose ?? 0;
  const sl = call.sl ?? entry;
  const target = call.target ?? entry;
  return {
    id: call.id,
    symbol: call.symbol,
    companyName: call.companyName,
    exchange: call.exchange,
    sector: formatCategoryLabel(call.category),
    currency: '₹',
    currentPrice: call.exitPrice ?? call.triggerPrice ?? entry,
    prevClose: call.prevClose ?? entry,
    dayChangePct: call.gapPct ?? 0,
    asOfDate: call.tradeDate,
    newsHeadline: call.newsTitle,
    newsSource: call.newsSource,
    newsUrl: call.newsUrl || '',
    newsPublishedAt: call.newsTime,
    newsAgeHours: 0,
    catalystType:
      call.category === 'ORDER_WIN'
        ? 'Order Win'
        : call.category === 'RESULTS'
          ? 'Strong Results'
          : call.category === 'REGULATORY'
            ? 'Approval / Expansion'
            : call.category === 'BROKERAGE_GUIDANCE'
              ? 'Breakout / Upgrade'
              : call.category === 'CORPORATE_ACTION'
                ? 'Corporate Action'
                : 'Market Catalyst',
    impactStatus:
      call.status === 'PENDING' || call.status === 'TRIGGERED'
        ? 'STRONG_BUY_ACTIVE'
        : 'NO_ENTRY_EFFECT_OVER',
    impactWindowLabel: 'Intraday (09:20–15:15 IST)',
    noEntryReason: '',
    hdRating: call.score,
    passCount: 1,
    totalChecks: 1,
    entryMin: entry,
    entryMax: entry,
    stopLoss: sl,
    target1: target,
    target2: target,
    riskReward: call.rr ? `1:${call.rr.toFixed(2)}` : '—',
    holdingWindow: '1-Session Intraday (15:15 Exit)',
    expiryDays: 1,
    rationale: call.newsTitle,
    entryRule: EXECUTION_NOTE,
    exitRule: 'Hard exit at 15:15 IST if neither SL nor Target hits.',
    slLogic: 'ATR-clamped tick-rounded intraday SL',
    targetLogic: '1.6x Risk tick-rounded with Prev-Day High/Low path-clear check',
    parameters: [],
    angleScores: {
      technical: call.score,
      priceAction: call.score,
      fundamentals: call.scoreBreakdown.earningsImpact,
      news: call.score,
      safety: call.tag === 'LIQUID' ? 8 : 6,
    },
    sources: call.newsUrl
      ? [{ index: 1, title: call.newsSource, uri: call.newsUrl, domain: call.newsSource }]
      : [],
  };
}

class NewsDeskErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; errorMessage: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error in Intraday News Desk.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <div className="rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-6 text-sm text-red-900 dark:text-red-200 space-y-3">
            <div className="font-bold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Intraday News Desk display error</span>
            </div>
            <p className="text-xs opacity-90">{this.state.errorMessage}</p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-red-600 text-white hover:bg-red-700 transition-colors"
            >
              Retry View
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const NewsDeskViewInner: React.FC<NewsDeskViewProps> = ({
  remoteConfig,
  onOpenDeepResearch,
  onAddToPortfolio,
}) => {
  const [activeTab, setActiveTab] = useState<DeskTab>('morning');
  const [sortMode, setSortMode] = useState<SortMode>('rank');
  const [viewMode, setViewMode] = useState<ViewMode>('cards');
  const [selectedCall, setSelectedCall] = useState<NewsIntradayCall | null>(null);
  const [rulesModalOpen, setRulesModalOpen] = useState<boolean>(false);
  const [addedSymbol, setAddedSymbol] = useState<string | null>(null);

  const [capitalInput, setCapitalInput] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_CAPITAL_KEY);
      return saved && Number(saved) > 0 ? saved : String(DEFAULT_CAPITAL);
    } catch {
      return String(DEFAULT_CAPITAL);
    }
  });
  const [riskPctInput, setRiskPctInput] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_RISK_PCT_KEY);
      return saved && Number(saved) > 0 ? saved : String(DEFAULT_RISK_PCT);
    } catch {
      return String(DEFAULT_RISK_PCT);
    }
  });

  const [deskData, setDeskData] = useState<NewsIntradayDeskResponse | null>(null);
  const [firestoreClosedFallback, setFirestoreClosedFallback] = useState<NewsIntradayCall[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const [syncMessage, setSyncMessage] = useState<string>('');

  const apiBase = useMemo(
    () => resolveBackendApiBase(remoteConfig?.apiBaseUrl),
    [remoteConfig?.apiBaseUrl]
  );

  const parsedCapital = useMemo(() => {
    const n = Number(capitalInput);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_CAPITAL;
  }, [capitalInput]);

  const parsedRiskPct = useMemo(() => {
    const n = Number(riskPctInput);
    if (!Number.isFinite(n) || n <= 0) return DEFAULT_RISK_PCT;
    return Math.min(MAX_RISK_PCT, Math.max(0.05, n));
  }, [riskPctInput]);

  const [debouncedCapital, setDebouncedCapital] = useState<number>(parsedCapital);
  const [debouncedRiskPct, setDebouncedRiskPct] = useState<number>(parsedRiskPct);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedCapital(parsedCapital);
      setDebouncedRiskPct(parsedRiskPct);
    }, 400);
    return () => window.clearTimeout(t);
  }, [parsedCapital, parsedRiskPct]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CAPITAL_KEY, String(parsedCapital));
      localStorage.setItem(STORAGE_RISK_PCT_KEY, String(parsedRiskPct));
    } catch {
      // Ignore storage errors
    }
  }, [parsedCapital, parsedRiskPct]);

  useEffect(() => {
    const unsub = subscribeFirebaseUser((user) => {
      setFirebaseUser(user);
    });
    return unsub;
  }, []);

  const fetchDesk = useCallback(async () => {
    try {
      const url = `${apiBase}/api/news/calls?capital=${encodeURIComponent(
        String(debouncedCapital)
      )}&riskPct=${encodeURIComponent(String(debouncedRiskPct))}`;
      const res = await authFetch(url, { method: 'GET' });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || `Failed to load News Desk (${res.status})`);
      }
      const data = (await res.json()) as NewsIntradayDeskResponse;
      setDeskData(data);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load News Desk.');
    } finally {
      setLoading(false);
    }
  }, [apiBase, debouncedCapital, debouncedRiskPct]);

  useEffect(() => {
    void fetchDesk();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchDesk();
      }
    }, 60_000);
    const handleResumeSync = () => {
      if (document.visibilityState === 'visible') {
        void fetchDesk();
      }
    };
    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('online', handleResumeSync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('online', handleResumeSync);
    };
  }, [fetchDesk]);

  // Automatic 90-day Firestore mirror when signed into Google
  useEffect(() => {
    if (!firebaseUser || !firebaseUser.emailVerified || !deskData) return;
    let cancelled = false;
    const mirror = async () => {
      try {
        setSyncState('syncing');
        const allServerCalls = [...deskData.today, ...deskData.live, ...deskData.closed];
        if (allServerCalls.length > 0) {
          await syncNewsCallsToFirestore(allServerCalls);
        }
        const stored = await loadNewsCallsFromFirestore();

        // Cleanup stale unlocked WATCHLIST/DRAFT docs from past days or post-09:16 cutoff
        const activeTodayIds = new Set(deskData.today.map((c) => c.id));
        const postFallbackStage =
          deskData.stage === 'FALLBACK_0916' ||
          deskData.stage === 'MARKET_LIVE' ||
          deskData.stage === 'POST_CLOSE';
        for (const docItem of stored) {
          if (docItem.status !== 'WATCHLIST' && docItem.status !== 'DRAFT') continue;
          const isPastDay = Boolean(deskData.tradeDate && docItem.tradeDate < deskData.tradeDate);
          const isStaleToday =
            postFallbackStage &&
            docItem.tradeDate === deskData.tradeDate &&
            !activeTodayIds.has(docItem.id);
          if (isPastDay || isStaleToday) {
            await deleteUnlockedWatchlistFromFirestore(docItem.id);
          }
        }

        if (!cancelled) {
          const terminal = stored.filter((c) =>
            IS_ENTRY_ONLY_LEDGER_ENABLED
              ? c.status === 'TARGET_HIT' || c.status === 'SL_HIT' || c.status === 'CLOSED_1515'
              : c.status === 'TARGET_HIT' ||
                c.status === 'SL_HIT' ||
                c.status === 'NOT_TRIGGERED' ||
                c.status === 'MISSED_MOVE' ||
                c.status === 'CLOSED_1515'
          );
          setFirestoreClosedFallback(terminal);
          setSyncState('synced');
          setSyncMessage(`${stored.length} synced`);
        }
      } catch {
        if (!cancelled) {
          setSyncState('error');
          setSyncMessage('Sync error');
        }
      }
    };
    void mirror();
    return () => {
      cancelled = true;
    };
  }, [firebaseUser, deskData]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedCall(null);
        setRulesModalOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleFirebaseSignIn = async () => {
    try {
      setSyncState('syncing');
      await signInFirebaseWithGoogle();
    } catch {
      setSyncState('error');
      setSyncMessage('Sign-in cancelled');
    }
  };

  const handleFirebaseSignOut = async () => {
    await signOutFirebase();
    setSyncState('idle');
    setSyncMessage('');
    setFirestoreClosedFallback([]);
  };

  const handleAddToPortfolioClick = (call: NewsIntradayCall) => {
    onAddToPortfolio(buildPortfolioSetupFromCall(call));
    setAddedSymbol(call.symbol);
    setSelectedCall(null);
    setTimeout(() => setAddedSymbol(null), 2000);
  };

  const sortRows = useCallback(
    (rows: NewsIntradayCall[]): NewsIntradayCall[] => {
      const list = [...rows];
      if (sortMode === 'newest') {
        return list.sort((a, b) => Date.parse(b.newsTime) - Date.parse(a.newsTime));
      }
      return list.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (b.score !== a.score) return b.score - a.score;
        return Date.parse(b.newsTime) - Date.parse(a.newsTime);
      });
    },
    [sortMode]
  );

  const morningRows = useMemo(
    () => sortRows(deskData?.today ?? []),
    [deskData?.today, sortRows]
  );

  const liveRows = useMemo(
    () => sortRows(deskData?.live ?? []),
    [deskData?.live, sortRows]
  );

  const closedRows = useMemo(() => {
    const byId = new Map<string, NewsIntradayCall>();
    for (const c of firestoreClosedFallback) byId.set(c.id, c);
    for (const c of deskData?.closed ?? []) byId.set(c.id, c);
    const merged = Array.from(byId.values());
    if (sortMode === 'newest') {
      return merged.sort((a, b) => Date.parse(b.newsTime) - Date.parse(a.newsTime));
    }
    return merged.sort((a, b) => {
      if (a.tradeDate !== b.tradeDate) return b.tradeDate.localeCompare(a.tradeDate);
      return Date.parse(b.newsTime) - Date.parse(a.newsTime);
    });
  }, [deskData?.closed, firestoreClosedFallback, sortMode]);

  const waitRows = useMemo(() => deskData?.waitList ?? [], [deskData?.waitList]);

  const activeRows =
    activeTab === 'morning' ? morningRows : activeTab === 'live' ? liveRows : closedRows;

  const metrics = useMemo(() => {
    const serverClosedCount = deskData?.closed?.length ?? 0;
    if (!deskData?.metrics || closedRows.length <= serverClosedCount) {
      return deskData?.metrics;
    }
    const decidedRows = closedRows.filter(
      (c) =>
        c.status === 'TARGET_HIT' || c.status === 'SL_HIT' || c.status === 'CLOSED_1515'
    );
    const decidedTrades = decidedRows.length;
    const wins = decidedRows.filter(
      (c) => c.status === 'TARGET_HIT' || (c.status === 'CLOSED_1515' && (c.netR ?? 0) > 0)
    ).length;
    const losses = decidedRows.filter(
      (c) => c.status === 'SL_HIT' || (c.status === 'CLOSED_1515' && (c.netR ?? 0) <= 0)
    ).length;
    const netR = decidedRows.reduce(
      (sum, c) => sum + (typeof c.netR === 'number' && Number.isFinite(c.netR) ? c.netR : 0),
      0
    );
    const avgR = decidedTrades > 0 ? netR / decidedTrades : 0;
    const rrRows = decidedRows.filter((c) => typeof c.rr === 'number' && c.rr > 0);
    const avgRR =
      rrRows.length > 0
        ? rrRows.reduce((s, c) => s + Number(c.rr || 0), 0) / rrRows.length
        : null;
    const breakEvenWinRate =
      avgRR !== null && avgRR > 0
        ? ((1 + NEWS_DESK_CONFIG.COST_R) / (1 + avgRR)) * 100
        : null;
    const winRate =
      decidedTrades >= NEWS_DESK_CONFIG.MIN_WINRATE_SAMPLE_SIZE
        ? (wins / decidedTrades) * 100
        : null;
    return {
      ...deskData.metrics,
      totalClosed: closedRows.length,
      decidedTrades,
      wins,
      losses,
      winRate,
      netR,
      avgR,
      avgRR,
      breakEvenWinRate,
    };
  }, [deskData?.metrics, deskData?.closed?.length, closedRows]);

  const stopForToday = Boolean(deskData?.dayRisk?.stopForToday);
  const regime = deskData?.marketRegime;

  const renderCallCard = (call: NewsIntradayCall) => {
    const isWatchlist = call.status === 'WATCHLIST';
    const isTerminal =
      call.status === 'TARGET_HIT' ||
      call.status === 'SL_HIT' ||
      call.status === 'NOT_TRIGGERED' ||
      call.status === 'MISSED_MOVE' ||
      call.status === 'CLOSED_1515';
    const impact = formatImpactTag(call.impactTag);
    const qty = computeClientQtyGuide(call, parsedCapital, parsedRiskPct);
    const hasLiveLtp = !isTerminal && typeof call.liveLtp === 'number' && call.liveLtp > 0;
    const stockCmp =
      (typeof call.liveLtp === 'number' && call.liveLtp > 0 ? call.liveLtp : null) ??
      (typeof call.prevClose === 'number' && call.prevClose > 0 ? call.prevClose : null);
    const displayPrice =
      isTerminal && typeof call.exitPrice === 'number' && call.exitPrice > 0
        ? call.exitPrice
        : isWatchlist
          ? stockCmp
          : hasLiveLtp
            ? call.liveLtp!
            : call.triggerPrice ?? call.entry ?? call.preOpenPrice ?? stockCmp;
    const isPositiveNetR = typeof call.netR === 'number' && call.netR >= 0;
    const simpleNewsPoint = buildSimpleNewsSummaryHinglish(call);

    return (
      <article
        key={call.id}
        className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:border-blue-400/80 dark:hover:border-blue-700 transition-all p-4 flex flex-col justify-between gap-3 shadow-2xs"
      >
        {/* Clickable Stock Header — Exact Long Term Card Rhythm */}
        <button
          type="button"
          onClick={() => setSelectedCall(call)}
          className="w-full text-left space-y-2.5 group focus-visible:outline-2 focus-visible:outline-blue-600 rounded-xl"
        >
          {/* Row 1: Rank + Stock Symbol + Side + Status Left | Real Stock Price Right */}
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                {!isTerminal && (
                  <span
                    className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${
                      isWatchlist
                        ? 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        : call.rank === 1
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-900 dark:bg-slate-700 text-white'
                    }`}
                  >
                    {isWatchlist
                      ? 'WATCHLIST'
                      : call.rank === 1
                        ? '#1 Top Pick'
                        : `#${call.rank}`}
                  </span>
                )}
                <h2 className="text-[19px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                  {call.symbol}
                </h2>
                <span
                  className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-extrabold ${
                    call.side === 'BUY'
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                      : 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900'
                  }`}
                >
                  {call.side === 'SELL' ? 'SELL (F&O)' : 'BUY'}
                </span>
                {!isWatchlist && renderStatusPill(call.status)}
              </div>

              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate">
                {call.companyName} · {call.exchange} · {formatCategoryLabel(call.category)}
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                  Score {call.score.toFixed(1)}/10
                </span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span
                  className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold ${impact.className}`}
                >
                  {impact.label}
                </span>
                {call.tag === 'LOW LIQUIDITY' && (
                  <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900">
                    LOW LIQUIDITY
                  </span>
                )}
              </div>
            </div>

            <div className="text-right shrink-0">
              <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500">
                {isWatchlist ? 'Stock Price' : isTerminal ? 'Exit' : hasLiveLtp ? 'Live LTP' : 'Entry'}
              </div>
              <div className="text-[18px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display tabular-nums leading-tight">
                {displayPrice !== null ? formatInr(displayPrice) : 'DATA NOT AVAILABLE'}
              </div>
              {isTerminal && typeof call.netR === 'number' ? (
                <div
                  className={`mt-0.5 inline-flex items-center justify-end gap-0.5 text-xs font-bold tabular-nums ${
                    isPositiveNetR
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {isPositiveNetR ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : (
                    <TrendingDown className="w-3.5 h-3.5" />
                  )}
                  <span>{formatSignedR(call.netR)}</span>
                </div>
              ) : (
                <div className="mt-0.5 text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                  {call.rr ? `R:R 1:${call.rr.toFixed(2)}` : call.tradeDate}
                </div>
              )}
            </div>
          </div>

          {/* Row 2: Blue IST News Time & Filter Time Strip */}
          <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/50 px-3 py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>News: {formatIstDateTime(call.newsTime)}</span>
            </div>
            <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
              Filtered:{' '}
              <span className="text-slate-900 dark:text-white font-bold">
                {formatIstShortTime(call.filterTime)}
              </span>
            </div>
          </div>

          {/* Row 3: Simple Hinglish Main Point + Original Headline & Source */}
          <div className="space-y-1">
            <p className="text-[13px] font-semibold text-slate-900 dark:text-white leading-snug">
              {simpleNewsPoint}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1 leading-snug">
              {call.newsTitle} · <span className="font-medium">{call.newsSource}</span>
            </p>
          </div>
        </button>

        {/* Compact 2x2 Levels Box — 1-Entry / 1-SL / 1-Target / Qty Guide (Pending when WATCHLIST) */}
        <div className="rounded-xl bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
          <div className="px-2.5 py-2">
            <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
              Exact Entry
            </div>
            <div className="mt-0.5 text-[12.5px] font-bold text-blue-700 dark:text-blue-400 tabular-nums whitespace-nowrap">
              {isWatchlist ? 'Pending' : formatInr(call.entry)}
            </div>
          </div>

          <div className="px-2.5 py-2">
            <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
              Stoploss (SL)
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
              <span className="text-[12.5px] font-bold text-red-600 dark:text-red-400">
                {isWatchlist ? 'Pending' : formatInr(call.sl)}
              </span>
              {!isWatchlist && (
                <span className="text-[10.5px] font-semibold text-red-500/85 dark:text-red-400/80">
                  {formatPctDiff(call.entry, call.sl)}
                </span>
              )}
            </div>
          </div>

          <div className="px-2.5 py-2">
            <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between gap-1">
              <span>Target</span>
              {!isWatchlist && call.rr && (
                <span className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                  R:R 1:{call.rr.toFixed(2)}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums whitespace-nowrap">
              <span className="text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400">
                {isWatchlist ? 'Pending' : formatInr(call.target)}
              </span>
              {!isWatchlist && (
                <span className="text-[10.5px] font-semibold text-emerald-600/85 dark:text-emerald-400/80">
                  {formatPctDiff(call.entry, call.target)}
                </span>
              )}
            </div>
          </div>

          <div className="px-2.5 py-2">
            <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 flex items-center justify-between gap-1">
              <span>Qty Guide</span>
              {qty?.isHalfQty && (
                <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400">
                  ½ Qty
                </span>
              )}
            </div>
            <div className="mt-0.5 text-[12.5px] font-bold text-slate-900 dark:text-slate-100 tabular-nums whitespace-nowrap">
              {isWatchlist
                ? 'Pending'
                : qty
                  ? `${qty.shares} sh (₹${qty.riskRupees.toLocaleString('en-IN')})`
                  : '—'}
            </div>
          </div>
        </div>

        {/* Single Execution / 09:12 Lock Note or Outcome Strip */}
        {isTerminal ? (
          <div
            className={`rounded-xl px-2.5 py-2 text-[11.5px] font-medium leading-snug border ${
              call.status === 'TARGET_HIT'
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                : call.status === 'SL_HIT'
                  ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
                  : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <strong>{mapStatusDisplay(call.status).label}:</strong>{' '}
            {call.statusReason ||
              (typeof call.netR === 'number'
                ? `Net ${formatSignedR(call.netR)} (after 0.1R cost)`
                : 'Session completed.')}
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2 text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
            {isWatchlist
              ? 'Pre-open price ke baad 09:12 IST par levels lock honge.'
              : IS_WATCHLIST_VISIBLE_ENABLED
                ? getLifecycleCardGuidanceTextV2({
                    call,
                    serverMinutesIst: deskData?.serverMinutesIst ?? 0,
                  }) || EXECUTION_NOTE
                : EXECUTION_NOTE}
          </div>
        )}

        {/* Single-Row Clean Action Footer — Exact Long Term Footer */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setSelectedCall(call)}
            className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-xl bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold transition-colors"
          >
            <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Details</span>
            <ChevronRight className="w-3.5 h-3.5 opacity-70" />
          </button>

          <div className="flex items-center gap-2">
            {toSafeHttpUrl(call.newsUrl) && (
              <a
                href={toSafeHttpUrl(call.newsUrl) || undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>News</span>
              </a>
            )}
            {!isTerminal && !isWatchlist && call.side === 'BUY' ? (
              <button
                type="button"
                onClick={() => handleAddToPortfolioClick(call)}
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
                    <span>Track</span>
                  </>
                )}
              </button>
            ) : !isTerminal && !isWatchlist && call.side === 'SELL' ? (
              <span
                title="Intraday F&O Short position — delivery Portfolio tracker me add nahi kiya jata"
                className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-[11px] font-semibold text-red-700 dark:text-red-300 shrink-0"
              >
                F&amp;O Short
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onOpenDeepResearch(call.symbol)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[34px] px-1"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Deep Check</span>
              </button>
            )}
          </div>
        </div>
      </article>
    );
  };

  if (IS_UI_V2_ENABLED) {
    return (
      <>
        <NewsDeskUiV2
          deskData={deskData}
          loading={loading}
          errorMsg={errorMsg}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          sortMode={sortMode}
          onToggleSort={() => setSortMode((m) => (m === 'rank' ? 'newest' : 'rank'))}
          morningRows={morningRows}
          liveRows={liveRows}
          closedRows={closedRows}
          waitRows={waitRows}
          activeRows={activeRows}
          stopForToday={stopForToday}
          showPipelineStatus={IS_PIPELINE_STATUS_PANEL_ENABLED}
          showWaitTab={IS_WAIT_LIST_1DAY_ENABLED}
          showWatchlistGuidance={IS_WATCHLIST_VISIBLE_ENABLED}
          capitalInput={capitalInput}
          onCapitalChange={setCapitalInput}
          riskPctInput={riskPctInput}
          onRiskPctChange={(raw) => {
            const num = Number(raw);
            if (raw === '' || (Number.isFinite(num) && num <= MAX_RISK_PCT)) {
              setRiskPctInput(raw);
            } else if (Number.isFinite(num) && num > MAX_RISK_PCT) {
              setRiskPctInput(String(MAX_RISK_PCT));
            }
          }}
          computeQtyGuide={(call) => computeClientQtyGuide(call, parsedCapital, parsedRiskPct)}
          selectedCall={selectedCall}
          onSelectCall={setSelectedCall}
          addedSymbol={addedSymbol}
          firebaseUser={firebaseUser}
          syncState={syncState}
          syncMessage={syncMessage}
          onFirebaseSignIn={handleFirebaseSignIn}
          onFirebaseSignOut={handleFirebaseSignOut}
          onDownloadRulesPdf={handleDownloadNewsDeskRulesPdf}
          onOpenRulesModal={() => setRulesModalOpen(true)}
          onOpenDeepResearch={onOpenDeepResearch}
          onAddToPortfolioClick={handleAddToPortfolioClick}
        />

        {rulesModalOpen && (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Intraday News Desk Master Spec v3.1.1 Rules"
          >
            <button
              type="button"
              aria-label="Close rules"
              onClick={() => setRulesModalOpen(false)}
              className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 backdrop-blur-[2px]"
            />
            <div className="relative z-10 w-full max-w-xl max-h-[88vh] rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
              <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0E1420]">
                <h3 className="text-[16px] font-bold text-slate-900 dark:text-white font-display">
                  Intraday News Desk Rules
                </h3>
                <button
                  type="button"
                  onClick={() => setRulesModalOpen(false)}
                  aria-label="Close rules modal"
                  className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 text-[14px] text-slate-700 dark:text-slate-200 leading-relaxed">
                {(() => {
                  const fmtMin = (m: number) =>
                    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
                  return (
                    <>
                      <p>
                        Morning lock window: {fmtMin(NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN)}–
                        {fmtMin(NEWS_DESK_CONFIG.STAGE2_LOCK_END_MIN)} (fallback{' '}
                        {fmtMin(NEWS_DESK_CONFIG.FALLBACK_LOCK_MIN)}). Entry window{' '}
                        {fmtMin(NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN)}–
                        {fmtMin(NEWS_DESK_CONFIG.ENTRY_WINDOW_END_MIN)}, hard exit{' '}
                        {fmtMin(NEWS_DESK_CONFIG.HARD_EXIT_MIN)} IST.
                      </p>
                      <p>
                        Live News window: {fmtMin(NEWS_DESK_CONFIG.LIVE_ENTRY_START_MIN)}–
                        {fmtMin(NEWS_DESK_CONFIG.LIVE_ENTRY_END_MIN)} (max{' '}
                        {NEWS_DESK_CONFIG.LIVE_MAX_DAILY_CALLS} per day). Stop For Today at{' '}
                        {NEWS_DESK_CONFIG.DAY_MAX_SL_HITS} SL hits, ≤{' '}
                        {NEWS_DESK_CONFIG.DAY_MAX_LOSS_R}R, or ≤{' '}
                        {NEWS_DESK_CONFIG.DAY_MAX_LOSS_CAPITAL_PCT}% capital.
                      </p>
                    </>
                  );
                })()}
              </div>
              <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0E1420]">
                <button
                  type="button"
                  onClick={handleDownloadNewsDeskRulesPdf}
                  className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-[14px] font-bold"
                >
                  <FileDown className="w-4 h-4" />
                  <span>Rules PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRulesModalOpen(false)}
                  className="min-h-[44px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-[14px] font-bold text-slate-700 dark:text-slate-200"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4">
      {/* Header & Controls Card — Exact Long Term Elevated Design */}
      <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3.5 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              Intraday News Desk
            </h1>
            <button
              type="button"
              onClick={() => setRulesModalOpen(true)}
              aria-label="Intraday News Desk Rules"
              title="Master Spec v3.1.1 Rules & Windows"
              className="w-7 h-7 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:border-blue-300 dark:hover:border-blue-700 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 flex items-center justify-center transition-colors shrink-0"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-[#0B0F17] px-3 py-1.5 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200">
              Nifty 500 · INR
            </span>
          </div>
        </div>

        {/* 4-Tile KPI Strip — Exact Long Term Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Morning Intraday
            </div>
            <div className="mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400">
              {morningRows.length} / 10
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Live News (09:30–14:30)
            </div>
            <div className="mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white">
              {liveRows.length} / 2
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Win Rate (90d)
            </div>
            <div
              className={`mt-0.5 text-sm sm:text-base font-extrabold font-display tabular-nums ${
                metrics?.winRate === null || metrics?.winRate === undefined
                  ? 'text-slate-500 dark:text-slate-400'
                  : metrics.winRate >= 55
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {metrics?.winRate !== null && metrics?.winRate !== undefined
                ? `${metrics.winRate.toFixed(1)}%`
                : 'Insufficient data'}
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Net R · Break-even
            </div>
            <div className="mt-0.5 text-sm sm:text-base font-extrabold font-display tabular-nums flex items-center gap-1.5">
              <span
                className={
                  (metrics?.netR ?? 0) >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }
              >
                {formatSignedR(metrics?.netR ?? 0)}
              </span>
              <span className="text-slate-400 text-xs font-normal">
                ·{' '}
                {metrics?.breakEvenWinRate !== null && metrics?.breakEvenWinRate !== undefined
                  ? `BE ${metrics.breakEvenWinRate.toFixed(0)}%`
                  : `${closedRows.length} Closed`}
              </span>
            </div>
          </div>
        </div>

        {/* Market Regime + Capital / Risk / Sync / Rules PDF Row */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 min-w-0">
            <ShieldCheck
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                regime?.buyBlocked
                  ? 'text-red-600 dark:text-red-400'
                  : regime?.sellHalfQty
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
              }`}
            />
            <span className="leading-snug">
              {regime?.note || 'Nifty gap aur India VIX regime pre-open par check hota hai.'}
              {typeof regime?.niftyGapPct === 'number' && (
                <span className="ml-1.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  Nifty {regime.niftyGapPct >= 0 ? '+' : ''}
                  {regime.niftyGapPct.toFixed(2)}%
                </span>
              )}
              {typeof regime?.indiaVix === 'number' && (
                <span className="ml-1.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  · VIX {regime.indiaVix.toFixed(1)}
                </span>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300">
              <span>Cap ₹</span>
              <input
                type="number"
                min={1000}
                step={5000}
                value={capitalInput}
                onChange={(e) => setCapitalInput(e.target.value)}
                aria-label="Trading Capital in INR"
                className="w-20 bg-transparent font-mono font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none"
              />
            </label>

            <label className="inline-flex items-center gap-1.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300">
              <span>Risk %</span>
              <input
                type="number"
                min={0.1}
                max={1.0}
                step={0.1}
                value={riskPctInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  const num = Number(raw);
                  if (raw === '' || (Number.isFinite(num) && num <= MAX_RISK_PCT)) {
                    setRiskPctInput(raw);
                  } else if (Number.isFinite(num) && num > MAX_RISK_PCT) {
                    setRiskPctInput(String(MAX_RISK_PCT));
                  }
                }}
                aria-label="Risk Percentage per Trade"
                className="w-12 bg-transparent font-mono font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none"
              />
            </label>

            {firebaseUser ? (
              <div className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                <Cloud className="w-3.5 h-3.5 shrink-0" />
                <span>{syncState === 'syncing' ? 'Syncing...' : syncMessage || '90d Cloud'}</span>
                <button
                  type="button"
                  onClick={handleFirebaseSignOut}
                  title="Disconnect 90d Firestore Sync"
                  className="p-0.5 rounded hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                >
                  <LogOut className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleFirebaseSignIn}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
              >
                <CloudOff className="w-3.5 h-3.5" />
                <span>Sync 90d</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleDownloadNewsDeskRulesPdf}
              className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
            >
              <FileDown className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Rules PDF</span>
            </button>
          </div>
        </div>

        {/* Auto-Schedule IST & Lock Guarantee Strip — Exact Long Term Strip */}
        <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <Clock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>
              {formatStageLabel(deskData?.stage)}
              {deskData?.tradeDate ? ` · Trade Date ${deskData.tradeDate}` : ''}
              {deskData?.serverTimeIst ? ` · ${deskData.serverTimeIst}` : ''}
            </span>
          </span>
          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
            1 Entry · 1 SL · 1 Target · 15:15 Exit · Suggested max 3–{NEWS_DESK_CONFIG.SUGGESTED_MAX_DAILY_TRADES} trades/day
          </span>
        </div>

        {/* STOP FOR TODAY Risk Guard Banner (hidden on 0 decided trades today) */}
        {stopForToday && (
          <div
            role="alert"
            className="rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-300 dark:border-red-800 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-red-900 dark:text-red-100"
          >
            <div className="flex items-center gap-2 font-bold">
              <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
              <span>STOP FOR TODAY</span>
              <span className="font-normal">
                — {deskData?.dayRisk?.stopReason || 'Daily drawdown or SL limit reached.'}
              </span>
            </div>
            <span className="font-mono font-bold tabular-nums">
              SL {deskData?.dayRisk?.todaySlHits ?? 0}/{NEWS_DESK_CONFIG.DAY_MAX_SL_HITS} · Net{' '}
              {formatSignedR(deskData?.dayRisk?.todayNetR)}
              {typeof deskData?.dayRisk?.todayNetCapitalPct === 'number'
                ? (() => {
                    const pct =
                      Math.abs(deskData.dayRisk.todayNetCapitalPct) < 0.005
                        ? 0
                        : deskData.dayRisk.todayNetCapitalPct;
                    return ` (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)`;
                  })()
                : ''}
            </span>
          </div>
        )}

        {/* PART 1c: PIPELINE STATUS Panel (strictly behind VITE_PIPELINE_STATUS_PANEL_ENABLED, default OFF) */}
        {IS_PIPELINE_STATUS_PANEL_ENABLED && (
          <NewsPipelineStatusPanel status={deskData?.pipelineStatus} />
        )}

        {errorMsg && (
          <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* 3 Sub-Tabs ONLY + Sort & Cards/Table Switcher (ZERO Manual Scan/Recheck Buttons) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
          <div
            role="tablist"
            aria-label="Intraday News Desk sections"
            className="flex flex-wrap items-center gap-2"
          >
            {(
              [
                { id: 'morning', label: `Morning Intraday (${morningRows.length})` },
                { id: 'live', label: `Live News (${liveRows.length})` },
                { id: 'closed', label: `Closed 90d (${closedRows.length})` },
                ...(IS_WAIT_LIST_1DAY_ENABLED
                  ? [
                      {
                        id: 'wait' as DeskTab,
                        label: `${WAIT_LIST_UI_CONTRACT.tabLabel} (${waitRows.length})`,
                      },
                    ]
                  : []),
              ] as Array<{ id: DeskTab; label: string }>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-slate-900 dark:bg-blue-700 text-white'
                      : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSortMode((m) => (m === 'rank' ? 'newest' : 'rank'))}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              <span>{sortMode === 'rank' ? 'Sort: Rank' : 'Sort: Newest'}</span>
            </button>

            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                aria-label="Card view"
                title="Long Term Style Cards"
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  viewMode === 'cards'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Cards</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-label="Table view"
                title="Compact Desk Table"
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  viewMode === 'table'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <TableIcon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Table</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Closed 90-Day Ledger 4-Metric Bar (Exact Section 11 Metrics) */}
      {activeTab === 'closed' && (
        <section className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3.5 py-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Net R (after 0.1R cost)
            </div>
            <div
              className={`mt-1 text-lg font-extrabold font-display tabular-nums ${
                (metrics?.netR ?? 0) >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {formatSignedR(metrics?.netR ?? 0)}
            </div>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3.5 py-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Avg R / Trade
            </div>
            <div className="mt-1 text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white">
              {metrics?.avgR !== null && metrics?.avgR !== undefined
                ? formatSignedR(metrics.avgR)
                : '—'}
            </div>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3.5 py-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Win Rate ({metrics?.decidedCount ?? 0} decided)
            </div>
            <div className="mt-1 text-base sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white">
              {metrics?.winRate !== null && metrics?.winRate !== undefined
                ? `${metrics.winRate.toFixed(1)}%`
                : 'Insufficient data'}
            </div>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3.5 py-3">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Break-even Win Rate
            </div>
            <div className="mt-1 text-lg font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400">
              {metrics?.breakEvenWinRate !== null && metrics?.breakEvenWinRate !== undefined
                ? `${metrics.breakEvenWinRate.toFixed(1)}%`
                : '—'}
            </div>
          </div>
        </section>
      )}

      {/* Main Content Area — Long Term 2-Column Cards (default) or Optional Desk Table */}
      {IS_WAIT_LIST_1DAY_ENABLED && activeTab === 'wait' ? (
        <NewsWaitListPanel items={waitRows} onOpenDeepResearch={onOpenDeepResearch} />
      ) : loading && !deskData ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <Loader2 className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
          <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
            Intraday News Desk load ho raha hai...
          </p>
        </div>
      ) : activeRows.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-1.5">
          <div className="text-base font-semibold text-slate-900 dark:text-white">
            {activeTab === 'morning'
              ? 'Abhi koi Morning Intraday call nahi hai'
              : activeTab === 'live'
                ? 'Abhi koi Live News (09:30–14:30) call nahi hai'
                : 'Abhi 90-Day Ledger me koi Closed call nahi hai'}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {activeTab === 'morning'
              ? 'Night ingest (15:30–08:45 IST) par verified NSE/BSE filings WATCHLIST me aati hain aur 09:12–09:14 par equilibrium pre-open price se lock hoti hain.'
              : activeTab === 'live'
                ? 'Sirf 09:30–14:30 IST ke beech verified breaking news (max 2/day, Morning list ke bahar) yahan aati hai.'
                : 'Target hit, SL hit, 15:15 hard exit ya unfilled calls automatically 90 din tak yahan record hote hain.'}
          </p>
        </div>
      ) : viewMode === 'cards' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {activeRows.map((call) => renderCallCard(call))}
        </div>
      ) : (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            {activeTab !== 'closed' ? (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-[#0B0F17] border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    <th className="py-2.5 px-3">News Time</th>
                    <th className="py-2.5 px-3">Filter Time</th>
                    <th className="py-2.5 px-2.5">Rank</th>
                    <th className="py-2.5 px-3">Stock</th>
                    <th className="py-2.5 px-2.5">Side</th>
                    <th className="py-2.5 px-3 min-w-[210px]">Verified News (Source)</th>
                    <th className="py-2.5 px-2.5 text-right">Score</th>
                    <th className="py-2.5 px-2.5">Impact Tag</th>
                    <th className="py-2.5 px-2.5 text-right">Entry</th>
                    <th className="py-2.5 px-2.5 text-right">SL</th>
                    <th className="py-2.5 px-2.5 text-right">Target</th>
                    <th className="py-2.5 px-2.5 text-right">R:R</th>
                    <th className="py-2.5 px-2.5 text-right">Qty Guide</th>
                    <th className="py-2.5 px-2.5">Tag</th>
                    <th className="py-2.5 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {activeRows.map((call) => {
                    const isWatchlist = call.status === 'WATCHLIST';
                    const impact = formatImpactTag(call.impactTag);
                    const qty = computeClientQtyGuide(call, parsedCapital, parsedRiskPct);
                    return (
                      <tr
                        key={call.id}
                        onClick={() => setSelectedCall(call)}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-3 font-mono whitespace-nowrap text-slate-600 dark:text-slate-300 tabular-nums">
                          {formatIstDateTime(call.newsTime)}
                        </td>
                        <td className="py-2.5 px-3 font-mono whitespace-nowrap text-slate-500 dark:text-slate-400 tabular-nums">
                          {formatIstShortTime(call.filterTime)}
                        </td>
                        <td className="py-2.5 px-2.5 font-mono font-bold tabular-nums">
                          {isWatchlist ? 'WL' : `#${call.rank}`}
                        </td>
                        <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          {call.symbol}
                        </td>
                        <td className="py-2.5 px-2.5 font-bold whitespace-nowrap">
                          <span
                            className={
                              call.side === 'BUY'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }
                          >
                            {call.side}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 dark:text-slate-200 max-w-[280px]">
                          <div className="line-clamp-2 font-semibold text-slate-900 dark:text-white">
                            {buildSimpleNewsSummaryHinglish(call)}
                          </div>
                          <div className="text-[10.5px] text-slate-400 truncate">
                            {call.newsSource}
                            {(call.liveLtp ?? call.prevClose)
                              ? ` · CMP ${formatInr(call.liveLtp ?? call.prevClose)}`
                              : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono font-bold tabular-nums">
                          {call.score.toFixed(1)}
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${impact.className}`}>
                            {impact.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono font-bold text-blue-700 dark:text-blue-400 whitespace-nowrap tabular-nums">
                          {isWatchlist ? '—' : formatInr(call.entry)}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono font-bold text-red-600 dark:text-red-400 whitespace-nowrap tabular-nums">
                          {isWatchlist ? '—' : formatInr(call.sl)}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap tabular-nums">
                          {isWatchlist ? '—' : formatInr(call.target)}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          {isWatchlist || !call.rr ? '—' : `1:${call.rr.toFixed(2)}`}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          {isWatchlist ? '—' : qty ? `${qty.shares} sh` : '—'}
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap text-[10.5px] font-semibold">
                          {call.tag}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {renderStatusPill(call.status)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-[#0B0F17] border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Stock</th>
                    <th className="py-2.5 px-2.5">Side</th>
                    <th className="py-2.5 px-3 min-w-[210px]">Verified News (Source)</th>
                    <th className="py-2.5 px-2.5 text-right">Score</th>
                    <th className="py-2.5 px-2.5 text-right">Entry</th>
                    <th className="py-2.5 px-2.5 text-right">SL</th>
                    <th className="py-2.5 px-2.5 text-right">Target</th>
                    <th className="py-2.5 px-2.5 text-right">R:R</th>
                    <th className="py-2.5 px-2.5">Tag</th>
                    <th className="py-2.5 px-3">Final Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {closedRows.map((call) => (
                    <tr
                      key={call.id}
                      onClick={() => setSelectedCall(call)}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap tabular-nums">
                        {call.tradeDate}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {call.symbol}
                      </td>
                      <td className="py-2.5 px-2.5 font-bold whitespace-nowrap">
                        <span
                          className={
                            call.side === 'BUY'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }
                        >
                          {call.side}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 dark:text-slate-200 max-w-[260px]">
                        <div className="line-clamp-2 font-medium">{call.newsTitle}</div>
                        <div className="text-[10.5px] text-slate-400">{call.newsSource}</div>
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono font-bold tabular-nums">
                        {call.score.toFixed(1)}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {formatInr(call.entry)}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono text-red-600 dark:text-red-400 tabular-nums whitespace-nowrap">
                        {formatInr(call.sl)}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                        {formatInr(call.target)}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {call.rr ? `1:${call.rr.toFixed(2)}` : '—'}
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap text-[10.5px] font-semibold">
                        {call.tag}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {renderStatusPill(call.status)}
                          {typeof call.netR === 'number' && (
                            <span
                              className={`font-mono font-bold tabular-nums ${
                                call.netR >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {formatSignedR(call.netR)}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Mandatory Disclaimer Footer */}
      <footer className="pt-2 pb-4 text-center text-xs text-slate-500 dark:text-slate-400">
        Educational research only, SEBI registered advisory nahi.
      </footer>

      {/* Call Details Modal — Exact Long Term Modal Design */}
      {selectedCall && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedCall.symbol} Intraday News Details`}
        >
          <button
            type="button"
            aria-label="Close details"
            onClick={() => setSelectedCall(null)}
            className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 backdrop-blur-[2px]"
          />
          <div className="relative z-10 w-full max-w-2xl max-h-[90vh] rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-[#0E1420]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-extrabold text-slate-900 dark:text-white font-display">
                    {selectedCall.symbol}
                  </h3>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                      selectedCall.side === 'BUY'
                        ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                        : 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300'
                    }`}
                  >
                    {selectedCall.side === 'SELL' ? 'SELL (F&O)' : 'BUY'}
                  </span>
                  {renderStatusPill(selectedCall.status)}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {selectedCall.companyName} · {selectedCall.exchange} ·{' '}
                  {formatCategoryLabel(selectedCall.category)} · Trade Date {selectedCall.tradeDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCall(null)}
                aria-label="Close modal"
                className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 text-xs">
              {/* Verified News Card */}
              <div className="rounded-xl bg-blue-50/60 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/50 p-3.5 space-y-2">
                <div className="font-bold text-slate-900 dark:text-white text-sm leading-snug">
                  {selectedCall.newsTitle}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                  <span>Source: {selectedCall.newsSource}</span>
                  <span>·</span>
                  <span>News Time: {formatIstDateTime(selectedCall.newsTime)}</span>
                  <span>·</span>
                  <span>Filtered: {formatIstDateTime(selectedCall.filterTime)}</span>
                </div>
                {toSafeHttpUrl(selectedCall.newsUrl) && (
                  <a
                    href={toSafeHttpUrl(selectedCall.newsUrl) || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                  >
                    <span>Open Original Filing / News Source</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>

              {/* Simple Hinglish Point + Stock Price + Locked Levels */}
              <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900/60 p-3.5 space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                  News Ka Main Point (Aasan Bhasha)
                </div>
                <div className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                  {buildSimpleNewsSummaryHinglish(selectedCall)}
                </div>
              </div>

              {/* Locked Levels 4-Box Grid (Pending when WATCHLIST) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Exact Entry</div>
                  <div className="mt-0.5 text-sm font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                    {selectedCall.status === 'WATCHLIST'
                      ? 'Pending'
                      : formatInr(selectedCall.entry)}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Stoploss (SL)</div>
                  <div className="mt-0.5 text-sm font-extrabold text-red-600 dark:text-red-400 tabular-nums">
                    {selectedCall.status === 'WATCHLIST'
                      ? 'Pending'
                      : formatInr(selectedCall.sl)}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Target</div>
                  <div className="mt-0.5 text-sm font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {selectedCall.status === 'WATCHLIST'
                      ? 'Pending'
                      : formatInr(selectedCall.target)}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {selectedCall.status === 'WATCHLIST' ? 'Stock Price' : 'Real R:R'}
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
                    {selectedCall.status === 'WATCHLIST'
                      ? (selectedCall.liveLtp ?? selectedCall.prevClose)
                        ? formatInr(selectedCall.liveLtp ?? selectedCall.prevClose)
                        : 'DATA NOT AVAILABLE'
                      : selectedCall.rr
                        ? `1:${selectedCall.rr.toFixed(2)}`
                        : 'Pending'}
                  </div>
                </div>
              </div>
              {selectedCall.status === 'WATCHLIST' && (
                <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/60 px-3 py-2 text-xs font-semibold text-amber-950 dark:text-amber-200">
                  Pre-open price ke baad 09:12 IST par Entry, SL &amp; Target lock honge.
                </div>
              )}

              {/* 0-10 Score Breakdown */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
                <div className="flex items-center justify-between font-bold text-slate-900 dark:text-white">
                  <span>Catalyst Score Breakdown</span>
                  <span className="text-blue-700 dark:text-blue-400 tabular-nums">
                    {selectedCall.score.toFixed(1)} / 10.0
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                  <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] p-2">
                    <div className="text-[10.5px] text-slate-500">Freshness (2.5)</div>
                    <div className="font-bold text-slate-900 dark:text-white">
                      {selectedCall.scoreBreakdown.freshness.toFixed(1)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] p-2">
                    <div className="text-[10.5px] text-slate-500">Surprise (2.5)</div>
                    <div className="font-bold text-slate-900 dark:text-white">
                      {selectedCall.scoreBreakdown.surprise.toFixed(1)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] p-2">
                    <div className="text-[10.5px] text-slate-500">Earnings (3.0)</div>
                    <div className="font-bold text-slate-900 dark:text-white">
                      {selectedCall.scoreBreakdown.earningsImpact.toFixed(1)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] p-2">
                    <div className="text-[10.5px] text-slate-500">Sector (2.0)</div>
                    <div className="font-bold text-slate-900 dark:text-white">
                      {selectedCall.scoreBreakdown.sectorTailwind.toFixed(1)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Quant Audit Snapshot */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-1.5">
                <div className="font-bold text-slate-900 dark:text-white">
                  Safety &amp; Priced-In Guard Audit
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                  <div>ATR(14): {formatInr(selectedCall.atr14)}</div>
                  <div>Prev Close: {formatInr(selectedCall.prevClose)}</div>
                  <div>Pre-Open: {formatInr(selectedCall.preOpenPrice)}</div>
                  <div>
                    Gap %:{' '}
                    {typeof selectedCall.gapPct === 'number'
                      ? `${selectedCall.gapPct >= 0 ? '+' : ''}${selectedCall.gapPct.toFixed(2)}%`
                      : '—'}
                  </div>
                  <div>
                    10d Move:{' '}
                    {typeof selectedCall.tenDayMoveAtr === 'number'
                      ? `${selectedCall.tenDayMoveAtr.toFixed(2)}× ATR`
                      : '—'}
                  </div>
                  <div>
                    Turnover:{' '}
                    {typeof selectedCall.dailyTurnoverCr === 'number'
                      ? `₹${selectedCall.dailyTurnoverCr.toFixed(1)} Cr`
                      : '—'}
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                  {EXECUTION_NOTE}
                </p>
                {selectedCall.statusReason && (
                  <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                    Status Reason: {selectedCall.statusReason}
                  </p>
                )}
              </div>
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0E1420]">
              <button
                type="button"
                onClick={() => {
                  const sym = selectedCall.symbol;
                  setSelectedCall(null);
                  onOpenDeepResearch(sym);
                }}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Search className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Open Deep Research</span>
              </button>

              {selectedCall.status !== 'WATCHLIST' && selectedCall.side === 'BUY' && (
                <button
                  type="button"
                  onClick={() => handleAddToPortfolioClick(selectedCall)}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
                >
                  <Briefcase className="w-3.5 h-3.5" />
                  <span>Add to Portfolio</span>
                </button>
              )}
              {selectedCall.status !== 'WATCHLIST' && selectedCall.side === 'SELL' && (
                <span className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-300 text-xs font-semibold">
                  Intraday F&amp;O Short Only
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rules Modal (Exact Long Term circular Info button experience) */}
      {rulesModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Intraday News Desk Master Spec v3.1.1 Rules"
        >
          <button
            type="button"
            aria-label="Close rules"
            onClick={() => setRulesModalOpen(false)}
            className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 backdrop-blur-[2px]"
          />
          <div className="relative z-10 w-full max-w-xl max-h-[88vh] rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0E1420]">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white font-display">
                  Intraday News Desk — Master Spec v3.1.1
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Strict 1-Session Intraday · NSE/BSE (INR) · Asia/Kolkata IST
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRulesModalOpen(false)}
                className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-2.5 text-xs text-slate-700 dark:text-slate-300">
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
                <div className="font-bold text-slate-900 dark:text-white">
                  1. Morning 2-Stage Lock (15:30 → 08:45 Cutoff)
                </div>
                <p className="mt-1 leading-relaxed">
                  Night ingest creates WATCHLIST cards (Pending 09:12). Stage 1 (08:45–09:10) shortlists hidden DRAFTs. Stage 2 (09:12–09:14) locks top 10 with equilibrium pre-open price. 09:16 fallback locks remaining drafts and moves unlocked cards to rejects.
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
                <div className="font-bold text-slate-900 dark:text-white">
                  2. Strict No-Default Data &amp; F&amp;O-Only SELL
                </div>
                <p className="mt-1 leading-relaxed">
                  Missing ATR14, pre-open/open price, prev close, turnover, Nifty gap, or VIX = logged SKIP (zero synthetic values). Positive = BUY; Negative = SELL strictly on F&amp;O stocks only.
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
                <div className="font-bold text-slate-900 dark:text-white">
                  3. 1 Exact Entry + 1 SL + 1 Target (R:R ≥ 1.5) &amp; 15:15 Exit
                </div>
                <p className="mt-1 leading-relaxed">
                  09:15–09:20 candle ignored for triggers. Trigger within 0.1× ATR of Entry. Same-bar SL + Target priority = SL_HIT. Mandatory 15:15 IST hard exit. Live News runs 09:30–14:30 (max 2/day, Morning cross-tab guard).
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3">
                <div className="font-bold text-slate-900 dark:text-white">
                  4. Day Risk Guard &amp; 90-Day Ledger
                </div>
                <p className="mt-1 leading-relaxed">
                  Risk defaults to {NEWS_DESK_CONFIG.DEFAULT_RISK_PCT.toFixed(1)}% (max {NEWS_DESK_CONFIG.MAX_RISK_PCT.toFixed(1)}%). STOP FOR TODAY triggers at {NEWS_DESK_CONFIG.DAY_MAX_SL_HITS} SL hits, ≤ {NEWS_DESK_CONFIG.DAY_MAX_LOSS_R.toFixed(1)}R net loss, or ≤ {NEWS_DESK_CONFIG.DAY_MAX_LOSS_CAPITAL_PCT}% capital ({NEWS_DESK_CONFIG.COST_R}R cost per trade). Win Rate shows Insufficient data until ≥ {NEWS_DESK_CONFIG.MIN_WINRATE_SAMPLE_SIZE} decided trades.
                </p>
              </div>
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0E1420]">
              <button
                type="button"
                onClick={handleDownloadNewsDeskRulesPdf}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>Download Full Rules PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setRulesModalOpen(false)}
                className="min-h-[38px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const NewsDeskView: React.FC<NewsDeskViewProps> = (props) => (
  <NewsDeskErrorBoundary>
    <NewsDeskViewInner {...props} />
  </NewsDeskErrorBoundary>
);

export default NewsDeskView;
