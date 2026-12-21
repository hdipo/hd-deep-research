import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Briefcase,
  CalendarDays,
  Gem,
  Landmark,
  Layers,
  Loader2,
  Menu,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  TrendingUp,
} from 'lucide-react';
import {
  GitHubSyncStatus,
  NavTab,
  PortfolioHolding,
  StockDeepReport,
  UserAppSettings,
} from './types';
import type { PortfolioPrefill } from './components/PortfolioView';
import { SectionIsolationBoundary } from './components/SectionIsolationBoundary';
import { PasswordGateScreen, SessionRole } from './components/PasswordGateScreen';
import { OfflineIndicator } from './components/OfflineIndicator';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { DEFAULT_GITHUB_REPO_URL, RemoteAppConfig } from './config/appConfig';
import { lazyWithRetry } from './utils/lazyWithRetry';

const DeepResearchStockView = lazyWithRetry(() =>
  import('./components/DeepResearchStockView').then((m) => ({ default: m.DeepResearchStockView }))
);
const LockedDeskView = lazyWithRetry(() =>
  import('./components/LockedDeskView').then((m) => ({ default: m.LockedDeskView }))
);
const PortfolioView = lazyWithRetry(() =>
  import('./components/PortfolioView').then((m) => ({ default: m.PortfolioView }))
);
const EventsView = lazyWithRetry(() =>
  import('./components/EventsView').then((m) => ({ default: m.EventsView }))
);
const MultibaggerView = lazyWithRetry(() =>
  import('./components/MultibaggerView').then((m) => ({ default: m.MultibaggerView }))
);
const EtfDipDeskView = lazyWithRetry(() =>
  import('./components/EtfDipDeskView').then((m) => ({ default: m.EtfDipDeskView }))
);
const AppMenuDrawer = lazyWithRetry(() =>
  import('./components/AppMenuDrawer').then((m) => ({ default: m.AppMenuDrawer }))
);
const OwnerControlModal = lazyWithRetry(() =>
  import('./components/OwnerControlModal').then((m) => ({ default: m.OwnerControlModal }))
);
import { fetchAppUpdateSync, isBundledNativeApk, resolveBackendApiBase } from './utils/runtimeApi';
import { authFetch, clearAuthToken, setAuthToken, subscribeUnauthorized } from './utils/authSession';
import { normalizeExchangeSymbol } from './utils/safeHelpers';

const STORAGE_DEEP_REPORTS = 'hd_stock_deep_reports_v1';
const STORAGE_PORTFOLIO = 'hd_personal_portfolio_v1';
const STORAGE_THEME = 'hd_deep_research_theme_v1';
const STORAGE_REMOTE_CONFIG = 'hd_deep_research_remote_config_v1';
const STORAGE_USER_SETTINGS = 'hd_user_app_settings_v1';

const DEFAULT_USER_SETTINGS: UserAppSettings = {
  defaultMarket: 'NSE',
  language: 'hinglish',
  compactCards: false,
};

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'deep_research', label: 'HD Research', shortLabel: 'Research', icon: Search },
  { id: 'swing', label: 'Swing', shortLabel: 'Swing', icon: TrendingUp },
  { id: 'long_term', label: 'Long Term', shortLabel: 'Long', icon: Landmark },
  { id: 'multibagger', label: 'Multibagger', shortLabel: 'Multi', icon: Gem },
  { id: 'portfolio', label: 'Portfolio', shortLabel: 'Portfolio', icon: Briefcase },
  { id: 'events', label: 'Event', shortLabel: 'Event', icon: CalendarDays },
  { id: 'etf_dip', label: 'ETF Dip Desk', shortLabel: 'ETF', icon: Layers },
];

type AuthPhase = 'checking' | 'setup' | 'locked' | 'unlocked';

function loadInitialDeepReports(): StockDeepReport[] {
  try {
    const raw = localStorage.getItem(STORAGE_DEEP_REPORTS);
    if (raw) {
      const parsed = JSON.parse(raw) as StockDeepReport[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore
  }
  return [];
}

function loadInitialPortfolio(): PortfolioHolding[] {
  try {
    const raw = localStorage.getItem(STORAGE_PORTFOLIO);
    if (raw) {
      const parsed = JSON.parse(raw) as PortfolioHolding[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore
  }
  return [];
}

function parseRepoOwnerAndName(url: string): { owner: string; repo: string } | null {
  const match = url.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (!match) return null;
  return { owner: match[1], repo: match[2].replace(/\.git$/i, '') };
}

export default function App() {
  const [authPhase, setAuthPhase] = useState<AuthPhase>('checking');
  const [authRole, setAuthRole] = useState<SessionRole | null>(null);
  const [keyLabel, setKeyLabel] = useState<string | null>(null);
  const [lockEnabled, setLockEnabled] = useState(true);
  const [lockMessage, setLockMessage] = useState<string>('');
  const [ownerModalOpen, setOwnerModalOpen] = useState(false);
  const [ownerLoginPrompt, setOwnerLoginPrompt] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('deep_research');
  const [pendingDeepSymbol, setPendingDeepSymbol] = useState<string | null>(null);
  const [pendingPortfolioPrefill, setPendingPortfolioPrefill] =
    useState<PortfolioPrefill | null>(null);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_THEME);
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });

  const [deepReports, setDeepReports] = useState<StockDeepReport[]>(() =>
    loadInitialDeepReports()
  );
  const [portfolioHoldings, setPortfolioHoldings] = useState<PortfolioHolding[]>(() =>
    loadInitialPortfolio()
  );

  const [remoteConfig, setRemoteConfig] = useState<RemoteAppConfig | null>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_REMOTE_CONFIG);
      return raw ? (JSON.parse(raw) as RemoteAppConfig) : null;
    } catch {
      return null;
    }
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [userSettings, setUserSettings] = useState<UserAppSettings>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_USER_SETTINGS);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<UserAppSettings>;
        return {
          defaultMarket: parsed.defaultMarket === 'BSE' ? 'BSE' : 'NSE',
          language:
            parsed.language === 'en' || parsed.language === 'hi' || parsed.language === 'hinglish'
              ? parsed.language
              : 'hinglish',
          compactCards: Boolean(parsed.compactCards),
        };
      }
    } catch {
      // ignore
    }
    return DEFAULT_USER_SETTINGS;
  });

  const [syncStatus, setSyncStatus] = useState<GitHubSyncStatus | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const lastUpdateCheckRef = useRef<number>(0);

  // Check server-side auth gate status on startup (reuses valid 24h HttpOnly session cookie or active Bearer token)
  const checkAuthStatus = useCallback(async () => {
    try {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const res = await authFetch(`${apiBase}/api/auth/status`);
      if (!res.ok) {
        setAuthPhase((prev) => (prev === 'unlocked' ? prev : 'locked'));
        return;
      }
      const data = (await res.json()) as {
        configured?: boolean;
        lockEnabled?: boolean;
        lockMessage?: string;
        authenticated?: boolean;
        role?: SessionRole | null;
        keyLabel?: string | null;
      };
      const isLockOn = data.lockEnabled !== false;
      setLockEnabled(isLockOn);
      setLockMessage(typeof data.lockMessage === 'string' ? data.lockMessage : '');

      if (!data.configured) {
        setAuthPhase('setup');
      } else if (data.authenticated || !isLockOn) {
        setAuthRole(data.role || null);
        setKeyLabel(data.keyLabel || null);
        setAuthPhase('unlocked');
      } else {
        setAuthPhase('locked');
      }
    } catch {
      setAuthPhase((prev) => (prev === 'unlocked' ? prev : 'locked'));
    }
  }, [remoteConfig?.apiBaseUrl]);

  useEffect(() => {
    void checkAuthStatus();
  }, [checkAuthStatus]);

  // If any protected API returns 401 (expired/revoked password), cleanly lock the app
  useEffect(() => {
    return subscribeUnauthorized(() => {
      setMenuOpen(false);
      setOwnerModalOpen(false);
      setAuthRole(null);
      setKeyLabel(null);
      setAuthPhase('locked');
    });
  }, []);

  useEffect(() => {
    delete document.documentElement.dataset.ui;
    try {
      localStorage.removeItem('hd_ui_variant_v1');
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_USER_SETTINGS, JSON.stringify(userSettings));
    } catch {
      // Ignore storage quota errors
    }
  }, [userSettings]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(STORAGE_THEME, darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage quota errors
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_DEEP_REPORTS, JSON.stringify(deepReports.slice(0, 20)));
    } catch {
      // Ignore storage quota errors
    }
  }, [deepReports]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PORTFOLIO, JSON.stringify(portfolioHoldings.slice(0, 40)));
    } catch {
      // Ignore storage quota errors
    }
  }, [portfolioHoldings]);

  const checkForUpdates = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastUpdateCheckRef.current < 3 * 60 * 1000) {
      return;
    }
    const parsed = parseRepoOwnerAndName(DEFAULT_GITHUB_REPO_URL);
    if (!parsed) return;

    lastUpdateCheckRef.current = now;
    setIsCheckingUpdate(true);
    try {
      const data = await fetchAppUpdateSync(parsed.owner, parsed.repo, 'main');
      if (!data) return;
      if (data.remoteConfig) {
        setRemoteConfig(data.remoteConfig);
        try {
          localStorage.setItem(STORAGE_REMOTE_CONFIG, JSON.stringify(data.remoteConfig));
        } catch {
          // ignore
        }
      }
      setSyncStatus({
        latestCommitSha: data.latestCommitSha || '',
        latestCommitMessage: data.latestCommitMessage || '',
        latestCommitDate: data.latestCommitDate || '',
        hasWorkflow: Boolean(data.hasWorkflow),
        hasCapacitorConfig: Boolean(data.hasCapacitorConfig),
        hasSharedData: Boolean(data.hasSharedData),
        latestReleaseTag: data.latestReleaseTag || '',
        latestReleaseUrl: data.latestReleaseUrl || '',
        releaseNotes: data.releaseNotes || '',
        apkDownloadUrl: data.apkDownloadUrl || '',
        apkFileName: data.apkFileName || '',
        apkSize: data.apkSize || 0,
        remoteReportsCount: 0,
        syncedAt: data.syncedAt,
      });
    } catch {
      // Offline; ignore safely
    } finally {
      setIsCheckingUpdate(false);
    }
  }, []);

  // On native APK, also sync public GitHub remote config before login so apiBaseUrl stays fresh
  useEffect(() => {
    if (!isBundledNativeApk()) return;
    checkForUpdates(true);
  }, [checkForUpdates]);

  // Check for updates once unlocked (and on tab focus / reconnect)
  useEffect(() => {
    if (authPhase !== 'unlocked') return;
    checkForUpdates(true);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdates(false);
      }
    };
    const handleOnline = () => {
      checkForUpdates(false);
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [authPhase, checkForUpdates]);

  // Global anti-sleep keep-alive heartbeat across all tabs: 4s initial ping, 2m while visible,
  // 4m while tab stays open in background, plus immediate wake-up on focus/online/visibility restore.
  useEffect(() => {
    const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
    let lastPingAtMs = 0;

    const pingServer = (minGapMs = 20_000) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastPingAtMs < minGapMs) return;
      lastPingAtMs = now;
      void fetch(`${apiBase}/api/keepalive`, {
        method: 'GET',
        cache: 'no-store',
        keepalive: true,
      }).catch(() => {
        // Non-fatal keep-alive network miss
      });
    };

    const initialTimer = window.setTimeout(() => pingServer(0), 4_000);
    const heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        pingServer(90_000);
      }
    }, 2 * 60_000);

    const handleResumePing = () => {
      if (document.visibilityState === 'visible') {
        pingServer(20_000);
      }
    };
    const handleOnlinePing = () => {
      pingServer(5_000);
    };
    document.addEventListener('visibilitychange', handleResumePing);
    window.addEventListener('focus', handleResumePing);
    window.addEventListener('online', handleOnlinePing);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(heartbeatTimer);
      document.removeEventListener('visibilitychange', handleResumePing);
      window.removeEventListener('focus', handleResumePing);
      window.removeEventListener('online', handleOnlinePing);
    };
  }, [remoteConfig?.apiBaseUrl]);

  const handleAuthenticated = (payload: {
    token: string;
    role: SessionRole;
    keyLabel?: string | null;
    envManaged: boolean;
    lockEnabled: boolean;
  }) => {
    setAuthToken(payload.token);
    setAuthRole(payload.role);
    setKeyLabel(payload.keyLabel || null);
    setLockEnabled(payload.lockEnabled);
    setAuthPhase('unlocked');
    setOwnerLoginPrompt(false);
    // Logging in with Password 2 (Owner Admin Password) directly opens the full Owner Admin Dashboard
    if (payload.role === 'owner') {
      setOwnerModalOpen(true);
    }
  };

  const handleLockApp = () => {
    clearAuthToken();
    const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
    void fetch(`${apiBase}/api/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'HDResearch' },
    }).catch(() => {
      // Ignore network errors while locking locally
    });
    setMenuOpen(false);
    setOwnerModalOpen(false);
    setAuthRole(null);
    setKeyLabel(null);
    if (lockEnabled) {
      setAuthPhase('locked');
    }
  };

  const handleOwnerLockStateChanged = useCallback((nextLock: boolean, nextMessage: string) => {
    setLockEnabled(nextLock);
    setLockMessage(nextMessage);
  }, []);

  const handleSaveDeepReport = (report: StockDeepReport) => {
    setDeepReports((prev) => {
      const filtered = prev.filter((r) => r.id !== report.id);
      return [report, ...filtered].slice(0, 20);
    });
  };

  const handleDeleteDeepReport = (id: string) => {
    setDeepReports((prev) => prev.filter((r) => r.id !== id));
  };

  const handleOpenDeepResearch = (symbol: string) => {
    setPendingDeepSymbol(symbol);
    setActiveTab('deep_research');
  };

  const handleQuickAddPortfolio = (prefill: PortfolioPrefill) => {
    setPendingPortfolioPrefill(prefill);
    setActiveTab('portfolio');
  };

  const handleSaveHolding = (holding: PortfolioHolding) => {
    setPortfolioHoldings((prev) => {
      const existsIdx = prev.findIndex((h) => h.id === holding.id);
      if (existsIdx >= 0) {
        const next = [...prev];
        next[existsIdx] = holding;
        return next;
      }
      return [holding, ...prev].slice(0, 40);
    });
  };

  const handleDeleteHolding = (id: string) => {
    setPortfolioHoldings((prev) => prev.filter((h) => h.id !== id));
  };

  const handleImportHoldings = (
    incoming: PortfolioHolding[],
    mode: 'merge' | 'replace' = 'replace'
  ) => {
    const valid = incoming
      .filter((h) => h && typeof h.symbol === 'string' && h.symbol.trim().length > 0)
      .slice(0, 40)
      .map((h, idx) => ({
        id: h.id || `pf_imp_${Date.now()}_${idx}`,
        symbol: h.symbol.trim().toUpperCase(),
        companyName: h.companyName,
        market: (h.market === 'BSE' ? 'BSE' : 'NSE') as 'NSE' | 'BSE',
        entryPrice: Math.max(0.01, Number(h.entryPrice) || 0),
        quantity: Math.max(0.001, Number(h.quantity) || 1),
        buyDate:
          typeof h.buyDate === 'string' && h.buyDate.trim()
            ? h.buyDate.trim().slice(0, 10)
            : undefined,
        purpose: (h.purpose === 'long_term' ? 'long_term' : 'swing') as 'swing' | 'long_term',
        addedAt: h.addedAt || new Date().toISOString(),
        notes: h.notes,
      }));
    if (valid.length === 0) return;

    if (mode === 'merge') {
      setPortfolioHoldings((prev) => {
        const existingKeys = new Set(
          prev.map((p) => `${normalizeExchangeSymbol(p.symbol)}::${p.purpose}`)
        );
        const additions = valid.filter(
          (v) => !existingKeys.has(`${normalizeExchangeSymbol(v.symbol)}::${v.purpose}`)
        );
        return [...prev, ...additions].slice(0, 40);
      });
      return;
    }

    setPortfolioHoldings(valid);
  };

  if (authPhase === 'checking') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300">
        <div className="flex items-center gap-2.5 text-sm font-medium">
          <Loader2 className="w-4 h-4 animate-spin text-blue-700 dark:text-blue-400" />
          <span>Checking access...</span>
        </div>
      </div>
    );
  }

  if (authPhase === 'setup' || authPhase === 'locked' || ownerLoginPrompt) {
    return (
      <>
        {isBundledNativeApk() && (
          <AppUpdateBanner
            syncStatus={syncStatus}
            remoteConfig={remoteConfig}
            isCheckingUpdate={isCheckingUpdate}
            onRecheckUpdate={() => checkForUpdates(true)}
          />
        )}
        <PasswordGateScreen
          mode={ownerLoginPrompt ? 'login' : authPhase === 'setup' ? 'setup' : 'login'}
          ownerOnly={ownerLoginPrompt}
          lockMessage={lockMessage}
          darkMode={darkMode}
          remoteConfig={remoteConfig}
          onToggleDarkMode={() => setDarkMode((v) => !v)}
          onCancelOwnerLogin={ownerLoginPrompt ? () => setOwnerLoginPrompt(false) : undefined}
          onSwitchToLogin={() => setAuthPhase('locked')}
          onAuthenticated={handleAuthenticated}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Desktop Top Navigation Bar (5 Focused Tabs) */}
      <header className="hidden lg:flex sticky top-0 z-30 h-16 items-center justify-between gap-8 px-8 bg-white/90 dark:bg-[#0B0F17]/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Open menu"
            className="min-h-[40px] min-w-[40px] -ml-2 flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <Menu className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('deep_research')}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 font-display focus-visible:outline-2 focus-visible:outline-blue-600 rounded-md"
          >
            HD Deep Research
          </button>
        </div>

        <nav aria-label="Trading navigation" className="flex items-center gap-5 text-sm font-medium">
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-blue-700 dark:border-blue-500 text-slate-900 dark:text-white'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {authRole === 'owner' && (
            <button
              type="button"
              onClick={() => setOwnerModalOpen(true)}
              aria-label="Open Owner Control Panel"
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Owner Admin</span>
            </button>
          )}
        </div>
      </header>

      {/* Mobile Native Android Top App Bar (solid surface avoids GPU blur jank on scroll) */}
      <header className="lg:hidden sticky top-0 z-30 pt-safe bg-white dark:bg-[#0B0F17] border-b border-slate-200 dark:border-slate-800">
        <div className="h-[52px] px-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('deep_research')}
              className="flex items-center gap-2 min-w-0"
            >
              <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg shrink-0" />
              <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate font-display">
                HD Deep Research
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {authRole === 'owner' && (
              <button
                type="button"
                onClick={() => setOwnerModalOpen(true)}
                aria-label="Owner Control Panel"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/60 transition-colors"
              >
                <ShieldCheck className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className="flex-1 pb-20 lg:pb-10">
        <AppUpdateBanner
          syncStatus={syncStatus}
          remoteConfig={remoteConfig}
          isCheckingUpdate={isCheckingUpdate}
          onRecheckUpdate={() => checkForUpdates(true)}
        />

        <Suspense
          fallback={
            <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400" />
              <span>Loading...</span>
            </div>
          }
        >
          {activeTab === 'deep_research' ? (
            <SectionIsolationBoundary key="sec_deep" sectionName="HD Research">
              <DeepResearchStockView
                reports={deepReports}
                pendingSymbol={pendingDeepSymbol}
                remoteConfig={remoteConfig}
                userSettings={userSettings}
                onConsumePendingSymbol={() => setPendingDeepSymbol(null)}
                onSaveReport={handleSaveDeepReport}
                onDeleteReport={handleDeleteDeepReport}
                onAddToPortfolio={handleQuickAddPortfolio}
              />
            </SectionIsolationBoundary>
          ) : activeTab === 'swing' || activeTab === 'long_term' ? (
            <SectionIsolationBoundary key={`sec_${activeTab}`} sectionName={activeTab === 'swing' ? 'Swing' : 'Long Term'}>
              <LockedDeskView
                key={activeTab}
                section={activeTab}
                remoteConfig={remoteConfig}
                userSettings={userSettings}
                portfolioSymbols={portfolioHoldings.map((h) => h.symbol)}
                portfolioHoldings={portfolioHoldings}
                onOpenDeepResearch={handleOpenDeepResearch}
                onQuickAddPortfolio={handleQuickAddPortfolio}
              />
            </SectionIsolationBoundary>
          ) : activeTab === 'multibagger' ? (
            <SectionIsolationBoundary key="sec_multibagger" sectionName="Multibagger">
              <MultibaggerView
                remoteConfig={remoteConfig}
                onOpenDeepResearch={handleOpenDeepResearch}
              />
            </SectionIsolationBoundary>
          ) : activeTab === 'portfolio' ? (
            <SectionIsolationBoundary key="sec_portfolio" sectionName="Portfolio">
              <PortfolioView
                holdings={portfolioHoldings}
                pendingPrefill={pendingPortfolioPrefill}
                remoteConfig={remoteConfig}
                userSettings={userSettings}
                onConsumePrefill={() => setPendingPortfolioPrefill(null)}
                onSaveHolding={handleSaveHolding}
                onDeleteHolding={handleDeleteHolding}
                onImportHoldings={handleImportHoldings}
                onOpenDeepResearch={handleOpenDeepResearch}
              />
            </SectionIsolationBoundary>
          ) : activeTab === 'etf_dip' ? (
            <SectionIsolationBoundary key="sec_etf_dip" sectionName="ETF Dip Desk">
              <EtfDipDeskView remoteConfig={remoteConfig} />
            </SectionIsolationBoundary>
          ) : (
            <SectionIsolationBoundary key="sec_events" sectionName="Event">
              <EventsView
                remoteConfig={remoteConfig}
                onOpenDeepResearch={handleOpenDeepResearch}
              />
            </SectionIsolationBoundary>
          )}
        </Suspense>
      </main>

      {/* Quiet Desktop Footer */}
      <footer className="hidden lg:flex items-center justify-between gap-4 px-8 py-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-2.5">
          <span>HD Deep Research</span>
          <span aria-hidden="true">·</span>
          <span>HD Research · Swing · Long Term · Multibagger · Portfolio · Event · ETF Dip Desk</span>
        </div>
        <button
          type="button"
          onClick={() => setDarkMode((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
        >
          {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>{darkMode ? 'Light theme' : 'Dark theme'}</span>
        </button>
      </footer>

      {/* Mobile Native Android Bottom Navigation Bar (solid surface avoids GPU blur jank on scroll) */}
      <nav
        aria-label="Trading navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-[#131A26] border-t border-slate-200 dark:border-slate-800 pb-safe"
      >
        <div className="grid grid-cols-7 h-[62px]">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.label}
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center min-h-[48px] transition-colors ${
                  isActive
                    ? 'text-blue-700 dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <span
                  className={`w-10 h-7 rounded-full flex items-center justify-center transition-colors ${
                    isActive ? 'bg-blue-50 dark:bg-blue-950/70' : ''
                  }`}
                >
                  <Icon className="w-[19px] h-[19px]" />
                </span>
                <span className="text-[10.5px] font-medium tracking-tight mt-0.5 leading-none whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {menuOpen && (
        <Suspense fallback={null}>
          <AppMenuDrawer
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((v) => !v)}
            settings={userSettings}
            onUpdateSettings={setUserSettings}
            syncStatus={syncStatus}
            remoteConfig={remoteConfig}
            isCheckingUpdate={isCheckingUpdate}
            onRecheckUpdate={() => checkForUpdates(true)}
            authRole={authRole}
            keyLabel={keyLabel}
            lockEnabled={lockEnabled}
            onLockApp={handleLockApp}
            onOpenOwnerPanel={() => setOwnerModalOpen(true)}
            onRequestOwnerLogin={() => setOwnerLoginPrompt(true)}
          />
        </Suspense>
      )}

      {ownerModalOpen && (
        <Suspense fallback={null}>
          <OwnerControlModal
            open={ownerModalOpen}
            onClose={() => setOwnerModalOpen(false)}
            remoteConfig={remoteConfig}
            onLockStateChanged={handleOwnerLockStateChanged}
            onOwnerTokenRotated={(newToken) => setAuthToken(newToken)}
          />
        </Suspense>
      )}

      <OfflineIndicator />
    </div>
  );
}
