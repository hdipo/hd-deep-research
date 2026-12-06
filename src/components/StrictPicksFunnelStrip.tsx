import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Filter } from 'lucide-react';
import type { StrictPicksFunnelSummary } from '../types';

interface StrictPicksFunnelStripProps {
  funnel: StrictPicksFunnelSummary;
}

const REASON_LABELS: Record<string, string> = {
  LOW_LIQUIDITY: 'Liquidity < ₹20 Cr',
  ASM_GSM: 'ASM/GSM',
  CIRCUIT_LOCKED: 'Circuit Lock',
  BELOW_EMA_TREND: 'EMA Trend Fail',
  UNDERPERFORMING_NIFTY_3M: '3M < Nifty',
  MACD_NOT_BULLISH: 'MACD Bearish',
  RSI_OUT_OF_RANGE: 'RSI ≠ 45–65',
  FAR_FROM_20EMA: '>3% from 20 EMA',
  RR_BELOW_MIN: 'R:R < 1:2',
  ALREADY_OPEN: 'Already OPEN',
  TOTAL_OPEN_LIMIT_REACHED: 'Total OPEN Full',
  SECTOR_LIMIT_REACHED: 'Sector Max 2',
  DAILY_CAP_REACHED: 'Daily Cap Full',
  NO_MARKET_DATA: 'No Data',
};

export function isStrictPicksUiEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  return metaEnv?.VITE_STRICT_PICKS_ENABLED === 'true';
}

export const StrictPicksFunnelStrip: React.FC<StrictPicksFunnelStripProps> = ({ funnel }) => {
  const [showSkips, setShowSkips] = useState(false);

  const sortedReasons = Object.entries(funnel.skipReasonCounts || {})
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);

  return (
    <div className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 px-3 py-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
          <Filter className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>Strict Picks Funnel</span>
        </span>
        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
          Total OPEN {funnel.totalOpenCombined}/{funnel.maxTotalOpenCombined} (Long+Swing) · Max{' '}
          {funnel.maxOpenPerSector}/sector
          {funnel.niftyBelow50Ema ? ' · Nifty < 50 EMA (Cap ½)' : ''}
        </span>
      </div>

      {/* 500 > liquidity > quality > top 3 */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
        <span className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 px-2 py-1">
          {funnel.universeCount}
        </span>
        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 px-2 py-1">
          Liquidity: {funnel.liquidityPassedCount}
        </span>
        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span className="rounded-lg bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 px-2 py-1">
          Quality: {funnel.qualityPassedCount}
        </span>
        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span className="rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 px-2 py-1">
          Top {funnel.dailyNewCap}: {funnel.selectedCount} new
        </span>
      </div>

      {sortedReasons.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowSkips((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-colors"
          >
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${showSkips ? 'rotate-180' : ''}`}
            />
            <span>Skip reasons ({sortedReasons.reduce((s, [, n]) => s + n, 0)})</span>
          </button>

          {showSkips && (
            <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] tabular-nums">
              {sortedReasons.map(([code, count]) => (
                <span
                  key={code}
                  className="rounded-md bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-slate-600 dark:text-slate-300"
                >
                  {REASON_LABELS[code] || code}: <strong>{count}</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
