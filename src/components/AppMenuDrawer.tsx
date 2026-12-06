import React, { useEffect, useState } from 'react';
import {
  Check,
  Download,
  Info,
  KeyRound,
  Lock,
  Moon,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sliders,
  Sun,
  X,
} from 'lucide-react';
import {
  GitHubSyncStatus,
  ResearchLanguage,
  UserAppSettings,
} from '../types';
import {
  APP_VERSION,
  DEFAULT_GITHUB_REPO_URL,
  RemoteAppConfig,
  formatVersionTag,
  isNewerReleaseTag,
  pickHigherVersion,
} from '../config/appConfig';
import { SessionRole } from './PasswordGateScreen';
import { isBundledNativeApk } from '../utils/runtimeApi';
import { toSafeHttpUrl } from '../utils/safeHelpers';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';

interface AppMenuDrawerProps {
  open: boolean;
  onClose: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  settings: UserAppSettings;
  onUpdateSettings: (next: UserAppSettings) => void;
  syncStatus: GitHubSyncStatus | null;
  remoteConfig: RemoteAppConfig | null;
  isCheckingUpdate: boolean;
  onRecheckUpdate: () => void;
  authRole: SessionRole | null;
  keyLabel: string | null;
  lockEnabled: boolean;
  onLockApp: () => void;
  onOpenOwnerPanel: () => void;
  onRequestOwnerLogin: () => void;
}

export const AppMenuDrawer: React.FC<AppMenuDrawerProps> = ({
  open,
  onClose,
  darkMode,
  onToggleDarkMode,
  settings,
  onUpdateSettings,
  syncStatus,
  remoteConfig,
  isCheckingUpdate,
  onRecheckUpdate,
  authRole,
  keyLabel,
  lockEnabled,
  onLockApp,
  onOpenOwnerPanel,
  onRequestOwnerLogin,
}) => {
  const [shareCopied, setShareCopied] = useState(false);
  const [checkedFeedback, setCheckedFeedback] = useState(false);

  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isNativeApk = isBundledNativeApk();
  const latestTag = pickHigherVersion(syncStatus?.latestReleaseTag, remoteConfig?.latestAppVersion);
  const hasUpdate = Boolean(latestTag && isNewerReleaseTag(latestTag, APP_VERSION));
  const downloadUrl =
    syncStatus?.apkDownloadUrl ||
    syncStatus?.latestReleaseUrl ||
    `${DEFAULT_GITHUB_REPO_URL}/releases/latest`;

  const handleShareApp = async () => {
    const shareUrl =
      typeof window !== 'undefined' && window.location.href.startsWith('http')
        ? window.location.origin
        : DEFAULT_GITHUB_REPO_URL;
    const shareData = {
      title: 'HD Deep Research',
      text: 'HD Deep Research (Private Access — password owner se lein)',
      url: shareUrl,
    };

    try {
      if (navigator.share) {
        await navigator.share(shareData);
        return;
      }
    } catch {
      // User cancelled or share unsupported; fall back to clipboard
    }

    try {
      await navigator.clipboard.writeText(`${shareData.text}\n${shareData.url}`);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2200);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleCheckUpdateClick = () => {
    onRecheckUpdate();
    setCheckedFeedback(true);
    setTimeout(() => setCheckedFeedback(false), 2500);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-start overscroll-contain"
      role="dialog"
      aria-modal="true"
      aria-label="App Menu"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close menu"
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/40 dark:bg-black/60 backdrop-blur-[2px] touch-none"
      />

      {/* Slide-over Panel (Left Side) */}
      <aside className="relative z-10 w-full max-w-[330px] h-full bg-white dark:bg-[#131A26] border-r border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden overscroll-contain">
        {/* Drawer Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 pt-safe">
          <div className="flex items-center gap-2.5 min-w-0">
            <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-white truncate font-display">
                HD Deep Research
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {formatVersionTag(APP_VERSION)}
                {authRole === 'owner'
                  ? ' · Owner'
                  : keyLabel
                    ? ` · ${keyLabel}`
                    : !lockEnabled
                      ? ' · Open Mode'
                      : ''}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 space-y-5">
          {/* 1. Owner Control Panel & Access Lock */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Access &amp; Owner Control</span>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 space-y-2.5">
              {authRole === 'owner' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenOwnerPanel();
                    }}
                    className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-3.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Open Owner Control Panel</span>
                  </button>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Lock ON/OFF, naye user passwords banana, pause/delete aur logout sab yahin se hoga.
                  </p>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRequestOwnerLogin();
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Owner Login (Admin Controls)</span>
                </button>
              )}

              {(lockEnabled || authRole !== null) && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onLockApp();
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:opacity-90 transition-opacity"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>{lockEnabled ? 'Lock App Now' : 'Logout Owner Session'}</span>
                </button>
              )}
            </div>
          </section>

          {/* 2. User Settings (Safe personal preferences) */}
          <section className="space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <Sliders className="w-3.5 h-3.5" />
              <span>Settings</span>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 divide-y divide-slate-200/70 dark:divide-slate-800">
              {/* Theme */}
              <div className="p-3 flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Theme
                </div>
                <button
                  type="button"
                  onClick={onToggleDarkMode}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100"
                >
                  {darkMode ? (
                    <>
                      <Sun className="w-3.5 h-3.5 text-amber-500" />
                      <span>Light</span>
                    </>
                  ) : (
                    <>
                      <Moon className="w-3.5 h-3.5 text-blue-600" />
                      <span>Dark</span>
                    </>
                  )}
                </button>
              </div>

              {/* Unified Market */}
              <div className="p-3 flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Market Coverage
                </div>
                <span className="inline-flex items-center rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-bold text-blue-700 dark:text-blue-400">
                  India (NSE + BSE)
                </span>
              </div>

              {/* Language */}
              <div className="p-3 space-y-2">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Advice Language
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['hinglish', 'Hinglish'],
                      ['en', 'English'],
                      ['hi', 'Hindi'],
                    ] as Array<[ResearchLanguage, string]>
                  ).map(([lang, label]) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => onUpdateSettings({ ...settings, language: lang })}
                      className={`py-1.5 rounded-lg text-[11px] font-semibold border transition-colors ${
                        settings.language === lang
                          ? 'bg-blue-700 border-blue-700 text-white'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* 3. App Update */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <Download className="w-3.5 h-3.5" />
              <span>App Update</span>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-600 dark:text-slate-400">Installed</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {formatVersionTag(APP_VERSION)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-600 dark:text-slate-400">Latest Release</span>
                <span
                  className={`font-mono font-bold ${
                    hasUpdate
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {latestTag ? formatVersionTag(latestTag) : 'Up to date'}
                </span>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCheckUpdateClick}
                  disabled={isCheckingUpdate}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
                  <span>
                    {isCheckingUpdate
                      ? 'Checking...'
                      : checkedFeedback && !hasUpdate
                        ? 'Up to Date'
                        : 'Check Update'}
                  </span>
                </button>

                {hasUpdate && toSafeHttpUrl(downloadUrl) && (
                  <a
                    href={toSafeHttpUrl(downloadUrl) || undefined}
                    target={isNativeApk ? undefined : '_blank'}
                    rel={isNativeApk ? undefined : 'noopener noreferrer'}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download APK</span>
                  </a>
                )}
              </div>
            </div>
          </section>

          {/* 4. Share App */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <Share2 className="w-3.5 h-3.5" />
              <span>Share App</span>
            </div>

            <button
              type="button"
              onClick={handleShareApp}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
            >
              {shareCopied ? (
                <>
                  <Check className="w-4 h-4" />
                  <span>App Link Copied!</span>
                </>
              ) : (
                <>
                  <Share2 className="w-4 h-4" />
                  <span>Share HD Deep Research</span>
                </>
              )}
            </button>
          </section>

          {/* 5. About App */}
          <section className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <Info className="w-3.5 h-3.5" />
              <span>About</span>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-900 dark:text-white">
                  HD Deep Research
                </span>
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                  {formatVersionTag(APP_VERSION)}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Private equity research &amp; portfolio tracking desk. Trade ya invest karne se pehle apna risk aur position size verify karein.
              </p>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
};
