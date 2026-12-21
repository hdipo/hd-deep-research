import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  AlertTriangle,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cloud,
  Download,
  ExternalLink,
  FileText,
  Info,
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
  LockedCallSection,
  LockedDeskResponse,
  LockedSystemCall,
  PortfolioHolding,
  PortfolioPurpose,
  SwingMarket,
  UserAppSettings,
} from '../types';
import { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';
import { downloadLockedCallPdf } from '../utils/pdfExport';
import { getIstDateIso, normalizeExchangeSymbol, toSafeHttpUrl } from '../utils/safeHelpers';
import {
  formatSessionCopy,
  getLockedCallCardGuardState,
  isLockedHealthGuardV2UiEnabled,
  resolveClientMarketSession,
} from '../utils/lockedCallUiGuard';
import {
  isStickyLiveCallsUiEnabled,
  loadLockedVault,
  mergeVaultSources,
  reconcileDeskWithVault,
  saveLockedVault,
} from '../utils/lockedCallVault';
import {
  signInFirebaseWithGoogle,
  subscribeFirebaseUser,
} from '../lib/firebaseNewsClient';
import {
  loadLockedCallsFromFirestore,
  syncLockedCallsToFirestore,
} from '../lib/firebaseLockedCallsClient';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';
import { ParameterAuditList, SectionRulesModal } from './ParameterChecklist';
import { StrictPicksFunnelStrip } from './StrictPicksFunnelStrip';
import { HealthLabelBadge, isHealthLabelUiEnabled } from './HealthLabelBadge';
import {
  EntryStatusBadgeV2,
  LongReportV2ModalDetails,
  MarketLineBannerV2,
} from './LongReportV2Sections';
import {
  computeEnteredLivePnlV2,
  computeEntryBadgeV2,
  computeFairValueComparisonV2,
  extractRealReportMetaV2,
  formatMarketLineV2,
  formatMarketSessionLabelV2,
  formatRiskRewardWithBaseV2,
  isReportV2UiEnabled,
} from '../utils/longReportV2';
import { DEFAULT_LOCKED_CALLS_CONFIG } from '../../server/lockedCallsConfig';

interface LockedDeskViewProps {
  section: LockedCallSection;
  remoteConfig?: RemoteAppConfig | null;
  userSettings: UserAppSettings;
  portfolioSymbols?: string[];
  portfolioHoldings?: PortfolioHolding[];
  onOpenDeepResearch: (symbol: string) => void;
  onQuickAddPortfolio: (prefill: {
    symbol: string;
    companyName: string;
    market: SwingMarket;
    entryPrice: number;
    purpose: PortfolioPurpose;
    buyDate?: string;
  }) => void;
}

const CACHE_PREFIX = 'hd_locked_desk_cache_v3_INDIA_90D_';

function fmtPrice(val: number, _currency: '₹' = '₹'): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: val >= 1000 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtIstHitTime(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return `${d.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })} IST`;
  } catch {
    return null;
  }
}

function fmtCompactRangePrice(val: number, _currency: '₹' = '₹'): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: val >= 500 ? 0 : 1,
  })}`;
}

function fmtSignedPct(val: number): string {
  if (!Number.isFinite(val)) return '0.0%';
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function pctDiff(base: number, target: number): string {
  if (!base || base <= 0) return '';
  const pct = ((target - base) / base) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function fmtCallDateTimeIst(iso?: string, fallbackDate?: string): string {
  if (!iso) return fallbackDate || '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallbackDate || iso;
  try {
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return fallbackDate || iso;
  }
}

function normalizeBaseSymbol(symbol: string): string {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
}

function pickEarlierLockedCall(a: LockedSystemCall, b: LockedSystemCall): LockedSystemCall {
  const aMs = Date.parse(a.calledAt);
  const bMs = Date.parse(b.calledAt);
  if (!Number.isNaN(aMs) && !Number.isNaN(bMs) && aMs !== bMs) {
    return aMs < bMs ? a : b;
  }
  if (a.market !== b.market) {
    return a.market === 'NSE' ? a : b;
  }
  return String(a.id || '').localeCompare(String(b.id || '')) <= 0 ? a : b;
}

function sanitizeDeskResponse(resp: LockedDeskResponse): LockedDeskResponse {
  const liveBySymbol = new Map<string, LockedSystemCall>();
  for (const call of resp.liveCalls || []) {
    if (!call || call.section !== resp.section) continue;
    const baseSym = normalizeBaseSymbol(call.symbol);
    if (!baseSym) continue;
    const existing = liveBySymbol.get(baseSym);
    liveBySymbol.set(baseSym, existing ? pickEarlierLockedCall(existing, call) : call);
  }

  const closedByKey = new Map<string, LockedSystemCall>();
  for (const call of resp.closedCalls || []) {
    if (!call || call.section !== resp.section) continue;
    const baseSym = normalizeBaseSymbol(call.symbol);
    if (!baseSym) continue;
    const dayKey = String(call.calledAt || '').slice(0, 10) || call.id;
    const semKey = `${baseSym}:${dayKey}`;
    const existing = closedByKey.get(semKey);
    closedByKey.set(semKey, existing ? pickEarlierLockedCall(existing, call) : call);
  }

  const liveCalls = Array.from(liveBySymbol.values()).map((c, idx) => ({
    ...c,
    rank: idx + 1,
  }));
  const closedCalls = Array.from(closedByKey.values());

  return {
    ...resp,
    liveCalls,
    closedCalls,
    summary: resp.summary
      ? {
          ...resp.summary,
          liveCount: liveCalls.length,
          closedCount: closedCalls.length,
        }
      : resp.summary,
  };
}

function loadCache(section: LockedCallSection): LockedDeskResponse | null {
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${section}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LockedDeskResponse;
    if (
      parsed &&
      parsed.section === section &&
      Array.isArray(parsed.liveCalls) &&
      Array.isArray(parsed.closedCalls)
    ) {
      return sanitizeDeskResponse(parsed);
    }
  } catch {
    // ignore
  }
  return null;
}

function saveCache(data: LockedDeskResponse): void {
  try {
    localStorage.setItem(
      `${CACHE_PREFIX}${data.section}`,
      JSON.stringify(sanitizeDeskResponse(data))
    );
  } catch {
    // ignore
  }
}

function downloadCallReasonFile(call: LockedSystemCall) {
  const isLong = call.section === 'long_term';
  const lines = [
    `HD DEEP RESEARCH — CALL REASON REPORT`,
    `======================================`,
    `Stock       : ${call.symbol} (${call.companyName})`,
    `Exchange    : ${call.exchange} · Sector: ${call.sector}`,
    `Strategy    : ${isLong ? 'Long Term (1Y+)' : 'Swing (1W–2M)'}`,
    `Call Time   : ${fmtCallDateTimeIst(call.calledAt, call.callDateLabel)}`,
    ...(!isLong && call.callExpiryLabel ? [`Call Expiry : ${call.callExpiryLabel}`] : []),
    `HD Rating   : ${call.hdRating.toFixed(1)}/10 (${call.passCount}/${call.totalChecks} Checks Passed)`,
    `Status      : ${call.status}`,
    ``,
    `PRICE LEVELS`,
    `--------------------------------------`,
    `Entry Zone  : ${fmtPrice(call.entryMin, call.currency)} – ${fmtPrice(call.entryMax, call.currency)} (Ref ${fmtPrice(call.entryPriceRef, call.currency)})`,
    `Stoploss    : ${fmtPrice(call.stopLoss, call.currency)} (${pctDiff(call.entryPriceRef, call.stopLoss)})`,
    `Target 1    : ${fmtPrice(call.target1, call.currency)} (${pctDiff(call.entryPriceRef, call.target1)})`,
    `Target 2    : ${fmtPrice(call.target2, call.currency)} (${pctDiff(call.entryPriceRef, call.target2)}) · R:R ${call.riskReward}`,
    `Live Price  : ${fmtPrice(call.currentPrice, call.currency)} (${fmtSignedPct(call.liveReturnPct)})`,
    ``,
    `KYU RECOMMEND KIYA (FULL REASON)`,
    `--------------------------------------`,
    `Why Selected: ${call.rationale}`,
    `Kab Entry   : ${call.entryRule}`,
    `Kab Exit    : ${call.exitRule}`,
    `SL Logic    : ${call.slLogic}`,
    `Target Logic: ${call.targetLogic}`,
    ``,
    `8-POINT A+ AUDIT CHECKS`,
    `--------------------------------------`,
    ...(call.parameters || []).map(
      (p, idx) => `${idx + 1}. [${p.status}] ${p.name}: ${p.value} — ${p.note}`
    ),
    ``,
    `Disclaimer: Educational stock research report. Verify position sizing & risk before investing.`,
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `HD-Call-${call.symbol}-${call.calledAt.slice(0, 10)}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

function renderStatusBadge(
  call: LockedSystemCall,
  activeBadgeLabel = 'LIVE',
  showClosedMarketBadge = false
) {
  switch (call.status) {
    case 'TARGET_2_HIT':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 text-[11px] font-bold">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>{call.stickyState === 'TARGET_HIT' ? 'TARGET HIT' : 'TARGET 2 HIT'}</span>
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
    case 'EXPIRED':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 text-[11px] font-bold">
          <Clock className="w-3.5 h-3.5" />
          <span>EXPIRED</span>
        </span>
      );
    case 'MANUAL_EXIT':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 text-[11px] font-bold">
          <XCircle className="w-3.5 h-3.5" />
          <span>MANUAL EXIT</span>
        </span>
      );
    case 'TARGET_1_HIT':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 text-white px-2 py-0.5 text-[11px] font-bold">
          <Target className="w-3.5 h-3.5" />
          <span>T1 HIT · 30% BOOKED</span>
        </span>
      );
    default:
      if (activeBadgeLabel !== 'LIVE') {
        if (!showClosedMarketBadge) return null;
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 px-2 py-0.5 text-[10.5px] font-bold">
            <span>{activeBadgeLabel}</span>
          </span>
        );
      }
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 px-2 py-0.5 text-[11px] font-bold">
          <span>{activeBadgeLabel}</span>
        </span>
      );
  }
}

export const LockedDeskView: React.FC<LockedDeskViewProps> = ({
  section,
  remoteConfig,
  userSettings,
  portfolioSymbols = [],
  portfolioHoldings = [],
  onOpenDeepResearch,
  onQuickAddPortfolio,
}) => {
  const market: SwingMarket = 'NSE';
  const [subTab, setSubTab] = useState<'live' | 'closed'>('live');
  const [data, setData] = useState<LockedDeskResponse | null>(() => loadCache(section));
  const [selectedCall, setSelectedCall] = useState<LockedSystemCall | null>(null);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isCheckingNew, setIsCheckingNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addedSymbol, setAddedSymbol] = useState<string | null>(null);
  const [confirmCloseCallId, setConfirmCloseCallId] = useState<string | null>(null);
  const [closingCallId, setClosingCallId] = useState<string | null>(null);
  const [enteredPricesBySymbol, setEnteredPricesBySymbol] = useState<Record<string, number>>({});
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [cloudLockStatus, setCloudLockStatus] = useState<'idle' | 'syncing' | 'synced'>('idle');
  const cloudVaultRef = useRef<Record<LockedCallSection, LockedSystemCall[]>>({
    swing: [],
    long_term: [],
  });

  const isSwing = section === 'swing';
  const title = isSwing ? 'Swing' : 'Long Term';
  const ownedSet = new Set(portfolioSymbols.map((s) => normalizeExchangeSymbol(s)));
  const portfolioEntryBySymbol = new Map<string, number>();
  for (const h of portfolioHoldings) {
    const sym = normalizeExchangeSymbol(h.symbol);
    if (sym && Number.isFinite(h.entryPrice) && h.entryPrice > 0) {
      portfolioEntryBySymbol.set(sym, h.entryPrice);
    }
  }
  const healthGuardV2Ui = isLockedHealthGuardV2UiEnabled();
  const reportV2Active = isReportV2UiEnabled() || Boolean(data?.reportV2Enabled);
  const marketSession = resolveClientMarketSession(data?.marketSession);
  const sessionLabelV2 = formatMarketSessionLabelV2(marketSession);

  useBodyScrollLock(Boolean(selectedCall) || rulesModalOpen);

  useEffect(() => {
    const unsub = subscribeFirebaseUser((user) => {
      setFirebaseUser(user);
      if (!user) {
        setCloudLockStatus('idle');
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    setConfirmCloseCallId(null);
    if (!selectedCall) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedCall(null);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selectedCall]);

  const activeSectionRef = useRef<LockedCallSection>(section);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  activeSectionRef.current = section;

  const reconcileMissingOnServer = useCallback(
    async (
      targetSection: LockedCallSection,
      missingCalls: LockedSystemCall[],
      reqId: number,
      signal: AbortSignal
    ) => {
      if (missingCalls.length === 0) return;
      try {
        const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
        const res = await authFetch(`${apiBase}/api/locked-calls/reconcile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            section: targetSection,
            market,
            language: userSettings.language,
            calls: missingCalls,
          }),
          signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as { desk?: LockedDeskResponse };
        if (!json?.desk) return;
        const reconciledClean = sanitizeDeskResponse(json.desk);
        const combinedVault = mergeVaultSources(
          targetSection,
          loadLockedVault(targetSection),
          cloudVaultRef.current[targetSection] || []
        );
        const { mergedDesk, nextVaultCalls } = reconcileDeskWithVault({
          serverDesk: reconciledClean,
          vaultCalls: combinedVault,
        });
        saveLockedVault(targetSection, nextVaultCalls);
        saveCache(mergedDesk);

        if (
          reqId === requestSeqRef.current &&
          targetSection === activeSectionRef.current &&
          mergedDesk.section === activeSectionRef.current
        ) {
          setData(mergedDesk);
        }
      } catch {
        // Vault-merged UI state already keeps all locked calls pinned safely
      }
    },
    [remoteConfig?.apiBaseUrl, userSettings.language]
  );

  const fetchDesk = useCallback(
    async (targetSection: LockedCallSection, evaluateNew = false) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqId = ++requestSeqRef.current;

      if (evaluateNew) {
        setIsCheckingNew(true);
      } else {
        setIsLoading(true);
      }
      setError(null);

      try {
        const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
        const url = `${apiBase}/api/locked-calls?section=${targetSection}&market=${market}&language=${userSettings.language}&evaluateNew=${evaluateNew ? '1' : '0'}`;
        const res = await authFetch(url, { signal: controller.signal });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || `Sync failed (${res.status})`);
        }
        const cleaned = sanitizeDeskResponse(json as LockedDeskResponse);
        const combinedVault = mergeVaultSources(
          targetSection,
          loadLockedVault(targetSection),
          cloudVaultRef.current[targetSection] || []
        );
        const { mergedDesk, missingActiveCalls, nextVaultCalls } = reconcileDeskWithVault({
          serverDesk: cleaned,
          vaultCalls: combinedVault,
        });
        saveLockedVault(targetSection, nextVaultCalls);
        saveCache(mergedDesk);

        // Guard against stale / cross-tab responses overwriting current active desk state
        if (
          reqId === requestSeqRef.current &&
          targetSection === activeSectionRef.current &&
          mergedDesk.section === activeSectionRef.current
        ) {
          setData(mergedDesk);
        }

        // If stateless container restart dropped any active call from server disk,
        // automatically re-hydrate the server & refresh live prices in background!
        if (missingActiveCalls.length > 0) {
          void reconcileMissingOnServer(
            targetSection,
            missingActiveCalls,
            reqId,
            controller.signal
          );
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        if (reqId === requestSeqRef.current && targetSection === activeSectionRef.current) {
          setError(
            err instanceof Error
              ? err.message
              : 'Live calls sync nahi ho paye. Internet check karke retry karein.'
          );
        }
      } finally {
        if (reqId === requestSeqRef.current && targetSection === activeSectionRef.current) {
          setIsLoading(false);
          setIsCheckingNew(false);
        }
      }
    },
    [reconcileMissingOnServer, remoteConfig?.apiBaseUrl, userSettings.language]
  );

  // Fully automatic sync whenever section changes, every 60s, and on tab focus/reconnect
  useEffect(() => {
    activeSectionRef.current = section;
    setData(loadCache(section));
    setSubTab('live');
    setSelectedCall(null);
    setError(null);
    void fetchDesk(section, false);

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchDesk(section, false);
      }
    }, 60_000);

    const handleResumeSync = () => {
      if (document.visibilityState === 'visible') {
        void fetchDesk(section, false);
      }
    };
    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('online', handleResumeSync);

    return () => {
      window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('online', handleResumeSync);
      abortControllerRef.current?.abort();
    };
  }, [section, fetchDesk]);

  const loadedCloudKeyRef = useRef<string>('');

  // Load Firestore Cloud Lock calls once per (user, section) to hydrate cross-device vault without extra reads
  useEffect(() => {
    if (!firebaseUser || !firebaseUser.emailVerified) {
      loadedCloudKeyRef.current = '';
      return;
    }
    const key = `${firebaseUser.uid}:${section}`;
    if (loadedCloudKeyRef.current === key) return;
    let cancelled = false;

    const loadCloud = async () => {
      try {
        setCloudLockStatus('syncing');
        const cloudCalls = await loadLockedCallsFromFirestore(section);
        if (cancelled) return;
        loadedCloudKeyRef.current = key;
        cloudVaultRef.current[section] = cloudCalls;
        const mergedVault = mergeVaultSources(section, loadLockedVault(section), cloudCalls);
        saveLockedVault(section, mergedVault);

        setData((prev) => {
          const stickyUiActive = isStickyLiveCallsUiEnabled() || Boolean(prev?.stickyModeEnabled);
          if (!prev || prev.section !== section) {
            if (!stickyUiActive || mergedVault.length === 0) return prev;
            const openSeed = mergedVault.filter((c) => !c.isClosed);
            const closedSeed = mergedVault.filter((c) => c.isClosed);
            const winsSeed = closedSeed.filter((c) => c.outcome === 'WIN').length;
            const lossesSeed = closedSeed.filter((c) => c.outcome === 'LOSS').length;
            const decidedSeed = winsSeed + lossesSeed;
            const seededDesk: LockedDeskResponse = {
              section,
              market,
              language: userSettings.language,
              syncedAt: new Date().toISOString(),
              marketRegime: 'NEUTRAL',
              marketNote: 'Cloud locked OPEN calls sync ho rahe hain...',
              summary: {
                liveCount: openSeed.length,
                closedCount: closedSeed.length,
                winsCount: winsSeed,
                lossesCount: lossesSeed,
                t2HitCount: closedSeed.filter((c) => c.status === 'TARGET_2_HIT').length,
                t1BookedCount: closedSeed.filter((c) => c.status === 'T1_CLOSED_PROFIT').length,
                slHitCount: closedSeed.filter((c) => c.status === 'SL_HIT').length,
                winRatePct: decidedSeed > 0 ? Math.round((winsSeed / decidedSeed) * 10000) / 100 : null,
                avgClosedReturnPct: null,
                maxLiveSlots: DEFAULT_LOCKED_CALLS_CONFIG.MAX_OPEN_CALLS,
                cadenceLabel: section === 'swing' ? 'Nifty 500 · Swing' : 'Nifty 500 · Long Term',
                retentionDays:
                  section === 'swing'
                    ? DEFAULT_LOCKED_CALLS_CONFIG.RETENTION_DAYS_SWING
                    : DEFAULT_LOCKED_CALLS_CONFIG.RETENTION_DAYS_LONG_TERM,
              },
              liveCalls: openSeed,
              closedCalls: closedSeed,
              stickyModeEnabled: true,
            };
            saveCache(seededDesk);
            if (openSeed.length > 0) {
              const controller = new AbortController();
              void reconcileMissingOnServer(
                section,
                openSeed,
                requestSeqRef.current,
                controller.signal
              );
            }
            return seededDesk;
          }
          const { mergedDesk, missingActiveCalls, nextVaultCalls } = reconcileDeskWithVault({
            serverDesk: prev,
            vaultCalls: mergedVault,
          });
          saveLockedVault(section, nextVaultCalls);
          if (missingActiveCalls.length > 0 || (stickyUiActive && mergedDesk.liveCalls.length !== prev.liveCalls.length)) {
            saveCache(mergedDesk);
            if (missingActiveCalls.length > 0) {
              const controller = new AbortController();
              void reconcileMissingOnServer(
                section,
                missingActiveCalls,
                requestSeqRef.current,
                controller.signal
              );
            }
            return mergedDesk;
          }
          return prev;
        });
        setCloudLockStatus('synced');
      } catch {
        if (!cancelled) {
          setCloudLockStatus('idle');
        }
      }
    };

    void loadCloud();
    return () => {
      cancelled = true;
    };
  }, [firebaseUser, section, reconcileMissingOnServer, userSettings.language]);

  // Mirror newly locked/updated calls to Firestore (fingerprint-deduped so zero wasted writes)
  useEffect(() => {
    if (!firebaseUser || !firebaseUser.emailVerified || !data || data.section !== section) return;
    let cancelled = false;

    const mirrorCalls = async () => {
      try {
        const allCurrent = [...(data.liveCalls || []), ...(data.closedCalls || [])];
        if (allCurrent.length === 0) return;
        const written = await syncLockedCallsToFirestore(allCurrent);
        if (!cancelled && written >= 0) {
          setCloudLockStatus('synced');
        }
      } catch {
        // Non-blocking cloud mirror
      }
    };

    void mirrorCalls();
    return () => {
      cancelled = true;
    };
  }, [firebaseUser, data, section]);

  const handleEnableCloudLock = async () => {
    try {
      setCloudLockStatus('syncing');
      await signInFirebaseWithGoogle();
    } catch {
      setCloudLockStatus('idle');
    }
  };

  const handleAddToPortfolioClick = (call: LockedSystemCall) => {
    const entryUsed = call.currentPrice || call.entryPriceRef;
    const normSym = normalizeExchangeSymbol(call.symbol);
    if (normSym && entryUsed > 0) {
      setEnteredPricesBySymbol((prev) => ({ ...prev, [normSym]: entryUsed }));
    }
    onQuickAddPortfolio({
      symbol: call.symbol,
      companyName: call.companyName,
      market: call.market,
      entryPrice: entryUsed,
      purpose: section,
      buyDate: getIstDateIso(),
    });
    setAddedSymbol(call.symbol);
    setSelectedCall(null);
    setTimeout(() => setAddedSymbol(null), 2000);
  };

  const handleManualExitClick = async (call: LockedSystemCall) => {
    if (closingCallId) return;
    setClosingCallId(call.id);
    setError(null);
    try {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const res = await authFetch(`${apiBase}/api/locked-calls/manual-exit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          section: call.section,
          market: call.market,
          language: userSettings.language,
          callId: call.id,
          exitPrice: call.currentPrice || call.entryPriceRef,
        }),
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(errJson?.error || 'Call close nahi ho paya. Dobara try karein.');
        return;
      }
      const json = (await res.json()) as { desk?: LockedDeskResponse };
      if (json?.desk) {
        const cleaned = sanitizeDeskResponse(json.desk);
        const combinedVault = mergeVaultSources(
          call.section,
          loadLockedVault(call.section),
          cloudVaultRef.current[call.section] || []
        );
        const { mergedDesk, nextVaultCalls } = reconcileDeskWithVault({
          serverDesk: cleaned,
          vaultCalls: combinedVault,
        });
        saveLockedVault(call.section, nextVaultCalls);
        saveCache(mergedDesk);
        setData(mergedDesk);
        setConfirmCloseCallId(null);
        setSelectedCall((prev) => (prev?.id === call.id ? null : prev));
      }
    } catch {
      setError('Call close karne me network error aaya. Dobara try karein.');
    } finally {
      setClosingCallId(null);
    }
  };

  const liveCalls = (data?.liveCalls || []).filter((c) => !c.isClosed);
  const closedCalls = data?.closedCalls || [];
  const visibleCalls = subTab === 'live' ? liveCalls : closedCalls;
  const summary = data?.summary;
  const stickyModeActive = isStickyLiveCallsUiEnabled() || Boolean(data?.stickyModeEnabled);
  const singleSourceLiveCount = liveCalls.length;

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-5 lg:px-8 py-2.5 sm:py-4 space-y-2.5">
      {/* Compact Header & Controls */}
      <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-2.5 sm:p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white font-display truncate">
              {title}
            </h1>
            <button
              type="button"
              onClick={() => setRulesModalOpen(true)}
              aria-label={`${title} Selection Rules`}
              title={`${title} Rules & Timeframe`}
              className="w-6 h-6 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:bg-blue-50 dark:hover:bg-blue-950/60 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 flex items-center justify-center transition-colors shrink-0"
            >
              <Info className="w-3.5 h-3.5" />
            </button>
          </div>

          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
            Nifty 500 · NSE + BSE
          </span>
        </div>

        {/* Single-Row 4-Column Compact Accuracy & Track Record Strip */}
        <div className="rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 grid grid-cols-4 divide-x divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
          <div className="px-2 py-1.5 text-center sm:text-left">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Live Calls
            </div>
            <div className="mt-0.5 text-[13.5px] sm:text-sm font-extrabold font-display tabular-nums text-blue-700 dark:text-blue-400 leading-tight">
              {summary ? `${singleSourceLiveCount}/${summary.maxLiveSlots}` : '—'}
            </div>
          </div>

          <div className="px-2 py-1.5 text-center sm:text-left">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Closed {isSwing ? '3M' : '12M'}
            </div>
            <div className="mt-0.5 text-[13.5px] sm:text-sm font-extrabold font-display tabular-nums text-slate-900 dark:text-white leading-tight">
              {summary ? summary.closedCount : '—'}
            </div>
          </div>

          <div className="px-2 py-1.5 text-center sm:text-left">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              Accuracy
            </div>
            <div
              className={`mt-0.5 text-[13px] sm:text-sm font-extrabold font-display tabular-nums leading-tight ${
                summary?.winRatePct === null || summary?.winRatePct === undefined
                  ? 'text-slate-500 dark:text-slate-400'
                  : summary.winRatePct >= 65
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : summary.winRatePct >= 50
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-red-600 dark:text-red-400'
              }`}
            >
              {summary?.winRatePct !== null && summary?.winRatePct !== undefined
                ? `${summary.winRatePct.toFixed(0)}%`
                : 'Track'}
            </div>
          </div>

          <div className="px-2 py-1.5 text-center sm:text-left">
            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none truncate">
              W / SL
            </div>
            <div className="mt-0.5 text-[13px] sm:text-sm font-extrabold font-display tabular-nums leading-tight">
              <span className="text-emerald-700 dark:text-emerald-400">
                {summary ? summary.winsCount : 0}W
              </span>
              <span className="text-slate-400 mx-0.5">/</span>
              <span className="text-red-600 dark:text-red-400">
                {summary ? summary.slHitCount : 0}SL
              </span>
            </div>
          </div>
        </div>

        {/* Compact Market Regime + Sync + Cloud Lock Strip */}
        <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300">
          {data?.marketRegime === 'REGIME_UNKNOWN' ? (
            <div className="flex items-center gap-1.5 min-w-0 text-amber-800 dark:text-amber-300 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="leading-snug truncate">
                {data?.marketNote ||
                  `Benchmark regime unavailable (REGIME_UNKNOWN) — new ${isSwing ? 'Swing' : 'Long Term'} discovery paused (fail-closed).`}
              </span>
            </div>
          ) : reportV2Active ? (
            <div className="min-w-0">
              <MarketLineBannerV2
                line={formatMarketLineV2(data?.benchRet1M)}
                isStrong={typeof data?.benchRet1M === 'number' && data.benchRet1M > 0}
              />
            </div>
          ) : (
            <div className="flex items-center gap-1.5 min-w-0">
              <ShieldCheck
                className={`w-3.5 h-3.5 shrink-0 ${
                  data?.marketRegime === 'WEAK'
                    ? 'text-red-600 dark:text-red-400'
                    : data?.marketRegime === 'BULLISH'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                }`}
              />
              <span className="leading-snug truncate">
                {data?.marketNote || 'Live market status check ho raha hai...'}
              </span>
            </div>
          )}

          <div className="flex items-center gap-2 shrink-0 text-[10.5px] font-semibold tabular-nums">
            <span
              title={
                data?.lastAutoScanAt
                  ? `Live Price Sync: ${data?.syncedAt ? fmtCallDateTimeIst(data.syncedAt) : 'Active'} · Last New-Call Scan: ${fmtCallDateTimeIst(data.lastAutoScanAt)}`
                  : 'Live Price Auto-Sync Active'
              }
              className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300"
            >
              <RefreshCw
                className={`w-3 h-3 ${
                  isLoading || isCheckingNew
                    ? 'animate-spin text-blue-600 dark:text-blue-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              />
              <span>
                {data?.syncedAt
                  ? fmtCallDateTimeIst(data.syncedAt)
                  : data?.lastAutoScanAt
                    ? fmtCallDateTimeIst(data.lastAutoScanAt)
                    : isLoading || isCheckingNew
                      ? 'Syncing...'
                      : 'Auto-Sync'}
              </span>
            </span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            {firebaseUser?.emailVerified ? (
              <span
                title="Active calls cloud me locked hain — restart ya device change par gayab nahi honge"
                className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"
              >
                <Cloud className="w-3 h-3 shrink-0" />
                <span>{cloudLockStatus === 'syncing' ? 'Sync...' : 'Locked'}</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={handleEnableCloudLock}
                title="Google Cloud Sync chalu karein taaki calls har device aur restart par safe rahein"
                className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline"
              >
                <Cloud className="w-3 h-3 shrink-0" />
                <span>Cloud Sync</span>
              </button>
            )}
          </div>
        </div>

        {data?.strictPicksFunnel && (
          <StrictPicksFunnelStrip funnel={data.strictPicksFunnel} />
        )}

        {data?.newCallIssuedMessage && (
          <div className="rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 px-2.5 py-1.5 text-[11px] text-blue-900 dark:text-blue-200 leading-snug">
            {data.newCallIssuedMessage}
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-2.5 py-1.5 text-[11px] text-red-800 dark:text-red-200 flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Compact Live vs Closed Sub-Tabs */}
        <div className="flex items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => setSubTab('live')}
            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[32px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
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
            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[32px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
              subTab === 'closed'
                ? 'bg-slate-900 dark:bg-blue-700 text-white'
                : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>Closed ({closedCalls.length})</span>
          </button>
        </div>
      </section>

      {/* Calls List (Compact Square Cards — Click Stock for Clean Separated Details) */}
      {isLoading && !data ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center">
          <RefreshCw className="w-6 h-6 text-blue-600 animate-spin mx-auto" />
          <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-300">
            Live calls load ho rahe hain...
          </p>
        </div>
      ) : visibleCalls.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-1.5">
          <div className="text-base font-semibold text-slate-900 dark:text-white">
            {subTab === 'live'
              ? 'Abhi koi active Live Call nahi hai'
              : `Abhi koi Closed Call nahi hai (${isSwing ? '3M' : '12M'})`}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {subTab === 'live'
              ? 'Sirf high-conviction A+ setup milne par hi call aayega.'
              : 'SL ya Target 2 hit hone par call automatically yahan show hoga.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {visibleCalls.map((call) => {
            const isWin = call.liveReturnPct >= 0;
            const refMid = call.entryPriceRef || (call.entryMin + call.entryMax) / 2;
            const normSym = normalizeExchangeSymbol(call.symbol);
            const isInPortfolio = ownedSet.has(normSym) || Boolean(enteredPricesBySymbol[normSym]);
            const actualEntryPrice =
              portfolioEntryBySymbol.get(normSym) ?? enteredPricesBySymbol[normSym] ?? null;
            const callDateTime = fmtCallDateTimeIst(call.calledAt, call.callDateLabel);
            const displayPrice =
              call.isClosed && call.closedPrice ? call.closedPrice : call.currentPrice;
            const guard = getLockedCallCardGuardState(call, marketSession, healthGuardV2Ui);
            const entryBadgeV2 = reportV2Active
              ? computeEntryBadgeV2({
                  currentPrice: call.currentPrice,
                  entryMin: call.entryMin,
                  entryMax: call.entryMax,
                  isEntered: isInPortfolio,
                })
              : null;
            const enteredPnlV2 = reportV2Active
              ? computeEnteredLivePnlV2({
                  isEntered: isInPortfolio,
                  actualEntryPrice,
                  currentPrice: displayPrice,
                })
              : null;
            const fvCompV2 = reportV2Active
              ? computeFairValueComparisonV2(
                  displayPrice,
                  extractRealReportMetaV2(call).fairValue
                )
              : null;
            const cardStatusBadgeLabel = reportV2Active
              ? sessionLabelV2
              : guard.activeStatusBadgeLabel;
            const cardPriceHeading = reportV2Active
              ? call.isClosed
                ? 'Exit'
                : sessionLabelV2
              : guard.livePriceHeading;
            const hasHealthLabelV2 =
              !call.isClosed &&
              Boolean(call.healthLabelV2) &&
              (isHealthLabelUiEnabled() || Boolean(call.healthLabelV2));
            const blockedByHealthLabelV2 =
              hasHealthLabelV2 &&
              (call.healthLabelV2 === 'WARNING' || call.healthLabelV2 === 'EXIT_SUGGESTED');
            const disableBoughtBtn = guard.disableBoughtButton || blockedByHealthLabelV2;
            const showEntryMatLein = guard.showEntryMatLeinTag || blockedByHealthLabelV2;
            const displayWarningText = formatSessionCopy(
              call.parameterWarning,
              marketSession.isOpen,
              healthGuardV2Ui
            );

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
                  {/* Row 1: Rank + Stock Symbol + Status Left | Live Price + % Right */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1">
                        {!call.isClosed && typeof call.rank === 'number' && (
                          <span
                            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums leading-none ${
                              call.rank === 1
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-900 dark:bg-slate-700 text-white'
                            }`}
                          >
                            {call.rank === 1 ? '#1 Top' : `#${call.rank}`}
                          </span>
                        )}
                        <h2 className="text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors leading-tight">
                          {call.symbol}
                        </h2>
                        {renderStatusBadge(call, cardStatusBadgeLabel, reportV2Active)}
                        {reportV2Active && !call.isClosed && entryBadgeV2 && (
                          <EntryStatusBadgeV2 badge={entryBadgeV2} />
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {call.companyName} · {call.exchange}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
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
                        <span className="text-slate-300 dark:text-slate-700">·</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {call.sector}
                        </span>
                        {reportV2Active && fvCompV2 && (
                          <>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-400 tabular-nums">
                              {fvCompV2.label}
                            </span>
                          </>
                        )}
                        {!reportV2Active && isInPortfolio && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 text-[10px] font-semibold">
                            <Briefcase className="w-2.5 h-2.5" />
                            <span>Owned</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-[9.5px] font-medium uppercase tracking-wide text-slate-400 dark:text-slate-500 leading-none">
                        {cardPriceHeading}
                      </div>
                      <div className="mt-0.5 text-[16px] font-extrabold tracking-tight text-slate-900 dark:text-white font-display tabular-nums leading-tight">
                        {fmtPrice(displayPrice, call.currency)}
                      </div>
                      {reportV2Active && enteredPnlV2 ? (
                        enteredPnlV2.visible && enteredPnlV2.pnlPct !== null ? (
                          <div className="mt-0.5 space-y-0.5">
                            <div
                              className={`inline-flex items-center justify-end gap-0.5 text-xs font-bold tabular-nums ${
                                enteredPnlV2.pnlPct >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {enteredPnlV2.pnlPct >= 0 ? (
                                <TrendingUp className="w-3.5 h-3.5" />
                              ) : (
                                <TrendingDown className="w-3.5 h-3.5" />
                              )}
                              <span>{enteredPnlV2.formattedPct}</span>
                            </div>
                            <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                              {enteredPnlV2.baseLabel}
                            </div>
                          </div>
                        ) : (
                          (() => {
                            const entryMovePct =
                              refMid > 0 && displayPrice > 0
                                ? ((displayPrice - refMid) / refMid) * 100
                                : call.liveReturnPct;
                            const moveUp = entryMovePct >= 0;
                            return (
                              <div className="mt-0.5 space-y-0.5">
                                <div
                                  className={`inline-flex items-center justify-end gap-0.5 text-xs font-bold tabular-nums ${
                                    moveUp
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-red-600 dark:text-red-400'
                                  }`}
                                >
                                  {moveUp ? (
                                    <TrendingUp className="w-3.5 h-3.5" />
                                  ) : (
                                    <TrendingDown className="w-3.5 h-3.5" />
                                  )}
                                  <span>{fmtSignedPct(entryMovePct)}</span>
                                  <span className="text-[11px] font-normal text-slate-400 dark:text-slate-500 ml-0.5">
                                    ({call.daysHeld}d)
                                  </span>
                                </div>
                                <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                                  Entry se {moveUp ? 'upar' : 'neeche'}
                                </div>
                              </div>
                            );
                          })()
                        )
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
                          <span>{fmtSignedPct(call.liveReturnPct)}</span>
                          <span className="text-[11px] font-normal text-slate-400 dark:text-slate-500 ml-0.5">
                            ({call.daysHeld}d)
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Row 2: Compact Call Time & Expiry Strip */}
                  <div className="rounded-lg bg-blue-50/60 dark:bg-blue-950/25 border border-blue-100/90 dark:border-blue-900/40 px-2 py-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
                      <Clock className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>{callDateTime}</span>
                    </div>
                    {isSwing && call.callExpiryLabel && (
                      <div className="text-[10.5px] font-medium text-slate-600 dark:text-slate-300 tabular-nums">
                        Exp:{' '}
                        <span className="text-slate-900 dark:text-white font-semibold">
                          {call.callExpiryLabel}
                        </span>
                        {call.expiryDays > 0 && (
                          <span className="ml-1 text-blue-700 dark:text-blue-400 font-semibold">
                            ({call.expiryDays}d)
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Row 2a: Entry se Aaj Tak — Live Journey Strip (Entry Ref, Today %, High, Low) */}
                  <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/75 dark:border-slate-800/90 px-2 py-1 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-0.5 text-[10.5px] tabular-nums">
                    <span className="text-slate-600 dark:text-slate-300">
                      Entry{' '}
                      <strong className="font-bold text-slate-900 dark:text-white">
                        {fmtPrice(refMid, call.currency)}
                      </strong>
                    </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {marketSession.isOpen ? 'Aaj' : 'Last'}{' '}
                      <strong
                        className={`font-bold ${
                          call.dayChangePct >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {fmtSignedPct(call.dayChangePct)}
                      </strong>
                    </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      H{' '}
                      <strong className="font-bold text-emerald-700 dark:text-emerald-400">
                        {fmtPrice(
                          Math.max(refMid, call.highestPriceSinceCall || refMid),
                          call.currency
                        )}
                      </strong>
                      <span className="text-slate-400 dark:text-slate-500 mx-1">/</span>
                      L{' '}
                      <strong className="font-bold text-slate-800 dark:text-slate-200">
                        {fmtPrice(
                          Math.min(refMid, call.lowestPriceSinceCall || refMid),
                          call.currency
                        )}
                      </strong>
                    </span>
                  </div>

                  {/* Row 2b: PART 6 Health Label V2 (when flag ON) OR Legacy Parameter Deterioration Banner */}
                  {hasHealthLabelV2 && call.healthLabelV2 ? (
                    <HealthLabelBadge
                      label={call.healthLabelV2}
                      reason={call.healthLabelReasonV2}
                    />
                  ) : (
                    guard.showHealthBanner &&
                    displayWarningText && (
                      <div
                        className={`rounded-xl border px-3 py-2 text-[11px] leading-snug space-y-0.5 ${
                          call.healthStatus === 'DETERIORATED_WARN'
                            ? 'bg-red-50 dark:bg-red-950/45 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200'
                            : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {call.healthStatus === 'DETERIORATED_WARN'
                              ? 'WARNING / EXIT SUGGESTED · SETUP WEAK HO GAYA'
                              : 'WATCH · SETUP PAR NAZAR RAKHEIN'}
                          </span>
                        </div>
                        <div className="opacity-95">{displayWarningText}</div>
                      </div>
                    )
                  )}
                  {call.section === 'long_term' &&
                    call.thesisStatus === 'FUNDAMENTAL_BREAK' && (
                      <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/45 px-2.5 py-1.5 text-[11px] leading-snug text-red-900 dark:text-red-200 space-y-0.5 text-left">
                        <div className="flex items-center gap-1.5 font-bold">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>FUNDAMENTAL BREAK · EXIT SUGGESTED (90d Audit)</span>
                        </div>
                        {call.fundamentalBreakReasons && call.fundamentalBreakReasons.length > 0 && (
                          <div className="opacity-95 text-[10.5px]">
                            {call.fundamentalBreakReasons.join(' · ')}
                          </div>
                        )}
                      </div>
                    )}

                  {call.section === 'long_term' &&
                    (typeof call.cfoToPatRatio === 'number' ||
                      call.cfoMissingFlag ||
                      call.valuationStretchedFlag) && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                        {typeof call.cfoToPatRatio === 'number' && (
                          <span>CFO/PAT {call.cfoToPatRatio.toFixed(2)}x</span>
                        )}
                        {call.cfoMissingFlag && (
                          <span className="text-amber-700 dark:text-amber-400">
                            CFO N/A (Review)
                          </span>
                        )}
                        {call.valuationStretchedFlag && (
                          <span className="text-amber-700 dark:text-amber-400">
                            Valuation Stretched
                          </span>
                        )}
                      </div>
                    )}
                  {call.section === 'swing' &&
                    (call.earningsDateMissingFlag || call.nextEarningsDateIso) && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                        {call.earningsDateMissingFlag ? (
                          <span className="text-amber-700 dark:text-amber-400">
                            Earnings Date N/A (Review)
                          </span>
                        ) : call.nextEarningsDateIso ? (
                          <span>Next Results: {call.nextEarningsDateIso}</span>
                        ) : null}
                      </div>
                    )}
                </button>

                {/* Compact 2x2 Levels Box */}
                <div className="rounded-lg bg-slate-50/90 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 grid grid-cols-2 divide-x divide-y divide-slate-200/80 dark:divide-slate-800 overflow-hidden">
                  <div className="px-2 py-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                        Entry Zone
                      </span>
                      {showEntryMatLein && (
                        <span className="inline-flex items-center rounded bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 px-1 py-0.5 text-[9px] font-bold leading-none">
                          Entry mat lein
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[12px] font-bold text-blue-700 dark:text-blue-400 tabular-nums whitespace-nowrap">
                      {fmtCompactRangePrice(call.entryMin, call.currency)}–{fmtCompactRangePrice(call.entryMax, call.currency)}
                    </div>
                  </div>

                  <div className="px-2 py-1.5">
                    <div className="flex items-center justify-between gap-1 text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none">
                      <span>Stoploss</span>
                      {!call.isClosed &&
                        typeof call.activeTrailingSl === 'number' &&
                        call.activeTrailingSl > call.stopLoss && (
                          <span className="text-[9.5px] font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                            Trail {fmtPrice(call.activeTrailingSl, call.currency)}
                          </span>
                        )}
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1 tabular-nums whitespace-nowrap">
                      <span className="text-[12px] font-bold text-red-600 dark:text-red-400">
                        {fmtPrice(call.stopLoss, call.currency)}
                      </span>
                      <span className="text-[10px] font-semibold text-red-500/85 dark:text-red-400/80">
                        {pctDiff(refMid, call.stopLoss)}
                      </span>
                    </div>
                  </div>

                  <div className="px-2 py-1.5">
                    <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none flex items-center justify-between">
                      <span>Target 1 (30%)</span>
                      {call.t1HitAt && (
                        <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1 tabular-nums whitespace-nowrap">
                      <span className="text-[12px] font-bold text-emerald-700 dark:text-emerald-400">
                        {fmtPrice(call.target1, call.currency)}
                      </span>
                      <span className="text-[10px] font-semibold text-emerald-600/85 dark:text-emerald-400/80">
                        {pctDiff(refMid, call.target1)}
                      </span>
                    </div>
                  </div>

                  <div className="px-2 py-1.5">
                    <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 leading-none flex items-center justify-between gap-1">
                      <span>Target 2</span>
                      <span className="text-[9.5px] text-slate-400 dark:text-slate-500 truncate">
                        {reportV2Active
                          ? formatRiskRewardWithBaseV2(call.riskReward, call.entryPriceRef)
                          : `R:R ${call.riskReward}`}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1 tabular-nums whitespace-nowrap">
                      <span className="text-[12px] font-bold text-emerald-700 dark:text-emerald-400">
                        {fmtPrice(call.target2, call.currency)}
                      </span>
                      <span className="text-[10px] font-semibold text-emerald-600/85 dark:text-emerald-400/80">
                        {pctDiff(refMid, call.target2)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Compact Outcome / T1 Hit Status Strip (only when applicable) */}
                {call.isClosed && call.closedReason && (() => {
                  const closedTime = fmtIstHitTime(call.closedAt);
                  const isManualClosed = call.status === 'MANUAL_EXIT';
                  const isRuleLocked =
                    isManualClosed &&
                    call.manualCloseRuleLockActive !== false &&
                    !call.manualCloseRuleResolvedAt;
                  return (
                    <div
                      className={`rounded-xl px-2.5 py-2 text-[11.5px] font-medium leading-snug border space-y-1 ${
                        call.outcome === 'WIN'
                          ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
                          : call.outcome === 'LOSS'
                            ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/60 text-red-900 dark:text-red-200'
                            : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <div>
                        <strong>
                          {call.status === 'TARGET_2_HIT' || call.stickyState === 'TARGET_HIT'
                            ? 'Target Hit'
                            : call.status === 'SL_HIT'
                              ? 'SL Hit'
                              : isManualClosed
                                ? 'Manual Close'
                                : 'Result'}{' '}
                          ({call.closedDateLabel}
                          {closedTime ? `, ${closedTime}` : ''}):
                        </strong>{' '}
                        {call.closedReason}
                      </div>
                      {typeof call.netReturnPct === 'number' && (
                        <div className="text-[10.5px] font-semibold opacity-95 tabular-nums">
                          Net Return (after {(call.deliveryCostPct ?? 0.45).toFixed(2)}% delivery cost):{' '}
                          {fmtSignedPct(call.netReturnPct)}
                          {typeof call.netR === 'number'
                            ? ` · Net ${call.netR >= 0 ? '+' : ''}${call.netR.toFixed(2)}R`
                            : ''}
                        </div>
                      )}
                      {isManualClosed && (
                        <div
                          className={`text-[10.5px] font-semibold ${
                            isRuleLocked
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {isRuleLocked
                            ? 'Re-entry Lock Active: Jab tak original SL, Target ya Expiry nahi hoti, yeh stock dobara list me nahi aayega.'
                            : 'Original Rule Complete: Re-entry unlocked (ab naye setup par dobara aa sakta hai).'}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {!call.isClosed && call.status === 'TARGET_1_HIT' && (() => {
                  const t1Time = fmtIstHitTime(call.t1HitAt);
                  const usesBreakevenTrail =
                    call.section === 'long_term' ||
                    call.swingPolicyVersion === 'v2' ||
                    (typeof call.activeTrailingSl === 'number' &&
                      call.activeTrailingSl >= call.entryPriceRef);
                  const fallbackSl = usesBreakevenTrail
                    ? Math.round(call.entryPriceRef * 1.005 * 100) / 100
                    : Math.round(
                        (call.stopLoss + 0.5 * (call.entryPriceRef - call.stopLoss)) * 100
                      ) / 100;
                  const displayTrailSl =
                    typeof call.activeTrailingSl === 'number' &&
                    call.activeTrailingSl > call.stopLoss
                      ? call.activeTrailingSl
                      : fallbackSl;
                  return (
                    <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 px-2.5 py-2 text-[11.5px] text-emerald-900 dark:text-emerald-200 font-medium leading-snug">
                      T1 hit ({call.t1HitDateLabel}
                      {t1Time ? `, ${t1Time}` : ''}) —{' '}
                      {usesBreakevenTrail
                        ? `30% profit book karke SL ko Breakeven + Charges (${fmtPrice(displayTrailSl, call.currency)}) par trail rakhein.`
                        : `30% profit book karke SL ko 50% upar Entry ki taraf (${fmtPrice(displayTrailSl, call.currency)}) par trail rakhein.`}
                    </div>
                  );
                })()}

                {/* Compact Single-Row Action Footer */}
                <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCall(call)}
                    className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[11.5px] font-semibold transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Details ({call.passCount}/{call.totalChecks})</span>
                    <ChevronRight className="w-3 h-3 opacity-70" />
                  </button>

                  {!call.isClosed ? (
                    <button
                      type="button"
                      disabled={disableBoughtBtn}
                      title={
                        disableBoughtBtn
                          ? 'WARNING/EXIT active — Entry mat lein'
                          : undefined
                      }
                      onClick={() => {
                        if (!disableBoughtBtn) handleAddToPortfolioClick(call);
                      }}
                      className={`inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg text-[11.5px] font-semibold transition-colors shrink-0 ${
                        disableBoughtBtn
                          ? 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 opacity-50 cursor-not-allowed'
                          : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                      }`}
                    >
                      {addedSymbol === call.symbol ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Added</span>
                        </>
                      ) : (
                        <>
                          <Briefcase className="w-3.5 h-3.5" />
                          <span>{isInPortfolio ? 'Buy More' : 'Bought'}</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenDeepResearch(call.symbol)}
                      className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[32px] px-1"
                    >
                      <Search className="w-3 h-3" />
                      <span>HD Research</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* SEBI Retail Research Compliance Footer (Swing & Long Term Desks) */}
      <footer className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5">
        <div className="font-semibold text-slate-700 dark:text-slate-300">
          {data?.complianceDisclaimer ||
            'Rule-Based Quantitative Model / Educational Research Output — Not SEBI-Registered Investment Advice'}
        </div>
        <div className="text-[10.5px] opacity-90">
          {data?.dataSourceNote ||
            'Data Source: NSE/BSE Official Surveillance + Yahoo Finance Market Feeds'}
          {data?.syncedAt ? ` · Last Synced: ${fmtCallDateTimeIst(data.syncedAt)}` : ''}
          {typeof summary?.avgNetReturnPct === 'number'
            ? ` · Avg Closed Net Return (after ${(summary.deliveryCostPct ?? 0.45).toFixed(2)}% cost): ${fmtSignedPct(summary.avgNetReturnPct)}`
            : ''}
          {typeof summary?.expectancyR === 'number'
            ? ` · Expectancy: ${summary.expectancyR >= 0 ? '+' : ''}${summary.expectancyR.toFixed(2)}R`
            : ''}
        </div>
      </footer>

      {/* Full Call Reason & Research Sheet / Modal */}
      {selectedCall && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedCall.symbol} Full Call Reason`}
        >
          {/* Backdrop */}
          <button
            type="button"
            aria-label="Close report"
            onClick={() => setSelectedCall(null)}
            className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 md:backdrop-blur-[2px] touch-none"
          />

          {/* Modal File Container */}
          <div className="relative z-10 w-full sm:max-w-2xl max-h-[90vh] bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden overscroll-contain">
            {/* Scrollable Inside View — Stock Name Header is sticky inside the scroll container so touching/scrolling on the stock name scrolls the modal cleanly without leaking to background */}
            {(() => {
              const selectedGuard = getLockedCallCardGuardState(
                selectedCall,
                marketSession,
                healthGuardV2Ui
              );
              const selectedWarningText = formatSessionCopy(
                selectedCall.parameterWarning,
                marketSession.isOpen,
                healthGuardV2Ui
              );
              const selNormSym = normalizeExchangeSymbol(selectedCall.symbol);
              const selIsEntered =
                ownedSet.has(selNormSym) || Boolean(enteredPricesBySymbol[selNormSym]);
              const selActualEntry =
                portfolioEntryBySymbol.get(selNormSym) ??
                enteredPricesBySymbol[selNormSym] ??
                null;
              const selDisplayPrice =
                selectedCall.isClosed && selectedCall.closedPrice
                  ? selectedCall.closedPrice
                  : selectedCall.currentPrice;
              const selEntryBadgeV2 = reportV2Active
                ? computeEntryBadgeV2({
                    currentPrice: selectedCall.currentPrice,
                    entryMin: selectedCall.entryMin,
                    entryMax: selectedCall.entryMax,
                    isEntered: selIsEntered,
                  })
                : null;
              const selEnteredPnlV2 = reportV2Active
                ? computeEnteredLivePnlV2({
                    isEntered: selIsEntered,
                    actualEntryPrice: selActualEntry,
                    currentPrice: selDisplayPrice,
                  })
                : null;
              const modalStatusBadgeLabel = reportV2Active
                ? sessionLabelV2
                : selectedGuard.activeStatusBadgeLabel;
              const modalPriceHeadingV2 = reportV2Active
                ? selectedCall.isClosed
                  ? 'Exit Price'
                  : sessionLabelV2
                : selectedGuard.modalPriceHeading;
              return (
                <>
                  <div className="flex-1 overflow-y-auto overscroll-contain">
                    {/* Sticky Modal Header — Clear Bold Stock + Large Readable Call Time */}
                    <div className="sticky top-0 z-10 bg-white dark:bg-[#131A26] md:bg-white/95 md:dark:bg-[#131A26]/95 md:backdrop-blur-sm px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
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
                          {renderStatusBadge(selectedCall, modalStatusBadgeLabel, reportV2Active)}
                          {reportV2Active && !selectedCall.isClosed && selEntryBadgeV2 && (
                            <EntryStatusBadgeV2 badge={selEntryBadgeV2} />
                          )}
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
                            <span>{fmtCallDateTimeIst(selectedCall.calledAt, selectedCall.callDateLabel)}</span>
                          </span>
                          {selectedCall.section === 'swing' && selectedCall.callExpiryLabel && (
                            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                              Expiry:{' '}
                              <strong className="text-slate-900 dark:text-white">
                                {selectedCall.callExpiryLabel}
                              </strong>
                              {selectedCall.expiryDays > 0 && ` (${selectedCall.expiryDays}d)`}
                            </span>
                          )}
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

                    <div className="px-4 sm:px-5 py-4 space-y-3.5">
                    {/* Parameter Deterioration Warning Banner inside Modal */}
                    {selectedGuard.showHealthBanner && selectedWarningText && (
                      <div
                        className={`rounded-2xl border px-3.5 py-2.5 text-xs space-y-1 ${
                          selectedCall.healthStatus === 'DETERIORATED_WARN'
                            ? 'bg-red-50 dark:bg-red-950/45 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200'
                            : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>
                            {selectedCall.healthStatus === 'DETERIORATED_WARN'
                              ? 'WARNING / EXIT SUGGESTED: Setup Ab Weak Hai'
                              : 'WATCH: Parameter Weak Ho Rahe Hain'}
                          </span>
                        </div>
                        <p className="text-[11.5px] leading-snug opacity-95">
                          {selectedWarningText}
                        </p>
                        {selectedCall.parameterWarningReasons &&
                          selectedCall.parameterWarningReasons.length > 0 && (
                            <ul className="list-disc pl-4 text-[11px] space-y-0.5 opacity-90">
                              {selectedCall.parameterWarningReasons.map((reason, idx) => (
                                <li key={idx}>
                                  {formatSessionCopy(reason, marketSession.isOpen, healthGuardV2Ui)}
                                </li>
                              ))}
                            </ul>
                          )}
                      </div>
                    )}

                    {selectedCall.section === 'long_term' &&
                      selectedCall.thesisStatus === 'FUNDAMENTAL_BREAK' && (
                        <div className="rounded-2xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/45 px-3.5 py-2.5 text-xs text-red-900 dark:text-red-200 space-y-1">
                          <div className="flex items-center gap-1.5 font-bold">
                            <AlertTriangle className="w-4 h-4 shrink-0" />
                            <span>FUNDAMENTAL BREAK · 90-Day Periodic Re-Audit</span>
                          </div>
                          {selectedCall.fundamentalBreakReasons &&
                            selectedCall.fundamentalBreakReasons.length > 0 && (
                              <ul className="list-disc pl-4 text-[11px] space-y-0.5 opacity-95">
                                {selectedCall.fundamentalBreakReasons.map((reason, idx) => (
                                  <li key={idx}>{reason}</li>
                                ))}
                              </ul>
                            )}
                          {typeof selectedCall.activeTrailingSl === 'number' &&
                            selectedCall.activeTrailingSl > selectedCall.stopLoss && (
                              <div className="text-[11px] font-semibold">
                                Active Tightened Trailed SL:{' '}
                                {fmtPrice(selectedCall.activeTrailingSl, selectedCall.currency)}{' '}
                                (Locked original SL remains{' '}
                                {fmtPrice(selectedCall.stopLoss, selectedCall.currency)})
                              </div>
                            )}
                        </div>
                      )}

                    {/* Section 1: Live Price & Exact Price Levels */}
                    <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70 dark:border-slate-800">
                        <div>
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {modalPriceHeadingV2}
                          </div>
                          <div className="text-xl font-extrabold text-slate-900 dark:text-white font-display tabular-nums">
                            {fmtPrice(selDisplayPrice, selectedCall.currency)}
                          </div>
                        </div>
                        <div className="text-right">
                          {reportV2Active && selEnteredPnlV2 ? (
                            selEnteredPnlV2.visible && selEnteredPnlV2.pnlPct !== null ? (
                              <>
                                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                  Live P&amp;L ({selEnteredPnlV2.baseLabel})
                                </div>
                                <div
                                  className={`text-base font-extrabold tabular-nums ${
                                    selEnteredPnlV2.pnlPct >= 0
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-red-600 dark:text-red-400'
                                  }`}
                                >
                                  {selEnteredPnlV2.formattedPct}
                                </div>
                              </>
                            ) : (
                              (() => {
                                const selEntryRef =
                                  selectedCall.entryPriceRef ||
                                  (selectedCall.entryMin + selectedCall.entryMax) / 2;
                                const selMovePct =
                                  selEntryRef > 0 && selDisplayPrice > 0
                                    ? ((selDisplayPrice - selEntryRef) / selEntryRef) * 100
                                    : selectedCall.liveReturnPct;
                                const selMoveUp = selMovePct >= 0;
                                return (
                                  <>
                                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                      Entry se {selMoveUp ? 'Upar' : 'Neeche'} ({selectedCall.daysHeld}d)
                                    </div>
                                    <div
                                      className={`text-base font-extrabold tabular-nums ${
                                        selMoveUp
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-red-600 dark:text-red-400'
                                      }`}
                                    >
                                      {fmtSignedPct(selMovePct)}
                                    </div>
                                    <div className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                                      {selEnteredPnlV2.baseLabel}
                                    </div>
                                  </>
                                );
                              })()
                            )
                          ) : (
                            <>
                              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                Call Return ({selectedCall.daysHeld}d)
                              </div>
                              <div
                                className={`text-base font-extrabold tabular-nums ${
                                  selectedCall.liveReturnPct >= 0
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-red-600 dark:text-red-400'
                                }`}
                              >
                                {fmtSignedPct(selectedCall.liveReturnPct)}
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Entry se Aaj Tak — Live Journey Summary */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Call Entry Price
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-slate-900 dark:text-white tabular-nums">
                            {fmtPrice(selectedCall.entryPriceRef, selectedCall.currency)}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                            {selectedCall.callDateLabel} · {selectedCall.daysHeld}d
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            {marketSession.isOpen ? 'Aaj ka Move' : 'Last Session'}
                          </div>
                          <div
                            className={`mt-0.5 text-[12.5px] font-bold tabular-nums ${
                              selectedCall.dayChangePct >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {fmtSignedPct(selectedCall.dayChangePct)}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums truncate">
                            {selectedCall.lastCheckedAt
                              ? fmtCallDateTimeIst(selectedCall.lastCheckedAt)
                              : 'Live'}
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Entry se High (Peak)
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {fmtPrice(
                              Math.max(
                                selectedCall.entryPriceRef,
                                selectedCall.highestPriceSinceCall || selectedCall.entryPriceRef
                              ),
                              selectedCall.currency
                            )}
                          </div>
                          <div className="text-[10px] font-semibold text-emerald-600/80 dark:text-emerald-400/80 tabular-nums">
                            {pctDiff(
                              selectedCall.entryPriceRef,
                              Math.max(
                                selectedCall.entryPriceRef,
                                selectedCall.highestPriceSinceCall || selectedCall.entryPriceRef
                              )
                            )}
                          </div>
                        </div>

                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                          <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Entry se Low
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                            {fmtPrice(
                              Math.min(
                                selectedCall.entryPriceRef,
                                selectedCall.lowestPriceSinceCall || selectedCall.entryPriceRef
                              ),
                              selectedCall.currency
                            )}
                          </div>
                          <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                            {pctDiff(
                              selectedCall.entryPriceRef,
                              Math.min(
                                selectedCall.entryPriceRef,
                                selectedCall.lowestPriceSinceCall || selectedCall.entryPriceRef
                              )
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                              Entry Zone
                            </span>
                            {selectedGuard.showEntryMatLeinTag && (
                              <span className="inline-flex items-center rounded bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 px-1.5 py-0.5 text-[9.5px] font-bold leading-none">
                                Entry mat lein
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[12.5px] font-bold text-blue-700 dark:text-blue-400 tabular-nums">
                            {fmtPrice(selectedCall.entryMin, selectedCall.currency)} –{' '}
                            {fmtPrice(selectedCall.entryMax, selectedCall.currency)}
                          </div>
                          <div className="text-[10.5px] text-slate-400 dark:text-slate-500 tabular-nums">
                            Ref {fmtPrice(selectedCall.entryPriceRef, selectedCall.currency)}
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
                      {pctDiff(selectedCall.entryPriceRef, selectedCall.stopLoss)}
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
                      {pctDiff(selectedCall.entryPriceRef, selectedCall.target1)}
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
                      {pctDiff(selectedCall.entryPriceRef, selectedCall.target2)}
                    </div>
                  </div>
                </div>
              </div>

              {reportV2Active ? (
                <>
                  {/* Section 3: Entry Plan & Exit Plan */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                        Kab Entry Karein
                      </div>
                      <p className="text-[12.5px] text-slate-700 dark:text-slate-300 leading-relaxed">
                        {selectedCall.entryRule}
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

                  <LongReportV2ModalDetails
                    call={selectedCall}
                    summary={summary}
                    benchRet1M={data?.benchRet1M}
                    actualEntryPrice={selActualEntry}
                  />
                </>
              ) : (
                <>
                  {/* Section 2: Kyu Recommend Kiya (Selection Reason — Dedicated Clean Box) */}
                  <div className="rounded-2xl bg-blue-50/50 dark:bg-blue-950/20 border border-blue-200/70 dark:border-blue-900/50 p-3.5 space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                      Kyu Recommend Kiya (Selection Reason)
                    </div>
                    <p className="text-[13px] text-slate-800 dark:text-slate-200 leading-relaxed">
                      {selectedCall.rationale}
                    </p>
                  </div>

                  {/* Section 3: Entry Plan & Exit Plan — 2 Clean Separate Boxes */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                        Kab Entry Karein
                      </div>
                      <p className="text-[12.5px] text-slate-700 dark:text-slate-300 leading-relaxed">
                        {selectedCall.entryRule}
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

                  {/* Section 4: SL Logic & Target Logic — 2 Clean Separate Boxes */}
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

                  {selectedCall.section === 'swing' && selectedCall.expiryLogic && (
                    <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                        Multi-Angle Swing Expiry Analysis ({selectedCall.holdingWindow})
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                        {selectedCall.expiryLogic}
                      </p>
                    </div>
                  )}

                  {!selectedCall.isClosed && selectedCall.healthLabelV2 && (
                    <HealthLabelBadge
                      label={selectedCall.healthLabelV2}
                      reason={selectedCall.healthLabelReasonV2}
                      history={selectedCall.healthLabelHistoryV2}
                      showHistory={true}
                    />
                  )}
                </>
              )}

              {/* Section 5: Complete 8-Point Audit Expanded Inside File View */}
              {selectedCall.parameters && selectedCall.parameters.length > 0 && (
                <ParameterAuditList
                  parameters={selectedCall.parameters}
                  title={`Complete 8-Point Audit (${selectedCall.passCount}/${selectedCall.totalChecks} Passed)`}
                  defaultOpen={true}
                />
              )}
                    </div>
                  </div>

            {/* Sticky Modal Action Bar */}
            <div className="px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] flex flex-wrap items-center justify-between gap-2 pb-safe shrink-0 overscroll-contain">
              <div className="flex flex-wrap items-center gap-2">
                {!selectedCall.isClosed && (
                  <button
                    type="button"
                    disabled={
                      selectedGuard.disableBoughtButton ||
                      selectedCall.healthLabelV2 === 'WARNING' ||
                      selectedCall.healthLabelV2 === 'EXIT_SUGGESTED'
                    }
                    title={
                      selectedGuard.disableBoughtButton ||
                      selectedCall.healthLabelV2 === 'WARNING' ||
                      selectedCall.healthLabelV2 === 'EXIT_SUGGESTED'
                        ? 'WARNING/EXIT active — Entry mat lein'
                        : undefined
                    }
                    onClick={() => {
                      if (
                        !selectedGuard.disableBoughtButton &&
                        selectedCall.healthLabelV2 !== 'WARNING' &&
                        selectedCall.healthLabelV2 !== 'EXIT_SUGGESTED'
                      ) {
                        handleAddToPortfolioClick(selectedCall);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl text-xs font-semibold ${
                      selectedGuard.disableBoughtButton ||
                      selectedCall.healthLabelV2 === 'WARNING' ||
                      selectedCall.healthLabelV2 === 'EXIT_SUGGESTED'
                        ? 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 opacity-50 cursor-not-allowed'
                        : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                    }`}
                  >
                    <Briefcase className="w-3.5 h-3.5" />
                    <span>
                      {selectedGuard.disableBoughtButton ||
                      selectedCall.healthLabelV2 === 'WARNING' ||
                      selectedCall.healthLabelV2 === 'EXIT_SUGGESTED'
                        ? 'Entry mat lein'
                        : 'Bought · Add Portfolio'}
                    </span>
                  </button>
                )}

                {!selectedCall.isClosed && (
                  confirmCloseCallId === selectedCall.id ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={closingCallId === selectedCall.id}
                        onClick={() => void handleManualExitClick(selectedCall)}
                        className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-semibold text-white disabled:opacity-60"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{closingCallId === selectedCall.id ? 'Closing…' : 'Confirm Close'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={closingCallId === selectedCall.id}
                        onClick={() => setConfirmCloseCallId(null)}
                        className="inline-flex items-center min-h-[38px] px-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-600 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      title="Apne hisab se call close karein (SL/Target/Expiry complete hone tak dobara nahi aayega)"
                      onClick={() => setConfirmCloseCallId(selectedCall.id)}
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-red-50 dark:hover:bg-red-950/40 hover:border-red-300 dark:hover:border-red-800 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-red-600 dark:hover:text-red-400"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Close Call</span>
                    </button>
                  )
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
                  <span>HD Research</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadLockedCallPdf(selectedCall)}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadCallReasonFile(selectedCall)}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>.txt</span>
                </button>

                {toSafeHttpUrl(selectedCall.sources?.[0]?.uri) && (
                  <a
                    href={toSafeHttpUrl(selectedCall.sources?.[0]?.uri) || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline px-1.5"
                  >
                    <span>Chart</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Shared Color-Coded Selection Rules Info Modal */}
      <SectionRulesModal
        open={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
        section={section}
        title={`${title} Selection Rules`}
        subtitle={
          isSwing
            ? 'Har Swing call sirf in 8 strict checks pass hone ke baad hi select hota hai.'
            : 'Har Long Term stock in 8 strong fundamental aur safety checks ke baad hi select hota hai.'
        }
        highlights={[
          {
            label: isSwing ? 'Dynamic Expiry' : 'Holding Time',
            value: isSwing ? 'Multi-Angle (10–48d)' : '6M – 5 Years',
            tone: 'blue',
          },
          {
            label: 'Profit Plan',
            value: isSwing ? '30% at T1 · Trail 50%' : 'Hold Compounders',
            tone: 'emerald',
          },
          {
            label: 'Ranking',
            value: '#1 Top Accuracy First',
            tone: 'amber',
          },
        ]}
        footerNote="Official Nifty 500 (NSE + BSE) high-accuracy A+ setups (ranked #1 sabse upar) — Swing expiry har stock ke ATR, 5D speed, Volume aur EMA alignment se calculate hoti hai."
      />
    </div>
  );
};
