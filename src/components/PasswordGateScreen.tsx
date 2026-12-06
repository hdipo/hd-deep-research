import React, { useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Moon,
  ShieldCheck,
  Sun,
  UserCheck,
} from 'lucide-react';
import { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';

export type SessionRole = 'owner' | 'user';

interface PasswordGateScreenProps {
  mode: 'setup' | 'login';
  ownerOnly?: boolean;
  lockMessage?: string;
  darkMode: boolean;
  remoteConfig: RemoteAppConfig | null;
  onToggleDarkMode: () => void;
  onCancelOwnerLogin?: () => void;
  onSwitchToLogin?: (notice: string) => void;
  onAuthenticated: (payload: {
    token: string;
    role: SessionRole;
    keyLabel?: string | null;
    envManaged: boolean;
    lockEnabled: boolean;
  }) => void;
}

export const PasswordGateScreen: React.FC<PasswordGateScreenProps> = ({
  mode,
  ownerOnly = false,
  lockMessage,
  darkMode,
  remoteConfig,
  onToggleDarkMode,
  onCancelOwnerLogin,
  onSwitchToLogin,
  onAuthenticated,
}) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [normalSetupPassword, setNormalSetupPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  const isSetup = mode === 'setup' && !ownerOnly;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const cleanPass = password.trim();
    const cleanNormal = normalSetupPassword.trim();
    if (cleanPass.length < 4) {
      setError('Password kam se kam 4 characters ka daalein.');
      return;
    }

    if (isSetup && cleanPass !== confirmPassword.trim()) {
      setError('Owner password aur confirm password match nahi kar rahe.');
      return;
    }

    if (isSetup && cleanNormal) {
      if (cleanNormal.length < 4) {
        setError('Normal App Password (Password 1) kam se kam 4 characters ka hona chahiye.');
        return;
      }
      if (cleanNormal === cleanPass) {
        setError('Normal App Password (Password 1) aur Owner Password (Password 2) alag-alag rakhein.');
        return;
      }
    }

    setIsSubmitting(true);
    setError(null);
    setInfoNotice(null);

    try {
      const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
      const endpoint = isSetup ? '/api/auth/setup' : '/api/auth/login';
      const res = await fetch(`${apiBase}${endpoint}`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'HDResearch',
        },
        body: JSON.stringify(
          isSetup
            ? {
                ownerPassword: cleanPass,
                normalPassword: cleanNormal || undefined,
              }
            : { password: cleanPass, ownerOnly }
        ),
      });

      const data = (await res.json()) as {
        token?: string;
        role?: SessionRole;
        keyLabel?: string;
        envManaged?: boolean;
        lockEnabled?: boolean;
        alreadyConfigured?: boolean;
        error?: string;
      };

      if (isSetup && (res.status === 409 || data.alreadyConfigured)) {
        setPassword('');
        setConfirmPassword('');
        setNormalSetupPassword('');
        if (onSwitchToLogin) {
          onSwitchToLogin(
            'Owner password pehle se set hai. Ab seedha apna Normal ya Owner password daal kar login karein.'
          );
        } else {
          setInfoNotice(
            'Owner password pehle se set hai. Ab seedha apna Normal ya Owner password daal kar login karein.'
          );
        }
        return;
      }

      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Access verify nahi ho paya. Dobara koshish karein.');
      }

      setPassword('');
      setConfirmPassword('');
      setNormalSetupPassword('');
      onAuthenticated({
        token: data.token,
        role: data.role === 'owner' ? 'owner' : 'user',
        keyLabel: data.keyLabel || null,
        envManaged: Boolean(data.envManaged),
        lockEnabled: data.lockEnabled !== false,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Server se connect nahi ho paya. Thodi der baad retry karein.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[#F6F7F9] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 px-4 py-6">
      {/* Top minimal bar */}
      <div className="max-w-md w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg shrink-0" />
          <span className="text-base font-bold tracking-tight font-display text-slate-900 dark:text-white">
            HD Deep Research
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {onCancelOwnerLogin && (
            <button
              type="button"
              onClick={onCancelOwnerLogin}
              className="min-h-[36px] px-3 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
            >
              Back
            </button>
          )}
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Main Centered Dual-Password Login / Setup Card */}
      <main className="max-w-md w-full mx-auto my-auto py-6">
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-6 sm:p-7 space-y-5 shadow-xs">
          <div className="space-y-2">
            <div className="w-11 h-11 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-400 flex items-center justify-center">
              {isSetup || ownerOnly ? (
                <ShieldCheck className="w-5 h-5" />
              ) : (
                <Lock className="w-5 h-5" />
              )}
            </div>

            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              {isSetup
                ? 'Dual-Password Setup Karein'
                : ownerOnly
                  ? 'Owner Admin Login'
                  : 'App Login'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
              {isSetup
                ? 'Pehli baar setup ho raha hai. Apna Owner Admin Password (Password 2) aur chahein to Normal App Password (Password 1) abhi set kar lein.'
                : ownerOnly
                  ? 'Owner Admin Dashboard (Audit, Controls & AI Fix Prompt) kholne ke liye Owner Password daalein.'
                  : lockMessage ||
                    'Ye private personal research app hai. Din me sirf 1 baar (24h) password se unlock karein.'}
            </p>
          </div>

          {!isSetup && !ownerOnly && (
            <div className="grid grid-cols-2 gap-2.5 text-[11px]">
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-0.5">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>Password 1 · Normal</span>
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-snug">
                  Din me 1 baar login (24h) · Seedha research app khulega
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-2.5 space-y-0.5">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                  <ShieldCheck className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" />
                  <span>Password 2 · Owner</span>
                </div>
                <p className="text-slate-500 dark:text-slate-400 leading-snug">
                  Full Admin Dashboard, Audit &amp; AI Fix Prompt
                </p>
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="space-y-1.5">
              <label
                htmlFor="hd-access-password"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                {isSetup
                  ? 'Password 2 — Owner Admin Password (Required)'
                  : ownerOnly
                    ? 'Owner Admin Password'
                    : 'Normal ya Owner Password'}
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="hd-access-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isSetup ? 'new-password' : 'current-password'}
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    isSetup
                      ? 'Owner master password (min 4 chars)'
                      : ownerOnly
                        ? 'Owner Admin password daalein'
                        : 'Password 1 (Normal) ya Password 2 (Owner)'
                  }
                  className="w-full min-h-[46px] pl-10 pr-11 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {isSetup && (
              <>
                <div className="space-y-1.5">
                  <label
                    htmlFor="hd-confirm-password"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Confirm Owner Password
                  </label>
                  <input
                    id="hd-confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Owner password dobara daalein"
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>

                <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                  <label
                    htmlFor="hd-normal-setup-password"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Password 1 — Normal App Password (Optional, baad me bhi set kar sakte hain)
                  </label>
                  <input
                    id="hd-normal-setup-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={normalSetupPassword}
                    onChange={(e) => setNormalSetupPassword(e.target.value)}
                    placeholder="Daily Normal App ke liye alag password"
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              </>
            )}

            {infoNotice && (
              <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 p-3 text-xs sm:text-sm text-blue-800 dark:text-blue-200">
                {infoNotice}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 p-3 text-xs sm:text-sm text-red-700 dark:text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || !password.trim()}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-5 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isSetup ? 'Saving Passwords...' : 'Checking...'}</span>
                </>
              ) : (
                <span>
                  {isSetup
                    ? 'Save & Open Owner Dashboard'
                    : ownerOnly
                      ? 'Login to Owner Dashboard'
                      : 'Unlock App'}
                </span>
              )}
            </button>
          </form>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            Private personal research tool · 24-hour once-a-day session · Not SEBI investment advisory.
          </div>
        </div>
      </main>

      <footer className="max-w-md w-full mx-auto text-center text-[11px] text-slate-400 dark:text-slate-500">
        HD Deep Research · Dual-Password Protected Access
      </footer>
    </div>
  );
};
