import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Edit3,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import type { RemoteAppConfig } from '../config/appConfig';
import { authFetch } from '../utils/authSession';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import {
  buildGttLadder,
  computeBasketSummary,
  computeEtfSignalRow,
  computeStepAmount,
  getEtfMarketEntryWindow,
  sortTradesChronologically,
} from '../etfDip/etfDipMath';
import {
  DEFAULT_ETF_DIP_CONFIG,
  type EtfDipApiResponse,
  type EtfDipConfig,
  type EtfDipStatus,
  type EtfEntryAnchorMode,
  type EtfLiveQuote,
  type EtfSignalRow,
  type EtfTradeEntry,
  type EtfTradeSide,
  type EtfWatchlistItem,
} from '../etfDip/etfDipTypes';

interface EtfDipDeskViewProps {
  remoteConfig: RemoteAppConfig | null;
}

type DeskSubTab = 'board' | 'running' | 'ladder' | 'trades';

function fmtInr(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `₹${value.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function fmtInrInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `₹${Math.round(value).toLocaleString('en-IN')}`;
}

function fmtSignedInr(value: number): string {
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}₹${Math.abs(Math.round(value)).toLocaleString('en-IN')}`;
}

function fmtSignedPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

function StatusPill({ status }: { status: EtfDipStatus }) {
  if (status === '+5% BREAKOUT') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold whitespace-nowrap">
        <TrendingUp className="w-3 h-3 shrink-0" />
        <span>+5% BREAKOUT</span>
      </span>
    );
  }
  if (status === 'RETEST BOOK 50%') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-300 border border-amber-300/80 dark:border-amber-800/70 px-1.5 py-0.5 text-[10px] leading-tight font-bold whitespace-nowrap">
        <AlertCircle className="w-3 h-3 shrink-0" />
        <span>RETEST BOOK 50%</span>
      </span>
    );
  }
  if (status === 'BUY READY') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 border border-blue-200/80 dark:border-blue-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold whitespace-nowrap">
        <ArrowDownRight className="w-3 h-3 shrink-0" />
        <span>BUY READY</span>
      </span>
    );
  }
  if (status === 'WAIT 9:30 AM') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold whitespace-nowrap">
        <Clock className="w-3 h-3 shrink-0" />
        <span>WAIT 9:30 AM</span>
      </span>
    );
  }
  if (status === 'CAP REACHED') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-900/60 px-1.5 py-0.5 text-[10px] leading-tight font-bold whitespace-nowrap">
        <ShieldCheck className="w-3 h-3 shrink-0" />
        <span>CAP REACHED</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 px-1.5 py-0.5 text-[10px] leading-tight font-semibold whitespace-nowrap">
      WAIT
    </span>
  );
}

export const EtfDipDeskView: React.FC<EtfDipDeskViewProps> = ({ remoteConfig }) => {
  const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [subTab, setSubTab] = useState<DeskSubTab>('board');
  const [config, setConfig] = useState<EtfDipConfig>(DEFAULT_ETF_DIP_CONFIG);
  const [watchlist, setWatchlist] = useState<EtfWatchlistItem[]>([]);
  const [trades, setTrades] = useState<EtfTradeEntry[]>([]);
  const [quotes, setQuotes] = useState<Record<string, EtfLiveQuote>>({});
  const [quotesFetchedAt, setQuotesFetchedAt] = useState<string>('');
  const [nowTick, setNowTick] = useState<Date>(() => new Date());

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  // Config editor
  const [configOpen, setConfigOpen] = useState(false);
  const [draftConfig, setDraftConfig] = useState<EtfDipConfig>(DEFAULT_ETF_DIP_CONFIG);
  const [savingConfig, setSavingConfig] = useState(false);

  // Add ETF form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newTicker, setNewTicker] = useState('');
  const [newTheme, setNewTheme] = useState('');
  const [newAth, setNewAth] = useState('');
  const [addingEtf, setAddingEtf] = useState(false);

  // Inline ATH / Manual Price editors
  const [editingAthTicker, setEditingAthTicker] = useState<string | null>(null);
  const [editingAthValue, setEditingAthValue] = useState('');
  const [editingPriceTicker, setEditingPriceTicker] = useState<string | null>(null);
  const [editingPriceValue, setEditingPriceValue] = useState('');
  const [confirmDeleteTicker, setConfirmDeleteTicker] = useState<string | null>(null);

  // Ladder & Running trades expand state
  const [selectedLadderTicker, setSelectedLadderTicker] = useState<string>('');
  const [expandedRunning, setExpandedRunning] = useState<Record<string, boolean>>({});

  // Trade Log form
  const [tradeDate, setTradeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [tradeTicker, setTradeTicker] = useState('');
  const [tradeSide, setTradeSide] = useState<EtfTradeSide>('BUY');
  const [tradeStep, setTradeStep] = useState('1');
  const [tradePrice, setTradePrice] = useState('');
  const [tradeQty, setTradeQty] = useState('');
  const [tradeNotes, setTradeNotes] = useState('');
  const [savingTrade, setSavingTrade] = useState(false);
  const [confirmDeleteTradeId, setConfirmDeleteTradeId] = useState<string | null>(null);

  // Refresh IST entry timing window every 30s
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const marketWindow = useMemo(() => getEtfMarketEntryWindow(nowTick), [nowTick]);

  const flashBanner = useCallback((kind: 'error' | 'ok', text: string) => {
    setBanner({ kind, text });
    if (kind === 'ok') {
      window.setTimeout(() => {
        setBanner((prev) => (prev?.text === text ? null : prev));
      }, 3500);
    }
  }, []);

  const loadState = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const res = await authFetch(
          `${apiBase}/api/etf-dip/state${forceRefresh ? '?refresh=1' : ''}`
        );
        const json = (await res.json()) as EtfDipApiResponse & { error?: string };
        if (!res.ok) {
          throw new Error(json.error || `Failed to load ETF Dip Desk (${res.status})`);
        }
        const mergedConfig: EtfDipConfig = {
          ...DEFAULT_ETF_DIP_CONFIG,
          ...json.config,
        };
        setConfig(mergedConfig);
        setDraftConfig(mergedConfig);
        setWatchlist(json.watchlist);
        setTrades(json.trades);
        setQuotes(json.quotes || {});
        setQuotesFetchedAt(json.quotesFetchedAt || '');
        if (json.watchlist.length > 0) {
          setSelectedLadderTicker((prev) =>
            prev && json.watchlist.some((w) => w.ticker === prev) ? prev : json.watchlist[0].ticker
          );
          setTradeTicker((prev) =>
            prev && json.watchlist.some((w) => w.ticker === prev) ? prev : json.watchlist[0].ticker
          );
        }
        if (forceRefresh) {
          flashBanner('ok', 'Live NSE prices refreshed.');
        }
      } catch (err) {
        flashBanner('error', err instanceof Error ? err.message : 'ETF Dip Desk load failed.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [apiBase, flashBanner]
  );

  useEffect(() => {
    void loadState(false);
  }, [loadState]);

  const signalRows: EtfSignalRow[] = useMemo(() => {
    return watchlist.map((item) =>
      computeEtfSignalRow(item, quotes[item.ticker] || null, trades, config, marketWindow)
    );
  }, [watchlist, quotes, trades, config, marketWindow]);

  const runningRows: EtfSignalRow[] = useMemo(() => {
    return signalRows
      .filter((r) => r.position.unitsHeld > 0)
      .sort((a, b) => b.position.deployedCapital - a.position.deployedCapital);
  }, [signalRows]);

  const basketSummary = useMemo(() => computeBasketSummary(signalRows), [signalRows]);

  const selectedRow = useMemo(() => {
    if (!signalRows.length) return null;
    return signalRows.find((r) => r.item.ticker === selectedLadderTicker) || signalRows[0];
  }, [signalRows, selectedLadderTicker]);

  const ladderRows = useMemo(() => {
    if (!selectedRow) return [];
    return buildGttLadder(
      selectedRow.effectiveAth,
      selectedRow.effectivePrice,
      config,
      selectedRow.position,
      Math.max(6, config.maxStepsPerEtf || 6)
    );
  }, [selectedRow, config]);

  const sortedTradesDesc = useMemo(() => {
    return sortTradesChronologically(trades).reverse();
  }, [trades]);

  const draftPreviewAmounts = useMemo(() => {
    return [1, 2, 3, 4, 5, 6].map((step) => ({
      step,
      dropPct: step * (draftConfig.dipIntervalPct || 5),
      multiplier:
        draftConfig.multipliers[Math.min(step - 1, draftConfig.multipliers.length - 1)] ?? 1,
      amount: computeStepAmount(step, draftConfig),
    }));
  }, [draftConfig]);

  // Actions
  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const res = await authFetch(`${apiBase}/api/etf-dip/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draftConfig),
      });
      const json = (await res.json()) as { config?: EtfDipConfig; error?: string };
      if (!res.ok || !json.config) throw new Error(json.error || 'Config save failed');
      const merged: EtfDipConfig = { ...DEFAULT_ETF_DIP_CONFIG, ...json.config };
      setConfig(merged);
      setDraftConfig(merged);
      setConfigOpen(false);
      flashBanner('ok', 'Strategy config saved.');
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'Config save failed');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleAddEtf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTicker.trim()) return;
    setAddingEtf(true);
    try {
      const athVal = newAth.trim() ? Number(newAth.trim()) : null;
      const res = await authFetch(`${apiBase}/api/etf-dip/watchlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: newTicker.trim(),
          theme: newTheme.trim() || 'ETF',
          ath: athVal !== null && Number.isFinite(athVal) && athVal > 0 ? athVal : null,
        }),
      });
      const json = (await res.json()) as {
        watchlist?: EtfWatchlistItem[];
        quotes?: Record<string, EtfLiveQuote>;
        error?: string;
      };
      if (!res.ok || !json.watchlist) throw new Error(json.error || 'Add failed');
      setWatchlist(json.watchlist);
      if (json.quotes) setQuotes(json.quotes);
      setNewTicker('');
      setNewTheme('');
      setNewAth('');
      setShowAddForm(false);
      flashBanner('ok', 'ETF added to watchlist.');
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'ETF add failed');
    } finally {
      setAddingEtf(false);
    }
  };

  const handlePatchWatchlist = async (
    ticker: string,
    patch: { ath?: number | null; manualPrice?: number | null; theme?: string }
  ) => {
    try {
      const res = await authFetch(`${apiBase}/api/etf-dip/watchlist/${encodeURIComponent(ticker)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = (await res.json()) as { watchlist?: EtfWatchlistItem[]; error?: string };
      if (!res.ok || !json.watchlist) throw new Error(json.error || 'Update failed');
      setWatchlist(json.watchlist);
      setEditingAthTicker(null);
      setEditingPriceTicker(null);
      flashBanner('ok', `${ticker} updated.`);
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleRemoveEtf = async (ticker: string) => {
    try {
      const res = await authFetch(`${apiBase}/api/etf-dip/watchlist/${encodeURIComponent(ticker)}`, {
        method: 'DELETE',
      });
      const json = (await res.json()) as { watchlist?: EtfWatchlistItem[]; error?: string };
      if (!res.ok || !json.watchlist) throw new Error(json.error || 'Remove failed');
      setWatchlist(json.watchlist);
      setConfirmDeleteTicker(null);
      flashBanner('ok', `${ticker} removed.`);
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'Remove failed');
    }
  };

  const handleRecordTrade = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = Number(tradePrice);
    const qty = Number(tradeQty);
    if (!tradeTicker || !Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) {
      flashBanner('error', 'Valid ETF, Price aur Qty enter karein.');
      return;
    }
    setSavingTrade(true);
    try {
      const res = await authFetch(`${apiBase}/api/etf-dip/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: tradeDate,
          ticker: tradeTicker,
          side: tradeSide,
          step: tradeSide === 'BUY' ? Number(tradeStep) || null : null,
          price,
          qty,
          notes: tradeNotes.trim(),
        }),
      });
      const json = (await res.json()) as { trades?: EtfTradeEntry[]; error?: string };
      if (!res.ok || !json.trades) throw new Error(json.error || 'Trade save failed');
      setTrades(json.trades);
      setTradePrice('');
      setTradeQty('');
      setTradeNotes('');
      flashBanner('ok', `${tradeSide} order recorded.`);
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'Trade save failed');
    } finally {
      setSavingTrade(false);
    }
  };

  const handleDeleteTrade = async (id: string) => {
    try {
      const res = await authFetch(`${apiBase}/api/etf-dip/trades/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const json = (await res.json()) as { trades?: EtfTradeEntry[]; error?: string };
      if (!res.ok || !json.trades) throw new Error(json.error || 'Delete failed');
      setTrades(json.trades);
      setConfirmDeleteTradeId(null);
      flashBanner('ok', 'Trade deleted.');
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleExportBackup = async () => {
    try {
      const res = await authFetch(`${apiBase}/api/etf-dip/export`);
      if (!res.ok) throw new Error('Export failed');
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `etf-dip-desk-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      flashBanner('ok', 'JSON backup downloaded.');
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'Export failed');
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await authFetch(`${apiBase}/api/etf-dip/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const json = (await res.json()) as EtfDipApiResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Import failed');
      const merged: EtfDipConfig = { ...DEFAULT_ETF_DIP_CONFIG, ...json.config };
      setConfig(merged);
      setDraftConfig(merged);
      setWatchlist(json.watchlist);
      setTrades(json.trades);
      if (json.quotes) setQuotes(json.quotes);
      flashBanner('ok', 'Backup restored successfully.');
    } catch (err) {
      flashBanner('error', err instanceof Error ? err.message : 'Invalid backup JSON file.');
    }
  };

  const prefillTradeFromRow = (
    row: EtfSignalRow,
    opts?: {
      side?: EtfTradeSide;
      step?: number;
      price?: number;
      qty?: number;
      notes?: string;
    }
  ) => {
    const side: EtfTradeSide =
      opts?.side ??
      (row.status === 'RETEST BOOK 50%' || row.status === '+5% BREAKOUT' ? 'SELL' : 'BUY');
    setTradeTicker(row.item.ticker);
    setTradeSide(side);
    setTradeStep(String(opts?.step ?? row.nextStep));
    const px =
      opts?.price ??
      (side === 'SELL'
        ? row.effectivePrice
        : row.rawTriggerHit && row.effectivePrice
          ? row.effectivePrice
          : row.nextTargetPrice ?? row.effectivePrice);
    setTradePrice(px ? String(px) : '');
    const qty =
      opts?.qty ??
      (side === 'SELL' && row.position.unitsHeld > 0
        ? Math.max(1, Math.floor(row.position.unitsHeld * 0.5))
        : row.suggestedQty > 0
          ? row.suggestedQty
          : undefined);
    setTradeQty(qty ? String(qty) : '');
    setTradeNotes(opts?.notes ?? '');
    setSubTab('trades');
  };

  const unavailableCount = signalRows.filter((r) => r.priceSource === 'none').length;

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-3.5">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={handleImportBackup}
      />

      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Layers className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0" />
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              ETF Dip Desk
            </h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {config.entryAnchorMode === 'last_entry'
              ? 'Fresh Step 1 · Next -5% from last entry'
              : 'Fixed ATH ladder'}{' '}
            · Base {fmtInrInt(config.baseAmount)} · Max {config.maxStepsPerEtf} steps / {fmtInrInt(config.maxCapitalPerEtf)}
            {quotesFetchedAt
              ? ` · Sync ${new Date(quotesFetchedAt).toLocaleTimeString('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void loadState(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setDraftConfig(config);
              setConfigOpen((v) => !v);
            }}
            className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
              configOpen
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                : 'bg-white dark:bg-[#131A26] border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Strategy</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            title="Export ETF Dip Desk JSON backup"
            className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Export</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Import ETF Dip Desk JSON backup"
            className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold"
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Import</span>
          </button>
        </div>
      </div>

      {/* Post-9:30 AM IST Timing Guard Strip (NO GTT Orders) */}
      <div
        className={`rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
          marketWindow.canEnterNow
            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/60 text-emerald-900 dark:text-emerald-200'
            : marketWindow.state === 'PRE_930'
              ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200'
              : 'bg-white dark:bg-[#131A26] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span className="font-bold whitespace-nowrap">{marketWindow.label}</span>
          <span className="text-[11px] opacity-85">{marketWindow.detail}</span>
        </div>
        <div className="text-[11px] font-mono font-bold tabular-nums shrink-0 opacity-85">
          {marketWindow.istTimeLabel} · No GTT
        </div>
      </div>

      {/* Status / Error Banner */}
      {banner && (
        <div
          className={`rounded-lg border px-3 py-2 flex items-center justify-between gap-2 text-xs font-medium ${
            banner.kind === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            {banner.kind === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{banner.text}</span>
          </span>
          <button type="button" onClick={() => setBanner(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {unavailableCount > 0 && !loading && (
        <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11.5px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {unavailableCount} ETF ka live Yahoo price fetch fail hua — us row par manual price input use karke enter kar sakte hain.
          </span>
        </div>
      )}

      {/* Portfolio Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3 py-2.5 min-w-0">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate">
            Deployed Capital
          </div>
          <div className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white tabular-nums truncate mt-0.5">
            {fmtInrInt(basketSummary.totalDeployedCapital)}
          </div>
          <div className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
            Realized {fmtSignedInr(basketSummary.totalRealizedPnl)}
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3 py-2.5 min-w-0">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate">
            Current Value
          </div>
          <div className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white tabular-nums truncate mt-0.5">
            {fmtInrInt(basketSummary.totalCurrentValue)}
          </div>
          <div className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
            {runningRows.length} running · {watchlist.length} tracked
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3 py-2.5 min-w-0">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate">
            Unrealized P&amp;L
          </div>
          <div
            className={`text-base sm:text-lg font-extrabold tracking-tight tabular-nums truncate mt-0.5 ${
              basketSummary.totalUnrealizedPnl > 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : basketSummary.totalUnrealizedPnl < 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-900 dark:text-white'
            }`}
          >
            {fmtSignedInr(basketSummary.totalUnrealizedPnl)}
          </div>
          <div
            className={`text-[10px] font-semibold tabular-nums ${
              basketSummary.totalUnrealizedPnlPct > 0
                ? 'text-emerald-700/85 dark:text-emerald-400/85'
                : basketSummary.totalUnrealizedPnlPct < 0
                  ? 'text-red-600/85 dark:text-red-400/85'
                  : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            {fmtSignedPct(basketSummary.totalUnrealizedPnlPct)}
          </div>
        </div>

        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 px-3 py-2.5 min-w-0">
          <div className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 truncate">
            Cash for Next -{config.dipIntervalPct}%
          </div>
          <div className="text-base sm:text-lg font-extrabold tracking-tight text-blue-700 dark:text-blue-400 tabular-nums truncate mt-0.5">
            {fmtInrInt(basketSummary.cashNeededForNextTrigger)}
          </div>
          <div className="text-[10px] text-slate-400 dark:text-slate-500">
            Uncapped basket next step
          </div>
        </div>
      </div>

      {/* Collapsible Editable Strategy Config */}
      {configOpen && (
        <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Centralized Strategy Config
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Fresh Step 1 mode avoids lump-sum backfill on already deep ETFs and anchors next -5% from your last BUY price.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDraftConfig(DEFAULT_ETF_DIP_CONFIG)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset Defaults</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            <label className="block sm:col-span-2 lg:col-span-1">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Entry Anchor Mode
              </span>
              <select
                value={draftConfig.entryAnchorMode}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    entryAnchorMode: e.target.value as EtfEntryAnchorMode,
                  }))
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="last_entry">Fresh Step 1 / Last Entry (Recommended)</option>
                <option value="ath_fixed">Fixed ATH Ladder</option>
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Base Investment (₹)
              </span>
              <input
                type="number"
                min={100}
                step={500}
                value={draftConfig.baseAmount}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    baseAmount: Number(e.target.value) || 0,
                  }))
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold tabular-nums text-slate-900 dark:text-white"
              />
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Dip Interval (%)
              </span>
              <input
                type="number"
                min={1}
                max={25}
                step={0.5}
                value={draftConfig.dipIntervalPct}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    dipIntervalPct: Number(e.target.value) || 5,
                  }))
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold tabular-nums text-slate-900 dark:text-white"
              />
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Breakout above ATH (%)
              </span>
              <input
                type="number"
                min={1}
                max={50}
                step={0.5}
                value={draftConfig.breakoutPct}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    breakoutPct: Number(e.target.value) || 5,
                  }))
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold tabular-nums text-slate-900 dark:text-white"
              />
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Max Steps per ETF
              </span>
              <input
                type="number"
                min={1}
                max={12}
                step={1}
                value={draftConfig.maxStepsPerEtf}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    maxStepsPerEtf: Math.max(1, Math.min(12, Math.floor(Number(e.target.value) || 6))),
                  }))
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold tabular-nums text-slate-900 dark:text-white"
              />
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Max Capital per ETF (₹)
              </span>
              <input
                type="number"
                min={5000}
                step={5000}
                value={draftConfig.maxCapitalPerEtf}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    maxCapitalPerEtf: Number(e.target.value) || 125000,
                  }))
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold tabular-nums text-slate-900 dark:text-white"
              />
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Run Profit Alert (+% above ATH)
              </span>
              <input
                type="number"
                min={5}
                max={100}
                step={1}
                value={draftConfig.trailingRunProfitPct}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    trailingRunProfitPct: Number(e.target.value) || 15,
                  }))
                }
                className="mt-1 w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold tabular-nums text-slate-900 dark:text-white"
              />
            </label>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              Tapering Multiplier Sequence (Step 6 repeats for deeper drops)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {draftPreviewAmounts.map((item, idx) => (
                <div
                  key={item.step}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0F17] p-2"
                >
                  <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
                    <span className="font-bold">Step {item.step}{idx === 5 ? '+' : ''}</span>
                    <span>-{item.dropPct}%</span>
                  </div>
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      type="number"
                      min={0.25}
                      max={10}
                      step={0.25}
                      value={draftConfig.multipliers[idx] ?? 1}
                      onChange={(e) => {
                        const nextVal = Number(e.target.value);
                        setDraftConfig((prev) => {
                          const next = [...prev.multipliers];
                          while (next.length <= idx) next.push(1);
                          next[idx] = Number.isFinite(nextVal) && nextVal > 0 ? nextVal : 1;
                          return { ...prev, multipliers: next };
                        });
                      }}
                      className="w-full h-7 px-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs font-bold tabular-nums text-slate-900 dark:text-white"
                    />
                    <span className="text-[10.5px] font-bold text-slate-500">x</span>
                  </div>
                  <div className="mt-1 text-[10.5px] font-bold text-blue-700 dark:text-blue-400 tabular-nums">
                    {fmtInrInt(item.amount)}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setConfigOpen(false)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSaveConfig()}
              disabled={savingConfig}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold"
            >
              {savingConfig ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span>Save Config</span>
            </button>
          </div>
        </section>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-200/70 dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-1">
          {(
            [
              { id: 'board', label: 'Signal Board' },
              { id: 'running', label: `Running (${runningRows.length})` },
              { id: 'ladder', label: 'Dip Ladder' },
              { id: 'trades', label: `Trade Log (${trades.length})` },
            ] as Array<{ id: DeskSubTab; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`min-h-[32px] px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                subTab === t.id
                  ? 'bg-white dark:bg-blue-700 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {subTab === 'board' && (
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:opacity-90"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add ETF</span>
          </button>
        )}
      </div>

      {/* Loading Skeleton */}
      {loading ? (
        <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-10 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400" />
          <span>Loading live NSE ETF prices...</span>
        </div>
      ) : null}

      {/* ===================================================================== */}
      {/* SUB-TAB 1: LIVE SIGNAL BOARD                                          */}
      {/* ===================================================================== */}
      {!loading && subTab === 'board' && (
        <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
          {showAddForm && (
            <form
              onSubmit={handleAddEtf}
              className="p-3 sm:px-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17] grid grid-cols-1 sm:grid-cols-4 gap-2 items-end"
            >
              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  NSE Ticker
                </span>
                <input
                  type="text"
                  required
                  placeholder="e.g. NIFTYBEES.NS"
                  value={newTicker}
                  onChange={(e) => setNewTicker(e.target.value)}
                  className="mt-1 w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs text-slate-900 dark:text-white"
                />
              </label>
              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Theme
                </span>
                <input
                  type="text"
                  placeholder="e.g. Nifty 50 Core"
                  value={newTheme}
                  onChange={(e) => setNewTheme(e.target.value)}
                  className="mt-1 w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs text-slate-900 dark:text-white"
                />
              </label>
              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Custom ATH ₹ (Optional)
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="Auto from Yahoo"
                  value={newAth}
                  onChange={(e) => setNewAth(e.target.value)}
                  className="mt-1 w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-xs tabular-nums text-slate-900 dark:text-white"
                />
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="submit"
                  disabled={addingEtf}
                  className="flex-1 h-8 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  {addingEtf ? 'Adding...' : 'Add'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white text-xs"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          )}

          {/* Desktop Table */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/70 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3">ETF / Theme</th>
                  <th className="py-2.5 px-2.5 text-right">Live Price</th>
                  <th className="py-2.5 px-2.5 text-right">ATH (Editable)</th>
                  <th className="py-2.5 px-2.5 text-right">ATH Drop</th>
                  <th className="py-2.5 px-2.5 text-center">Steps</th>
                  <th className="py-2.5 px-2.5 text-right">Next Entry Price</th>
                  <th className="py-2.5 px-2.5 text-right">Next Amount</th>
                  <th className="py-2.5 px-2.5 text-right">Qty</th>
                  <th className="py-2.5 px-2.5">Status</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                {signalRows.map((row) => {
                  const isEditingAth = editingAthTicker === row.item.ticker;
                  const isEditingPrice = editingPriceTicker === row.item.ticker;
                  return (
                    <tr
                      key={row.item.ticker}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-2.5 px-3">
                        <div className="font-extrabold text-slate-900 dark:text-white font-display">
                          {row.item.ticker.replace(/\.NS$/i, '')}
                          <span className="ml-1 text-[10px] font-medium text-slate-400">.NS</span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
                          {row.item.theme}
                        </div>
                      </td>

                      {/* Live / Manual Price */}
                      <td className="py-2.5 px-2.5 text-right">
                        {isEditingPrice ? (
                          <div className="inline-flex items-center gap-1 justify-end">
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              autoFocus
                              value={editingPriceValue}
                              onChange={(e) => setEditingPriceValue(e.target.value)}
                              className="w-20 h-7 px-1.5 rounded border border-blue-500 bg-white dark:bg-[#0B0F17] text-right text-xs font-bold"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const val = editingPriceValue.trim() ? Number(editingPriceValue) : null;
                                void handlePatchWatchlist(row.item.ticker, {
                                  manualPrice: val !== null && val > 0 ? val : null,
                                });
                              }}
                              className="p-1 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 rounded"
                              aria-label="Save manual price"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingPriceTicker(null)}
                              className="p-1 text-slate-400 hover:text-slate-700"
                              aria-label="Cancel price edit"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPriceTicker(row.item.ticker);
                                setEditingPriceValue(
                                  row.item.manualPrice !== null
                                    ? String(row.item.manualPrice)
                                    : row.effectivePrice !== null
                                      ? String(row.effectivePrice)
                                      : ''
                                );
                              }}
                              title={
                                row.quote?.error ||
                                (row.priceSource === 'manual'
                                  ? 'Manual fallback price (click to edit or clear)'
                                  : 'Live Yahoo NSE price (click to set manual fallback)')
                              }
                              className="inline-flex items-center gap-1 font-extrabold text-slate-900 dark:text-white hover:text-blue-700 dark:hover:text-blue-400"
                            >
                              <span>{fmtInr(row.effectivePrice)}</span>
                              {row.priceSource !== 'live' && (
                                <Edit3 className="w-3 h-3 text-amber-500" />
                              )}
                            </button>
                            <div className="text-[10px]">
                              {row.priceSource === 'live' && row.quote?.dayChangePct !== null ? (
                                <span
                                  className={
                                    (row.quote?.dayChangePct ?? 0) >= 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-red-600 dark:text-red-400'
                                  }
                                >
                                  {fmtSignedPct(row.quote?.dayChangePct)}
                                </span>
                              ) : row.priceSource === 'manual' ? (
                                <span className="text-amber-600 dark:text-amber-400">Manual</span>
                              ) : (
                                <span className="text-red-600 dark:text-red-400">Set Manual</span>
                              )}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Editable ATH */}
                      <td className="py-2.5 px-2.5 text-right">
                        {isEditingAth ? (
                          <div className="inline-flex items-center gap-1 justify-end">
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              autoFocus
                              value={editingAthValue}
                              onChange={(e) => setEditingAthValue(e.target.value)}
                              className="w-20 h-7 px-1.5 rounded border border-blue-500 bg-white dark:bg-[#0B0F17] text-right text-xs font-bold"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const val = editingAthValue.trim() ? Number(editingAthValue) : null;
                                void handlePatchWatchlist(row.item.ticker, {
                                  ath: val !== null && val > 0 ? val : null,
                                });
                              }}
                              className="p-1 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 rounded"
                              aria-label="Save ATH"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingAthTicker(null)}
                              className="p-1 text-slate-400 hover:text-slate-700"
                              aria-label="Cancel ATH edit"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAthTicker(row.item.ticker);
                                setEditingAthValue(
                                  row.effectiveAth !== null ? String(row.effectiveAth) : ''
                                );
                              }}
                              className="inline-flex items-center gap-1 font-bold text-slate-800 dark:text-slate-200 hover:text-blue-700 dark:hover:text-blue-400"
                              title="Click to edit ATH (clear to reset to Auto Yahoo high)"
                            >
                              <span>{fmtInr(row.effectiveAth)}</span>
                              <Edit3 className="w-3 h-3 opacity-45" />
                            </button>
                            <div className="text-[10px] text-slate-400 dark:text-slate-500">
                              {row.athSource === 'custom'
                                ? 'Custom'
                                : row.athSource === 'auto'
                                  ? 'Auto 5Y High'
                                  : 'Missing'}
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-2.5 text-right font-bold">
                        {row.dropFromAthPct === null ? (
                          '—'
                        ) : (
                          <span
                            className={
                              row.dropFromAthPct <= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : row.dropFromAthPct >= config.dipIntervalPct
                                  ? 'text-blue-700 dark:text-blue-400'
                                  : 'text-slate-700 dark:text-slate-300'
                            }
                          >
                            {row.dropFromAthPct <= 0
                              ? `+${Math.abs(row.dropFromAthPct).toFixed(2)}%`
                              : `-${row.dropFromAthPct.toFixed(2)}%`}
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-2.5 text-center font-bold text-slate-800 dark:text-slate-200">
                        {row.completedSteps} / {config.maxStepsPerEtf}
                      </td>

                      <td className="py-2.5 px-2.5 text-right">
                        {row.isCapped ? (
                          <div className="text-[10.5px] font-semibold text-purple-700 dark:text-purple-400">
                            {row.capReason}
                          </div>
                        ) : (
                          <>
                            <div className="font-bold text-slate-900 dark:text-white">
                              {fmtInr(row.nextTargetPrice)}
                            </div>
                            <div className="text-[10px] text-slate-400 dark:text-slate-500">
                              Step {row.nextStep} ·{' '}
                              {row.anchorSource === 'last_entry' ? 'from last buy' : 'from ATH'}
                            </div>
                          </>
                        )}
                      </td>

                      <td className="py-2.5 px-2.5 text-right font-bold text-slate-900 dark:text-white">
                        {row.isCapped ? '—' : fmtInrInt(row.nextAmount)}
                      </td>

                      <td className="py-2.5 px-2.5 text-right font-extrabold text-blue-700 dark:text-blue-400">
                        {row.isCapped || row.suggestedQty <= 0 ? '—' : row.suggestedQty}
                      </td>

                      <td className="py-2.5 px-2.5">
                        <div className="flex flex-col items-start gap-1">
                          <StatusPill status={row.status} />
                          {row.trailingRunAlert && (
                            <span className="text-[9.5px] font-bold text-emerald-700 dark:text-emerald-400">
                              +{config.trailingRunProfitPct}% Run · Trail
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center gap-1 justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedLadderTicker(row.item.ticker);
                              setSubTab('ladder');
                            }}
                            className="px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-[10.5px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                          >
                            Ladder
                          </button>
                          <button
                            type="button"
                            onClick={() => prefillTradeFromRow(row)}
                            className="px-2 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-[10.5px] font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950"
                          >
                            + Trade
                          </button>
                          {confirmDeleteTicker === row.item.ticker ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleRemoveEtf(row.item.ticker)}
                                className="px-1.5 py-1 rounded-md bg-red-600 text-white text-[10px] font-bold"
                              >
                                Remove
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTicker(null)}
                                className="p-1 text-slate-400"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTicker(row.item.ticker)}
                              aria-label={`Remove ${row.item.ticker}`}
                              className="p-1 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="lg:hidden grid grid-cols-1 gap-2.5 p-2.5">
            {signalRows.map((row) => {
              const isEditingAth = editingAthTicker === row.item.ticker;
              const isEditingPrice = editingPriceTicker === row.item.ticker;
              return (
                <div
                  key={row.item.ticker}
                  className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17] overflow-hidden divide-y divide-slate-200/70 dark:divide-slate-800/80 min-w-0"
                >
                  <div className="px-3 py-2 space-y-1.5">
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-extrabold text-slate-900 dark:text-white font-display truncate">
                          {row.item.ticker.replace(/\.NS$/i, '')}
                          <span className="ml-1 text-[10px] font-medium text-slate-400">.NS</span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {row.item.theme}
                        </div>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        {isEditingPrice ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              autoFocus
                              value={editingPriceValue}
                              onChange={(e) => setEditingPriceValue(e.target.value)}
                              className="w-20 h-7 px-1.5 rounded border border-blue-500 bg-white dark:bg-[#131A26] text-right text-xs font-bold"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const val = editingPriceValue.trim() ? Number(editingPriceValue) : null;
                                void handlePatchWatchlist(row.item.ticker, {
                                  manualPrice: val !== null && val > 0 ? val : null,
                                });
                              }}
                              className="p-1 text-emerald-600"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingPriceTicker(null)}
                              className="p-1 text-slate-400"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPriceTicker(row.item.ticker);
                                setEditingPriceValue(
                                  row.effectivePrice !== null ? String(row.effectivePrice) : ''
                                );
                              }}
                              className="text-sm font-extrabold leading-tight text-slate-900 dark:text-white inline-flex items-center gap-1"
                            >
                              <span>{fmtInr(row.effectivePrice)}</span>
                              {row.priceSource !== 'live' && (
                                <Edit3 className="w-3 h-3 text-amber-500" />
                              )}
                            </button>
                            <div className="text-[10px] leading-tight mt-0.5">
                              {row.priceSource === 'live' && row.quote?.dayChangePct !== null ? (
                                <span
                                  className={
                                    (row.quote?.dayChangePct ?? 0) >= 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-red-600 dark:text-red-400'
                                  }
                                >
                                  {fmtSignedPct(row.quote?.dayChangePct)}
                                </span>
                              ) : row.priceSource === 'manual' ? (
                                <span className="text-amber-600 dark:text-amber-400">Manual</span>
                              ) : (
                                <span className="text-red-600 dark:text-red-400">Tap for manual</span>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill status={row.status} />
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                        Steps: <strong className="text-slate-800 dark:text-slate-200">{row.completedSteps}/{config.maxStepsPerEtf}</strong>
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-px bg-slate-200/65 dark:bg-slate-800/75 text-[11px] tabular-nums">
                    <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420] min-w-0">
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">ATH · Drop</div>
                      {isEditingAth ? (
                        <div className="flex items-center gap-1 mt-0.5">
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            autoFocus
                            value={editingAthValue}
                            onChange={(e) => setEditingAthValue(e.target.value)}
                            className="w-20 h-6 px-1 rounded border border-blue-500 bg-white dark:bg-[#131A26] text-xs font-bold"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const val = editingAthValue.trim() ? Number(editingAthValue) : null;
                              void handlePatchWatchlist(row.item.ticker, {
                                ath: val !== null && val > 0 ? val : null,
                              });
                            }}
                            className="text-emerald-600"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingAthTicker(null)}
                            className="text-slate-400"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAthTicker(row.item.ticker);
                            setEditingAthValue(
                              row.effectiveAth !== null ? String(row.effectiveAth) : ''
                            );
                          }}
                          className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1 truncate"
                        >
                          <span>{fmtInr(row.effectiveAth)}</span>
                          <Edit3 className="w-2.5 h-2.5 opacity-50" />
                        </button>
                      )}
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {row.dropFromAthPct === null
                          ? '—'
                          : row.dropFromAthPct <= 0
                            ? `+${Math.abs(row.dropFromAthPct).toFixed(2)}% above`
                            : `-${row.dropFromAthPct.toFixed(2)}% drop`}
                      </div>
                    </div>

                    <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420] min-w-0">
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {row.isCapped ? 'Limit Status' : `Next Step ${row.nextStep}`}
                      </div>
                      {row.isCapped ? (
                        <div className="font-bold text-purple-700 dark:text-purple-400 truncate">
                          {row.capReason}
                        </div>
                      ) : (
                        <>
                          <div className="font-extrabold text-slate-900 dark:text-white truncate">
                            {fmtInr(row.nextTargetPrice)}
                          </div>
                          <div className="text-[10px] text-blue-700 dark:text-blue-400 font-semibold truncate">
                            {fmtInrInt(row.nextAmount)} · {row.suggestedQty > 0 ? `${row.suggestedQty} qty` : '—'}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedLadderTicker(row.item.ticker);
                          setSubTab('ladder');
                        }}
                        className="px-2.5 py-1 rounded-md bg-slate-200/70 dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
                      >
                        Ladder
                      </button>
                      <button
                        type="button"
                        onClick={() => prefillTradeFromRow(row)}
                        className="px-2.5 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-[11px] font-semibold text-blue-700 dark:text-blue-300"
                      >
                        + Trade
                      </button>
                    </div>
                    {confirmDeleteTicker === row.item.ticker ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleRemoveEtf(row.item.ticker)}
                          className="px-2 py-1 rounded-md bg-red-600 text-white text-[10.5px] font-bold"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteTicker(null)}
                          className="p-1 text-slate-400"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteTicker(row.item.ticker)}
                        aria-label={`Remove ${row.item.ticker}`}
                        className="p-1 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 2: ACTIVE / RUNNING TRADES TRACKER                            */}
      {/* ===================================================================== */}
      {!loading && subTab === 'running' && (
        <section className="space-y-3">
          {runningRows.length === 0 ? (
            <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2.5">
              <Activity className="w-6 h-6 text-slate-400 mx-auto" />
              <div className="text-sm font-bold text-slate-900 dark:text-white">
                No active running trades yet
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Step 1 ({fmtInrInt(computeStepAmount(1, config))}) entry post-9:30 AM IST record karne ke baad har chal raha trade yahan live P&amp;L, days held, next -5% distance aur entry timeline ke sath dikhega.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setSubTab('board')}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  Open Signal Board
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab('trades')}
                  className="px-3 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold"
                >
                  + Record Trade
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {runningRows.map((row) => {
                const isExpanded = Boolean(expandedRunning[row.item.ticker]);
                const pnlPositive = row.unrealizedPnl >= 0;
                return (
                  <div
                    key={row.item.ticker}
                    className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden divide-y divide-slate-200/70 dark:divide-slate-800/80 min-w-0"
                  >
                    {/* Header */}
                    <div className="px-3 py-2.5 space-y-1.5">
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-extrabold text-slate-900 dark:text-white font-display truncate">
                            {row.item.ticker.replace(/\.NS$/i, '')}
                            <span className="ml-1 text-[10px] font-medium text-slate-400">.NS</span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {row.item.theme} · Started {row.position.firstActiveBuyDate}
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                            {fmtInr(row.effectivePrice)}
                          </div>
                          <div
                            className={`text-[11px] font-bold leading-tight mt-0.5 ${
                              pnlPositive
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {fmtSignedInr(row.unrealizedPnl)} ({fmtSignedPct(row.unrealizedPnlPct)})
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill status={row.status} />
                        {row.trailingRunAlert && (
                          <span className="rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-900/60 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                            +{config.trailingRunProfitPct}% Run · Trail Stop
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Hairline Metric Grid */}
                    <div className="grid grid-cols-2 gap-px bg-slate-200/65 dark:bg-slate-800/75 text-[11px] tabular-nums">
                      <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">Avg Buy / Units</div>
                        <div className="font-bold text-slate-900 dark:text-white truncate">
                          {fmtInr(row.position.avgBuyPrice)} · {row.position.unitsHeld} qty
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">Deployed / Value</div>
                        <div className="font-bold text-slate-900 dark:text-white truncate">
                          {fmtInrInt(row.position.deployedCapital)} → {fmtInrInt(row.currentValue)}
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">Days Held / Steps</div>
                        <div className="font-bold text-slate-900 dark:text-white truncate">
                          {row.position.daysHeld}d · {row.completedSteps}/{config.maxStepsPerEtf} steps
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">Last Buy / Realized</div>
                        <div className="font-bold text-slate-900 dark:text-white truncate">
                          {fmtInr(row.position.lastBuyPrice)} ·{' '}
                          <span
                            className={
                              row.position.realizedPnl >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }
                          >
                            {fmtSignedInr(row.position.realizedPnl)}
                          </span>
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          Next -{config.dipIntervalPct}% Step
                        </div>
                        <div className="font-bold text-blue-700 dark:text-blue-400 truncate">
                          {row.isCapped
                            ? row.capReason
                            : `${fmtInr(row.nextTargetPrice)} (${
                                row.distanceToNextStepPct !== null
                                  ? row.distanceToNextStepPct <= 0
                                    ? 'Hit'
                                    : `${row.distanceToNextStepPct.toFixed(1)}% away`
                                  : '—'
                              })`}
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-white/95 dark:bg-[#0E1420]">
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          +{config.breakoutPct}% Breakout
                        </div>
                        <div className="font-bold text-emerald-700 dark:text-emerald-400 truncate">
                          {fmtInr(row.breakoutTargetPrice)}{' '}
                          {row.distanceToBreakoutPct !== null
                            ? row.distanceToBreakoutPct <= 0
                              ? '(Above)'
                              : `(+${row.distanceToBreakoutPct.toFixed(1)}%)`
                            : ''}
                        </div>
                      </div>
                    </div>

                    {/* Expandable Cycle Entry Timeline */}
                    {isExpanded && (
                      <div className="px-3 py-2 bg-slate-50/70 dark:bg-[#0B0F17] space-y-1.5">
                        <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          Active Cycle Entries ({row.position.activeCycleTrades.length})
                        </div>
                        <div className="divide-y divide-slate-200/60 dark:divide-slate-800 text-[11px] tabular-nums">
                          {row.position.activeCycleTrades.map((t) => (
                            <div
                              key={t.id}
                              className="py-1 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0 truncate">
                                <span
                                  className={`inline-block font-bold mr-1.5 ${
                                    t.side === 'BUY'
                                      ? 'text-blue-700 dark:text-blue-400'
                                      : 'text-emerald-700 dark:text-emerald-400'
                                  }`}
                                >
                                  {t.side}
                                  {t.step ? ` #${t.step}` : ''}
                                </span>
                                <span className="font-mono text-slate-500 dark:text-slate-400">
                                  {t.date}
                                </span>
                                {t.notes ? (
                                  <span className="text-slate-400 dark:text-slate-500"> · {t.notes}</span>
                                ) : null}
                              </div>
                              <div className="shrink-0 font-semibold text-slate-800 dark:text-slate-200">
                                {t.qty} @ {fmtInr(t.price)}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Action Bar */}
                    <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedRunning((prev) => ({
                            ...prev,
                            [row.item.ticker]: !prev[row.item.ticker],
                          }))
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                      >
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        <span>{isExpanded ? 'Hide Entries' : `Entries (${row.position.activeCycleTrades.length})`}</span>
                      </button>

                      <div className="flex items-center gap-1.5">
                        {!row.isCapped && (
                          <button
                            type="button"
                            onClick={() =>
                              prefillTradeFromRow(row, {
                                side: 'BUY',
                                step: row.nextStep,
                                notes: `Step ${row.nextStep} post-9:30 AM entry`,
                              })
                            }
                            className="px-2 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-[10.5px] font-semibold text-blue-700 dark:text-blue-300"
                          >
                            + Add Step
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            prefillTradeFromRow(row, {
                              side: 'SELL',
                              price: row.effectivePrice ?? undefined,
                              qty: Math.max(1, Math.floor(row.position.unitsHeld * 0.5)),
                              notes: '50% profit booking',
                            })
                          }
                          className="px-2 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300"
                        >
                          Book 50%
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            prefillTradeFromRow(row, {
                              side: 'SELL',
                              price: row.effectivePrice ?? undefined,
                              qty: Math.round(row.position.unitsHeld),
                              notes: 'Full cycle exit',
                            })
                          }
                          className="px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300"
                        >
                          Exit All
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 3: DIP LADDER VIEW                                            */}
      {/* ===================================================================== */}
      {!loading && subTab === 'ladder' && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {signalRows.map((row) => {
              const active = selectedRow?.item.ticker === row.item.ticker;
              return (
                <button
                  key={row.item.ticker}
                  type="button"
                  onClick={() => setSelectedLadderTicker(row.item.ticker)}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-slate-900 dark:bg-blue-700 text-white'
                      : 'bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {row.item.ticker.replace(/\.NS$/i, '')}
                </button>
              );
            })}
          </div>

          {selectedRow && (
            <div className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="p-3.5 sm:px-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-extrabold text-slate-900 dark:text-white font-display">
                      {selectedRow.item.ticker}
                    </h2>
                    <StatusPill status={selectedRow.status} />
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                    {selectedRow.item.theme} · Live {fmtInr(selectedRow.effectivePrice)} · ATH{' '}
                    {fmtInr(selectedRow.effectiveAth)} ({selectedRow.athSource === 'custom' ? 'Custom' : 'Auto'}) · Anchor:{' '}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {selectedRow.anchorSource === 'last_entry'
                        ? `Last Buy ${fmtInr(selectedRow.anchorPrice)}`
                        : `ATH ${fmtInr(selectedRow.anchorPrice)}`}
                    </strong>{' '}
                    · Breakout +{config.breakoutPct}%:{' '}
                    <strong className="text-emerald-700 dark:text-emerald-400">
                      {fmtInr(selectedRow.breakoutTargetPrice)}
                    </strong>
                  </p>
                </div>
                <div className="text-right tabular-nums text-xs">
                  <div className="text-slate-500 dark:text-slate-400">
                    Held: <strong className="text-slate-900 dark:text-white">{selectedRow.position.unitsHeld}</strong> units
                  </div>
                  <div className="text-slate-500 dark:text-slate-400">
                    Avg Buy:{' '}
                    <strong className="text-slate-900 dark:text-white">
                      {selectedRow.position.avgBuyPrice > 0 ? fmtInr(selectedRow.position.avgBuyPrice) : '—'}
                    </strong>
                  </div>
                </div>
              </div>

              {ladderRows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  ATH unavailable hai. Signal Board par is ETF ke liye custom ATH set karein.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/70 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-3">Step</th>
                        <th className="py-2.5 px-2.5 text-right">Drop</th>
                        <th className="py-2.5 px-2.5 text-right">Target Limit</th>
                        <th className="py-2.5 px-2.5 text-right">Mult.</th>
                        <th className="py-2.5 px-2.5 text-right">Buy Amount</th>
                        <th className="py-2.5 px-2.5 text-right">Cumulative</th>
                        <th className="py-2.5 px-2.5 text-right">Qty</th>
                        <th className="py-2.5 px-2.5 text-right">New Avg Price</th>
                        <th className="py-2.5 px-2.5">Status</th>
                        <th className="py-2.5 px-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                      {ladderRows.map((lr) => (
                        <tr
                          key={lr.step}
                          className={
                            lr.status === 'DONE'
                              ? 'bg-emerald-50/40 dark:bg-emerald-950/15'
                              : lr.status === 'HIT'
                                ? 'bg-blue-50/50 dark:bg-blue-950/20'
                                : ''
                          }
                        >
                          <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white">
                            Step {lr.step}
                          </td>
                          <td className="py-2.5 px-2.5 text-right font-semibold text-red-600 dark:text-red-400">
                            -{lr.dropPct}%
                          </td>
                          <td className="py-2.5 px-2.5 text-right font-extrabold text-slate-900 dark:text-white">
                            {fmtInr(lr.targetPrice)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-slate-600 dark:text-slate-300">
                            {lr.multiplier}x
                          </td>
                          <td className="py-2.5 px-2.5 text-right font-bold text-slate-900 dark:text-white">
                            {fmtInrInt(lr.buyAmount)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-slate-600 dark:text-slate-300">
                            {fmtInrInt(lr.cumulativeCapital)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right font-extrabold text-blue-700 dark:text-blue-400">
                            {lr.qty}
                          </td>
                          <td className="py-2.5 px-2.5 text-right font-semibold text-slate-800 dark:text-slate-200">
                            {fmtInr(lr.newAvgPrice)}
                          </td>
                          <td className="py-2.5 px-2.5">
                            {lr.status === 'DONE' ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 px-1.5 py-0.5 text-[10px] font-bold">
                                <CheckCircle2 className="w-3 h-3" />
                                DONE
                              </span>
                            ) : lr.status === 'HIT' ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap">
                                {marketWindow.canEnterNow ? (
                                  <>
                                    <ArrowDownRight className="w-3 h-3" />
                                    HIT · BUY
                                  </>
                                ) : (
                                  <>
                                    <Clock className="w-3 h-3" />
                                    WAIT 9:30
                                  </>
                                )}
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 px-1.5 py-0.5 text-[10px] font-semibold">
                                PENDING
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {lr.status !== 'DONE' && (
                              <button
                                type="button"
                                onClick={() =>
                                  prefillTradeFromRow(selectedRow, {
                                    side: 'BUY',
                                    step: lr.step,
                                    price: lr.targetPrice,
                                    qty: lr.qty,
                                    notes: `Step ${lr.step} post-9:30 AM entry`,
                                  })
                                }
                                className="px-2 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 text-[10.5px] font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-950"
                              >
                                Log BUY
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 4: TRADE LOG & PERMANENT HISTORY                              */}
      {/* ===================================================================== */}
      {!loading && subTab === 'trades' && (
        <div className="space-y-4">
          {/* Record Trade Form */}
          <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-2.5">
              Record Executed BUY / SELL Order (Post-9:30 AM IST)
            </h2>
            <form
              onSubmit={handleRecordTrade}
              className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 items-end"
            >
              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Date
                </span>
                <input
                  type="date"
                  required
                  value={tradeDate}
                  onChange={(e) => setTradeDate(e.target.value)}
                  className="mt-1 w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-white"
                />
              </label>

              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  ETF
                </span>
                <select
                  value={tradeTicker}
                  onChange={(e) => setTradeTicker(e.target.value)}
                  className="mt-1 w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-semibold text-slate-900 dark:text-white"
                >
                  {watchlist.map((w) => (
                    <option key={w.ticker} value={w.ticker}>
                      {w.ticker.replace(/\.NS$/i, '')}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Side
                </span>
                <select
                  value={tradeSide}
                  onChange={(e) => setTradeSide(e.target.value as EtfTradeSide)}
                  className="mt-1 w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs font-bold text-slate-900 dark:text-white"
                >
                  <option value="BUY">BUY</option>
                  <option value="SELL">SELL</option>
                </select>
              </label>

              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Step
                </span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  disabled={tradeSide === 'SELL'}
                  placeholder={tradeSide === 'SELL' ? 'Book' : '1'}
                  value={tradeSide === 'SELL' ? '' : tradeStep}
                  onChange={(e) => setTradeStep(e.target.value)}
                  className="mt-1 w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] disabled:opacity-50 text-xs tabular-nums text-slate-900 dark:text-white"
                />
              </label>

              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Price (₹)
                </span>
                <input
                  type="number"
                  required
                  step="0.01"
                  min="0.01"
                  placeholder="0.00"
                  value={tradePrice}
                  onChange={(e) => setTradePrice(e.target.value)}
                  className="mt-1 w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs tabular-nums text-slate-900 dark:text-white"
                />
              </label>

              <label className="block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Qty
                </span>
                <input
                  type="number"
                  required
                  step="1"
                  min="1"
                  placeholder="0"
                  value={tradeQty}
                  onChange={(e) => setTradeQty(e.target.value)}
                  className="mt-1 w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs tabular-nums text-slate-900 dark:text-white"
                />
              </label>

              <button
                type="submit"
                disabled={savingTrade}
                className="col-span-2 sm:col-span-3 lg:col-span-1 h-9 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1"
              >
                {savingTrade ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                <span>Save Trade</span>
              </button>

              <label className="col-span-2 sm:col-span-3 lg:col-span-7 block">
                <span className="text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                  Notes (Optional)
                </span>
                <input
                  type="text"
                  placeholder="e.g. Step 1 executed at 9:40 AM limit / 50% booked on ATH retest"
                  value={tradeNotes}
                  onChange={(e) => setTradeNotes(e.target.value)}
                  className="mt-1 w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-white"
                />
              </label>
            </form>
          </section>

          {/* Auto-Calculated Real Holdings Summary */}
          <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Position Summary (Auto-Calculated)
              </h3>
              <span className="text-[11px] font-semibold tabular-nums text-slate-500 dark:text-slate-400">
                Realized P&amp;L:{' '}
                <strong
                  className={
                    basketSummary.totalRealizedPnl >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }
                >
                  {fmtSignedInr(basketSummary.totalRealizedPnl)}
                </strong>
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/70 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-3">ETF</th>
                    <th className="py-2 px-2.5 text-right">Units Held</th>
                    <th className="py-2 px-2.5 text-right">Avg Buy Price</th>
                    <th className="py-2 px-2.5 text-right">Deployed</th>
                    <th className="py-2 px-2.5 text-right">Current Value</th>
                    <th className="py-2 px-2.5 text-right">Unrealized P&amp;L</th>
                    <th className="py-2 px-3 text-right">Realized P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                  {signalRows.map((row) => (
                    <tr key={row.item.ticker}>
                      <td className="py-2 px-3 font-bold text-slate-900 dark:text-white">
                        {row.item.ticker.replace(/\.NS$/i, '')}
                      </td>
                      <td className="py-2 px-2.5 text-right font-semibold">{row.position.unitsHeld}</td>
                      <td className="py-2 px-2.5 text-right">
                        {row.position.avgBuyPrice > 0 ? fmtInr(row.position.avgBuyPrice) : '—'}
                      </td>
                      <td className="py-2 px-2.5 text-right">{fmtInrInt(row.position.deployedCapital)}</td>
                      <td className="py-2 px-2.5 text-right">{fmtInrInt(row.currentValue)}</td>
                      <td
                        className={`py-2 px-2.5 text-right font-bold ${
                          row.unrealizedPnl > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : row.unrealizedPnl < 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {fmtSignedInr(row.unrealizedPnl)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          row.position.realizedPnl > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : row.position.realizedPnl < 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {fmtSignedInr(row.position.realizedPnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Trade History */}
          <section className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Permanent Trade History ({trades.length})
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleExportBackup()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Download className="w-3 h-3" />
                  <span>Export JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Upload className="w-3 h-3" />
                  <span>Import JSON</span>
                </button>
              </div>
            </div>

            {sortedTradesDesc.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Abhi koi trade recorded nahi hai. Upar form se apna pehla post-9:30 AM Step 1 order record karein.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/70 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-2.5">ETF</th>
                      <th className="py-2 px-2.5">Side</th>
                      <th className="py-2 px-2.5 text-center">Step</th>
                      <th className="py-2 px-2.5 text-right">Price</th>
                      <th className="py-2 px-2.5 text-right">Qty</th>
                      <th className="py-2 px-2.5 text-right">Total</th>
                      <th className="py-2 px-2.5">Notes</th>
                      <th className="py-2 px-3 text-right">Delete</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
                    {sortedTradesDesc.map((t) => (
                      <tr key={t.id}>
                        <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {t.date}
                        </td>
                        <td className="py-2 px-2.5 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          {t.ticker.replace(/\.NS$/i, '')}
                        </td>
                        <td className="py-2 px-2.5">
                          <span
                            className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              t.side === 'BUY'
                                ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300'
                                : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                            }`}
                          >
                            {t.side === 'BUY' ? (
                              <ArrowDownRight className="w-2.5 h-2.5" />
                            ) : (
                              <ArrowUpRight className="w-2.5 h-2.5" />
                            )}
                            {t.side}
                          </span>
                        </td>
                        <td className="py-2 px-2.5 text-center text-slate-600 dark:text-slate-300">
                          {t.step ?? '—'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-semibold">{fmtInr(t.price)}</td>
                        <td className="py-2 px-2.5 text-right font-semibold">{t.qty}</td>
                        <td className="py-2 px-2.5 text-right font-bold text-slate-900 dark:text-white">
                          {fmtInrInt(t.price * t.qty)}
                        </td>
                        <td className="py-2 px-2.5 text-slate-500 dark:text-slate-400 max-w-[200px] truncate">
                          {t.notes || '—'}
                        </td>
                        <td className="py-2 px-3 text-right">
                          {confirmDeleteTradeId === t.id ? (
                            <div className="inline-flex items-center gap-1 justify-end">
                              <button
                                type="button"
                                onClick={() => void handleDeleteTrade(t.id)}
                                className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTradeId(null)}
                                className="text-slate-400"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTradeId(t.id)}
                              aria-label="Delete trade"
                              className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
