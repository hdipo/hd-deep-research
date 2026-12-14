import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Database,
  Download,
  FileDown,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Unlock,
  Upload,
  UserCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';
import { downloadOwnerAuditPdf, type OwnerAuditPdfPayload } from '../utils/pdfExport';

interface UserKeyItem {
  id: string;
  label: string;
  active: boolean;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}

interface LoginAuditEntry {
  id: string;
  at: string;
  outcome:
    | 'success'
    | 'wrong_password'
    | 'paused'
    | 'expired'
    | 'rate_limited'
    | 'owner_only_denied';
  role: 'owner' | 'user' | null;
  label: string;
  clientMask: string;
  detail: string;
}

interface LoginSummary {
  totalLogs: number;
  ownerSuccess24h: number;
  normalSuccess24h: number;
  failed24h: number;
  rateLimited24h: number;
  activeRateLimitBlocks: number;
}

interface NormalPasswordMeta {
  configured: boolean;
  envManaged: boolean;
  active: boolean;
  updatedAt: string | null;
  lastUsedAt: string | null;
}

interface OwnerSettingsPayload {
  envManaged: boolean;
  lockEnabled: boolean;
  lockMessage: string;
  sessionTtlHours?: number;
  ownerLastLoginAt?: string | null;
  normalPassword: NormalPasswordMeta;
  activeKeysCount: number;
  userKeys: UserKeyItem[];
  loginSummary: LoginSummary;
  loginAuditLogs: LoginAuditEntry[];
}

interface AuditCheckItem {
  id: string;
  category: string;
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  module: string;
  detail: string;
  fixHint?: string;
}

interface RuntimeErrorRecord {
  id: string;
  at: string;
  method: string;
  path: string;
  statusCode: number;
  source: string;
  message: string;
}

interface OwnerSelfAuditReport extends OwnerAuditPdfPayload {
  checks: AuditCheckItem[];
  runtimeErrors: RuntimeErrorRecord[];
  recentLoginLogs: LoginAuditEntry[];
}

interface BackupSnapshotItem {
  id: string;
  createdAt: string;
  label: string;
  sizeBytes: number;
  filesIncluded: string[];
  counts: {
    swingLive: number;
    longTermLive: number;
    closedCalls: number;
    newsCalls: number;
  };
}

interface OwnerControlModalProps {
  open: boolean;
  onClose: () => void;
  remoteConfig: RemoteAppConfig | null;
  onLockStateChanged: (lockEnabled: boolean, lockMessage: string) => void;
  onOwnerTokenRotated: (newToken: string) => void;
}

type DashboardTab = 'overview' | 'passwords' | 'audit' | 'prompt';

function fmtDateTime(iso?: string | null): string {
  if (!iso) return 'Never';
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
    return d.toLocaleDateString('en-IN');
  }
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
  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');
  const [settings, setSettings] = useState<OwnerSettingsPayload | null>(null);
  const [auditReport, setAuditReport] = useState<OwnerSelfAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Normal App Password (Password 1) form
  const [normalPassInput, setNormalPassInput] = useState('');

  // Add Extra User Key form
  const [keyLabel, setKeyLabel] = useState('');
  const [keyPassword, setKeyPassword] = useState('');
  const [keyExpiryDays, setKeyExpiryDays] = useState('');

  // Custom Lock Message form
  const [lockMsgDraft, setLockMsgDraft] = useState('');

  // Change Owner Master Password (Password 2)
  const [showOwnerPassForm, setShowOwnerPassForm] = useState(false);
  const [curOwnerPass, setCurOwnerPass] = useState('');
  const [newOwnerPass, setNewOwnerPass] = useState('');
  const [confirmOwnerPass, setConfirmOwnerPass] = useState('');

  // Audit filter & AI Studio Fix Prompt controls
  const [auditFilter, setAuditFilter] = useState<'all' | 'issues' | 'passed'>('all');
  const [customIssueNote, setCustomIssueNote] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // Intraday News Desk v3.1.1 Force-Tick console (Owner Password 2 only)
  const [forceTickResult, setForceTickResult] = useState<{
    mode: string;
    tradeDate: string;
    stage: string;
    created: number;
    locked: number;
    updated: number;
    skipped: number;
    closed: number;
    ranAtIst: string;
    skipReasons?: string[];
  } | null>(null);
  const [copiedCron, setCopiedCron] = useState(false);

  // App Backup & Restore state (Owner Password 2 only)
  const [backups, setBackups] = useState<BackupSnapshotItem[]>([]);
  const [backupLabelDraft, setBackupLabelDraft] = useState('');
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);

  const showTempNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/settings`);
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Owner dashboard settings load nahi ho paye.');
      }
      setSettings(data);
      setLockMsgDraft(data.lockMessage || '');
      onLockStateChanged(data.lockEnabled, data.lockMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Owner dashboard load failed.');
    } finally {
      setLoading(false);
    }
  }, [apiBase, onLockStateChanged]);

  const runSelfAudit = useCallback(
    async (silent = false) => {
      setAuditLoading(true);
      if (!silent) setError(null);
      try {
        const res = await authFetch(`${apiBase}/api/owner/audit`);
        const data = (await res.json()) as OwnerSelfAuditReport & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'App self-audit fail hua.');
        }
        setAuditReport(data);
        if (!silent) {
          showTempNotice(
            `Full App Audit complete — Health Score ${data.healthScore}/100 (${data.summary.passed}/${data.summary.total} checks passed).`
          );
        }
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Self-audit failed.');
        }
      } finally {
        setAuditLoading(false);
      }
    },
    [apiBase]
  );

  const loadBackups = useCallback(async () => {
    try {
      const res = await authFetch(`${apiBase}/api/owner/backups`);
      const data = (await res.json()) as { backups?: BackupSnapshotItem[] };
      if (res.ok && Array.isArray(data.backups)) {
        setBackups(data.backups);
      }
    } catch {
      // Non-blocking
    }
  }, [apiBase]);

  useEffect(() => {
    if (!open) return;
    void loadSettings();
    void runSelfAudit(true);
    void loadBackups();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, loadSettings, runSelfAudit, loadBackups, onClose]);

  const finalAiStudioPrompt = useMemo(() => {
    const base = auditReport?.aiStudioPrompt || '';
    const extra = customIssueNote.trim();
    if (!base && !extra) return '';
    if (!extra) return base;
    return `${base}\n\nOWNER CUSTOM ISSUE / REQUEST TO INCLUDE:\n- ${extra}\n\nPlease investigate and fix this together with the audit findings above without breaking existing features.`;
  }, [auditReport?.aiStudioPrompt, customIssueNote]);

  const filteredChecks = useMemo(() => {
    const list = auditReport?.checks || [];
    if (auditFilter === 'issues') return list.filter((c) => c.status !== 'PASS');
    if (auditFilter === 'passed') return list.filter((c) => c.status === 'PASS');
    return list;
  }, [auditReport?.checks, auditFilter]);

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
          : 'App Lock OFF ho gaya — ab normal app bina password ke khul sakta hai.'
      );
      void runSelfAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update fail hua.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveNormalPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    if (normalPassInput.trim().length < 4) {
      setError('Normal App Password (Password 1) kam se kam 4 characters ka daalein.');
      return;
    }
    setBusyAction('save-normal-pass');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/normal-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set', password: normalPassInput.trim() }),
      });
      const data = (await res.json()) as OwnerSettingsPayload & { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'Normal password save nahi hua.');
      setSettings(data);
      setNormalPassInput('');
      showTempNotice(data.message || 'Normal App Password (Password 1) save ho gaya.');
      void runSelfAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleNormalPassword = async () => {
    if (busyAction) return;
    setBusyAction('toggle-normal-pass');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/normal-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle' }),
      });
      const data = (await res.json()) as OwnerSettingsPayload & { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'Action fail hua.');
      setSettings(data);
      showTempNotice(data.message || 'Normal App Password status update ho gaya.');
      void runSelfAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Toggle failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearNormalPassword = async () => {
    if (busyAction) return;
    setBusyAction('clear-normal-pass');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/normal-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear' }),
      });
      const data = (await res.json()) as OwnerSettingsPayload & { message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'Remove fail hua.');
      setSettings(data);
      showTempNotice(data.message || 'Normal App Password hata diya gaya.');
      void runSelfAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remove failed.');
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
      showTempNotice(`"${createdName}" ka extra user password ban gaya.`);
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
      showTempNotice(data.message || 'Sabhi Normal App aur non-owner users turant logout ho gaye.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Logout all failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearLoginLogs = async () => {
    if (busyAction) return;
    setBusyAction('clear-login-logs');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/login-logs/clear`, {
        method: 'POST',
      });
      const data = (await res.json()) as OwnerSettingsPayload & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Logs clear fail hua.');
      setSettings(data);
      showTempNotice('Login audit logs clear ho gaye.');
      void runSelfAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Clear logs failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearRuntimeErrors = async () => {
    if (busyAction) return;
    setBusyAction('clear-errors');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/audit/clear-errors`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('Runtime error log clear fail hua.');
      showTempNotice('Server runtime error logs clear ho gaye.');
      void runSelfAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Clear errors failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleChangeOwnerPass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    if (!curOwnerPass.trim() || newOwnerPass.trim().length < 4) {
      setError('Current aur naya Owner password (min 4 chars) sahi daalein.');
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

  const handleCopyPrompt = async () => {
    if (!finalAiStudioPrompt) return;
    try {
      await navigator.clipboard.writeText(finalAiStudioPrompt);
      setCopiedPrompt(true);
      showTempNotice('AI Studio Fix Prompt clipboard me copy ho gaya — ab seedha paste karein!');
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch {
      setError('Clipboard copy block hua — text area se manually select karke copy karein.');
    }
  };

  const handleDownloadAuditPdf = () => {
    if (!auditReport) return;
    downloadOwnerAuditPdf(auditReport, finalAiStudioPrompt);
    showTempNotice('Full Owner Audit & Fix Prompt PDF download ho gayi.');
  };

  const handleNewsForceTick = async (
    mode: 'NIGHT_INGEST' | 'PRE_OPEN' | 'MARKET' | 'AUDIT'
  ) => {
    if (busyAction) return;
    setBusyAction(`news-tick-${mode}`);
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/news/force-tick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        modeExecuted?: string;
        tradeDate?: string;
        stage?: string;
        summary?: {
          ingested?: number;
          liveCreated?: number;
          locked?: number;
          fallbackLocked?: number;
          updatedExecution?: number;
          auditClosed?: number;
          rejected?: number;
        };
        notes?: string[];
        result?: {
          mode?: string;
          tradeDate?: string;
          stage?: string;
          created?: number;
          locked?: number;
          updated?: number;
          skipped?: number;
          closed?: number;
          skipReasons?: string[];
        };
      };
      if (!res.ok) {
        throw new Error(data.error || `Force-tick (${mode}) fail hua.`);
      }
      const r = data.result || {};
      const s = data.summary || {};
      const parsedMode = data.modeExecuted || r.mode || mode;
      const parsedTradeDate = data.tradeDate || r.tradeDate || '—';
      const parsedStage = data.stage || r.stage || mode;
      const parsedCreated =
        s.ingested !== undefined || s.liveCreated !== undefined
          ? Number(s.ingested || 0) + Number(s.liveCreated || 0)
          : Number(r.created || 0);
      const parsedLocked =
        s.locked !== undefined || s.fallbackLocked !== undefined
          ? Number(s.locked || 0) + Number(s.fallbackLocked || 0)
          : Number(r.locked || 0);
      const parsedUpdated =
        s.updatedExecution !== undefined
          ? Number(s.updatedExecution || 0)
          : Number(r.updated || 0);
      const parsedClosed =
        s.auditClosed !== undefined ? Number(s.auditClosed || 0) : Number(r.closed || 0);
      const parsedSkipped =
        s.rejected !== undefined ? Number(s.rejected || 0) : Number(r.skipped || 0);
      const parsedSkipReasons = Array.isArray(data.notes)
        ? data.notes.slice(0, 5)
        : Array.isArray(r.skipReasons)
          ? r.skipReasons.slice(0, 5)
          : [];
      const ranAtIst = new Date().toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });
      setForceTickResult({
        mode: parsedMode,
        tradeDate: parsedTradeDate,
        stage: parsedStage,
        created: parsedCreated,
        locked: parsedLocked,
        updated: parsedUpdated,
        skipped: parsedSkipped,
        closed: parsedClosed,
        ranAtIst,
        skipReasons: parsedSkipReasons,
      });
      showTempNotice(
        `News Force-Tick (${parsedMode}) complete — tradeDate ${parsedTradeDate}, locked ${parsedLocked}, updated ${parsedUpdated}, skipped ${parsedSkipped}.`
      );
      void runSelfAudit(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Force-tick (${mode}) failed.`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyCronGuide = async () => {
    const origin =
      typeof window !== 'undefined' && window.location.origin.startsWith('http')
        ? window.location.origin
        : 'https://YOUR-CLOUD-RUN-URL';
    const guide = [
      '# 0) ZERO-SLEEP 24/7 KEEP-ALIVE (Free UptimeRobot / cron-job.org / Cloud Scheduler — every 5 min, NO secret needed):',
      `#    GET ${origin}/api/keepalive?sync=1`,
      '',
      '# Optional Cloud Scheduler Direct Tick Jobs (Asia/Kolkata IST) — Header: x-cron-secret: <CRON_SECRET>',
      `# 1) NIGHT_INGEST (every 15m 15:30-23:59 & 00:00-08:45): POST ${origin}/api/tick  {"mode":"NIGHT_INGEST"}`,
      `# 2) PRE_OPEN (08:45, 09:20, 09:21, 09:22, 09:23 Mon-Fri): POST ${origin}/api/tick  {"mode":"PRE_OPEN"}`,
      `# 3) MARKET (every 5m 09:20-15:30 Mon-Fri):               POST ${origin}/api/tick  {"mode":"MARKET"}`,
      `# 4) AUDIT (16:05 Mon-Fri):                               POST ${origin}/api/tick  {"mode":"AUDIT"}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(guide);
      setCopiedCron(true);
      showTempNotice('24/7 Keep-Alive URL & Cloud Scheduler cron config clipboard me copy ho gayi.');
      setTimeout(() => setCopiedCron(false), 2500);
    } catch {
      setError('Clipboard copy block hua.');
    }
  };

  const handleCreateBackup = async () => {
    if (busyAction) return;
    setBusyAction('backup-create');
    setError(null);
    try {
      const res = await authFetch(`${apiBase}/api/owner/backups/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: backupLabelDraft.trim() || undefined }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        backups?: BackupSnapshotItem[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Backup create fail hua.');
      if (Array.isArray(data.backups)) setBackups(data.backups);
      setBackupLabelDraft('');
      showTempNotice('Naya Safety Backup snapshot server par save ho gaya.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup create failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const triggerJsonFileDownload = (payload: unknown, fileName: string) => {
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadBackup = async (snapshotId?: string) => {
    if (busyAction) return;
    setBusyAction(snapshotId ? `backup-dl-${snapshotId}` : 'backup-export');
    setError(null);
    try {
      const url = snapshotId
        ? `${apiBase}/api/owner/backups/${encodeURIComponent(snapshotId)}/download`
        : `${apiBase}/api/owner/backups/export`;
      const res = await authFetch(url);
      const data = (await res.json()) as Record<string, unknown> & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Backup download fail hua.');

      // Include browser-local Portfolio & Settings in full download so nothing on this device is lost
      let clientLocalBackup: Record<string, unknown> | undefined;
      try {
        const rawPortfolio = localStorage.getItem('hd_personal_portfolio_v1');
        const rawSettings = localStorage.getItem('hd_user_app_settings_v1');
        clientLocalBackup = {
          portfolioHoldings: rawPortfolio ? JSON.parse(rawPortfolio) : [],
          userSettings: rawSettings ? JSON.parse(rawSettings) : null,
        };
      } catch {
        clientLocalBackup = undefined;
      }

      const fullPayload = snapshotId
        ? data
        : {
            ...data,
            clientLocalBackup,
          };

      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      triggerJsonFileDownload(
        fullPayload,
        snapshotId ? `HD-Backup-${snapshotId}.json` : `HD-Full-Backup-${stamp}.json`
      );
      showTempNotice('Backup file (.json) aapke device par download ho gayi.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup download failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreSnapshot = async (snapshotId: string) => {
    if (busyAction) return;
    setBusyAction(`backup-restore-${snapshotId}`);
    setError(null);
    try {
      const res = await authFetch(
        `${apiBase}/api/owner/backups/${encodeURIComponent(snapshotId)}/restore`,
        { method: 'POST' }
      );
      const data = (await res.json()) as {
        ok?: boolean;
        restoredFiles?: string[];
        backups?: BackupSnapshotItem[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Backup restore fail hua.');
      if (Array.isArray(data.backups)) setBackups(data.backups);
      setConfirmRestoreId(null);
      showTempNotice(
        `Restore complete (${(data.restoredFiles || []).length} data files). Pehle ka auto safety backup bhi save kar diya gaya hai.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busyAction) return;

    setBusyAction('backup-upload-restore');
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        schemaVersion?: number;
        files?: Record<string, unknown>;
        clientLocalBackup?: {
          portfolioHoldings?: unknown;
          userSettings?: unknown;
        };
      };

      const res = await authFetch(`${apiBase}/api/owner/backups/restore-upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: parsed.schemaVersion,
          files: parsed.files,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        restoredFiles?: string[];
        backups?: BackupSnapshotItem[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Backup file restore fail hua.');
      if (Array.isArray(data.backups)) setBackups(data.backups);

      // Restore browser portfolio holdings if present in uploaded backup file
      let portfolioRestored = false;
      if (parsed.clientLocalBackup && Array.isArray(parsed.clientLocalBackup.portfolioHoldings)) {
        try {
          localStorage.setItem(
            'hd_personal_portfolio_v1',
            JSON.stringify(parsed.clientLocalBackup.portfolioHoldings.slice(0, 40))
          );
          portfolioRestored = true;
        } catch {
          // Ignore storage quota error
        }
      }

      showTempNotice(
        `File se restore complete (${(data.restoredFiles || []).length} server files${
          portfolioRestored ? ' + Portfolio' : ''
        }). Auto pre-restore safety backup bhi save ho gaya — latest data dekhne ke liye page refresh karein.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid backup JSON file.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteBackup = async (snapshotId: string) => {
    if (busyAction) return;
    setBusyAction(`backup-del-${snapshotId}`);
    setError(null);
    try {
      const res = await authFetch(
        `${apiBase}/api/owner/backups/${encodeURIComponent(snapshotId)}`,
        { method: 'DELETE' }
      );
      const data = (await res.json()) as { backups?: BackupSnapshotItem[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Snapshot delete fail hua.');
      if (Array.isArray(data.backups)) setBackups(data.backups);
      if (confirmRestoreId === snapshotId) setConfirmRestoreId(null);
      showTempNotice('Purana snapshot hata diya gaya.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const healthScore = auditReport?.healthScore ?? null;
  const issueCount =
    (auditReport?.summary.failed || 0) + (auditReport?.summary.warnings || 0);

  const tabs: Array<{
    id: DashboardTab;
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }> = [
    {
      id: 'overview',
      label: 'Overview & Login Audit',
      shortLabel: 'Overview',
      icon: Activity,
    },
    {
      id: 'passwords',
      label: 'Passwords & Access',
      shortLabel: 'Passwords',
      icon: KeyRound,
    },
    {
      id: 'audit',
      label: 'App Self-Audit',
      shortLabel: 'Self-Audit',
      icon: ShieldCheck,
      badge: auditReport ? `${auditReport.healthScore}%` : undefined,
    },
    {
      id: 'prompt',
      label: 'AI Studio Fix Prompt',
      shortLabel: 'Fix Prompt',
      icon: Sparkles,
      badge: issueCount > 0 ? `${issueCount}` : undefined,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Owner Admin Dashboard"
    >
      <button
        type="button"
        aria-label="Close owner dashboard"
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/60 dark:bg-black/75 backdrop-blur-[2px]"
      />

      <div className="relative z-10 w-full max-w-5xl h-[94vh] sm:h-[90vh] rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Top Header */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70 dark:bg-[#0E1420]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-700 text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate font-display">
                  Owner Admin Dashboard
                </h2>
                {healthScore !== null && (
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-md tabular-nums ${
                      healthScore >= 90
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                        : healthScore >= 70
                          ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-900'
                          : 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900'
                    }`}
                  >
                    Health {healthScore}%
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Dual-Password Control · Login Audit · Automatic App Self-Audit · AI Studio Fix Prompt
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="hidden sm:inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <span>Open Normal App</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dashboard"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 sm:gap-2 overflow-x-auto shrink-0 bg-white dark:bg-[#131A26]">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 py-3 px-2.5 sm:px-3.5 border-b-2 text-xs sm:text-[13px] font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'border-blue-700 dark:border-blue-500 text-blue-700 dark:text-blue-400'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">{tab.label}</span>
                <span className="sm:hidden">{tab.shortLabel}</span>
                {tab.badge && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 tabular-nums">
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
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
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-blue-700 dark:text-blue-400" />
              <span>Loading Owner Admin Dashboard...</span>
            </div>
          ) : (
            <>
              {/* TAB 1: OVERVIEW & LOGIN AUDIT */}
              {activeTab === 'overview' && (
                <div className="space-y-5">
                  {/* Top KPI Strip */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        App Health Score
                      </div>
                      <div className="mt-1 flex items-baseline gap-2">
                        <span
                          className={`text-2xl font-bold tabular-nums ${
                            healthScore === null
                              ? 'text-slate-700 dark:text-slate-200'
                              : healthScore >= 90
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : healthScore >= 70
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {auditLoading && healthScore === null
                            ? '...'
                            : healthScore !== null
                              ? `${healthScore}%`
                              : '—'}
                        </span>
                        {auditReport && (
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {auditReport.summary.passed}/{auditReport.summary.total} Pass
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Normal App Pass (P1)
                      </div>
                      <div className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                        {settings.normalPassword.configured
                          ? settings.normalPassword.active
                            ? 'Active · 24h Daily'
                            : 'Paused'
                          : 'Not Set Yet'}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        Last used: {fmtDateTime(settings.normalPassword.lastUsedAt)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        24h Verified Logins
                      </div>
                      <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                        {settings.loginSummary.ownerSuccess24h + settings.loginSummary.normalSuccess24h}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        {settings.loginSummary.ownerSuccess24h} Owner ·{' '}
                        {settings.loginSummary.normalSuccess24h} Normal/Key
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3.5">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Failed Logins / Errors
                      </div>
                      <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                        {settings.loginSummary.failed24h}
                        <span className="text-sm font-medium text-slate-400 mx-1.5">/</span>
                        {auditReport?.summary.runtimeErrorCount ?? 0}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        24h failed · server 5xx errors
                      </div>
                    </div>
                  </div>

                  {/* App Backup & Restore (Safety Snapshots — Owner Only, Top Placement) */}
                  <section className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                          <Database className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          <span>App Backup & Restore (Safety Snapshots)</span>
                          <span className="inline-flex items-center rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 text-[10.5px] font-bold">
                            Auto Daily Backup: ON
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          Har din automatic safety backup banta hai (aur aap kabhi bhi manual snapshot ya .json file download kar sakte hain). Restore se pehle bhi auto safety backup banta hai.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleDownloadBackup()}
                          className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>
                            {busyAction === 'backup-export' ? 'Downloading...' : 'Download Full Backup (.json)'}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => backupFileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>
                            {busyAction === 'backup-upload-restore' ? 'Restoring...' : 'Restore from File'}
                          </span>
                        </button>
                        <input
                          ref={backupFileInputRef}
                          type="file"
                          accept=".json,application/json"
                          className="hidden"
                          onChange={(e) => void handleUploadRestoreFile(e)}
                        />
                      </div>
                    </div>

                    {/* Create Named Snapshot Row */}
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={backupLabelDraft}
                        onChange={(e) => setBackupLabelDraft(e.target.value)}
                        maxLength={60}
                        placeholder="Backup naam (e.g. Working Safe Copy Dec 5)"
                        className="flex-1 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
                      />
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleCreateBackup()}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold shrink-0 transition-colors"
                      >
                        {busyAction === 'backup-create' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Plus className="w-3.5 h-3.5" />
                        )}
                        <span>Create Snapshot Now</span>
                      </button>
                    </div>

                    {/* Saved Server Snapshots List */}
                    {backups.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-800 p-3 text-center text-xs text-slate-500 dark:text-slate-400">
                        Abhi koi server snapshot save nahi hai — upar &ldquo;Create Snapshot Now&rdquo; dabakar pehla backup bana lein.
                      </div>
                    ) : (
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/70 dark:divide-slate-800 bg-white dark:bg-[#131A26] overflow-hidden">
                        {backups.map((snap) => {
                          const kb = Math.max(1, Math.round(snap.sizeBytes / 1024));
                          const isConfirming = confirmRestoreId === snap.id;
                          return (
                            <div
                              key={snap.id}
                              className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 dark:text-white truncate">
                                  {snap.label}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                                  {fmtDateTime(snap.createdAt)} · {kb} KB · Swing {snap.counts.swingLive} · Long {snap.counts.longTermLive} · Closed {snap.counts.closedCalls} · News {snap.counts.newsCalls}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={busyAction !== null}
                                  onClick={() => void handleDownloadBackup(snap.id)}
                                  className="inline-flex items-center gap-1 min-h-[30px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>Save</span>
                                </button>

                                {isConfirming ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={busyAction !== null}
                                      onClick={() => void handleRestoreSnapshot(snap.id)}
                                      className="inline-flex items-center gap-1 min-h-[30px] px-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                      <span>Confirm Restore</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRestoreId(null)}
                                      className="inline-flex items-center min-h-[30px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] text-slate-500"
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => setConfirmRestoreId(snap.id)}
                                    className="inline-flex items-center gap-1 min-h-[30px] px-2.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/60"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Restore</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={busyAction !== null}
                                  onClick={() => void handleDeleteBackup(snap.id)}
                                  aria-label={`Delete snapshot ${snap.label}`}
                                  className="inline-flex items-center justify-center min-h-[30px] min-w-[30px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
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

                  {/* Quick Control Actions Bar */}
                  <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                          {settings.lockEnabled ? (
                            <Lock className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Unlock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                          )}
                          <span>
                            App Password Gate: {settings.lockEnabled ? 'ON (Protected)' : 'OFF (Open)'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          Owner last login: {fmtDateTime(settings.ownerLastLoginAt)} · Extra active user keys:{' '}
                          {settings.activeKeysCount}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={handleToggleAppLock}
                          className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold transition-colors ${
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

                        <button
                          type="button"
                          disabled={auditLoading}
                          onClick={() => {
                            setActiveTab('audit');
                            void runSelfAudit(false);
                          }}
                          className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
                          <span>Run Full Self-Audit</span>
                        </button>

                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={handleLogoutAllUsers}
                          className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/60 transition-colors"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Logout All Normal Users</span>
                        </button>

                        {auditReport && (
                          <button
                            type="button"
                            onClick={handleDownloadAuditPdf}
                            className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            <span>Audit PDF</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {!settings.normalPassword.configured && (
                      <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300">
                        <span>
                          Normal App Password (Password 1) abhi set nahi hai. Daily Normal App login ke liye abhi set karein.
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveTab('passwords')}
                          className="font-bold underline"
                        >
                          Set Password 1 →
                        </button>
                      </div>
                    )}
                  </section>

                  {/* Intraday News Desk v3.1.1 Pipeline Console (Owner Only) */}
                  <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                          <Terminal className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                          <span>Intraday News Desk Pipeline Controls (Force-Tick)</span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          Owner-only test console (<code className="font-mono">POST /api/owner/news/force-tick</code>) · No default/fake values · Cloud Scheduler uses <code className="font-mono">POST /api/tick</code>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleCopyCronGuide}
                        className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      >
                        {copiedCron ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Cron Config Copied</span>
                          </>
                        ) : (
                          <>
                            <ClipboardCopy className="w-3.5 h-3.5" />
                            <span>Copy Cloud Scheduler Cron</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(
                        [
                          { mode: 'NIGHT_INGEST', label: 'Night Ingest', sub: '15:30–08:45 Watchlist' },
                          { mode: 'PRE_OPEN', label: '09:20 SL-Limit Lock', sub: 'Stage 1/2 + 09:20–09:23' },
                          { mode: 'MARKET', label: 'Market 5m Tick', sub: 'SL-Limit 09:20–11:30' },
                          { mode: 'AUDIT', label: '16:05 Audit', sub: 'Close + 90d Prune' },
                        ] as const
                      ).map((item) => {
                        const isRunning = busyAction === `news-tick-${item.mode}`;
                        return (
                          <button
                            key={item.mode}
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleNewsForceTick(item.mode)}
                            className="flex flex-col items-start justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] hover:border-blue-500 dark:hover:border-blue-500 disabled:opacity-60 px-3 py-2.5 text-left transition-colors"
                          >
                            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                              {isRunning ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                              ) : (
                                <Play className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                              )}
                              <span>{item.label}</span>
                            </div>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {item.sub}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {forceTickResult && (
                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-3 text-xs space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-900 dark:text-white font-mono">
                            {forceTickResult.mode} · {forceTickResult.stage} · tradeDate {forceTickResult.tradeDate}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            Ran at {forceTickResult.ranAtIst} IST
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                          <span>Created: {forceTickResult.created}</span>
                          <span>Locked: {forceTickResult.locked}</span>
                          <span>Updated: {forceTickResult.updated}</span>
                          <span>Closed: {forceTickResult.closed}</span>
                          <span>Skipped: {forceTickResult.skipped}</span>
                        </div>
                        {forceTickResult.skipReasons && forceTickResult.skipReasons.length > 0 && (
                          <div className="text-[11px] text-amber-700 dark:text-amber-300">
                            Skip reasons: {forceTickResult.skipReasons.join(' · ')}
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  {/* Real Login Audit Log */}
                  <section className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                          Real Login Audit History ({settings.loginAuditLogs.length})
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Har Owner login, Normal App daily login, user key login aur galat password attempts ka live record
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void loadSettings()}
                          className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Refresh</span>
                        </button>
                        {settings.loginAuditLogs.length > 0 && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={handleClearLoginLogs}
                            className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/30 dark:hover:text-red-300"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Clear Logs</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {settings.loginAuditLogs.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        Abhi koi login audit event record nahi hua hai.
                      </div>
                    ) : (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/70 dark:divide-slate-800 overflow-hidden bg-white dark:bg-[#0B0F17]">
                        {settings.loginAuditLogs.map((log) => {
                          const isSuccess = log.outcome === 'success';
                          const isOwner = log.role === 'owner';
                          return (
                            <div
                              key={log.id}
                              className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                            >
                              <div className="flex items-start gap-2.5 min-w-0">
                                {isSuccess ? (
                                  <CheckCircle2
                                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                                      isOwner
                                        ? 'text-blue-600 dark:text-blue-400'
                                        : 'text-emerald-600 dark:text-emerald-400'
                                    }`}
                                  />
                                ) : (
                                  <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
                                )}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-bold text-slate-900 dark:text-white">
                                      {log.label}
                                    </span>
                                    <span
                                      className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                                        isSuccess
                                          ? isOwner
                                            ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                                            : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                          : 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                                      }`}
                                    >
                                      {log.outcome.replace(/_/g, ' ')}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                    {log.detail}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0 pl-6 sm:pl-0">
                                <span className="font-mono text-[10px]">{log.clientMask}</span>
                                <span>·</span>
                                <span>{fmtDateTime(log.at)}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* TAB 2: PASSWORDS & ACCESS */}
              {activeTab === 'passwords' && (
                <div className="space-y-5">
                  {/* Password 1 — Primary Normal App Password */}
                  <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                          <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          <span>Password 1 — Normal App Password (Din me 1 baar · 24h Login)</span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Is password se seedha Normal App (`Check`, `Swing`, `Long`, `Portfolio`, `News`) khulega. Koi Owner/Admin button nahi dikhega.
                        </p>
                      </div>

                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded ${
                          settings.normalPassword.configured && settings.normalPassword.active
                            ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                            : settings.normalPassword.configured
                              ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {settings.normalPassword.configured
                          ? settings.normalPassword.active
                            ? 'Active (24h)'
                            : 'Paused'
                          : 'Not Set'}
                      </span>
                    </div>

                    {settings.normalPassword.configured && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                        <span>
                          Mode: {settings.normalPassword.envManaged ? 'APP_USER_PASSWORD Secret' : 'Owner Managed Hash'}
                        </span>
                        <span>·</span>
                        <span>Last used: {fmtDateTime(settings.normalPassword.lastUsedAt)}</span>
                        {settings.normalPassword.updatedAt && (
                          <>
                            <span>·</span>
                            <span>Updated: {fmtDateTime(settings.normalPassword.updatedAt)}</span>
                          </>
                        )}
                      </div>
                    )}

                    {!settings.normalPassword.envManaged ? (
                      <form onSubmit={handleSaveNormalPassword} className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={normalPassInput}
                          onChange={(e) => setNormalPassInput(e.target.value)}
                          placeholder={
                            settings.normalPassword.configured
                              ? 'Naya Normal App Password (badalne ke liye)'
                              : 'Normal App Password set karein (min 4 chars)'
                          }
                          maxLength={128}
                          className="flex-1 min-h-[40px] px-3 rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                        />
                        <button
                          type="submit"
                          disabled={busyAction !== null || !normalPassInput.trim()}
                          className="min-h-[40px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                        >
                          {busyAction === 'save-normal-pass'
                            ? 'Saving...'
                            : settings.normalPassword.configured
                              ? 'Update Password 1'
                              : 'Set Password 1'}
                        </button>
                      </form>
                    ) : (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Password 1 <span className="font-mono">APP_USER_PASSWORD</span> secret se set hai. Aap neeche se Pause/Resume control kar sakte hain.
                      </p>
                    )}

                    {settings.normalPassword.configured && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={handleToggleNormalPassword}
                          className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {settings.normalPassword.active ? (
                            <Pause className="w-3.5 h-3.5" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {settings.normalPassword.active
                              ? 'Pause Normal Login'
                              : 'Resume Normal Login'}
                          </span>
                        </button>

                        {!settings.normalPassword.envManaged && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={handleClearNormalPassword}
                            className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-red-200 dark:border-red-900/60 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove Password 1</span>
                          </button>
                        )}
                      </div>
                    )}
                  </section>

                  {/* Password 2 — Owner Admin Password */}
                  <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                        <ShieldCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                        <span>Password 2 — Owner Admin Password</span>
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
                        Owner Admin Password <span className="font-mono">APP_ACCESS_PASSWORD</span> secret se set hai. Ise sirf apne paas rakhein — rozana normal use ke liye upar <strong>Password 1 (Normal App Password)</strong> set karein.
                      </p>
                    ) : showOwnerPassForm ? (
                      <form onSubmit={handleChangeOwnerPass} className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                        <input
                          type="password"
                          autoComplete="current-password"
                          value={curOwnerPass}
                          onChange={(e) => setCurOwnerPass(e.target.value)}
                          placeholder="Current Owner pass"
                          className="min-h-[38px] px-3 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs"
                        />
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={newOwnerPass}
                          onChange={(e) => setNewOwnerPass(e.target.value)}
                          placeholder="Naya Owner pass"
                          className="min-h-[38px] px-3 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs"
                        />
                        <div className="flex gap-1.5">
                          <input
                            type="password"
                            autoComplete="new-password"
                            value={confirmOwnerPass}
                            onChange={(e) => setConfirmOwnerPass(e.target.value)}
                            placeholder="Confirm"
                            className="flex-1 min-w-0 min-h-[38px] px-3 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs"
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
                        Owner Password login karte hi ye poora Owner Admin Dashboard kholta hai.
                      </p>
                    )}
                  </section>

                  {/* Extra Named User Keys */}
                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                        <Users className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                        <span>Extra Guest / Named User Keys ({settings.userKeys.length})</span>
                      </div>

                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={handleLogoutAllUsers}
                        className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/60 transition-colors"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Force Logout All Users</span>
                      </button>
                    </div>

                    <form
                      onSubmit={handleCreateUserKey}
                      className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5"
                    >
                      <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Optional Extra User Password (kisi guest/friend ko temporary access dene ke liye)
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
                          placeholder="Expiry days (optional)"
                          className="min-h-[40px] px-3 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={busyAction !== null}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{busyAction === 'create-key' ? 'Saving...' : 'Create Extra Key'}</span>
                      </button>
                    </form>

                    {settings.userKeys.length > 0 && (
                      <div className="divide-y divide-slate-200/80 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] overflow-hidden">
                        {settings.userKeys.map((k) => {
                          const isExpired = Boolean(
                            k.expiresAt &&
                              Number.isFinite(Date.parse(k.expiresAt)) &&
                              Date.now() > Date.parse(k.expiresAt)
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
                                  className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  {k.active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                                  <span>{k.active ? 'Pause' : 'Resume'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busyAction !== null}
                                  onClick={() => handleDeleteKey(k.id, k.label)}
                                  aria-label={`Delete ${k.label}`}
                                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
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

                  {/* Custom Lock Screen Message */}
                  <section className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <form onSubmit={handleSaveLockMessage} className="space-y-2">
                      <label
                        htmlFor="owner-lock-message"
                        className="block text-xs font-bold text-slate-700 dark:text-slate-300"
                      >
                        Login Screen Message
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
                </div>
              )}

              {/* TAB 3: AUTOMATIC APP SELF-AUDIT */}
              {activeTab === 'audit' && (
                <div className="space-y-4">
                  {/* Top Summary & Controls */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white">
                          Automatic Full-App Self-Audit Engine
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          App khud apne Auth, Pro Analysis Rules, News Freeze, Saved Data Files, Live NSE Feed aur Server Errors ko verify karta hai.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={auditLoading}
                          onClick={() => void runSelfAudit(false)}
                          className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
                          <span>{auditLoading ? 'Auditing...' : 'Run Full Audit'}</span>
                        </button>
                        {auditReport && (
                          <>
                            <button
                              type="button"
                              onClick={() => setActiveTab('prompt')}
                              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-xs font-semibold"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>AI Studio Fix Prompt</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleDownloadAuditPdf}
                              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-semibold text-slate-700 dark:text-slate-200"
                            >
                              <FileDown className="w-3.5 h-3.5" />
                              <span>PDF</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {auditReport && (
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            Health Score: {auditReport.healthScore}/100 ({auditReport.summary.passed} Pass ·{' '}
                            {auditReport.summary.warnings} Warn · {auditReport.summary.failed} Fail)
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            Last checked: {fmtDateTime(auditReport.generatedAt)}
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full transition-all ${
                              auditReport.healthScore >= 90
                                ? 'bg-emerald-600'
                                : auditReport.healthScore >= 70
                                  ? 'bg-amber-500'
                                  : 'bg-red-600'
                            }`}
                            style={{ width: `${auditReport.healthScore}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Filter Bar */}
                  {auditReport && (
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="inline-flex rounded-xl bg-slate-100 dark:bg-[#0B0F17] p-1 border border-slate-200 dark:border-slate-800">
                        {(
                          [
                            ['all', `All (${auditReport.summary.total})`],
                            ['issues', `Issues (${issueCount})`],
                            ['passed', `Passed (${auditReport.summary.passed})`],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setAuditFilter(key)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                              auditFilter === key
                                ? 'bg-white dark:bg-[#131A26] text-slate-900 dark:text-white shadow-xs'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        News: {auditReport.summary.newsActiveCount}/{auditReport.summary.newsTotalCount} · Swing:{' '}
                        {auditReport.summary.lockedSwingCount} · Long: {auditReport.summary.lockedLongCount}
                      </div>
                    </div>
                  )}

                  {/* Audit Checks List */}
                  {auditLoading && !auditReport ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                      <span>Running live app self-audit checks...</span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredChecks.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                          Is filter me koi issue nahi mila — sab clean hai!
                        </div>
                      ) : (
                        filteredChecks.map((chk) => (
                          <div
                            key={chk.id}
                            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] p-3.5 space-y-1.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-start gap-2 min-w-0">
                                {chk.status === 'PASS' ? (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                ) : chk.status === 'FAIL' ? (
                                  <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                                ) : (
                                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                )}
                                <div className="min-w-0">
                                  <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                                    {chk.name}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {chk.category} · <span className="font-mono">{chk.module}</span>
                                  </div>
                                </div>
                              </div>

                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded shrink-0 ${
                                  chk.status === 'PASS'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                    : chk.status === 'FAIL'
                                      ? 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                                      : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                                }`}
                              >
                                {chk.status}
                              </span>
                            </div>

                            <p className="text-xs text-slate-600 dark:text-slate-300 pl-6 leading-relaxed">
                              {chk.detail}
                            </p>

                            {chk.fixHint && (
                              <div className="ml-6 rounded-lg bg-slate-50 dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800 px-2.5 py-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                                <span className="font-semibold text-blue-700 dark:text-blue-400">
                                  Fix Hint:{' '}
                                </span>
                                {chk.fixHint}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {/* Server Runtime Errors */}
                  {auditReport && (
                    <section className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                          <Terminal className="w-3.5 h-3.5" />
                          <span>Recent Server Runtime / 5xx Errors ({auditReport.runtimeErrors.length})</span>
                        </div>
                        {auditReport.runtimeErrors.length > 0 && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={handleClearRuntimeErrors}
                            className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline"
                          >
                            Clear Errors
                          </button>
                        )}
                      </div>

                      {auditReport.runtimeErrors.length === 0 ? (
                        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3 text-xs text-emerald-700 dark:text-emerald-400">
                          0 runtime / 5xx API errors detected. Server clean chal raha hai.
                        </div>
                      ) : (
                        <div className="rounded-xl border border-red-200 dark:border-red-900/60 divide-y divide-red-200/50 dark:divide-red-900/40 bg-red-50/40 dark:bg-red-950/20 overflow-hidden">
                          {auditReport.runtimeErrors.map((er) => (
                            <div key={er.id} className="px-3 py-2 text-xs space-y-0.5">
                              <div className="flex items-center justify-between gap-2 font-mono text-[11px] font-bold text-red-700 dark:text-red-300">
                                <span>
                                  {er.method} {er.path} ({er.statusCode})
                                </span>
                                <span className="font-sans font-normal text-slate-500 dark:text-slate-400">
                                  {fmtDateTime(er.at)}
                                </span>
                              </div>
                              <div className="text-slate-700 dark:text-slate-300">{er.message}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  )}
                </div>
              )}

              {/* TAB 4: AUTOMATIC AI STUDIO FIX PROMPT GENERATOR */}
              {activeTab === 'prompt' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-4 space-y-1.5">
                    <div className="flex items-center gap-2 text-sm font-bold text-blue-900 dark:text-blue-200">
                      <Sparkles className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                      <span>Automatic AI Studio Fix Prompt Generator</span>
                    </div>
                    <p className="text-xs text-blue-800/90 dark:text-blue-300/90 leading-relaxed">
                      Self-Audit me jo bhi bug, login problem, data mismatch ya server error mila hai, uske hisab se exact prompt neeche ready hai. Aap chahein to apna custom issue bhi add karke 1 click me copy karein aur AI Studio me paste kar dein.
                    </p>
                  </div>

                  {/* Optional Owner Custom Issue Note */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="owner-custom-issue"
                      className="block text-xs font-bold text-slate-700 dark:text-slate-300"
                    >
                      Optional: Koi Extra Bug / Login / Logic Issue Add Karein (Auto-Prompt me jud jayega)
                    </label>
                    <input
                      id="owner-custom-issue"
                      type="text"
                      maxLength={280}
                      value={customIssueNote}
                      onChange={(e) => setCustomIssueNote(e.target.value)}
                      placeholder="e.g. Swing tab me expiry date 20 days ke aaspaas dikhani hai, ya login error check karo..."
                      className="w-full min-h-[42px] px-3.5 rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!finalAiStudioPrompt}
                        onClick={handleCopyPrompt}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                      >
                        {copiedPrompt ? (
                          <>
                            <Check className="w-4 h-4" />
                            <span>Copied to Clipboard!</span>
                          </>
                        ) : (
                          <>
                            <ClipboardCopy className="w-4 h-4" />
                            <span>Copy AI Studio Prompt</span>
                          </>
                        )}
                      </button>

                      {auditReport && (
                        <button
                          type="button"
                          onClick={handleDownloadAuditPdf}
                          className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <FileDown className="w-4 h-4" />
                          <span>Download Audit + Prompt PDF</span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={auditLoading}
                      onClick={() => void runSelfAudit(false)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
                      <span>Re-Audit &amp; Refresh Prompt</span>
                    </button>
                  </div>

                  {/* Generated Prompt Preview Box */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Generated Prompt (Zero Passwords / Secrets Included)</span>
                      <span className="tabular-nums">{finalAiStudioPrompt.length} chars</span>
                    </div>
                    <textarea
                      readOnly
                      rows={15}
                      value={
                        finalAiStudioPrompt ||
                        'Audit data load ho raha hai... Run Full Audit par click karein.'
                      }
                      className="w-full p-3.5 rounded-xl bg-slate-900 dark:bg-[#070A10] text-slate-100 font-mono text-xs leading-relaxed border border-slate-700 focus:outline-none select-all"
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
