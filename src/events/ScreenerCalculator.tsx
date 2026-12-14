import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  Calendar,
  CheckCircle2,
  Clock,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import type {
  BuybackOfferType,
  CorporateEventRecord,
  CorporateEventType,
  RuleFactorGroup,
  StrategyConfig,
} from './types';
import {
  addBusinessDaysIso,
  evaluateCorporateEvent,
  eventTypeLabel,
  formatInr,
  formatPct,
  formatPrice,
  parseBonusRatioValue,
  parseSplitRatioFactor,
} from './engine';

export type PlannerLang = 'hinglish' | 'english';

interface ScreenerCalculatorProps {
  config: StrategyConfig;
  lang: PlannerLang;
  initialEventType?: CorporateEventType;
  onSaveToLedger: (record: CorporateEventRecord) => void;
  onAddToRadar?: (record: CorporateEventRecord) => void;
}

interface PlannerFormState {
  stockName: string;
  symbol: string;
  exchange: 'NSE' | 'BSE';
  eventType: CorporateEventType;
  announceDate: string;
  buyDate: string;
  recordOrExDate: string;
  tMinus1ExitDate: string;
  entryPrice: string;

  // Universal Multi-Factor Inputs
  upperCircuitLocked: boolean;
  entryDayGapUpPct: string;
  avgDailyValueCr: string;
  marketCapCr: string;
  priceBandPct: string;
  aboveEma50: boolean;
  aboveEma200: boolean;
  rsi14: string;
  promoterPledgePct: string;
  netProfitPositive: boolean;
  operatingCashflowPositive: boolean;

  // Buyback
  offerType: BuybackOfferType;
  buybackPrice: string;
  promoterParticipating: boolean;
  sebiRetailQuotaApplicable: boolean;
  acceptanceRatioPct: string;
  preRecordPeakPrice: string;
  lowestPreRecordPrice: string;
  postRecordExitPrice: string;

  // Split
  splitRatioLabel: string;
  announcementVolumeMultiple: string;
  closeInTop30PctRange: boolean;
  yoyGrowthPositive: boolean;

  // Bonus
  bonusRatioLabel: string;
  roePct: string;
  healthyFreeReserves: boolean;
  high52W: string;
  aboveEma20: boolean;

  // Expected / Simulated Exit Prices (Split & Bonus)
  peakPriceBeforeExit: string;
  lowestPriceBeforeExit: string;
  tMinus1ExitPrice: string;
}

const PRESETS: Array<{
  id: string;
  label: string;
  sub: string;
  tone: 'pass' | 'skip';
  state: PlannerFormState;
}> = [
  {
    id: 'preset_buyback_pass',
    label: 'Winning Buyback (TCS Tender)',
    sub: 'PASS · 24% Spread · SEBI ₹2L Guard',
    tone: 'pass',
    state: {
      stockName: 'Tata Consultancy Services',
      symbol: 'TCS',
      exchange: 'NSE',
      eventType: 'BUYBACK',
      announceDate: '2026-05-12',
      buyDate: '2026-05-13',
      recordOrExDate: '2026-06-12',
      tMinus1ExitDate: '2026-06-11',
      entryPrice: '3950',
      upperCircuitLocked: false,
      entryDayGapUpPct: '1.8',
      avgDailyValueCr: '920',
      marketCapCr: '1420000',
      priceBandPct: '20',
      aboveEma50: true,
      aboveEma200: true,
      rsi14: '64.5',
      promoterPledgePct: '0.4',
      netProfitPositive: true,
      operatingCashflowPositive: true,
      offerType: 'TENDER',
      buybackPrice: '4900',
      promoterParticipating: false,
      sebiRetailQuotaApplicable: true,
      acceptanceRatioPct: '55',
      preRecordPeakPrice: '4665',
      lowestPreRecordPrice: '3890',
      postRecordExitPrice: '4080',
      splitRatioLabel: '1:5',
      announcementVolumeMultiple: '2.4',
      closeInTop30PctRange: true,
      yoyGrowthPositive: true,
      bonusRatioLabel: '1:1',
      roePct: '42',
      healthyFreeReserves: true,
      high52W: '4120',
      aboveEma20: true,
      peakPriceBeforeExit: '4665',
      lowestPriceBeforeExit: '3890',
      tMinus1ExitPrice: '4660',
    },
  },
  {
    id: 'preset_split_pass',
    label: 'Winning Split (Polycab 1:5)',
    sub: 'PASS · 2.5x Vol · T-1 3:15 PM',
    tone: 'pass',
    state: {
      stockName: 'Polycab India Ltd',
      symbol: 'POLYCAB',
      exchange: 'NSE',
      eventType: 'SPLIT',
      announceDate: '2026-06-08',
      buyDate: '2026-06-09',
      recordOrExDate: '2026-06-30',
      tMinus1ExitDate: '2026-06-29',
      entryPrice: '4250',
      upperCircuitLocked: false,
      entryDayGapUpPct: '2.4',
      avgDailyValueCr: '420',
      marketCapCr: '64000',
      priceBandPct: '20',
      aboveEma50: true,
      aboveEma200: true,
      rsi14: '66.8',
      promoterPledgePct: '0',
      netProfitPositive: true,
      operatingCashflowPositive: true,
      offerType: 'TENDER',
      buybackPrice: '5200',
      promoterParticipating: false,
      sebiRetailQuotaApplicable: true,
      acceptanceRatioPct: '50',
      preRecordPeakPrice: '4850',
      lowestPreRecordPrice: '4150',
      postRecordExitPrice: '4450',
      splitRatioLabel: '1:5',
      announcementVolumeMultiple: '2.5',
      closeInTop30PctRange: true,
      yoyGrowthPositive: true,
      bonusRatioLabel: '1:1',
      roePct: '23',
      healthyFreeReserves: true,
      high52W: '4420',
      aboveEma20: true,
      peakPriceBeforeExit: '4850',
      lowestPriceBeforeExit: '4150',
      tMinus1ExitPrice: '4725',
    },
  },
  {
    id: 'preset_bonus_pass',
    label: 'Winning Bonus (CDSL 1:1)',
    sub: 'PASS · ROE 29.5% · Near 52W High',
    tone: 'pass',
    state: {
      stockName: 'CDSL India',
      symbol: 'CDSL',
      exchange: 'NSE',
      eventType: 'BONUS',
      announceDate: '2026-07-06',
      buyDate: '2026-07-07',
      recordOrExDate: '2026-07-28',
      tMinus1ExitDate: '2026-07-27',
      entryPrice: '2390',
      upperCircuitLocked: false,
      entryDayGapUpPct: '2.8',
      avgDailyValueCr: '410',
      marketCapCr: '25000',
      priceBandPct: '20',
      aboveEma50: true,
      aboveEma200: true,
      rsi14: '69.4',
      promoterPledgePct: '0',
      netProfitPositive: true,
      operatingCashflowPositive: true,
      offerType: 'TENDER',
      buybackPrice: '2900',
      promoterParticipating: false,
      sebiRetailQuotaApplicable: true,
      acceptanceRatioPct: '50',
      preRecordPeakPrice: '2750',
      lowestPreRecordPrice: '2330',
      postRecordExitPrice: '2500',
      splitRatioLabel: '1:2',
      announcementVolumeMultiple: '2.2',
      closeInTop30PctRange: true,
      yoyGrowthPositive: true,
      bonusRatioLabel: '1:1',
      roePct: '29.5',
      healthyFreeReserves: true,
      high52W: '2485',
      aboveEma20: true,
      peakPriceBeforeExit: '2765',
      lowestPriceBeforeExit: '2335',
      tMinus1ExitPrice: '2695',
    },
  },
  {
    id: 'preset_operator_trap',
    label: 'Operator Trap (UC / Pledge / Illiquid)',
    sub: 'SKIP · Multi-Factor Rejection Demo',
    tone: 'skip',
    state: {
      stockName: 'Operator Pump Micro-Cap',
      symbol: 'OPTRAP',
      exchange: 'BSE',
      eventType: 'SPLIT',
      announceDate: '2026-08-10',
      buyDate: '2026-08-11',
      recordOrExDate: '2026-09-01',
      tMinus1ExitDate: '2026-08-31',
      entryPrice: '340',
      upperCircuitLocked: true,
      entryDayGapUpPct: '10.0',
      avgDailyValueCr: '2.1',
      marketCapCr: '420',
      priceBandPct: '5',
      aboveEma50: true,
      aboveEma200: false,
      rsi14: '84.5',
      promoterPledgePct: '22.0',
      netProfitPositive: false,
      operatingCashflowPositive: false,
      offerType: 'OPEN_MARKET',
      buybackPrice: '370',
      promoterParticipating: true,
      sebiRetailQuotaApplicable: false,
      acceptanceRatioPct: '15',
      preRecordPeakPrice: '355',
      lowestPreRecordPrice: '290',
      postRecordExitPrice: '295',
      splitRatioLabel: '1:10',
      announcementVolumeMultiple: '1.1',
      closeInTop30PctRange: false,
      yoyGrowthPositive: false,
      bonusRatioLabel: '1:4',
      roePct: '7.4',
      healthyFreeReserves: false,
      high52W: '460',
      aboveEma20: false,
      peakPriceBeforeExit: '358',
      lowestPriceBeforeExit: '280',
      tMinus1ExitPrice: '292',
    },
  },
];

const FACTOR_ORDER: RuleFactorGroup[] = ['Price Action', 'Technical', 'Fundamental', 'Event'];

export const ScreenerCalculator: React.FC<ScreenerCalculatorProps> = ({
  config,
  lang,
  initialEventType,
  onSaveToLedger,
  onAddToRadar,
}) => {
  const [form, setForm] = useState<PlannerFormState>(() => {
    if (initialEventType === 'SPLIT') return PRESETS[1].state;
    if (initialEventType === 'BONUS') return PRESETS[2].state;
    return PRESETS[0].state;
  });
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!initialEventType) return;
    setForm((prev) => {
      if (prev.eventType === initialEventType) return prev;
      const preset =
        initialEventType === 'BUYBACK'
          ? PRESETS[0].state
          : initialEventType === 'SPLIT'
            ? PRESETS[1].state
            : PRESETS[2].state;
      return preset;
    });
  }, [initialEventType]);

  const updateField = <K extends keyof PlannerFormState>(key: K, value: PlannerFormState[K]) => {
    setSavedNotice(null);
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'announceDate' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        next.buyDate = addBusinessDaysIso(value, 1);
      }
      if (key === 'recordOrExDate' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        next.tMinus1ExitDate = addBusinessDaysIso(value, -1);
      }
      return next;
    });
  };

  const draftRecord: CorporateEventRecord = useMemo(() => {
    const entryPrice = Math.max(0.05, Number(form.entryPrice) || 0);
    const high52W = Math.max(0, Number(form.high52W) || 0);
    const dist52W =
      high52W > 0 ? Math.max(0, Math.round(((high52W - entryPrice) / high52W) * 1000) / 10) : 0;

    return {
      id: `ev2_custom_${Date.now()}`,
      stockName: form.stockName.trim() || 'Custom Corporate Action',
      symbol: (form.symbol.trim() || 'CUSTOM').toUpperCase(),
      exchange: form.exchange,
      eventType: form.eventType,
      announceDate: form.announceDate || '2026-06-01',
      buyDate: form.buyDate || addBusinessDaysIso(form.announceDate || '2026-06-01', 1),
      recordOrExDate: form.recordOrExDate || '2026-06-25',
      tMinus1ExitDate: form.tMinus1ExitDate || addBusinessDaysIso(form.recordOrExDate || '2026-06-25', -1),
      entryPrice,
      isCustom: true,
      notes: 'Planned via Live Corporate Action Execution Engine',

      upperCircuitLocked: form.upperCircuitLocked,
      entryDayGapUpPct: Number(form.entryDayGapUpPct) || 0,
      avgDailyValueCr: Number(form.avgDailyValueCr) || 0,
      marketCapCr: Number(form.marketCapCr) || undefined,
      priceBandPct: Number(form.priceBandPct) || undefined,
      aboveEma50: form.aboveEma50,
      aboveEma200: form.aboveEma200,
      rsi14: Number(form.rsi14) || 0,
      promoterPledgePct: Number(form.promoterPledgePct) || 0,
      netProfitPositive: form.netProfitPositive,
      operatingCashflowPositive: form.operatingCashflowPositive,

      offerType: form.offerType,
      buybackPrice: Number(form.buybackPrice) || 0,
      promoterParticipating: form.promoterParticipating,
      sebiRetailQuotaApplicable: form.sebiRetailQuotaApplicable,
      acceptanceRatioPct: Number(form.acceptanceRatioPct) || 0,
      estAcceptanceRatio: Number(form.acceptanceRatioPct) || 0,
      preRecordPeakPrice: Number(form.preRecordPeakPrice) || 0,
      lowestPreRecordPrice: Number(form.lowestPreRecordPrice) || entryPrice,
      postRecordExitPrice: Number(form.postRecordExitPrice) || entryPrice,

      splitRatioLabel: form.splitRatioLabel,
      splitFactor: parseSplitRatioFactor(form.splitRatioLabel),
      announcementVolumeMultiple: Number(form.announcementVolumeMultiple) || 0,
      closeInTop30PctRange: form.closeInTop30PctRange,
      yoyGrowthPositive: form.yoyGrowthPositive,

      bonusRatioLabel: form.bonusRatioLabel,
      bonusRatioValue: parseBonusRatioValue(form.bonusRatioLabel),
      roePct: Number(form.roePct) || 0,
      healthyFreeReserves: form.healthyFreeReserves,
      high52W: high52W || undefined,
      distanceFrom52WHighPct: dist52W,
      aboveEma20: form.aboveEma20,

      peakPriceBeforeExit: Number(form.peakPriceBeforeExit) || Number(form.tMinus1ExitPrice) || entryPrice,
      lowestPriceBeforeExit: Number(form.lowestPriceBeforeExit) || entryPrice,
      tMinus1ExitPrice: Number(form.tMinus1ExitPrice) || entryPrice,
    };
  }, [form]);

  const evaluated = useMemo(
    () => evaluateCorporateEvent(draftRecord, config),
    [draftRecord, config]
  );

  const groupedRules = useMemo(() => {
    return FACTOR_ORDER.map((factor) => ({
      factor,
      items: evaluated.rules.filter((r) => r.factor === factor),
    })).filter((g) => g.items.length > 0);
  }, [evaluated.rules]);

  const handleSave = () => {
    onSaveToLedger({
      ...draftRecord,
      id: `ev2_custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    });
    setSavedNotice(
      lang === 'hinglish'
        ? `${draftRecord.symbol} (${eventTypeLabel(draftRecord.eventType)}) aapke 5-Year Backtest Ledger & Watchlist me save ho gaya.`
        : `${draftRecord.symbol} (${eventTypeLabel(draftRecord.eventType)}) saved to your 5-Year Backtest Ledger & Watchlist.`
    );
  };

  const isPass = evaluated.status === 'PASS';
  const passedRuleCount = evaluated.rules.filter((r) => r.passed).length;
  const hi = lang === 'hinglish';

  const inputCls =
    'w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-sm text-slate-900 dark:text-slate-100 font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600';
  const labelCls = 'block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1';

  return (
    <div className="space-y-4">
      {/* 1. One-Click Preset Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              {hi
                ? 'Quick Corporate Action Presets (1-Click Execution Plan Test)'
                : 'Quick Corporate Action Presets (1-Click Execution Blueprint)'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {hi
                ? 'Kisi bhi real-world setup ko load karein ya neeche apna live stock data daalein — Blueprint Card instant BUY/AVOID + Exact Dates + SL/Target dikhayega.'
                : 'Load a live preset or enter any upcoming Buyback, Split, or Bonus below to generate an instant Trade Execution Blueprint.'}
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
            Max Invest {formatInr(config.maxInvestPerTrade ?? 50_000)} · Capital {formatInr(config.tradingCapital)}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
          {PRESETS.map((p) => {
            const isSelected =
              form.symbol === p.state.symbol && form.eventType === p.state.eventType && form.entryPrice === p.state.entryPrice;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setForm(p.state);
                  setSavedNotice(null);
                }}
                className={`text-left px-3 py-2.5 rounded-xl border transition-colors ${
                  isSelected
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {p.label}
                  </span>
                  <span
                    className={`text-[10px] font-mono font-bold uppercase shrink-0 ${
                      p.tone === 'pass'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {p.tone === 'pass' ? 'PASS' : 'SKIP'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  {p.sub}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Main 2-Column Workspace: Left Form + Right TRADE EXECUTION BLUEPRINT CARD */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (5 cols): Multi-Factor Input Form */}
        <div className="xl:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                {hi ? 'Upcoming / Live Event Inputs' : 'Upcoming / Live Event Inputs'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {hi
                  ? 'Fundamental + Technical + Price Action + Event parameters'
                  : 'Fundamental + Technical + Price Action + Event parameters'}
              </p>
            </div>
            {/* Event Type Segmented Selector */}
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 p-0.5 bg-slate-50 dark:bg-[#0B0F17]">
              {(['BUYBACK', 'SPLIT', 'BONUS'] as CorporateEventType[]).map((et) => (
                <button
                  key={et}
                  type="button"
                  onClick={() => updateField('eventType', et)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    form.eventType === et
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {et === 'BUYBACK' ? 'Buyback' : et === 'SPLIT' ? 'Split' : 'Bonus'}
                </button>
              ))}
            </div>
          </div>

          {/* Core Stock & Dates */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="col-span-2 sm:col-span-2">
              <label className={labelCls}>Stock Name</label>
              <input
                type="text"
                value={form.stockName}
                onChange={(e) => updateField('stockName', e.target.value)}
                className={`${inputCls} font-sans`}
                placeholder="e.g., Bajaj Auto Ltd"
              />
            </div>
            <div>
              <label className={labelCls}>Symbol ({form.exchange})</label>
              <input
                type="text"
                value={form.symbol}
                onChange={(e) => updateField('symbol', e.target.value.toUpperCase())}
                className={inputCls}
                placeholder="TCS"
              />
            </div>

            <div>
              <label className={labelCls}>Entry / CMP (₹)</label>
              <input
                type="number"
                step="0.05"
                value={form.entryPrice}
                onChange={(e) => updateField('entryPrice', e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Announce Date</label>
              <input
                type="date"
                value={form.announceDate}
                onChange={(e) => updateField('announceDate', e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Record / Ex-Date</label>
              <input
                type="date"
                value={form.recordOrExDate}
                onChange={(e) => updateField('recordOrExDate', e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          {/* Auto-computed Buy & T-1 Exit dates (editable) */}
          <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-800 p-3">
            <div>
              <label className={labelCls}>
                {hi ? 'Auto Buy Date (T+1 Entry)' : 'Auto Buy Date (T+1 Entry)'}
              </label>
              <input
                type="date"
                value={form.buyDate}
                onChange={(e) => updateField('buyDate', e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>
                {hi ? 'Auto T-1 Sell Date (3:15 PM)' : 'Auto T-1 Sell Date (3:15 PM)'}
              </label>
              <input
                type="date"
                value={form.tMinus1ExitDate}
                onChange={(e) => updateField('tMinus1ExitDate', e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          {/* Strategy-Specific Inputs */}
          <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              {form.eventType === 'BUYBACK'
                ? 'Strategy 1: Buyback Parameters'
                : form.eventType === 'SPLIT'
                  ? 'Strategy 2: Stock Split Parameters'
                  : 'Strategy 3: Bonus Issue Parameters'}
            </div>

            {form.eventType === 'BUYBACK' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Buyback Route</label>
                  <select
                    value={form.offerType}
                    onChange={(e) => updateField('offerType', e.target.value as BuybackOfferType)}
                    className={`${inputCls} font-sans`}
                  >
                    <option value="TENDER">Tender Offer (Confirmed)</option>
                    <option value="UNKNOWN">Unconfirmed / Unknown (VERIFY)</option>
                    <option value="OPEN_MARKET">Open Market (SKIP)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Buyback Price (₹)</label>
                  <input
                    type="number"
                    value={form.buybackPrice}
                    onChange={(e) => updateField('buybackPrice', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Est. Acceptance Ratio (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={form.acceptanceRatioPct}
                    onChange={(e) => updateField('acceptanceRatioPct', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Pre-Record Peak / Expected Exit (₹)</label>
                  <input
                    type="number"
                    value={form.preRecordPeakPrice}
                    onChange={(e) => updateField('preRecordPeakPrice', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Post-Record Unaccepted Exit (₹)</label>
                  <input
                    type="number"
                    value={form.postRecordExitPrice}
                    onChange={(e) => updateField('postRecordExitPrice', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Pre-Record Intraday Low (₹)</label>
                  <input
                    type="number"
                    value={form.lowestPreRecordPrice}
                    onChange={(e) => updateField('lowestPreRecordPrice', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={form.promoterParticipating}
                    onChange={(e) => updateField('promoterParticipating', e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Promoters Participating (SKIP if Yes)</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={form.sebiRetailQuotaApplicable}
                    onChange={(e) => updateField('sebiRetailQuotaApplicable', e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>SEBI 15% Small Shareholder Quota</span>
                </label>
              </div>
            )}

            {form.eventType === 'SPLIT' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Split Ratio (&gt;= 1:2)</label>
                  <select
                    value={form.splitRatioLabel}
                    onChange={(e) => updateField('splitRatioLabel', e.target.value)}
                    className={inputCls}
                  >
                    <option value="1:2">1:2 (2x — Allowed)</option>
                    <option value="2:5">2:5 (2.5x — Allowed)</option>
                    <option value="1:5">1:5 (5x — Allowed)</option>
                    <option value="1:10">1:10 (10x — Allowed)</option>
                    <option value="2:3">2:3 (1.5x — SKIP)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Announce Vol vs 20D Avg (x)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={form.announcementVolumeMultiple}
                    onChange={(e) => updateField('announcementVolumeMultiple', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Expected T-1 3:15 PM Price (₹)</label>
                  <input
                    type="number"
                    value={form.tMinus1ExitPrice}
                    onChange={(e) => updateField('tMinus1ExitPrice', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Pre-Exit Peak / Low (₹)</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      value={form.peakPriceBeforeExit}
                      onChange={(e) => updateField('peakPriceBeforeExit', e.target.value)}
                      className={inputCls}
                      title="Peak price before exit"
                      placeholder="Peak"
                    />
                    <input
                      type="number"
                      value={form.lowestPriceBeforeExit}
                      onChange={(e) => updateField('lowestPriceBeforeExit', e.target.value)}
                      className={inputCls}
                      title="Lowest price before exit"
                      placeholder="Low"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.closeInTop30PctRange}
                    onChange={(e) => updateField('closeInTop30PctRange', e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Close in Top 30% Candle Range</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.yoyGrowthPositive}
                    onChange={(e) => updateField('yoyGrowthPositive', e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Positive YoY Revenue/PAT Growth</span>
                </label>
              </div>
            )}

            {form.eventType === 'BONUS' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Bonus Ratio (&gt;= 1:1)</label>
                  <select
                    value={form.bonusRatioLabel}
                    onChange={(e) => updateField('bonusRatioLabel', e.target.value)}
                    className={inputCls}
                  >
                    <option value="1:1">1:1 (Allowed)</option>
                    <option value="2:1">2:1 (Allowed)</option>
                    <option value="3:1">3:1 (Allowed)</option>
                    <option value="4:1">4:1 (Allowed)</option>
                    <option value="1:2">1:2 (0.5x — SKIP)</option>
                    <option value="2:5">2:5 (0.4x — SKIP)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Company ROE % (&gt;= 12%)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={form.roePct}
                    onChange={(e) => updateField('roePct', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>52-Week High Price (₹)</label>
                  <input
                    type="number"
                    value={form.high52W}
                    onChange={(e) => updateField('high52W', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Expected T-1 3:15 PM Price (₹)</label>
                  <input
                    type="number"
                    value={form.tMinus1ExitPrice}
                    onChange={(e) => updateField('tMinus1ExitPrice', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Pre-Exit Peak (₹)</label>
                  <input
                    type="number"
                    value={form.peakPriceBeforeExit}
                    onChange={(e) => updateField('peakPriceBeforeExit', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Pre-Exit Low (₹)</label>
                  <input
                    type="number"
                    value={form.lowestPriceBeforeExit}
                    onChange={(e) => updateField('lowestPriceBeforeExit', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.healthyFreeReserves}
                    onChange={(e) => updateField('healthyFreeReserves', e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Healthy Free Reserves</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.aboveEma20}
                    onChange={(e) => updateField('aboveEma20', e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>Trading Above 20-Day EMA</span>
                </label>
              </div>
            )}
          </div>

          {/* Universal Multi-Factor Filters */}
          <div className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Universal Multi-Factor Filters (All Strategies)
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className={labelCls}>20D Liq (₹ Cr)</label>
                <input
                  type="number"
                  step="0.5"
                  value={form.avgDailyValueCr}
                  onChange={(e) => updateField('avgDailyValueCr', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>RSI (14)</label>
                <input
                  type="number"
                  step="0.5"
                  value={form.rsi14}
                  onChange={(e) => updateField('rsi14', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Entry Gap %</label>
                <input
                  type="number"
                  step="0.2"
                  value={form.entryDayGapUpPct}
                  onChange={(e) => updateField('entryDayGapUpPct', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Pledge %</label>
                <input
                  type="number"
                  step="0.5"
                  value={form.promoterPledgePct}
                  onChange={(e) => updateField('promoterPledgePct', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>MCap (₹ Cr)</label>
                <input
                  type="number"
                  step="100"
                  value={form.marketCapCr}
                  onChange={(e) => updateField('marketCapCr', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Band % (&gt;=10)</label>
                <input
                  type="number"
                  step="5"
                  value={form.priceBandPct}
                  onChange={(e) => updateField('priceBandPct', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs text-slate-700 dark:text-slate-300">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.aboveEma50}
                  onChange={(e) => updateField('aboveEma50', e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Above 50-Day EMA</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.aboveEma200}
                  onChange={(e) => updateField('aboveEma200', e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Above 200-Day EMA</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.netProfitPositive}
                  onChange={(e) => updateField('netProfitPositive', e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Net Profit Positive</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.operatingCashflowPositive}
                  onChange={(e) => updateField('operatingCashflowPositive', e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>Operating Cash Flow +ve</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer col-span-2">
                <input
                  type="checkbox"
                  checked={form.upperCircuitLocked}
                  onChange={(e) => updateField('upperCircuitLocked', e.target.checked)}
                  className="rounded border-slate-300 text-red-600 focus:ring-red-600"
                />
                <span className={form.upperCircuitLocked ? 'text-red-700 dark:text-red-400 font-semibold' : ''}>
                  Upper Circuit Locked (SKIP)
                </span>
              </label>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (7 cols): TRADE EXECUTION BLUEPRINT CARD */}
        <div className="xl:col-span-7 space-y-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] overflow-hidden">
            {/* Verdict Header Banner */}
            <div
              className={`px-5 py-4 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                isPass
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-900/50'
                  : 'bg-red-50/70 dark:bg-red-950/25 border-red-200/80 dark:border-red-900/50'
              }`}
            >
              <div className="flex items-start gap-3">
                {isPass ? (
                  <ShieldCheck className="w-6 h-6 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert className="w-6 h-6 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      TRADE EXECUTION BLUEPRINT
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                    <span className="text-xs font-mono font-semibold text-slate-900 dark:text-white">
                      {draftRecord.symbol} ({eventTypeLabel(draftRecord.eventType)})
                    </span>
                  </div>
                  <h3
                    className={`text-lg sm:text-xl font-display font-bold tracking-tight mt-0.5 ${
                      isPass
                        ? 'text-emerald-800 dark:text-emerald-300'
                        : 'text-red-800 dark:text-red-300'
                    }`}
                  >
                    {isPass
                      ? hi
                        ? 'BUY — READY TO TRADE (PASS)'
                        : 'BUY — READY TO TRADE (PASS)'
                      : hi
                        ? `AVOID — DO NOT TRADE (SKIP · ${evaluated.failedReasons.length} Rules Failed)`
                        : `AVOID — DO NOT TRADE (SKIP · ${evaluated.failedReasons.length} Rules Failed)`}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 tabular-nums">
                    {passedRuleCount}/{evaluated.rules.length}{' '}
                    {hi ? 'Multi-Factor Filters Passed' : 'Multi-Factor Filters Passed'}
                    {!isPass && evaluated.rejectionTags.length > 0 && (
                      <>
                        {' · '}
                        <span className="font-semibold text-red-700 dark:text-red-400">
                          {evaluated.rejectionTags.join(', ')}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onAddToRadar && (
                  <button
                    type="button"
                    onClick={() => onAddToRadar(draftRecord)}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold transition-colors"
                  >
                    <ArrowRight className="w-4 h-4" />
                    <span>{hi ? 'Send to Future Radar' : 'Send to Future Radar'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSave}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F17] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold transition-colors"
                >
                  <BookmarkPlus className="w-4 h-4" />
                  <span>{hi ? 'Save to 5-Yr Ledger' : 'Save to 5-Yr Ledger'}</span>
                </button>
              </div>
            </div>

            {savedNotice && (
              <div className="px-5 py-2.5 bg-blue-50/80 dark:bg-blue-950/30 border-b border-blue-200/70 dark:border-blue-900/50 text-xs font-medium text-blue-800 dark:text-blue-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{savedNotice}</span>
              </div>
            )}

            {/* SEBI ₹2L Auto-Trim Warning (if triggered) */}
            {evaluated.sebiLimitWarning && (
              <div className="mx-5 mt-4 p-3 rounded-xl bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="text-xs text-red-800 dark:text-red-300 leading-relaxed">
                  <span className="font-semibold">SEBI ₹2,00,000 Retail Cap Guard Active: </span>
                  {evaluated.sebiLimitWarning}
                </div>
              </div>
            )}

            {/* Core 7 Execution Blocks */}
            <div className="p-5 space-y-4">
              {/* Row 1: Buy Date, Sell Date, Holding Period */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-400">
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{hi ? 'Kab Kharidna Hai (Buy)' : 'Exact Buy Date & Time'}</span>
                  </div>
                  <div className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-1.5 tabular-nums">
                    {draftRecord.buyDate}
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                    {evaluated.buyDateTimeLabel.replace(`${draftRecord.buyDate} · `, '')}
                  </p>
                  <p className="text-[11px] font-mono text-slate-700 dark:text-slate-300 mt-1 tabular-nums">
                    Zone: {evaluated.entryPriceZoneLabel}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>{hi ? 'Kab Bechna Hai (Exit)' : 'Exact Sell Date & Time'}</span>
                  </div>
                  <div className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-1.5 tabular-nums">
                    {draftRecord.tMinus1ExitDate} @ 3:15 PM
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                    {draftRecord.eventType === 'BUYBACK'
                      ? hi
                        ? `Record Date (${draftRecord.recordOrExDate}) se pehle 95% Target (${formatPrice(evaluated.targetPrice)}) ya 100% Tender.`
                        : `Exit early if 95% Target (${formatPrice(evaluated.targetPrice)}) hits before Record Date (${draftRecord.recordOrExDate}); else Tender 100%.`
                      : hi
                        ? `Ex-Date (${draftRecord.recordOrExDate}) se 1 din pehle T-1 Golden Exit compulsory.`
                        : `Compulsory T-1 Golden Exit 1 trading day before Ex-Date (${draftRecord.recordOrExDate}).`}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{hi ? 'Kitne Din Hold Karna Hai' : 'Holding Period'}</span>
                  </div>
                  <div className="text-sm font-mono font-bold text-slate-900 dark:text-white mt-1.5 tabular-nums">
                    {evaluated.holdingCalendarDays} {hi ? 'Calendar Days' : 'Calendar Days'}
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                    {evaluated.holdingTimelineNote}
                  </p>
                </div>
              </div>

              {/* Row 2: SL, Target (+ Buyback Breakeven), Position Sizing, Expected Net Profit */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Stop Loss & Max Risk */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-red-700 dark:text-red-400">
                      {hi ? 'Hard Stop Loss & Max Risk' : 'Hard Stop Loss & Max Risk'}
                    </span>
                    <span className="text-xs font-mono font-bold text-red-700 dark:text-red-400 tabular-nums">
                      -{evaluated.stopLossPct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between mt-1.5 tabular-nums">
                    <span className="text-lg font-mono font-bold text-slate-900 dark:text-white">
                      {formatPrice(evaluated.stopLossPrice)}
                    </span>
                    <span className="text-xs font-mono text-red-700 dark:text-red-400">
                      Max Risk: -{formatInr(evaluated.maxRiskInr)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    {draftRecord.eventType === 'BUYBACK'
                      ? 'Pre-Record -7% crash guard (cancel / broad sell-off protection)'
                      : draftRecord.eventType === 'SPLIT'
                        ? 'Strict -5.0% intraday/closing SL; trails to Cost after +12% partial book'
                        : 'Strict -6.0% hard stop loss below entry price'}
                  </p>
                </div>

                {/* Target Price + Buyback Unaccepted Breakeven */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <Target className="w-3.5 h-3.5" />
                      <span>{hi ? 'Primary Target Price' : 'Primary Target Price'}</span>
                    </span>
                    <span className="text-xs font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatPct(evaluated.targetPct, true)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between mt-1.5 tabular-nums">
                    <span className="text-lg font-mono font-bold text-slate-900 dark:text-white">
                      {formatPrice(evaluated.targetPrice)}
                    </span>
                    {draftRecord.eventType === 'BUYBACK' && evaluated.unacceptedBreakevenPrice !== undefined && (
                      <span className="text-xs font-mono text-blue-700 dark:text-blue-400 font-semibold">
                        Unacc. B/E: {formatPrice(evaluated.unacceptedBreakevenPrice)}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                    {draftRecord.eventType === 'BUYBACK'
                      ? `95% of Offer (${formatPrice(draftRecord.buybackPrice || 0)}) · Tender split: ${evaluated.acceptedShares ?? 0} acc / ${evaluated.unacceptedShares ?? 0} unacc`
                      : draftRecord.eventType === 'SPLIT'
                        ? 'Book 50% at +12% Target & trail SL to Cost for balance till T-1 3:15 PM'
                        : 'Book +14% Target or hold till T-1 3:15 PM Compulsory Golden Exit'}
                  </p>
                </div>

                {/* Position Sizing */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                      {hi ? 'Kitne Shares Kharidne Hain' : 'Exact Position Sizing'}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                      Cap {formatInr(evaluated.allocatedCapitalCap)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between mt-1.5 tabular-nums">
                    <span className="text-lg font-mono font-bold text-slate-900 dark:text-white">
                      {evaluated.quantity} Shares
                    </span>
                    <span className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-300">
                      Capital: {formatInr(evaluated.investedAmount)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                    {draftRecord.eventType === 'BUYBACK'
                      ? `Value @ Buyback Offer: ${formatInr(evaluated.sebiBuybackValueAtOfferPrice ?? 0)} (Max Invest ${formatInr(evaluated.allocatedCapitalCap)})`
                      : `Capped at ${formatInr(evaluated.allocatedCapitalCap)} (${config.splitBonusAllocationPct}% of ${formatInr(config.tradingCapital)}, Max ${formatInr(config.maxInvestPerTrade ?? 50_000)})`}
                  </p>
                </div>

                {/* Expected Post-Tax Net Profit & ROI */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400 flex items-center gap-1">
                      <TrendingUp className="w-3.5 h-3.5" />
                      <span>{hi ? 'Expected Net Profit (Post-Tax)' : 'Expected Net Profit (Post-Tax)'}</span>
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      -0.45% Cost · -20.8% STCG
                    </span>
                  </div>
                  {isPass ? (
                    <>
                      <div className="flex items-baseline justify-between mt-1.5 tabular-nums">
                        <span
                          className={`text-lg font-mono font-bold ${
                            evaluated.netPnl >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {formatInr(evaluated.netPnl, true)}
                        </span>
                        <span
                          className={`text-sm font-mono font-bold ${
                            evaluated.netRoiPct >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {formatPct(evaluated.netRoiPct, true)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                        Gross {formatInr(evaluated.grossPnl, true)} · Cost -{formatInr(evaluated.brokerageAndSlippage)} · STCG -{formatInr(evaluated.stcgTax)}
                      </p>
                    </>
                  ) : (
                    <>
                      <div className="text-lg font-mono font-bold text-slate-400 dark:text-slate-500 mt-1.5 tabular-nums">
                        ₹0 (Trade Blocked)
                      </div>
                      <p className="text-[11px] text-red-700 dark:text-red-400 mt-1">
                        {hi
                          ? 'Rules fail hone ki wajah se capital 100% safe rakha gaya hai.'
                          : 'Capital preserved — blocked automatically by failed filters.'}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* Multi-Factor Rule Verification Matrix */}
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                    {hi
                      ? 'Multi-Factor Audit Checklist (Fundamental + Technical + Price Action)'
                      : 'Multi-Factor Audit Checklist (Fundamental + Technical + Price Action)'}
                  </h4>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    {passedRuleCount}/{evaluated.rules.length} PASS
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {groupedRules.map((group) => (
                    <div
                      key={group.factor}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 p-3 space-y-2"
                    >
                      <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        {group.factor}
                      </div>
                      <div className="space-y-1.5">
                        {group.items.map((rule) => (
                          <div
                            key={rule.id}
                            className="flex items-start justify-between gap-2 text-xs"
                          >
                            <div className="flex items-start gap-1.5 min-w-0">
                              {rule.passed ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                              )}
                              <div className="min-w-0">
                                <div className="font-medium text-slate-800 dark:text-slate-200 leading-tight">
                                  {rule.label}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                                  {rule.actual}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`text-[10px] font-mono font-bold shrink-0 ${
                                rule.passed
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {rule.passed ? 'PASS' : 'FAIL'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
