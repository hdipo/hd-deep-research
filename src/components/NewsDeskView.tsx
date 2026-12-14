import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  Copy,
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
  '09:20:05 IST par completed 09:15–09:20 5m candle se Static SL-Limit Trigger, Limit, SL aur Target (1.6R) lock hote hain. 09:20–11:30 IST window me SL-Limit (MIS) order lagao.';

const IS_LIVE_NEWS_ENABLED = NEWS_DESK_CONFIG.LIVE_NEWS_ENABLED;

function isTerminalNewsStatus(status: NewsIntradayStatus): boolean {
  return (
    status === 'TARGET_HIT' ||
    status === 'SL_HIT' ||
    status === 'CLOSED_1515' ||
    status === 'OUT_OF_RANGE' ||
    status === 'SL_TOUCHED_PRE_ENTRY' ||
    status === 'TARGET_TOUCHED_PRE_ENTRY' ||
    status === 'CIRCUIT_AT_ENTRY' ||
    status === 'SKIPPED_CAP' ||
    status === 'SKIPPED_KILL_SWITCH' ||
    status === 'RR_FAILED_AT_ENTRY' ||
    status === 'DATA_MISSING_AT_ENTRY' ||
    status === 'NOT_TRIGGERED' ||
    status === 'MISSED_MOVE'
  );
}

function getEntry0920CountdownLabel(nowUtcMs: number): string {
  const istMs = nowUtcMs + 330 * 60_000;
  const d = new Date(istMs);
  const secOfDay = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  const entryStartSec = NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN * 60; // 09:20:00
  const entryEndSec = NEWS_DESK_CONFIG.ENTRY_WINDOW_END_MIN * 60; // 11:30:00
  const hardExitSec = NEWS_DESK_CONFIG.HARD_EXIT_MIN * 60; // 15:15:00

  if (secOfDay >= entryStartSec && secOfDay < entryEndSec) {
    const rem = entryEndSec - secOfDay;
    if (rem <= 1800) {
      const mins = Math.floor(rem / 60);
      const secs = rem % 60;
      return `SL-Limit Live · 11:30 cutoff me ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s bache`;
    }
    return 'SL-Limit Entry Window Live (09:20–11:30 IST)';
  }
  if (secOfDay >= entryEndSec && secOfDay < hardExitSec) {
    return '11:30 Entry Window Closed · Hard Exit 15:15 IST';
  }
  if (secOfDay < entryStartSec && entryStartSec - secOfDay <= 3600) {
    const rem = entryStartSec - secOfDay;
    const mins = Math.floor(rem / 60);
    const secs = rem % 60;
    return `09:20 SL-Limit Lock · ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s bache`;
  }
  return '09:20 Static SL-Limit Locked · Window 09:20–11:30 IST';
}

function getBrokerOrderFields(call: NewsIntradayCall): {
  trigger: number | null;
  limit: number | null;
} {
  const trigger = call.entry;
  const limit =
    call.side === 'BUY'
      ? call.entryMax ?? call.entry
      : call.entryMin ?? call.entry;
  return { trigger, limit };
}

function formatBrokerOrderCopyText(
  call: NewsIntradayCall,
  qty: { shares: number; riskRupees: number; isHalfQty: boolean } | null
): string {
  const { trigger, limit } = getBrokerOrderFields(call);
  const fmt = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? `Rs.${v.toFixed(2)}` : '-';
  return [
    `${call.symbol} (${call.side === 'SELL' ? 'SELL F&O' : 'BUY'}) | SL-LIMIT (MIS)`,
    `Trigger: ${fmt(trigger)} | Limit: ${fmt(limit)}`,
    `SL: ${fmt(call.sl)} | Target: ${fmt(call.target)}`,
    `Qty: ${qty ? `${qty.shares} sh (Risk Rs.${qty.riskRupees}${qty.isHalfQty ? ', 0.5x' : ''})` : '-'}`,
    `Window: 09:20-11:30 IST | Hard Exit: 15:15 IST`,
  ].join('\n');
}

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

function formatEntryRange(call: NewsIntradayCall): string {
  const hasRange =
    typeof call.entryMin === 'number' &&
    typeof call.entryMax === 'number' &&
    Number.isFinite(call.entryMin) &&
    Number.isFinite(call.entryMax) &&
    call.entryMin > 0 &&
    call.entryMax > 0;
  if (hasRange && Math.abs(call.entryMax! - call.entryMin!) >= 0.05) {
    const fmt = (v: number) =>
      v.toLocaleString('en-IN', {
        minimumFractionDigits: v >= 1000 ? 0 : 1,
        maximumFractionDigits: 2,
      });
    return `₹${fmt(call.entryMin!)}–${fmt(call.entryMax!)}`;
  }
  return formatInr(call.entry);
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
        label: 'SL-LIMIT 09:20',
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
    case 'OUT_OF_RANGE':
      return {
        label: 'OUT OF RANGE',
        className:
          'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
        kind: 'neutral',
      };
    case 'SL_TOUCHED_PRE_ENTRY':
      return {
        label: 'PRE-ENTRY SL',
        className:
          'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
        kind: 'neutral',
      };
    case 'TARGET_TOUCHED_PRE_ENTRY':
      return {
        label: 'PRE-ENTRY TGT',
        className:
          'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
        kind: 'neutral',
      };
    case 'CIRCUIT_AT_ENTRY':
      return {
        label: 'CIRCUIT SKIP',
        className:
          'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
        kind: 'neutral',
      };
    case 'SKIPPED_CAP':
      return {
        label: 'SKIPPED CAP',
        className:
          'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
        kind: 'neutral',
      };
    case 'SKIPPED_KILL_SWITCH':
      return {
        label: 'KILL SWITCH',
        className:
          'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300',
        kind: 'neutral',
      };
    case 'RR_FAILED_AT_ENTRY':
      return {
        label: 'R:R < 1.5 SKIP',
        className:
          'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
        kind: 'neutral',
      };
    case 'DATA_MISSING_AT_ENTRY':
      return {
        label: 'DATA MISSING',
        className:
          'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
        kind: 'neutral',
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
      return 'Stage 2 Static Lock (09:20–09:23)';
    case 'FALLBACK_0916':
      return '09:23 Lock Cleanup';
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
    impactWindowLabel: 'Intraday (09:15–15:15 IST)',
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
  const [copiedOrderId, setCopiedOrderId] = useState<string | null>(null);
  const [expandedEnglishIds, setExpandedEnglishIds] = useState<Record<string, boolean>>({});
  const [countdownNowMs, setCountdownNowMs] = useState<number>(() => Date.now());

  const handleCopyBrokerOrder = (
    call: NewsIntradayCall,
    qty: { shares: number; riskRupees: number; isHalfQty: boolean } | null
  ) => {
    const text = formatBrokerOrderCopyText(call, qty);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedOrderId(call.id);
    window.setTimeout(() => {
      setCopiedOrderId((prev) => (prev === call.id ? null : prev));
    }, 2000);
  };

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

  const NEWS_LOCKED_VAULT_KEY = 'hd_news_locked_vault_v32';
  const firestoreRehydratedIdsRef = useRef<Set<string>>(new Set());

  const isValidLockedVaultCall = (c: unknown): c is NewsIntradayCall => {
    if (!c || typeof c !== 'object') return false;
    const item = c as NewsIntradayCall;
    return (
      typeof item.id === 'string' &&
      item.id.length > 0 &&
      typeof item.tradeDate === 'string' &&
      item.tradeDate.length >= 10 &&
      item.status !== 'WATCHLIST' &&
      item.status !== 'DRAFT' &&
      typeof item.entry === 'number' &&
      typeof item.sl === 'number' &&
      typeof item.target === 'number'
    );
  };

  const getVaultStatusRank = (status: NewsIntradayCall['status']): number => {
    if (isTerminalNewsStatus(status)) return 3;
    if (status === 'TRIGGERED') return 2;
    if (status === 'PENDING') return 1;
    return 0;
  };

  const mergeLockedCallMonotonic = (
    existing: NewsIntradayCall,
    incoming: NewsIntradayCall
  ): NewsIntradayCall => {
    const existingRank = getVaultStatusRank(existing.status);
    const incomingRank = getVaultStatusRank(incoming.status);
    const useIncomingState = incomingRank > existingRank;
    const base = useIncomingState ? incoming : existing;
    const other = useIncomingState ? existing : incoming;
    return {
      ...other,
      ...base,
      // Always keep first-locked levels strictly immutable
      entry: existing.entry,
      entryMin: existing.entryMin ?? incoming.entryMin,
      entryMax: existing.entryMax ?? incoming.entryMax,
      sl: existing.sl,
      target: existing.target,
      risk: existing.risk ?? incoming.risk,
      rr: existing.rr ?? incoming.rr,
      triggeredAt: base.triggeredAt ?? other.triggeredAt,
      triggerPrice: base.triggerPrice ?? other.triggerPrice,
      exitTime: base.exitTime ?? other.exitTime,
      exitPrice: base.exitPrice ?? other.exitPrice,
      grossR: base.grossR ?? other.grossR,
      netR: base.netR ?? other.netR,
      outcome: base.outcome ?? other.outcome,
    };
  };

  const readAllNewsLockedVaultCalls = useCallback((): NewsIntradayCall[] => {
    try {
      const raw = localStorage.getItem(NEWS_LOCKED_VAULT_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as {
        tradeDate?: string;
        calls?: NewsIntradayCall[];
        history?: NewsIntradayCall[];
      };
      if (!parsed || typeof parsed !== 'object') return [];
      const rawList: NewsIntradayCall[] = [];
      if (Array.isArray(parsed.history)) rawList.push(...parsed.history);
      if (Array.isArray(parsed.calls)) rawList.push(...parsed.calls);
      const cutoffMs = Date.now() - 95 * 24 * 60 * 60 * 1000;
      const byId = new Map<string, NewsIntradayCall>();
      for (const item of rawList) {
        if (!isValidLockedVaultCall(item)) continue;
        const tdMs = Date.parse(`${item.tradeDate.slice(0, 10)}T00:00:00Z`);
        if (Number.isFinite(tdMs) && tdMs < cutoffMs) continue;
        const prev = byId.get(item.id);
        byId.set(item.id, prev ? mergeLockedCallMonotonic(prev, item) : item);
      }
      return Array.from(byId.values());
    } catch {
      return [];
    }
  }, []);

  const writeNewsLockedVault = useCallback(
    (tradeDate: string, calls: NewsIntradayCall[]) => {
      try {
        const existingAll = readAllNewsLockedVaultCalls();
        const byId = new Map<string, NewsIntradayCall>();
        for (const item of existingAll) {
          byId.set(item.id, item);
        }
        for (const item of calls) {
          if (!isValidLockedVaultCall(item)) continue;
          const prev = byId.get(item.id);
          byId.set(item.id, prev ? mergeLockedCallMonotonic(prev, item) : item);
        }
        const mergedAll = Array.from(byId.values())
          .sort((a, b) => {
            if (a.tradeDate !== b.tradeDate) return b.tradeDate.localeCompare(a.tradeDate);
            return Date.parse(b.updatedAt || b.newsTime) - Date.parse(a.updatedAt || a.newsTime);
          })
          .slice(0, 120);
        if (mergedAll.length === 0) return;
        const activeDayCalls = tradeDate
          ? mergedAll.filter((c) => c.tradeDate === tradeDate)
          : [];
        localStorage.setItem(
          NEWS_LOCKED_VAULT_KEY,
          JSON.stringify({
            tradeDate: tradeDate || mergedAll[0].tradeDate,
            calls: activeDayCalls.length > 0 ? activeDayCalls : mergedAll.slice(0, 20),
            history: mergedAll,
          })
        );
      } catch {
        // Ignore storage quota errors
      }
    },
    [readAllNewsLockedVaultCalls]
  );

  const pinImmutableLockedLevels = useCallback(
    (data: NewsIntradayDeskResponse): {
      pinned: NewsIntradayDeskResponse;
      needsServerRehydrate: NewsIntradayCall[];
    } => {
      const tradeDate = data.tradeDate;
      if (!tradeDate) return { pinned: data, needsServerRehydrate: [] };

      const serverIstDate =
        typeof data.serverTimeIst === 'string' && /^\d{4}-\d{2}-\d{2}/.test(data.serverTimeIst)
          ? data.serverTimeIst.slice(0, 10)
          : tradeDate;

      const vaultedAll = readAllNewsLockedVaultCalls();
      const vaultById = new Map(vaultedAll.map((c) => [c.id, c]));
      const needsServerRehydrate: NewsIntradayCall[] = [];
      const rehydrateSeen = new Set<string>();

      const queueRehydrate = (c: NewsIntradayCall) => {
        if (!rehydrateSeen.has(c.id)) {
          rehydrateSeen.add(c.id);
          needsServerRehydrate.push(c);
        }
      };

      const pinRow = (c: NewsIntradayCall): NewsIntradayCall => {
        const v = vaultById.get(c.id);
        if (!v) return c;
        // If server woke up cold with WATCHLIST/DRAFT while vault already locked this call -> restore vault
        if (c.status === 'WATCHLIST' || c.status === 'DRAFT') {
          queueRehydrate(v);
          return v;
        }
        // If vault has a strictly more advanced status (e.g. TARGET_HIT vs PENDING after cold boot) -> rehydrate
        if (getVaultStatusRank(v.status) > getVaultStatusRank(c.status)) {
          queueRehydrate(v);
        }
        return mergeLockedCallMonotonic(v, c);
      };

      const pinnedToday = data.today.map(pinRow);
      const pinnedLive = data.live.map(pinRow);
      const pinnedClosed = data.closed.map(pinRow);

      const serverTodayIds = new Set(pinnedToday.map((c) => c.id));
      const serverLiveIds = new Set(pinnedLive.map((c) => c.id));
      const serverClosedIds = new Set(pinnedClosed.map((c) => c.id));

      // Recover ANY locked/closed call from local 90-day vault that disappeared after a server restart
      // or 15:30 IST tradeDate rollover!
      for (const v of vaultedAll) {
        const presentOnServer =
          serverTodayIds.has(v.id) || serverLiveIds.has(v.id) || serverClosedIds.has(v.id);
        if (!presentOnServer) {
          queueRehydrate(v);
        }

        if (isTerminalNewsStatus(v.status)) {
          const allowInClosed = IS_ENTRY_ONLY_LEDGER_ENABLED
            ? v.status === 'TARGET_HIT' || v.status === 'SL_HIT' || v.status === 'CLOSED_1515'
            : true;
          if (allowInClosed && !serverClosedIds.has(v.id)) {
            pinnedClosed.push(v);
            serverClosedIds.add(v.id);
          }
          // After 15:30 IST rollover, if tomorrow's Morning list is still empty, keep today's finalized Morning call visible
          if (
            v.source === 'MORNING' &&
            v.tradeDate === serverIstDate &&
            data.today.length === 0 &&
            !serverTodayIds.has(v.id)
          ) {
            pinnedToday.push(v);
            serverTodayIds.add(v.id);
          }
        } else if (v.tradeDate === tradeDate || v.tradeDate === serverIstDate) {
          if (v.source === 'LIVE' && IS_LIVE_NEWS_ENABLED) {
            if (!serverLiveIds.has(v.id)) {
              pinnedLive.push(v);
              serverLiveIds.add(v.id);
            }
          } else if (v.source === 'MORNING' && !serverTodayIds.has(v.id)) {
            pinnedToday.push(v);
            serverTodayIds.add(v.id);
          }
        }
      }

      const pinned: NewsIntradayDeskResponse = {
        ...data,
        today: pinnedToday,
        live: pinnedLive,
        closed: pinnedClosed,
      };
      writeNewsLockedVault(tradeDate, [...pinnedToday, ...pinnedLive, ...pinnedClosed]);
      return { pinned, needsServerRehydrate };
    },
    [readAllNewsLockedVaultCalls, writeNewsLockedVault]
  );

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
      const { pinned, needsServerRehydrate } = pinImmutableLockedLevels(data);
      setDeskData(pinned);
      setErrorMsg(null);

      // Push any cold-boot missing/unlocked locked calls back to server monotonically
      if (needsServerRehydrate.length > 0) {
        void authFetch(`${apiBase}/api/news/rehydrate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            calls: needsServerRehydrate.slice(0, 120),
            capital: debouncedCapital,
            riskPct: debouncedRiskPct,
          }),
        })
          .then(async (r) => {
            if (!r.ok) return;
            const json = (await r.json().catch(() => null)) as {
              ok?: boolean;
              restored?: number;
              desk?: NewsIntradayDeskResponse;
            } | null;
            if (json?.ok && json.restored && json.restored > 0 && json.desk) {
              const repinned = pinImmutableLockedLevels(json.desk);
              setDeskData(repinned.pinned);
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load News Desk.');
    } finally {
      setLoading(false);
    }
  }, [apiBase, debouncedCapital, debouncedRiskPct, pinImmutableLockedLevels]);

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

  // Fast cold-start follow-up refresh when waking from server sleep with an empty watchlist
  const [coldRetryCount, setColdRetryCount] = useState(0);
  useEffect(() => {
    if (!deskData) return;
    const hasActive = deskData.today.length > 0 || deskData.live.length > 0;
    if (hasActive) {
      if (coldRetryCount !== 0) setColdRetryCount(0);
      return;
    }
    if (loading || coldRetryCount >= 2) return;
    const retryTimer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') {
        setColdRetryCount((prev) => prev + 1);
        void fetchDesk();
      }
    }, 12_000);
    return () => window.clearTimeout(retryTimer);
  }, [deskData, loading, coldRetryCount, fetchDesk]);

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
          const storedLocked = stored.filter(isValidLockedVaultCall);
          if (storedLocked.length > 0) {
            writeNewsLockedVault(deskData.tradeDate, storedLocked);
          }

          // Rehydrate any Firestore-stored locked/closed calls missing from the server ledger
          const serverCallMap = new Map(allServerCalls.map((c) => [c.id, c]));
          const missingOnServer = storedLocked.filter((c) => {
            if (firestoreRehydratedIdsRef.current.has(c.id)) return false;
            const srv = serverCallMap.get(c.id);
            if (!srv) return true;
            if (srv.status === 'WATCHLIST' || srv.status === 'DRAFT') return true;
            return getVaultStatusRank(c.status) > getVaultStatusRank(srv.status);
          });

          if (missingOnServer.length > 0) {
            for (const c of missingOnServer) {
              firestoreRehydratedIdsRef.current.add(c.id);
            }
            const rehydrateRes = await authFetch(`${apiBase}/api/news/rehydrate`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                calls: missingOnServer.slice(0, 120),
                capital: debouncedCapital,
                riskPct: debouncedRiskPct,
              }),
            }).catch(() => null);
            if (rehydrateRes?.ok && !cancelled) {
              const json = (await rehydrateRes.json().catch(() => null)) as {
                ok?: boolean;
                restored?: number;
                desk?: NewsIntradayDeskResponse;
              } | null;
              if (json?.ok && json.restored && json.restored > 0 && json.desk) {
                setDeskData(pinImmutableLockedLevels(json.desk).pinned);
              }
            }
          }

          const terminal = stored.filter((c) =>
            IS_ENTRY_ONLY_LEDGER_ENABLED
              ? c.status === 'TARGET_HIT' || c.status === 'SL_HIT' || c.status === 'CLOSED_1515'
              : isTerminalNewsStatus(c.status)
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
  }, [firebaseUser, deskData, apiBase, debouncedCapital, debouncedRiskPct, pinImmutableLockedLevels, writeNewsLockedVault]);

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

  // Keep 1-second live IST countdown running whenever any PENDING card is on screen
  const hasPendingCalls = useMemo(
    () => morningRows.some((c) => c.status === 'PENDING'),
    [morningRows]
  );

  useEffect(() => {
    if (!hasPendingCalls) return;
    setCountdownNowMs(Date.now());
    const t = window.setInterval(() => {
      setCountdownNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(t);
  }, [hasPendingCalls]);

  useEffect(() => {
    if (!IS_LIVE_NEWS_ENABLED && activeTab === 'live') {
      setActiveTab('morning');
    }
  }, [activeTab]);

  const activeRows =
    activeTab === 'morning'
      ? morningRows
      : activeTab === 'live' && IS_LIVE_NEWS_ENABLED
        ? liveRows
        : closedRows;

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
    const skipCounts = {
      outOfRange: closedRows.filter((c) => c.status === 'OUT_OF_RANGE').length,
      slTouchedPreEntry: closedRows.filter((c) => c.status === 'SL_TOUCHED_PRE_ENTRY').length,
      targetTouchedPreEntry: closedRows.filter((c) => c.status === 'TARGET_TOUCHED_PRE_ENTRY').length,
      circuitAtEntry: closedRows.filter((c) => c.status === 'CIRCUIT_AT_ENTRY').length,
      skippedCap: closedRows.filter((c) => c.status === 'SKIPPED_CAP').length,
      skippedKillSwitch: closedRows.filter((c) => c.status === 'SKIPPED_KILL_SWITCH').length,
      rrFailedAtEntry: closedRows.filter((c) => c.status === 'RR_FAILED_AT_ENTRY').length,
      dataMissingAtEntry: closedRows.filter((c) => c.status === 'DATA_MISSING_AT_ENTRY').length,
      legacyNoEntry: closedRows.filter(
        (c) => c.status === 'NOT_TRIGGERED' || c.status === 'MISSED_MOVE'
      ).length,
      totalSkipped: closedRows.filter(
        (c) =>
          c.status !== 'TARGET_HIT' &&
          c.status !== 'SL_HIT' &&
          c.status !== 'CLOSED_1515' &&
          isTerminalNewsStatus(c.status)
      ).length,
    };
    return {
      ...deskData.metrics,
      totalClosed: closedRows.length,
      decidedCount: decidedTrades,
      decidedTrades,
      wins,
      losses,
      winRate,
      netR,
      avgR,
      avgRR,
      breakEvenWinRate,
      skipCounts,
    };
  }, [deskData?.metrics, deskData?.closed?.length, closedRows]);

  const stopForToday = Boolean(deskData?.dayRisk?.stopForToday);
  const regime = deskData?.marketRegime;

  const renderCallCard = (call: NewsIntradayCall) => {
    const isWatchlist = call.status === 'WATCHLIST';
    const isPending = call.status === 'PENDING';
    const isTerminal = isTerminalNewsStatus(call.status);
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
    const isEnglishOpen = Boolean(expandedEnglishIds[call.id]);

    return (
      <article
        key={call.id}
        className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 hover:border-blue-400/80 dark:hover:border-blue-700 transition-all p-2.5 sm:p-3 flex flex-col justify-between gap-2 shadow-2xs"
      >
        {/* Clickable Stock Header — Compact High-Density Rhythm */}
        <button
          type="button"
          onClick={() => setSelectedCall(call)}
          className="w-full text-left space-y-1.5 group focus-visible:outline-2 focus-visible:outline-blue-600 rounded-lg"
        >
          {/* Row 1: Rank + Stock Symbol + Side + Status Left | Real Stock Price Right */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1">
                {!isTerminal && (
                  <span
                    className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums leading-none ${
                      isWatchlist
                        ? 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        : call.rank === 1
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-900 dark:bg-slate-700 text-white'
                    }`}
                  >
                    {isWatchlist
                      ? 'WATCH'
                      : call.rank === 1
                        ? '#1 Top'
                        : `#${call.rank}`}
                  </span>
                )}
                <h2 className="text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                  {call.symbol}
                </h2>
                <span
                  className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-extrabold leading-none ${
                    call.side === 'BUY'
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                      : 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900'
                  }`}
                >
                  {call.side === 'SELL' ? 'SELL (F&O)' : 'BUY'}
                </span>
                {!isWatchlist && renderStatusPill(call.status)}
              </div>

              <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                <span className="truncate max-w-[165px] sm:max-w-[220px]">{call.companyName}</span>
                <span aria-hidden="true">·</span>
                <span>{formatCategoryLabel(call.category)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-bold text-blue-700 dark:text-blue-400 tabular-nums">
                  {call.score.toFixed(1)}/10
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  {impact.label}
                </span>
                {call.aiReactionLabel === 'STRONG_FOLLOW_THROUGH' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-bold text-emerald-700 dark:text-emerald-400">
                      Strong Move{typeof call.aiConvictionScore === 'number' ? ` ${call.aiConvictionScore}/10` : ''}
                    </span>
                  </>
                )}
                {typeof call.sourceConfirmCount === 'number' && call.sourceConfirmCount > 1 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-bold text-indigo-700 dark:text-indigo-300">
                      {call.sourceConfirmCount} Sources
                    </span>
                  </>
                )}
                {call.trendAligned === true && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                      Trend ✓
                    </span>
                  </>
                )}
                {call.tag === 'LOW LIQUIDITY' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-bold text-amber-700 dark:text-amber-300">LOW LIQ (½)</span>
                  </>
                )}
                {call.surveillanceStale && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      title="NSE ASM/GSM surveillance feed stale — qty capped at 0.5x"
                      className="font-bold text-amber-700 dark:text-amber-300"
                    >
                      SURV STALE (½)
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="text-right shrink-0">
              <div className="text-[9.5px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500 leading-none">
                {isWatchlist ? 'Price' : isTerminal ? 'Exit' : hasLiveLtp ? 'LTP' : 'Entry'}
              </div>
              <div className="mt-0.5 text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display tabular-nums leading-tight">
                {displayPrice !== null ? formatInr(displayPrice) : 'N/A'}
              </div>
              {isTerminal && typeof call.netR === 'number' ? (
                <div
                  className={`inline-flex items-center justify-end gap-0.5 text-[11px] font-bold tabular-nums ${
                    isPositiveNetR
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {isPositiveNetR ? (
                    <TrendingUp className="w-3 h-3" />
                  ) : (
                    <TrendingDown className="w-3 h-3" />
                  )}
                  <span>{formatSignedR(call.netR)}</span>
                </div>
              ) : (
                <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums leading-tight">
                  {call.rr ? `R:R 1:${call.rr.toFixed(2)}` : call.tradeDate}
                </div>
              )}
            </div>
          </div>

          {/* Row 2: Slim IST News Time & Filter Time Line */}
          <div className="rounded-lg bg-blue-50/60 dark:bg-blue-950/25 border border-blue-100/90 dark:border-blue-900/40 px-2 py-1 flex items-center justify-between gap-2 text-[10.5px] tabular-nums">
            <span className="inline-flex items-center gap-1 font-semibold text-slate-800 dark:text-slate-100 truncate">
              <Clock className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>News: {formatIstDateTime(call.newsTime)}</span>
            </span>
            <span className="text-slate-500 dark:text-slate-400 shrink-0">
              Scan:{' '}
              <span className="text-slate-800 dark:text-slate-200 font-semibold">
                {formatIstShortTime(call.filterTime)}
              </span>
            </span>
          </div>

        </button>

        {/* Compact 4-Column Levels Strip (Static 09:14 Entry Range · SL · Target · Qty) */}
        <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-4 divide-x divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
          <div className="px-1.5 sm:px-2 py-1.5 min-w-0">
            <div className="text-[9.5px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              {typeof call.entryMin === 'number' && typeof call.entryMax === 'number'
                ? 'Entry Range'
                : 'Entry'}
            </div>
            <div className="mt-0.5 text-[11px] sm:text-[11.5px] font-bold text-blue-700 dark:text-blue-400 tabular-nums truncate">
              {isWatchlist ? 'Pending' : formatEntryRange(call)}
            </div>
          </div>

          <div className="px-1.5 sm:px-2 py-1.5 min-w-0">
            <div className="text-[9.5px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              SL {!isWatchlist && formatPctDiff(call.entry, call.sl)}
            </div>
            <div className="mt-0.5 text-[11.5px] font-bold text-red-600 dark:text-red-400 tabular-nums truncate">
              {isWatchlist ? 'Pending' : formatInr(call.sl)}
            </div>
          </div>

          <div className="px-1.5 sm:px-2 py-1.5 min-w-0">
            <div className="text-[9.5px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Target {!isWatchlist && formatPctDiff(call.entry, call.target)}
            </div>
            <div className="mt-0.5 text-[11.5px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums truncate">
              {isWatchlist ? 'Pending' : formatInr(call.target)}
            </div>
          </div>

          <div className="px-1.5 sm:px-2 py-1.5 min-w-0">
            <div className="text-[9.5px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              {qty?.isHalfQty ? 'Qty (½)' : 'Qty'}
            </div>
            <div className="mt-0.5 text-[11.5px] font-bold text-slate-900 dark:text-slate-100 tabular-nums truncate">
              {isWatchlist
                ? 'Pending'
                : qty
                  ? `${qty.shares} sh`
                  : '—'}
            </div>
          </div>
        </div>

        {/* Quiet Single-Line Execution / Countdown / Outcome Note */}
        {isTerminal ? (() => {
          const hitIso = call.exitTime || call.updatedAt;
          const hitTimeText = formatIstDateTime(hitIso);
          const hitLabel =
            call.status === 'TARGET_HIT'
              ? 'Target Hit Time'
              : call.status === 'SL_HIT'
                ? 'SL Hit Time'
                : call.status === 'CLOSED_1515'
                  ? 'Exit Time'
                  : 'Time';
          return (
            <div
              className={`rounded-lg px-2 py-1.5 text-[11px] font-medium leading-snug border space-y-1 ${
                call.status === 'TARGET_HIT'
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                  : call.status === 'SL_HIT'
                    ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
                    : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              {hitTimeText !== '—' && (
                <div className="flex items-center justify-between gap-2 font-bold tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>{hitLabel}:</span>
                  </span>
                  <span>{hitTimeText} IST</span>
                </div>
              )}
              <div>
                <strong>{mapStatusDisplay(call.status).label}:</strong>{' '}
                {call.statusReason ||
                  (typeof call.netR === 'number'
                    ? `Net ${formatSignedR(call.netR)} (after ${call.costR ?? NEWS_DESK_CONFIG.COST_R}R cost)`
                    : 'Session completed.')}
              </div>
            </div>
          );
        })() : isPending ? (() => {
          const { trigger, limit } = getBrokerOrderFields(call);
          const isCopied = copiedOrderId === call.id;
          return (
            <div className="rounded-lg bg-blue-50/75 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900/50 px-2 py-1.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold text-blue-900 dark:text-blue-200 tabular-nums">
                <span className="inline-flex items-center gap-1 min-w-0 truncate">
                  <Clock className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span className="truncate">{getEntry0920CountdownLabel(countdownNowMs)}</span>
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyBrokerOrder(call, qty)}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/90 dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-[10px] font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-100/70 dark:hover:bg-blue-900/40 shrink-0"
                >
                  {isCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{isCopied ? 'Copied' : 'Copy Order'}</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-slate-700 dark:text-slate-200 tabular-nums">
                <span className="font-extrabold text-blue-800 dark:text-blue-300">
                  SL-LIMIT (MIS)
                </span>
                <span>
                  Trig: <strong className="text-slate-900 dark:text-white">{formatInr(trigger)}</strong>
                </span>
                <span>
                  Lim: <strong className="text-slate-900 dark:text-white">{formatInr(limit)}</strong>
                </span>
                <span>
                  SL: <strong className="text-red-600 dark:text-red-400">{formatInr(call.sl)}</strong>
                </span>
                <span>
                  Tgt: <strong className="text-emerald-700 dark:text-emerald-400">{formatInr(call.target)}</strong>
                </span>
                <span>
                  Qty: <strong className="text-slate-900 dark:text-white">{qty ? `${qty.shares}` : '—'}</strong>
                </span>
              </div>
            </div>
          );
        })() : (
          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug px-0.5">
            {isWatchlist
              ? `Watchlist me added — 09:20:05 IST par completed 09:15–09:20 5m candle se Final Top ${NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} SL-Limit levels lock honge.`
              : IS_WATCHLIST_VISIBLE_ENABLED
                ? getLifecycleCardGuidanceTextV2({
                    call,
                    serverMinutesIst: deskData?.serverMinutesIst ?? 0,
                  }) || EXECUTION_NOTE
                : EXECUTION_NOTE}
          </div>
        )}

        {/* Compact Single-Row Action Footer */}
        <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setSelectedCall(call)}
              className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[11.5px] font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Details</span>
              <ChevronRight className="w-3 h-3 opacity-70" />
            </button>

            <button
              type="button"
              aria-expanded={isEnglishOpen}
              onClick={() =>
                setExpandedEnglishIds((prev) => ({
                  ...prev,
                  [call.id]: !prev[call.id],
                }))
              }
              className={`inline-flex items-center gap-1 min-h-[32px] px-2 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isEnglishOpen
                  ? 'border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>News</span>
              <ChevronDown
                className={`w-3 h-3 transition-transform ${isEnglishOpen ? 'rotate-180' : ''}`}
              />
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!isTerminal && !isWatchlist && call.side === 'BUY' ? (
              <button
                type="button"
                onClick={() => handleAddToPortfolioClick(call)}
                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11.5px] font-semibold transition-colors shrink-0 whitespace-nowrap"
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
                className="inline-flex items-center gap-1 min-h-[30px] px-2 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-[10.5px] font-semibold text-red-700 dark:text-red-300 shrink-0 whitespace-nowrap"
              >
                F&amp;O Short
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onOpenDeepResearch(call.symbol)}
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[32px] px-1 whitespace-nowrap"
              >
                <Search className="w-3 h-3" />
                <span>Check</span>
              </button>
            )}
          </div>
        </div>

        {/* Collapsible News Box (Opens on News Button Tap) */}
        {isEnglishOpen && (
          <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-2.5 py-2 space-y-1.5 text-[11.5px]">
            <p className="font-semibold text-slate-900 dark:text-white leading-snug">
              {simpleNewsPoint}
            </p>
            {call.aiReactionNote && (
              <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300 leading-snug">
                Market Reaction: {call.aiReactionNote}
              </p>
            )}
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
              {call.newsTitle}
            </p>
            {toSafeHttpUrl(call.newsUrl) && (
              <div className="pt-0.5 flex items-center justify-end">
                <a
                  href={toSafeHttpUrl(call.newsUrl) || undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                >
                  <span>Read full article</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>
        )}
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
            aria-label={`Intraday News Desk Master Spec v${NEWS_DESK_CONFIG.SPEC_VERSION} Rules`}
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
                  Intraday News Desk Rules (v{NEWS_DESK_CONFIG.SPEC_VERSION})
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
                        09:20:05 Static Lock: {fmtMin(NEWS_DESK_CONFIG.STAGE2_LOCK_START_MIN)}–
                        {fmtMin(NEWS_DESK_CONFIG.STAGE2_LOCK_END_MIN)} (completed 09:15–09:20 5m candle,
                        Top {NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} SL-Limit setups). Entry Window{' '}
                        {fmtMin(NEWS_DESK_CONFIG.ENTRY_WINDOW_START_MIN)}–
                        {fmtMin(NEWS_DESK_CONFIG.ENTRY_WINDOW_END_MIN)} IST; Hard Exit{' '}
                        {fmtMin(NEWS_DESK_CONFIG.HARD_EXIT_MIN)} IST.
                      </p>
                      <p>
                        Day Caps (rank order): Max {NEWS_DESK_CONFIG.DAY_MAX_OPEN_TRADES} trades,
                        open risk ≤ {NEWS_DESK_CONFIG.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital,
                        max {NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR} per sector (excess =
                        SKIPPED_CAP). Cost {NEWS_DESK_CONFIG.COST_R_LIQUID}R liquid /{' '}
                        {NEWS_DESK_CONFIG.COST_R_LOW_LIQUIDITY}R low-liq. Server Kill Switch
                        (STOP FOR TODAY → SKIPPED_KILL_SWITCH) at {NEWS_DESK_CONFIG.DAY_MAX_SL_HITS} SL
                        hits, ≤ {NEWS_DESK_CONFIG.DAY_MAX_LOSS_R}R, or ≤{' '}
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
    <div className="max-w-5xl mx-auto px-3 sm:px-5 lg:px-8 py-2.5 sm:py-4 space-y-2.5">
      {/* Compact Header & Controls Card */}
      <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white font-display truncate">
              Intraday News Desk
            </h1>
            <button
              type="button"
              onClick={() => setRulesModalOpen(true)}
              aria-label="Intraday News Desk Rules"
              title={`Master Spec v${NEWS_DESK_CONFIG.SPEC_VERSION} Rules & Windows`}
              className="w-6 h-6 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-blue-50 dark:hover:bg-blue-950/60 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 flex items-center justify-center transition-colors shrink-0"
            >
              <Info className="w-3.5 h-3.5" />
            </button>
          </div>

          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
            Nifty 500 · INR
          </span>
        </div>

        {/* Single-Row Compact KPI Strip (Live tile hidden when LIVE_NEWS_ENABLED=false) */}
        <div
          className={`rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 grid ${
            IS_LIVE_NEWS_ENABLED ? 'grid-cols-4' : 'grid-cols-3'
          } divide-x divide-slate-200/80 dark:divide-slate-800 overflow-hidden`}
        >
          <div className="px-2 py-1.5 text-center sm:text-left">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Lock 09:20
            </div>
            <div className="mt-0.5 text-[13.5px] sm:text-sm font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-tight">
              {morningRows.length}/{NEWS_DESK_CONFIG.MORNING_MAX_LOCKED}
            </div>
          </div>

          {IS_LIVE_NEWS_ENABLED && (
            <div className="px-2 py-1.5 text-center sm:text-left">
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
                Live
              </div>
              <div className="mt-0.5 text-[13.5px] sm:text-sm font-extrabold font-display tabular-nums text-slate-900 dark:text-white leading-tight">
                {liveRows.length}/{NEWS_DESK_CONFIG.LIVE_MAX_DAILY_CALLS}
              </div>
            </div>
          )}

          <div className="px-2 py-1.5 text-center sm:text-left">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Win 90d
            </div>
            <div
              className={`mt-0.5 text-[13px] sm:text-sm font-extrabold font-display tabular-nums leading-tight truncate ${
                metrics?.winRate === null || metrics?.winRate === undefined
                  ? 'text-slate-500 dark:text-slate-400'
                  : metrics.winRate >= 55
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {metrics?.winRate !== null && metrics?.winRate !== undefined
                ? `${metrics.winRate.toFixed(0)}%`
                : '—'}
            </div>
          </div>

          <div className="px-2 py-1.5 text-center sm:text-left">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Net R
            </div>
            <div className="mt-0.5 text-[13px] sm:text-sm font-extrabold font-display tabular-nums leading-tight truncate">
              <span
                className={
                  (metrics?.netR ?? 0) >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }
              >
                {formatSignedR(metrics?.netR ?? 0)}
              </span>
            </div>
          </div>
        </div>

        {/* Compact Controls Row: Cap, Risk, Cloud Sync, Rules PDF */}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <label className="inline-flex items-center gap-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300">
              <span>Cap ₹</span>
              <input
                type="number"
                min={1000}
                step={5000}
                value={capitalInput}
                onChange={(e) => setCapitalInput(e.target.value)}
                aria-label="Trading Capital in INR"
                className="w-16 bg-transparent font-mono font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none"
              />
            </label>

            <label className="inline-flex items-center gap-1 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300">
              <span>Risk%</span>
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
                className="w-9 bg-transparent font-mono font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none"
              />
            </label>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {firebaseUser ? (
              <div className="inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-[10.5px] font-semibold text-emerald-800 dark:text-emerald-300">
                <Cloud className="w-3 h-3 shrink-0" />
                <span>{syncState === 'syncing' ? 'Sync...' : syncMessage || 'Synced'}</span>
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
                className="inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors"
              >
                <CloudOff className="w-3 h-3" />
                <span>Sync</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleDownloadNewsDeskRulesPdf}
              className="inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors"
            >
              <FileDown className="w-3 h-3 text-blue-600 dark:text-blue-400" />
              <span>PDF</span>
            </button>
          </div>
        </div>

        {/* Single Quiet Meta Line: Stage + Trade Date + Market Regime */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums pt-0.5">
          <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
            <Clock className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>
              {formatStageLabel(deskData?.stage)}
              {deskData?.tradeDate ? ` · ${deskData.tradeDate}` : ''}
              {deskData?.serverTimeIst ? ` · ${deskData.serverTimeIst}` : ''}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 truncate">
            <ShieldCheck
              className={`w-3 h-3 shrink-0 ${
                regime?.buyBlocked
                  ? 'text-red-600 dark:text-red-400'
                  : regime?.sellHalfQty
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
              }`}
            />
            <span className="truncate">
              {typeof regime?.niftyGapPct === 'number'
                ? `Nifty ${regime.niftyGapPct >= 0 ? '+' : ''}${regime.niftyGapPct.toFixed(2)}%${
                    typeof regime?.indiaVix === 'number' ? ` · VIX ${regime.indiaVix.toFixed(1)}` : ''
                  }`
                : '09:20 SL-Limit Lock · 15:15 Exit'}
            </span>
          </span>
        </div>

        {/* STOP FOR TODAY Risk Guard Banner (hidden on 0 decided trades today) */}
        {stopForToday && (
          <div
            role="alert"
            className="rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-300 dark:border-red-800 px-2.5 py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px] text-red-900 dark:text-red-100"
          >
            <div className="flex items-center gap-1.5 font-bold">
              <AlertTriangle className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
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
          <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-2.5 py-1.5 text-[11px] text-red-800 dark:text-red-200 flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Single-Row Sub-Tabs + Compact Sort & View Switcher */}
        <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <div
            role="tablist"
            aria-label="Intraday News Desk sections"
            className="flex items-center gap-1 overflow-x-auto no-scrollbar"
          >
            {(
              [
                { id: 'morning', short: `Morning (${morningRows.length})`, full: `Morning Intraday (${morningRows.length})` },
                ...(IS_LIVE_NEWS_ENABLED
                  ? [{ id: 'live' as DeskTab, short: `Live (${liveRows.length})`, full: `Live News (${liveRows.length})` }]
                  : []),
                { id: 'closed', short: `Closed (${closedRows.length})`, full: `Closed 90d (${closedRows.length})` },
                ...(IS_WAIT_LIST_1DAY_ENABLED
                  ? [
                      {
                        id: 'wait' as DeskTab,
                        short: `Wait (${waitRows.length})`,
                        full: `${WAIT_LIST_UI_CONTRACT.tabLabel} (${waitRows.length})`,
                      },
                    ]
                  : []),
              ] as Array<{ id: DeskTab; short: string; full: string }>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center justify-center min-h-[32px] px-2.5 sm:px-3 rounded-lg text-[11.5px] sm:text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-slate-900 dark:bg-blue-700 text-white'
                      : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="sm:hidden">{tab.short}</span>
                  <span className="hidden sm:inline">{tab.full}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setSortMode((m) => (m === 'rank' ? 'newest' : 'rank'))}
              title={sortMode === 'rank' ? 'Sort: Rank' : 'Sort: Newest'}
              className="inline-flex items-center gap-1 min-h-[30px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span className="hidden sm:inline">{sortMode === 'rank' ? 'Rank' : 'Newest'}</span>
            </button>

            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                aria-label="Card view"
                title="Cards"
                className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  viewMode === 'cards'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-label="Table view"
                title="Table"
                className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  viewMode === 'table'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <TableIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Closed 90-Day Ledger 4-Metric Bar + Separate Skip Filter Counts (v3.2) */}
      {activeTab === 'closed' && (
        <div className="space-y-2">
          <section className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3.5 py-3">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Net R (after {NEWS_DESK_CONFIG.COST_R}R cost)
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

          {metrics?.skipCounts && (
            <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                Entry Filter Skips (Win Rate se alag):
              </span>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  OUT_OF_RANGE: <strong className="text-slate-900 dark:text-white">{metrics.skipCounts.outOfRange}</strong>
                </span>
                <span>
                  SKIPPED_CAP: <strong className="text-slate-900 dark:text-white">{metrics.skipCounts.skippedCap}</strong>
                </span>
                {(metrics.skipCounts.skippedKillSwitch ?? 0) > 0 && (
                  <span>
                    KILL_SWITCH:{' '}
                    <strong className="text-red-600 dark:text-red-400">
                      {metrics.skipCounts.skippedKillSwitch}
                    </strong>
                  </span>
                )}
                <span>
                  Pre-Entry SL/Tgt:{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {metrics.skipCounts.slTouchedPreEntry + metrics.skipCounts.targetTouchedPreEntry}
                  </strong>
                </span>
                <span>
                  Circuit / R:R / Data:{' '}
                  <strong className="text-slate-900 dark:text-white">
                    {metrics.skipCounts.circuitAtEntry +
                      metrics.skipCounts.rrFailedAtEntry +
                      metrics.skipCounts.dataMissingAtEntry}
                  </strong>
                </span>
                <span>
                  Total Skips: <strong className="text-amber-700 dark:text-amber-300">{metrics.skipCounts.totalSkipped}</strong>
                </span>
              </div>
            </section>
          )}
        </div>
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
              : 'Abhi 90-Day Ledger me koi Closed call nahi hai'}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {activeTab === 'morning'
              ? 'Night ingest (15:30–08:45 IST) par verified NSE/BSE filings WATCHLIST me aati hain, 09:20:05 IST par completed 09:15–09:20 5m candle se Final Top-4 SL-Limit lock hoti hain aur 09:20–11:30 window me track hoti hain.'
              : 'Target hit, SL hit, 15:15 hard exit aur untouched filter skips automatically 90 din tak yahan record hote hain (Win Rate sirf decided trades se).'}
          </p>
        </div>
      ) : viewMode === 'cards' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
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
                          {isWatchlist ? '—' : formatEntryRange(call)}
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
                        {formatEntryRange(call)}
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
                  {(selectedCall.status === 'TARGET_HIT' ||
                    selectedCall.status === 'SL_HIT' ||
                    selectedCall.status === 'CLOSED_1515') && (
                    <>
                      <span>·</span>
                      <span
                        className={`font-bold ${
                          selectedCall.status === 'TARGET_HIT'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : selectedCall.status === 'SL_HIT'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {selectedCall.status === 'TARGET_HIT'
                          ? 'Target Hit Time'
                          : selectedCall.status === 'SL_HIT'
                            ? 'SL Hit Time'
                            : 'Exit Time'}
                        : {formatIstDateTime(selectedCall.exitTime || selectedCall.updatedAt)} IST
                      </span>
                    </>
                  )}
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

              {/* Smart Reaction Engine Signal Strip */}
              {(selectedCall.aiReactionLabel ||
                (selectedCall.sourceConfirmCount && selectedCall.sourceConfirmCount > 1) ||
                typeof selectedCall.trendAligned === 'boolean' ||
                selectedCall.aiReactionNote) && (
                <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-900/60 p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-indigo-800 dark:text-indigo-300">
                      Smart Reaction Engine
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                      {selectedCall.aiReactionLabel && (
                        <span className="text-emerald-700 dark:text-emerald-300">
                          {selectedCall.aiReactionLabel === 'STRONG_FOLLOW_THROUGH'
                            ? 'Strong Follow-Through'
                            : selectedCall.aiReactionLabel === 'MODERATE_MOVE'
                              ? 'Moderate Move'
                              : selectedCall.aiReactionLabel}
                          {typeof selectedCall.aiConvictionScore === 'number'
                            ? ` (${selectedCall.aiConvictionScore}/10)`
                            : ''}
                        </span>
                      )}
                      {selectedCall.sourceConfirmCount && selectedCall.sourceConfirmCount > 1 && (
                        <span className="text-indigo-700 dark:text-indigo-300">
                          · {selectedCall.sourceConfirmCount} Sources
                        </span>
                      )}
                      {typeof selectedCall.trendAligned === 'boolean' && (
                        <span
                          className={
                            selectedCall.trendAligned
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-amber-700 dark:text-amber-300'
                          }
                        >
                          · {selectedCall.trendAligned ? 'Trend Aligned ✓' : 'Counter-Trend'}
                        </span>
                      )}
                    </div>
                  </div>
                  {selectedCall.aiReactionNote && (
                    <p className="text-xs font-medium text-slate-800 dark:text-slate-100 leading-snug">
                      {selectedCall.aiReactionNote}
                    </p>
                  )}
                  {selectedCall.confirmedSources && selectedCall.confirmedSources.length > 1 && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      Confirmed across: {selectedCall.confirmedSources.join(', ')}
                    </p>
                  )}
                </div>
              )}

              {/* Locked Static Levels 4-Box Grid (Pending when WATCHLIST) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Entry Range (Static)
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                    {selectedCall.status === 'WATCHLIST'
                      ? 'Pending'
                      : formatEntryRange(selectedCall)}
                  </div>
                  {selectedCall.status !== 'WATCHLIST' &&
                    typeof selectedCall.entry === 'number' &&
                    typeof selectedCall.entryMin === 'number' && (
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                        Pivot {formatInr(selectedCall.entry)}
                      </div>
                    )}
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Static SL</div>
                  <div className="mt-0.5 text-sm font-extrabold text-red-600 dark:text-red-400 tabular-nums">
                    {selectedCall.status === 'WATCHLIST'
                      ? 'Pending'
                      : formatInr(selectedCall.sl)}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Static Target</div>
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
                  Watchlist me added — 09:20:05 IST par completed 09:15–09:20 5m candle se Final Top {NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} SL-Limit levels lock honge.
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
                    <div className="text-[10.5px] text-slate-500">Sector (-0.5..1.5)</div>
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
                  {typeof selectedCall.limitRr === 'number' && (
                    <div>Worst-Fill R:R: 1:{selectedCall.limitRr.toFixed(2)}</div>
                  )}
                  {typeof selectedCall.costR === 'number' && (
                    <div>Cost Tier: {selectedCall.costR.toFixed(2)}R</div>
                  )}
                  {selectedCall.surveillanceStale && (
                    <div className="font-bold text-amber-700 dark:text-amber-300">
                      Surveillance: STALE (½ Qty)
                    </div>
                  )}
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
          aria-label={`Intraday News Desk Master Spec v${NEWS_DESK_CONFIG.SPEC_VERSION} Rules`}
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
                  Intraday News Desk — Master Spec v{NEWS_DESK_CONFIG.SPEC_VERSION}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  09:20:05 Static SL-Limit Lock · 09:20–11:30 Entry Window · Asia/Kolkata IST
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
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 space-y-1">
                <div className="font-bold text-slate-900 dark:text-white">
                  1. Watchlist → 09:20:05 IST Final Top {NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} SL-Limit Lock
                </div>
                <p className="leading-relaxed">
                  Night ingest (15:30 → 08:45) + Fail-Closed Gemini AI Reaction &amp; Multi-Source filter WATCHLIST banata hai. 09:20:05 IST (grace till 09:23) par completed 09:15–09:20 5m candle + 5m exhaustion guard (range ≤ {NEWS_DESK_CONFIG.FIRST_5M_EXHAUSTION_MAX_ATR_MULT}× ATR, no opposite close &gt; {NEWS_DESK_CONFIG.FIRST_5M_OPPOSITE_CLOSE_ATR_MULT}× ATR) + NSE tiered tick size se Final Rank #1–#{NEWS_DESK_CONFIG.MORNING_MAX_LOCKED} lock hote hain: Trigger = 5m High/Low ± 1 tick, Limit = Trigger ± {NEWS_DESK_CONFIG.SL_LIMIT_BUFFER_ATR_MULT}× ATR, Risk = clamp({NEWS_DESK_CONFIG.RISK_BASE_ATR_MULT}× ATR, 1%–2.5% of Trigger), Target = {NEWS_DESK_CONFIG.TARGET_RISK_MULT}× Risk (Dual R:R ≥ {NEWS_DESK_CONFIG.MIN_REAL_RR.toFixed(1)} trigger &amp; ≥ {NEWS_DESK_CONFIG.MIN_LIMIT_REAL_RR.toFixed(1)} limit).
                </p>
                <p className="text-[11px] text-blue-700 dark:text-blue-300">
                  Aasan bhasha: 09:20:05 IST par completed pehli 5-min candle ke baad SL-Limit Trigger, Limit, SL aur Target lock ho jate hain — seedha broker me MIS SL-Limit order lagao.
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 space-y-1">
                <div className="font-bold text-slate-900 dark:text-white">
                  2. 09:20–11:30 SL-Limit Window &amp; Zero Look-Ahead Execution
                </div>
                <p className="leading-relaxed">
                  PENDING → TRIGGERED sirf 09:20–11:30 IST ke beech allowed hai; 11:30 ke baad untouched calls OUT_OF_RANGE mark hoti hain. Conservative SL-Limit fill (gap-past-trigger = limit fill, else trigger fill) aur triggering 5m bar par sirf SL check hota hai (same bar TARGET_HIT nahi gina jata). 15:15 IST par open trades CLOSED_1515.
                </p>
                <p className="text-[11px] text-blue-700 dark:text-blue-300">
                  Aasan bhasha: Morning news ka asar subah 09:20–11:30 tak hota hai; dopahar me stale entry nahi li jati.
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 space-y-1">
                <div className="font-bold text-slate-900 dark:text-white">
                  3. Live Sectoral Score, Liquidity Tiers &amp; Surveillance Guard
                </div>
                <p className="leading-relaxed">
                  Turnover &lt; ₹{NEWS_DESK_CONFIG.MIN_TURNOVER_SKIP_CR} Cr SKIP, ₹{NEWS_DESK_CONFIG.MIN_TURNOVER_SKIP_CR}–{NEWS_DESK_CONFIG.MIN_DAILY_TURNOVER_CR} Cr LOW LIQUIDITY (0.5× qty, {NEWS_DESK_CONFIG.COST_R_LOW_LIQUIDITY}R cost), ≥ ₹{NEWS_DESK_CONFIG.MIN_DAILY_TURNOVER_CR} Cr LIQUID ({NEWS_DESK_CONFIG.COST_R_LIQUID}R cost). Live NSE series/circuit-band + ASM/GSM surveillance check (stale feed caps qty to 0.5×). Max {NEWS_DESK_CONFIG.DAY_MAX_OPEN_TRADES} filled trades/day, total open risk ≤ {NEWS_DESK_CONFIG.DAY_MAX_OPEN_RISK_PCT.toFixed(1)}% capital, max {NEWS_DESK_CONFIG.DAY_MAX_TRADES_PER_SECTOR}/sector.
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 space-y-1">
                <div className="font-bold text-slate-900 dark:text-white">
                  4. Server-Enforced STOP FOR TODAY Kill Switch &amp; 90-Day Ledger
                </div>
                <p className="leading-relaxed">
                  Risk defaults to {NEWS_DESK_CONFIG.DEFAULT_RISK_PCT.toFixed(1)}% (max {NEWS_DESK_CONFIG.MAX_RISK_PCT.toFixed(1)}%). STOP FOR TODAY triggers at {NEWS_DESK_CONFIG.DAY_MAX_SL_HITS} SL hits, ≤ {NEWS_DESK_CONFIG.DAY_MAX_LOSS_R.toFixed(1)}R net loss, or ≤ {NEWS_DESK_CONFIG.DAY_MAX_LOSS_CAPITAL_PCT}% capital — backend immediately blocks all remaining PENDING calls as SKIPPED_KILL_SWITCH. Win Rate sirf TARGET_HIT, SL_HIT, CLOSED_1515 se calculate hota hai (min {NEWS_DESK_CONFIG.MIN_WINRATE_SAMPLE_SIZE} decided trades).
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
