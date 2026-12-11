import React from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __hdPwaUpdateReady?: boolean;
    __hdApplyPwaUpdate?: () => Promise<void>;
  }
}

const AUTO_HEAL_RELOAD_KEY = 'hd_auto_heal_reload_ts_v1';

function triggerGuardedChunkAutoReload(): boolean {
  try {
    const now = Date.now();
    const last = Number(sessionStorage.getItem(AUTO_HEAL_RELOAD_KEY) || '0');
    if (Number.isFinite(last) && now - last < 30_000) {
      return false;
    }
    sessionStorage.setItem(AUTO_HEAL_RELOAD_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

function isChunkLoadErrorMessage(msg: string): boolean {
  const lower = (msg || '').toLowerCase();
  return (
    lower.includes('chunkloaderror') ||
    lower.includes('loading chunk') ||
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed')
  );
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (triggerGuardedChunkAutoReload()) {
      event.preventDefault();
    }
  });
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string; autoHealCount: number; recovering: boolean }
> {
  private retryTimer: number | null = null;

  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', autoHealCount: 0, recovering: false };
  }

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Unexpected render error',
    };
  }

  override componentDidCatch(error: unknown) {
    const msg = error instanceof Error ? error.message : String(error || '');
    if (isChunkLoadErrorMessage(msg)) {
      if (triggerGuardedChunkAutoReload()) {
        return;
      }
    }
    if (this.state.autoHealCount < 1) {
      this.setState({ recovering: true });
      this.retryTimer = window.setTimeout(() => {
        this.setState((prev) => ({
          hasError: false,
          message: '',
          recovering: false,
          autoHealCount: prev.autoHealCount + 1,
        }));
      }, 350);
    }
  }

  override componentWillUnmount() {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  override render() {
    if (this.state.hasError) {
      if (this.state.recovering) {
        return (
          <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 p-6">
            <div className="max-w-sm w-full rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-6 text-center">
              <p className="text-sm font-semibold">Auto-healing screen...</p>
            </div>
          </div>
        );
      }
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 p-6">
          <div className="max-w-md w-full rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-6 space-y-3 text-center">
            <h1 className="text-base font-bold">App Reload Required</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
              {this.state.message || 'Screen load karte waqt temporary error aaya.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[40px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    const isNativeShell = Boolean(cap?.isNativePlatform?.());
    if (import.meta.env.DEV || isNativeShell) {
      // Clear any stale service worker in dev preview or native Android shell so live Republish updates load instantly
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {
          // Ignore restricted iframe SW errors
        });
    } else {
      const updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          window.__hdPwaUpdateReady = true;
          window.dispatchEvent(new CustomEvent('hd-pwa-update-ready'));
        },
        onRegisteredSW(_swUrl, registration) {
          if (!registration) return;
          window.setInterval(() => {
            if (navigator.onLine) {
              registration.update().catch(() => {
                // Ignore transient offline errors
              });
            }
          }, 15 * 60 * 1000);
        },
      });

      window.__hdApplyPwaUpdate = async () => {
        await updateSW(true);
      };
    }
  } catch {
    // Ignore restricted WebView / cross-origin iframe SecurityError
  }
}

createRoot(document.getElementById('root')!).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>
);
