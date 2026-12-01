import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  Users,
  X,
} from 'lucide-react';
import { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';

interface UserKeyItem {
  id: string;
  label: string;
  active: boolean;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}

interface OwnerSettingsPayload {
  envManaged: boolean;
  lockEnabled: boolean;
  lockMessage: string;
  activeKeysCount: number;
  userKeys: UserKeyItem[];
}

interface OwnerControlModalProps {
  open: boolean;
  onClose: () => void;
  remoteConfig: RemoteAppConfig | null;
  onLockStateChanged: (lockEnabled: boolean, lockMessage: string) => void;
  onOwnerTokenRotated: (newToken: string) => void;
}

function fmtShortDate(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
  });
}

export const OwnerControlModal: React.FC<OwnerControlModalProps> = ({
  open,
  onClose,
  remoteConfig,
  onLockStateChanged,
  onOwnerTokenRotated,
}) => {
  const [settings, setSettings] = useState<OwnerSettingsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add User Password form
  const [keyLabel, setKeyLabel] = useState('');
  const [keyPassword, setKeyPassword] = useState('');
  const [keyExpiryDays, setKeyExpiryDays] = useState('');

  // Custom Lock Message form
  const [lockMsgDraft, setLockMsgDraft] = useState('');

  // Change Owner Master Password (only when not envManaged)
  const [showOwnerPassForm, setShowOwnerPassForm] = useState(false);
  const [curOwnerPass, setCurOwnerPass] = useState('');
  const [newOwnerPass, setNewOwnerPass] = useState('');
  const [confirmOwnerPass, setConfirmOwnerPass] = useState('');

  const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);

  const showTempNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  };

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/settings`);
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Owner settings load nahi ho paye.');
      }
      setSettings(data);
      setLockMsgDraft(data.lockMessage || '');
      onLockStateChanged(data.lockEnabled, data.lockMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Owner panel load failed.');
    } finally {
      setLoading(false);
    }
  }, [apiBase, onLockStateChanged]);

  useEffect(() => {
    if (!open) return;
    void loadSettings();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, loadSettings, onClose]);

  if (!open) return null;

  const handleToggleAppLock = async () => {
    if (!settings || busyAction) return;
    setBusyAction('toggle-lock');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lockEnabled: !settings.lockEnabled }),
      });
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Lock toggle fail hua.');
      setSettings(data);
      onLockStateChanged(data.lockEnabled, data.lockMessage);
      showTempNotice(
        data.lockEnabled
          ? 'App Lock ON ho gaya — ab sirf password wale log use kar sakte hain.'
          : 'App Lock OFF ho gaya — ab bina password ke bhi app khul sakta hai.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update fail hua.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveLockMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    setBusyAction('save-msg');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lockMessage: lockMsgDraft.trim() }),
      });
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Message save nahi hua.');
      setSettings(data);
      onLockStateChanged(data.lockEnabled, data.lockMessage);
      showTempNotice('Lock screen message update ho gaya.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message save failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateUserKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    if (!keyLabel.trim()) {
      setError('User/Guest ka naam (label) daalein.');
      return;
    }
    if (keyPassword.trim().length < 4) {
      setError('Password kam se kam 4 characters ka hona chahiye.');
      return;
    }

    setBusyAction('create-key');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: keyLabel.trim(),
          password: keyPassword.trim(),
          expiresInDays: keyExpiryDays.trim() ? Number(keyExpiryDays.trim()) : undefined,
        }),
      });
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Password create nahi ho paya.');
      setSettings(data);
      const createdName = keyLabel.trim();
      setKeyLabel('');
      setKeyPassword('');
      setKeyExpiryDays('');
      showTempNotice(`"${createdName}" ka access password ban gaya. Ab aap unhe de sakte hain.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Create key failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleKey = async (id: string) => {
    if (busyAction) return;
    setBusyAction(`toggle-${id}`);
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/keys/${encodeURIComponent(id)}/toggle`, {
        method: 'POST',
      });
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Action fail hua.');
      setSettings(data);
      showTempNotice('Access password status update ho gaya.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Toggle failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteKey = async (id: string, label: string) => {
    if (busyAction) return;
    setBusyAction(`del-${id}`);
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/keys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Delete fail hua.');
      setSettings(data);
      showTempNotice(`"${label}" ka access turant revoke aur delete ho gaya.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLogoutAllUsers = async () => {
    if (busyAction) return;
    setBusyAction('logout-all');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/logout-all-users`, {
        method: 'POST',
      });
      const data = (await res.json()) as OwnerSettingsPayload & { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'Logout all fail hua.');
      setSettings(data);
      showTempNotice(data.message || 'Sabhi users turant logout ho gaye.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Logout all failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleChangeOwnerPass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    if (!curOwnerPass.trim() || newOwnerPass.trim().length < 4) {
      setError('Current aur naya password (min 4 chars) sahi daalein.');
      return;
    }
    if (newOwnerPass.trim() !== confirmOwnerPass.trim()) {
      setError('Naya Owner password match nahi kar raha.');
      return;
    }

    setBusyAction('change-owner-pass');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: curOwnerPass.trim(),
          newPassword: newOwnerPass.trim(),
        }),
      });
      const data = (await res.json()) as { token?: string; message?: string; error?: string };
      if (!res.ok || !data.token) throw new Error(data.error || 'Password change fail hua.');
      onOwnerTokenRotated(data.token);
      setCurOwnerPass('');
      setNewOwnerPass('');
      setConfirmOwnerPass('');
      setShowOwnerPassForm(false);
      showTempNotice(data.message || 'Owner password update ho gaya.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Owner password change failed.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Owner Control Panel"
    >
      <button
        type="button"
        aria-label="Close owner controls"
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/55 dark:bg-black/70 backdrop-blur-[2px]"
      />

      <div className="relative z-10 w-full max-w-2xl max-h-[92vh] rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate font-display">
                Owner Control Panel
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                App lock, user passwords &amp; access control — sirf Owner ke liye
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 p-3 text-xs sm:text-sm text-red-700 dark:text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="flex items-start gap-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 p-3 text-xs sm:text-sm text-emerald-800 dark:text-emerald-300">
              <Check className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {loading || !settings ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-blue-700 dark:text-blue-400" />
              <span>Loading Owner Controls...</span>
            </div>
          ) : (
            <>
              {/* 1. Master App Lock ON / OFF */}
              <section className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    {settings.lockEnabled ? (
                      <Lock className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Unlock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    )}
                    <span>
                      App Password Lock: {settings.lockEnabled ? 'ON (Protected)' : 'OFF (Open)'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {settings.lockEnabled
                      ? 'Sirf Owner ya aapke banaye hue active password wale log hi app khol sakte hain.'
                      : 'Abhi app bina password ke khul raha hai. Aap jab chahein 1 click me Lock ON kar sakte hain.'}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleToggleAppLock}
                  className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    settings.lockEnabled
                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                      : 'bg-emerald-700 hover:bg-emerald-800 text-white'
                  }`}
                >
                  {busyAction === 'toggle-lock'
                    ? 'Updating...'
                    : settings.lockEnabled
                      ? 'Lock OFF Karein'
                      : 'Lock ON Karein'}
                </button>
              </section>

              {/* 2. Create & Manage User Access Passwords */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <Users className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                    <span>User Access Passwords ({settings.userKeys.length})</span>
                  </div>

                  {settings.userKeys.length > 0 && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handleLogoutAllUsers}
                      className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/60 transition-colors"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Logout All Users</span>
                    </button>
                  )}
                </div>

                {/* Add New User Password Form */}
                <form
                  onSubmit={handleCreateUserKey}
                  className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5"
                >
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Naya User Password Banayein (Dost / Family / Guest ke liye — Owner control nahi milega)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={keyLabel}
                      onChange={(e) => setKeyLabel(e.target.value)}
                      placeholder="Naam (e.g. Rahul, Guest)"
                      maxLength={40}
                      className="min-h-[40px] px-3 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                    <input
                      type="text"
                      value={keyPassword}
                      onChange={(e) => setKeyPassword(e.target.value)}
                      placeholder="Password (min 4 chars)"
                      maxLength={128}
                      className="min-h-[40px] px-3 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={keyExpiryDays}
                      onChange={(e) => setKeyExpiryDays(e.target.value)}
                      placeholder="Days (optional, e.g. 30)"
                      className="min-h-[40px] px-3 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{busyAction === 'create-key' ? 'Saving...' : 'Create User Password'}</span>
                  </button>
                </form>

                {/* Existing User Keys List */}
                {settings.userKeys.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                    Abhi koi alag User Password nahi bana hai. Upar form se kisi ke liye bhi naya password bana sakte hain aur jab chahein band/delete kar sakte hain.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] overflow-hidden">
                    {settings.userKeys.map((k) => {
                      const isExpired = Boolean(
                        k.expiresAt && Number.isFinite(Date.parse(k.expiresAt)) && Date.now() > Date.parse(k.expiresAt)
                      );
                      return (
                        <div
                          key={k.id}
                          className="p-3 flex flex-wrap items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                {k.label}
                              </span>
                              <span
                                className={`text-[11px] font-semibold ${
                                  isExpired
                                    ? 'text-red-600 dark:text-red-400'
                                    : k.active
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                {isExpired ? 'Expired' : k.active ? 'Active' : 'Paused'}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              Created {fmtShortDate(k.createdAt)} · Last used {fmtShortDate(k.lastUsedAt)}
                              {k.expiresAt ? ` · Exp ${fmtShortDate(k.expiresAt)}` : ' · No Expiry'}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => handleToggleKey(k.id)}
                              title={k.active ? 'Pause access' : 'Resume access'}
                              className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                            >
                              {k.active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                              <span>{k.active ? 'Pause' : 'Resume'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => handleDeleteKey(k.id, k.label)}
                              aria-label={`Delete ${k.label}`}
                              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 3. Custom Lock Screen Notice */}
              <section className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <form onSubmit={handleSaveLockMessage} className="space-y-2">
                  <label
                    htmlFor="owner-lock-message"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-300"
                  >
                    Lock Screen Message (Jo password screen par dikhega)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="owner-lock-message"
                      type="text"
                      maxLength={160}
                      value={lockMsgDraft}
                      onChange={(e) => setLockMsgDraft(e.target.value)}
                      className="flex-1 min-h-[40px] px-3 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="submit"
                      disabled={busyAction !== null}
                      className="min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      {busyAction === 'save-msg' ? 'Saving...' : 'Save Message'}
                    </button>
                  </div>
                </form>
              </section>

              {/* 4. Owner Master Password Info / Change */}
              <section className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-300">
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Owner Master Password</span>
                  </div>
                  {!settings.envManaged && (
                    <button
                      type="button"
                      onClick={() => setShowOwnerPassForm((v) => !v)}
                      className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      {showOwnerPassForm ? 'Cancel' : 'Change Owner Password'}
                    </button>
                  )}
                </div>

                {settings.envManaged ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    Aapka Owner Master Password <span className="font-mono">APP_ACCESS_PASSWORD</span> secret se set hai. Ise sirf apne paas rakhein — dusre logon ko dene ke liye upar <strong>User Access Passwords</strong> banayein (jise aap kabhi bhi pause/delete kar sakte hain).
                  </p>
                ) : showOwnerPassForm ? (
                  <form onSubmit={handleChangeOwnerPass} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={curOwnerPass}
                      onChange={(e) => setCurOwnerPass(e.target.value)}
                      placeholder="Current Owner pass"
                      className="min-h-[38px] px-3 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-xs"
                    />
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={newOwnerPass}
                      onChange={(e) => setNewOwnerPass(e.target.value)}
                      placeholder="Naya Owner pass"
                      className="min-h-[38px] px-3 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-xs"
                    />
                    <div className="flex gap-1.5">
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={confirmOwnerPass}
                        onChange={(e) => setConfirmOwnerPass(e.target.value)}
                        placeholder="Confirm"
                        className="flex-1 min-w-0 min-h-[38px] px-3 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busyAction !== null}
                        className="min-h-[38px] px-3 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold shrink-0"
                      >
                        Save
                      </button>
                    </div>
                  </form>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Owner password sirf aapke paas rakhein. Dusron ke liye upar alag User Access Passwords banayein.
                  </p>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
