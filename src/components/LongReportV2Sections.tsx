import React, { useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  Calendar,
  History,
  Info,
  Scale,
  ShieldAlert,
} from 'lucide-react';
import type { LockedDeskSummary, LockedSystemCall } from '../types';
import { DEFAULT_LOCKED_CALLS_CONFIG } from '../../server/lockedCallsConfig';
import {
  buildRiskPointsV2,
  buildSelectionReasonV2,
  computeFairValueComparisonV2,
  computeNextReviewDateV2,
  computeQtyGuideV2,
  DATA_NOT_AVAILABLE,
  extractRealReportMetaV2,
  fmtInrNumber,
  formatFundamentalsGridV2,
  formatRiskRewardWithBaseV2,
  formatTargetLogicV2,
  formatTrackRecordSummaryV2,
  REPORT_V2_DISCLAIMER,
  resolveEffectiveHealthLabelV2,
  type EntryBadgeResultV2,
} from '../utils/longReportV2';
import { HealthLabelBadge } from './HealthLabelBadge';

export const EntryStatusBadgeV2: React.FC<{ badge: EntryBadgeResultV2 }> = ({ badge }) => {
  const toneClass =
    badge.tone === 'emerald'
      ? 'bg-emerald-600 text-white'
      : badge.tone === 'blue'
        ? 'bg-blue-600 text-white'
        : badge.tone === 'amber'
          ? 'bg-amber-500 text-slate-950'
          : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-100';

  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-extrabold tracking-wide ${toneClass}`}
    >
      {badge.label}
    </span>
  );
};

interface LongReportV2ModalBodyProps {
  call: LockedSystemCall;
  summary?: LockedDeskSummary | null;
  benchRet1M?: number | null;
  actualEntryPrice?: number | null;
}

/**
 * PART 7 (flag REPORT_V2_ENABLED): Structured display sections rendered inside
 * the Call Details Modal — strictly display-only, zero mock data.
 */
export const LongReportV2ModalDetails: React.FC<LongReportV2ModalBodyProps> = ({
  call,
  summary,
  benchRet1M,
  actualEntryPrice,
}) => {
  const [capitalInr, setCapitalInr] = useState<number>(
    DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_QTY_DEFAULT_CAPITAL_INR
  );
  const [riskPct, setRiskPct] = useState<number>(
    DEFAULT_LOCKED_CALLS_CONFIG.REPORT_V2_QTY_DEFAULT_RISK_PCT
  );

  const meta = extractRealReportMetaV2(call);
  const fvComp = computeFairValueComparisonV2(call.currentPrice, meta.fairValue);
  const selectionReason = buildSelectionReasonV2(call);
  const targetLogicText = formatTargetLogicV2(call.targetLogic);
  const rrWithBase = formatRiskRewardWithBaseV2(call.riskReward, call.entryPriceRef);
  const riskPoints = buildRiskPointsV2({ call, fvComp, benchRet1M });
  const effectiveHealth = resolveEffectiveHealthLabelV2(call);
  const nextReviewDate = computeNextReviewDateV2(call);
  const fundamentalsGrid = formatFundamentalsGridV2(meta.fundamentals);
  const trackRecordText = formatTrackRecordSummaryV2(summary);
  const qtyBaseEntry =
    typeof actualEntryPrice === 'number' && actualEntryPrice > 0
      ? actualEntryPrice
      : call.entryPriceRef;
  const qtyGuide = computeQtyGuideV2({
    capitalInr,
    riskPct,
    entryPrice: qtyBaseEntry,
    stopLoss: call.stopLoss,
  });

  return (
    <div className="space-y-3.5">
      {/* Fair Value vs Live Price + R:R with Base Price Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <Scale className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Fair Value vs Live Price</span>
          </div>
          <div className="mt-1 flex flex-wrap items-baseline justify-between gap-1.5 tabular-nums">
            <span className="text-sm font-extrabold text-slate-900 dark:text-white">
              {fvComp.available && fvComp.fairValue !== null
                ? `~₹${fmtInrNumber(fvComp.fairValue)}`
                : DATA_NOT_AVAILABLE}
            </span>
            <span
              className={`text-xs font-bold ${
                fvComp.keematWord === 'sasta'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : fvComp.keematWord === 'mehenga'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {fvComp.label}
            </span>
          </div>
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3 py-2.5">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Risk : Reward (Base Price)
          </div>
          <div className="mt-1 text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
            {rrWithBase}
          </div>
        </div>
      </div>

      {/* Selection Reason (Exact PART 7 Template) */}
      <div className="rounded-2xl bg-blue-50/60 dark:bg-blue-950/25 border border-blue-200/80 dark:border-blue-900/50 p-3.5 space-y-1.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
          Selection Reason (Kyu Chuna)
        </div>
        <p className="text-[13px] text-slate-800 dark:text-slate-100 leading-relaxed font-medium">
          {selectionReason}
        </p>
      </div>

      {/* SL Basis & Target Basis ("targets technical hain") */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
          <div className="text-[11px] font-bold uppercase tracking-wider text-red-600 dark:text-red-400">
            Stoploss Basis
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
            {call.slLogic || DATA_NOT_AVAILABLE}
          </p>
        </div>

        <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            Target Basis
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
            {targetLogicText}
          </p>
        </div>
      </div>

      {/* 2-3 Risk Points */}
      <div className="rounded-2xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/50 p-3.5 space-y-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>Key Risk Points</span>
        </div>
        <ul className="list-disc pl-4 space-y-1 text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
          {riskPoints.map((pt, idx) => (
            <li key={idx}>{pt}</li>
          ))}
        </ul>
      </div>

      {/* Qty Guide (capital x risk% / SL distance) */}
      <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
            <Calculator className="w-3.5 h-3.5 shrink-0" />
            <span>Qty Guide (Capital × Risk% ÷ SL Distance)</span>
          </div>
          <span className="text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">
            {qtyGuide.available && qtyGuide.qty !== null
              ? `${qtyGuide.qty} Shares`
              : DATA_NOT_AVAILABLE}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="block text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
              Capital (₹)
            </span>
            <input
              type="number"
              min={1000}
              step={10000}
              value={capitalInr}
              onChange={(e) => setCapitalInr(Math.max(0, Number(e.target.value) || 0))}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131A26] px-2.5 py-1.5 text-xs font-bold text-slate-900 dark:text-white tabular-nums"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
              Risk per Trade (%)
            </span>
            <input
              type="number"
              min={0.25}
              max={10}
              step={0.25}
              value={riskPct}
              onChange={(e) => setRiskPct(Math.max(0, Number(e.target.value) || 0))}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131A26] px-2.5 py-1.5 text-xs font-bold text-slate-900 dark:text-white tabular-nums"
            />
          </label>
        </div>

        <div className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
          {qtyGuide.available && qtyGuide.riskAmountInr !== null && qtyGuide.slDistance !== null
            ? `${qtyGuide.formulaLabel} · Max Risk ₹${fmtInrNumber(qtyGuide.riskAmountInr)} (Base Entry ₹${fmtInrNumber(qtyBaseEntry)})`
            : DATA_NOT_AVAILABLE}
        </div>
      </div>

      {/* Health Label + Next Review Date */}
      <div className="space-y-2">
        <HealthLabelBadge
          label={effectiveHealth.label}
          reason={effectiveHealth.reason}
          history={call.healthLabelHistoryV2}
          showHistory={Boolean(call.healthLabelHistoryV2 && call.healthLabelHistoryV2.length > 0)}
        />
        <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3 py-2 flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-600 dark:text-slate-300">
            <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>Next Review Date</span>
          </span>
          <span className="font-bold text-slate-900 dark:text-white tabular-nums">
            {nextReviewDate}
          </span>
        </div>
      </div>

      {/* Fundamentals Grid */}
      <div className="rounded-2xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
          <BarChart3 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
          <span>Fundamentals</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {fundamentalsGrid.map((item) => (
            <div
              key={item.label}
              className="rounded-xl bg-white dark:bg-[#131A26] border border-slate-200/70 dark:border-slate-800 px-2.5 py-2"
            >
              <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                {item.label}
              </div>
              <div className="mt-0.5 text-xs font-bold text-slate-900 dark:text-white tabular-nums">
                {item.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Pichla Record (Track Record) */}
      <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3.5 py-2.5 space-y-1">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
          <History className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>Pichla Record ({call.section === 'long_term' ? 'Long Term' : 'Swing'})</span>
        </div>
        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
          {trackRecordText}
        </p>
      </div>

      {/* Disclaimer */}
      <div className="rounded-xl bg-slate-100/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 px-3 py-2 flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-500" />
        <span>{REPORT_V2_DISCLAIMER}</span>
      </div>
    </div>
  );
};

export const MarketLineBannerV2: React.FC<{
  line: string;
  isStrong: boolean;
}> = ({ line, isStrong }) => (
  <div
    className={`flex items-start gap-2 text-xs font-semibold leading-snug ${
      isStrong
        ? 'text-emerald-800 dark:text-emerald-300'
        : 'text-amber-800 dark:text-amber-300'
    }`}
  >
    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
    <span>{line}</span>
  </div>
);
