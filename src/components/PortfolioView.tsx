import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownCircle,
  ArrowUpCircle,
  Briefcase,
  Calendar,
  Check,
  Download,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import {
  PortfolioAction,
  PortfolioAnalyzeResponse,
  PortfolioHolding,
  PortfolioHoldingAdvice,
  PortfolioPurpose,
  SwingMarket,
  UserAppSettings,
} from '../types';
import { RemoteAppConfig } from '../config/appConfig';
import { resolveBackendApiBase } from '../utils/runtimeApi';
import { authFetch } from '../utils/authSession';
import { getIstDateIso } from '../utils/safeHelpers';

export interface PortfolioPrefill {
  symbol: string;
  companyName?: string;
  market: SwingMarket;
  entryPrice: number;
  purpose: PortfolioPurpose;
  buyDate?: string;
}

interface PortfolioViewProps {
  holdings: PortfolioHolding[];
  pendingPrefill: PortfolioPrefill | null;
  remoteConfig?: RemoteAppConfig | null;
  userSettings: UserAppSettings;
  onConsumePrefill: () => void;
  onSaveHolding: (holding: PortfolioHolding) => void;
  onDeleteHolding: (id: string) => void;
  onImportHoldings: (holdings: PortfolioHolding[], mode?: 'merge' | 'replace') => void;
  onOpenDeepResearch: (symbol: string) => void;
}

function fmtMoney(val: number, _currency: '₹' = '₹', decimals?: number): string {
  if (!Number.isFinite(val)) return '—';
  const d = decimals ?? (Math.abs(val) >= 1000 ? 0 : 2);
  const abs = Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
  return `${val < 0 ? '-' : ''}₹${abs}`;
}

function fmtSignedPct(val: number): string {
  if (!Number.isFinite(val)) return '0.0%';
  return `${val > 0 ? '+' : ''}${val.toFixed(1)}%`;
}

function fmtIsoDateShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function actionStyle(action: PortfolioAction): {
  badgeBg: string;
  cardBorder: string;
  icon: React.ComponentType<{ className?: string }>;
} {
  switch (action) {
    case 'SELL_EXIT':
      return {
        badgeBg: 'bg-red-600 text-white',
        cardBorder: 'border-red-200 dark:border-red-900/60',
        icon: ShieldAlert,
      };
    case 'TRIM_QTY':
      return {
        badgeBg: 'bg-amber-600 text-white',
        cardBorder: 'border-amber-200 dark:border-amber-900/60',
        icon: ArrowDownCircle,
      };
    case 'DIP_BUY':
      return {
        badgeBg: 'bg-blue-700 text-white',
        cardBorder: 'border-blue-200 dark:border-blue-900/60',
        icon: ArrowUpCircle,
      };
    case 'TRAIL_SL':
      return {
        badgeBg: 'bg-emerald-700 text-white',
        cardBorder: 'border-emerald-200 dark:border-emerald-900/60',
        icon: TrendingUp,
      };
    default:
      return {
        badgeBg: 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300',
        cardBorder: 'border-slate-200 dark:border-slate-800',
        icon: Check,
      };
  }
}

export const PortfolioView: React.FC<PortfolioViewProps> = ({
  holdings,
  pendingPrefill,
  remoteConfig,
  userSettings,
  onConsumePrefill,
  onSaveHolding,
  onDeleteHolding,
  onImportHoldings,
  onOpenDeepResearch,
}) => {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [symbol, setSymbol] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [market, setMarket] = useState<SwingMarket>(userSettings.defaultMarket);
  const [entryPrice, setEntryPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [buyDate, setBuyDate] = useState('');
  const [purpose, setPurpose] = useState<PortfolioPurpose>('long_term');
  const [formError, setFormError] = useState<string | null>(null);

  const [filter, setFilter] = useState<'all' | 'swing' | 'long_term' | 'action'>('all');
  const [adviceMap, setAdviceMap] = useState<Record<string, PortfolioHoldingAdvice>>({});
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [pendingImportHoldings, setPendingImportHoldings] = useState<PortfolioHolding[] | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const todayIso = getIstDateIso();

  // Pre-fill Add Stock form when user clicks "Add to Portfolio" from another tab
  useEffect(() => {
    if (!pendingPrefill) return;
    setEditingId(null);
    setSymbol(pendingPrefill.symbol);
    setCompanyName(pendingPrefill.companyName || '');
    setMarket(pendingPrefill.market);
    setEntryPrice(pendingPrefill.entryPrice > 0 ? String(pendingPrefill.entryPrice) : '');
    setQuantity('');
    setBuyDate(pendingPrefill.buyDate || todayIso);
    setPurpose(pendingPrefill.purpose);
    setFormError(null);
    setShowForm(true);
    onConsumePrefill();
  }, [pendingPrefill, onConsumePrefill]);

  const analyzeHoldings = useCallback(
    async (list: PortfolioHolding[]) => {
      if (list.length === 0) {
        setAdviceMap({});
        setCheckedAt(null);
        return;
      }
      setIsAnalyzing(true);
      setAnalyzeError(null);
      try {
        const apiBase = resolveBackendApiBase(remoteConfig?.apiBaseUrl);
        const res = await authFetch(`${apiBase}/api/portfolio/analyze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            language: userSettings.language,
            holdings: list,
          }),
        });
        const data = (await res.json()) as PortfolioAnalyzeResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || `Portfolio sync failed (${res.status})`);
        }
        const nextMap: Record<string, PortfolioHoldingAdvice> = {};
        for (const item of data.items || []) {
          nextMap[item.id] = item;
        }
        setAdviceMap(nextMap);
        setCheckedAt(data.checkedAt || new Date().toISOString());
      } catch (err) {
        setAnalyzeError(
          err instanceof Error
            ? err.message
            : 'Live portfolio advice fetch nahi ho paya. Internet check karke retry karein.'
        );
      } finally {
        setIsAnalyzing(false);
      }
    },
    [remoteConfig?.apiBaseUrl, userSettings.language]
  );

  // Auto-analyze whenever holdings count, entries, buyDate, or language change
  const holdingsSignature = useMemo(
    () =>
      `${userSettings.language}::` +
      holdings
        .map(
          (h) =>
            `${h.id}:${h.symbol}:${h.market}:${h.entryPrice}:${h.quantity}:${h.purpose}:${h.buyDate || ''}`
        )
        .join('|'),
    [holdings, userSettings.language]
  );

  useEffect(() => {
    if (holdings.length > 0) {
      analyzeHoldings(holdings);
    } else {
      setAdviceMap({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdingsSignature]);

  const resetForm = () => {
    setEditingId(null);
    setSymbol('');
    setCompanyName('');
    setMarket(userSettings.defaultMarket);
    setEntryPrice('');
    setQuantity('');
    setBuyDate('');
    setPurpose('long_term');
    setFormError(null);
    setShowForm(false);
  };

  const handleEditClick = (h: PortfolioHolding) => {
    setEditingId(h.id);
    setSymbol(h.symbol);
    setCompanyName(h.companyName || '');
    setMarket(h.market);
    setEntryPrice(String(h.entryPrice));
    setQuantity(String(h.quantity));
    setBuyDate(h.buyDate || '');
    setPurpose(h.purpose);
    setFormError(null);
    setShowForm(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSym = symbol.trim().toUpperCase();
    const numPrice = Number(entryPrice);
    const numQty = Number(quantity);

    if (!cleanSym) {
      setFormError('Stock symbol ya naam dalein (jaise RELIANCE, HDFCBANK, HAL).');
      return;
    }
    if (!Number.isFinite(numPrice) || numPrice <= 0) {
      setFormError('Sahi Entry / Average Price dalein.');
      return;
    }
    if (!Number.isFinite(numQty) || numQty <= 0) {
      setFormError('Sahi Quantity (shares) dalein.');
      return;
    }

    const existing = editingId ? holdings.find((h) => h.id === editingId) : undefined;
    const cleanDate = buyDate.trim() ? buyDate.trim().slice(0, 10) : undefined;
    const nextHolding: PortfolioHolding = {
      id: editingId || `pf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: cleanSym,
      companyName: companyName.trim() || existing?.companyName || undefined,
      market,
      entryPrice: Math.round(numPrice * 100) / 100,
      quantity: Math.round(numQty * 1000) / 1000,
      buyDate: cleanDate,
      purpose,
      addedAt: existing?.addedAt || new Date().toISOString(),
    };

    onSaveHolding(nextHolding);
    resetForm();
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ version: 1, holdings }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hd-portfolio-backup-${getIstDateIso()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '')) as {
          holdings?: PortfolioHolding[];
        };
        const validItems = Array.isArray(parsed.holdings)
          ? parsed.holdings.filter((h) => h && typeof h.symbol === 'string' && h.symbol.trim().length > 0)
          : [];
        if (validItems.length === 0) {
          setAnalyzeError('Backup file me koi valid stock holding nahi mili.');
          return;
        }
        setAnalyzeError(null);
        if (holdings.length === 0) {
          onImportHoldings(validItems, 'replace');
        } else {
          setPendingImportHoldings(validItems);
        }
      } catch {
        setAnalyzeError('Backup file valid JSON nahi hai.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Portfolio totals (India NSE/BSE INR ₹)
  const totals = useMemo(() => {
    let inrInvested = 0;
    let inrCurrent = 0;
    let inrDividends = 0;
    let sellCount = 0;
    let trimCount = 0;
    let dipBuyCount = 0;
    let holdCount = 0;

    for (const h of holdings) {
      const adv = adviceMap[h.id];
      const inv = adv ? adv.investedValue : h.entryPrice * h.quantity;
      const cur = adv ? adv.currentValue : inv;
      const div = adv ? adv.dividendsEarned : 0;

      inrInvested += inv;
      inrCurrent += cur;
      inrDividends += div;

      if (adv) {
        if (adv.action === 'SELL_EXIT') sellCount++;
        else if (adv.action === 'TRIM_QTY') trimCount++;
        else if (adv.action === 'DIP_BUY') dipBuyCount++;
        else holdCount++;
      }
    }

    return {
      inrInvested,
      inrCurrent,
      inrDividends,
      inrPnl: inrCurrent - inrInvested,
      inrPnlPct: inrInvested > 0 ? ((inrCurrent - inrInvested) / inrInvested) * 100 : 0,
      sellCount,
      trimCount,
      dipBuyCount,
      holdCount,
    };
  }, [holdings, adviceMap]);

  const visibleHoldings = useMemo(() => {
    return holdings.filter((h) => {
      if (filter === 'swing') return h.purpose === 'swing';
      if (filter === 'long_term') return h.purpose === 'long_term';
      if (filter === 'action') {
        const act = adviceMap[h.id]?.action;
        return act === 'SELL_EXIT' || act === 'TRIM_QTY' || act === 'DIP_BUY' || act === 'TRAIL_SL';
      }
      return true;
    });
  }, [holdings, filter, adviceMap]);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4">
      {/* Header & Totals Card */}
      <section className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
            My Portfolio
          </h1>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (showForm) resetForm();
                else setShowForm(true);
              }}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
            >
              {showForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              <span>{showForm ? 'Close Form' : 'Add Stock'}</span>
            </button>

            {holdings.length > 0 && (
              <button
                type="button"
                onClick={() => analyzeHoldings(holdings)}
                disabled={isAnalyzing}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isAnalyzing ? 'animate-spin' : ''}`} />
                <span>{isAnalyzing ? 'Checking...' : 'Refresh'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Inline Import Merge / Replace Confirmation Bar */}
        {pendingImportHoldings && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/80 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-amber-950 dark:text-amber-100 leading-relaxed">
              <strong>Backup file me {pendingImportHoldings.length} stocks mile.</strong>{' '}
              Aapke current {holdings.length} stocks ke saath <strong>Merge</strong> karein ya purana hata kar <strong>Replace</strong> karein?
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  onImportHoldings(pendingImportHoldings, 'merge');
                  setPendingImportHoldings(null);
                }}
                className="min-h-[36px] px-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
              >
                Merge (Naye add karo)
              </button>
              <button
                type="button"
                onClick={() => {
                  onImportHoldings(pendingImportHoldings, 'replace');
                  setPendingImportHoldings(null);
                }}
                className="min-h-[36px] px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors"
              >
                Replace All
              </button>
              <button
                type="button"
                onClick={() => setPendingImportHoldings(null)}
                className="min-h-[36px] px-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Add / Edit Holding Form */}
        {showForm && (
          <form
            onSubmit={handleSubmit}
            className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 p-4 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white font-display">
                {editingId ? 'Edit Holding' : 'Add Holding'}
              </h2>
              <span className="inline-flex items-center rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-bold text-blue-700 dark:text-blue-400">
                NSE + BSE
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  Stock Symbol
                </label>
                <input
                  type="text"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                  placeholder="e.g. HDFCBANK, HAL, 500180"
                  className="w-full min-h-[42px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  Entry / Avg Price (₹)
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  value={entryPrice}
                  onChange={(e) => setEntryPrice(e.target.value)}
                  placeholder="e.g. 1450"
                  className="w-full min-h-[42px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm tabular-nums text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  Quantity
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.001"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  placeholder="e.g. 25"
                  className="w-full min-h-[42px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm tabular-nums text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  Buy Date <span className="font-normal text-slate-400">(Optional)</span>
                </label>
                <input
                  type="date"
                  max={todayIso}
                  value={buyDate}
                  onChange={(e) => setBuyDate(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm tabular-nums text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
                />
                <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                  Bonus / Split / Dividend auto-calc
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  Purpose
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPurpose('swing')}
                    className={`min-h-[42px] rounded-xl text-xs font-semibold border transition-colors ${
                      purpose === 'swing'
                        ? 'bg-blue-700 border-blue-700 text-white'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    Swing
                  </button>
                  <button
                    type="button"
                    onClick={() => setPurpose('long_term')}
                    className={`min-h-[42px] rounded-xl text-xs font-semibold border transition-colors ${
                      purpose === 'long_term'
                        ? 'bg-blue-700 border-blue-700 text-white'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    Long Term
                  </button>
                </div>
              </div>
            </div>

            {formError && (
              <p className="text-xs text-red-600 dark:text-red-400 font-medium">{formError}</p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={resetForm}
                className="min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[40px] px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
              >
                {editingId ? 'Save Changes' : 'Save & Analyze'}
              </button>
            </div>
          </form>
        )}

        {/* Portfolio Summary Numbers */}
        {holdings.length > 0 && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Invested</div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white">
                {fmtMoney(totals.inrInvested, '₹', 0)}
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Current Value</div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums text-slate-900 dark:text-white">
                {fmtMoney(totals.inrCurrent, '₹', 0)}
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Live P&amp;L (Price Only)</div>
              <div
                className={`mt-0.5 text-base sm:text-lg font-extrabold font-display tabular-nums ${
                  totals.inrPnl >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {totals.inrPnl > 0 ? '+' : ''}
                {fmtMoney(totals.inrPnl, '₹', 0)}{' '}
                <span className="text-xs font-bold">({fmtSignedPct(totals.inrPnlPct)})</span>
              </div>
              {totals.inrDividends > 0 && (
                <div className="text-[10.5px] tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                  Dividend Mila: <span className="font-semibold text-emerald-700 dark:text-emerald-400">{fmtMoney(totals.inrDividends, '₹', 0)}</span> (Alag)
                </div>
              )}
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/70 dark:border-slate-800 px-3 py-2.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Live Actions</div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs font-bold tabular-nums">
                <span className="text-emerald-700 dark:text-emerald-400">{totals.holdCount} Hold</span>
                <span className="text-blue-700 dark:text-blue-400">{totals.dipBuyCount} Dip</span>
                <span className="text-amber-600 dark:text-amber-400">{totals.trimCount} Trim</span>
                <span className="text-red-600 dark:text-red-400">{totals.sellCount} Sell</span>
              </div>
            </div>
          </div>
        )}

        {analyzeError && (
          <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{analyzeError}</span>
          </div>
        )}

        {/* Filter Bar & Backup Controls */}
        {holdings.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', `All (${holdings.length})`],
                  ['swing', `Swing (${holdings.filter((h) => h.purpose === 'swing').length})`],
                  ['long_term', `Long-Term (${holdings.filter((h) => h.purpose === 'long_term').length})`],
                  ['action', 'Action Needed'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    filter === key
                      ? 'bg-slate-900 dark:bg-blue-700 text-white'
                      : 'bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportJson}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Backup</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Restore</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json"
                onChange={handleImportFile}
                className="hidden"
              />
            </div>
          </div>
        )}
      </section>

      {/* Empty State or Holdings Advice Cards */}
      {holdings.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-8 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-400 flex items-center justify-center mx-auto">
            <Briefcase className="w-6 h-6" />
          </div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
            Apna Portfolio Add Karein
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            Jo bhi stock aapke demat me hai — Entry Price, Quantity aur Purpose (Swing ya Long Term) dalein. System live price, P&amp;L aur exact Hold / Dip Buy / Qty Kam / Sell advice dega.
          </p>
          <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="inline-flex items-center gap-1.5 min-h-[42px] px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-semibold"
            >
              <Plus className="w-4 h-4" />
              <span>Add First Stock</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Restore Backup</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              onChange={handleImportFile}
              className="hidden"
            />
          </div>
        </div>
      ) : visibleHoldings.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 p-6 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
          Is filter me koi stock nahi hai.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {visibleHoldings.map((h) => {
            const adv = adviceMap[h.id];
            const curr: '₹' = '₹';
            const currentPrice = adv?.currentPrice ?? h.entryPrice;
            const pnlVal = adv ? adv.pnlValue : 0;
            const pnlPct = adv ? adv.pnlPct : 0;
            const isUp = pnlVal >= 0;
            const style = adv ? actionStyle(adv.action) : actionStyle('HOLD');
            const ActionIcon = style.icon;

            return (
              <article
                key={h.id}
                className={`rounded-2xl bg-white dark:bg-[#131A26] border ${style.cardBorder} p-4 space-y-3 flex flex-col justify-between`}
              >
                <div className="space-y-3">
                  {/* Top Line: Symbol + Purpose + Live P&L */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white font-display">
                          {adv?.symbol || h.symbol}
                        </h3>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                            h.purpose === 'long_term'
                              ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300'
                              : 'bg-sky-50 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300'
                          }`}
                        >
                          {h.purpose === 'long_term' ? 'Long Term' : 'Swing'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {adv?.companyName || h.companyName || h.symbol}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`text-base font-extrabold font-display tabular-nums ${
                          isUp
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {pnlVal > 0 ? '+' : ''}
                        {fmtMoney(pnlVal, curr, 0)}
                      </div>
                      <div
                        className={`inline-flex items-center gap-0.5 text-[11px] font-bold tabular-nums ${
                          isUp
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {isUp ? (
                          <TrendingUp className="w-3 h-3" />
                        ) : (
                          <TrendingDown className="w-3 h-3" />
                        )}
                        <span>{fmtSignedPct(pnlPct)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Crisp 3-Col Short Data Strip */}
                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 dark:bg-[#0B0F17] p-2.5 text-xs tabular-nums">
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Qty · Avg
                      </div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {adv?.effectiveQuantity ?? h.quantity} ·{' '}
                        {fmtMoney(
                          adv?.effectiveEntryPrice ?? h.entryPrice,
                          curr,
                          (adv?.effectiveEntryPrice ?? h.entryPrice) >= 1000 ? 0 : 1
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        Live Price
                      </div>
                      <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                        {fmtMoney(currentPrice, curr, currentPrice >= 1000 ? 0 : 1)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {adv?.targetLabel || 'Target'}
                      </div>
                      <div className="font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                        {adv ? fmtMoney(adv.targetOrFairValue, curr, adv.targetOrFairValue >= 1000 ? 0 : 1) : '—'}
                      </div>
                    </div>
                  </div>

                  {/* Buy Date + Bonus/Split/Dividend Compact Strip */}
                  {adv &&
                    (adv.buyDate ||
                      adv.matchedBuyDate ||
                      adv.splitBonusNote ||
                      adv.dividendsEarned > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                        {adv.buyDate ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800/80 px-2 py-0.5 font-medium text-slate-700 dark:text-slate-300">
                            <Calendar className="w-3 h-3 text-slate-500" />
                            <span>Buy: {fmtIsoDateShort(adv.buyDate)}</span>
                          </span>
                        ) : adv.matchedBuyDate ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800/80 px-2 py-0.5 font-medium text-slate-600 dark:text-slate-300">
                            <Calendar className="w-3 h-3 text-slate-400" />
                            <span>~{fmtIsoDateShort(adv.matchedBuyDate)} (Price Match)</span>
                          </span>
                        ) : null}

                        {adv.splitBonusNote && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 font-medium text-indigo-700 dark:text-indigo-300">
                            <Sparkles className="w-3 h-3" />
                            <span>{adv.splitBonusNote}</span>
                          </span>
                        )}

                        {adv.dividendsEarned > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                            <span>
                              Dividend Mila: {fmtMoney(adv.dividendsEarned, curr, 0)} ({adv.dividendCount})
                            </span>
                          </span>
                        )}
                      </div>
                    )}

                  {/* Action Advice Box (Short & Crisp!) */}
                  {adv ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold ${style.badgeBg}`}
                        >
                          <ActionIcon className="w-3.5 h-3.5" />
                          <span>{adv.actionLabel}</span>
                        </span>
                        <span className="text-[11px] font-medium tabular-nums text-slate-500 dark:text-slate-400">
                          SL/Sup: {fmtMoney(adv.supportSl, curr, adv.supportSl >= 1000 ? 0 : 1)} · RSI {adv.rsi14}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                        {adv.shortReason}
                      </p>
                      <div className="text-[11px] font-semibold text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-[#0B0F17] rounded-lg px-2.5 py-1.5">
                        Action: {adv.qtyAdvice}
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500 flex items-center gap-1.5">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Live analysis load ho raha hai...</span>
                    </div>
                  )}
                </div>

                {/* Card Footer Buttons */}
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenDeepResearch(adv?.symbol || h.symbol)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline min-h-[32px]"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>HD Research</span>
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleEditClick(h)}
                      aria-label={`Edit ${h.symbol}`}
                      className="inline-flex items-center gap-1 px-2.5 min-h-[32px] rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteHolding(h.id)}
                      aria-label={`Remove ${h.symbol}`}
                      className="inline-flex items-center justify-center min-w-[32px] min-h-[32px] rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {checkedAt && (
        <div className="text-center text-[11px] text-slate-400 dark:text-slate-500">
          Private holdings sirf aapke device par save rehte hain · Last checked{' '}
          {new Date(checkedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
        </div>
      )}
    </div>
  );
};
