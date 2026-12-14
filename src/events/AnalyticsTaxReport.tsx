import React from 'react';
import { BarChart3, Receipt, ShieldAlert } from 'lucide-react';
import type {
  RejectionAttributionRow,
  StrategySummaryMetrics,
  YearPerformanceRow,
} from './types';
import { formatInr, formatPct } from './engine';

interface AnalyticsTaxReportProps {
  overallMetrics: StrategySummaryMetrics;
  strategyBreakdown: StrategySummaryMetrics[];
  yearRows: YearPerformanceRow[];
  rejectionRows: RejectionAttributionRow[];
}

export const AnalyticsTaxReport: React.FC<AnalyticsTaxReportProps> = ({
  overallMetrics,
  strategyBreakdown,
  yearRows,
  rejectionRows,
}) => {
  const totalTaxAndCostDrag =
    overallMetrics.totalBrokerageSlippage + overallMetrics.totalStcgTax;
  const retentionPct =
    overallMetrics.grossPnl > 0
      ? (overallMetrics.cumulativeNetPnl / overallMetrics.grossPnl) * 100
      : 0;

  return (
    <div className="space-y-4">
      {/* 1. Strategy Comparison Table (Buyback vs Split vs Bonus) */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Strategy Comparison: Buyback vs Stock Split vs Bonus Issue
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Audited 5-year NSE OHLCV comparison (Jan 2021 – Dec 2025) scaled to active capital &amp; allocation.
              </p>
            </div>
          </div>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
            {overallMetrics.passedCount} PASS · {overallMetrics.skippedCount} SKIP Blocked
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4 font-semibold">Strategy</th>
                <th className="py-2.5 px-3 font-semibold text-right">Scanned</th>
                <th className="py-2.5 px-3 font-semibold text-right">PASS / SKIP</th>
                <th className="py-2.5 px-3 font-semibold text-right">Win Rate</th>
                <th className="py-2.5 px-3 font-semibold text-right">Avg Hold</th>
                <th className="py-2.5 px-3 font-semibold text-right">Avg Net ROI</th>
                <th className="py-2.5 px-3 font-semibold text-right">Max DD</th>
                <th className="py-2.5 px-4 font-semibold text-right">Net P&amp;L (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
              {strategyBreakdown.map((row) => (
                <tr
                  key={row.eventType}
                  className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors"
                >
                  <td className="py-3 px-4 font-semibold text-slate-900 dark:text-white">
                    {row.label}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-600 dark:text-slate-300">
                    {row.totalScanned}
                  </td>
                  <td className="py-3 px-3 text-right font-mono">
                    <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                      {row.passedCount}
                    </span>
                    <span className="text-slate-400"> / </span>
                    <span className="text-slate-500 dark:text-slate-400">{row.skippedCount}</span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900 dark:text-white">
                    {formatPct(row.winRatePct)}
                    <span className="text-[10px] text-slate-400 font-normal ml-1">
                      ({row.wins}W/{row.losses}L)
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-600 dark:text-slate-300">
                    {row.avgHoldingDays.toFixed(1)}d
                  </td>
                  <td
                    className={`py-3 px-3 text-right font-mono font-semibold ${
                      row.avgNetRoiPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatPct(row.avgNetRoiPct, true)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-amber-700 dark:text-amber-400">
                    {formatPct(-row.maxDrawdownPct)}
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-mono font-bold ${
                      row.cumulativeNetPnl >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatInr(row.cumulativeNetPnl, true)}
                  </td>
                </tr>
              ))}
              {/* Combined Portfolio Total Row */}
              <tr className="bg-slate-50 dark:bg-slate-900/60 font-bold border-t-2 border-slate-200 dark:border-slate-700">
                <td className="py-3 px-4 text-slate-900 dark:text-white">
                  {overallMetrics.label} (Combined)
                </td>
                <td className="py-3 px-3 text-right font-mono text-slate-800 dark:text-slate-200">
                  {overallMetrics.totalScanned}
                </td>
                <td className="py-3 px-3 text-right font-mono">
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {overallMetrics.passedCount}
                  </span>
                  <span className="text-slate-400"> / </span>
                  <span className="text-slate-500">{overallMetrics.skippedCount}</span>
                </td>
                <td className="py-3 px-3 text-right font-mono text-slate-900 dark:text-white">
                  {formatPct(overallMetrics.winRatePct)}
                </td>
                <td className="py-3 px-3 text-right font-mono text-slate-800 dark:text-slate-200">
                  {overallMetrics.avgHoldingDays.toFixed(1)}d
                </td>
                <td className="py-3 px-3 text-right font-mono text-emerald-700 dark:text-emerald-400">
                  {formatPct(overallMetrics.avgNetRoiPct, true)}
                </td>
                <td className="py-3 px-3 text-right font-mono text-amber-700 dark:text-amber-400">
                  {formatPct(-overallMetrics.maxDrawdownPct)}
                </td>
                <td className="py-3 px-4 text-right font-mono text-emerald-700 dark:text-emerald-400">
                  {formatInr(overallMetrics.cumulativeNetPnl, true)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Gross-to-Net Tax Drag + Multi-Factor Filter Rejection Attribution */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Tax & Cost Drag Waterfall (5 cols) */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-amber-700 dark:text-amber-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Gross-to-Net Cost &amp; Tax Drag Waterfall
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                0.45% Statutory Cost/STT/DP/Slippage + 20.8% STCG Tax (FY 2026-27) across all PASS trades
              </p>
            </div>
          </div>

          <div className="space-y-2 text-xs tabular-nums">
            <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-600 dark:text-slate-400">Gross Winning Trades</span>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                {formatInr(overallMetrics.grossProfit, true)}
              </span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-600 dark:text-slate-400">Gross Losing Trades (Hard SL)</span>
              <span className="font-mono font-semibold text-red-700 dark:text-red-400">
                {formatInr(overallMetrics.grossLoss)}
              </span>
            </div>
            <div className="flex justify-between py-1.5 border-b border-slate-200 dark:border-slate-700 font-semibold">
              <span className="text-slate-900 dark:text-white">Total Gross P&amp;L</span>
              <span className="font-mono text-slate-900 dark:text-white">
                {formatInr(overallMetrics.grossPnl, true)}
              </span>
            </div>
            <div className="flex justify-between py-1.5 text-amber-700 dark:text-amber-400">
              <span>Less: Statutory Cost, STT, DP &amp; Slippage (0.45%)</span>
              <span className="font-mono">-{formatInr(overallMetrics.totalBrokerageSlippage)}</span>
            </div>
            <div className="flex justify-between py-1.5 text-red-700 dark:text-red-400">
              <span>Less: STCG Tax (20.8% on Positive Gains)</span>
              <span className="font-mono">-{formatInr(overallMetrics.totalStcgTax)}</span>
            </div>
            <div className="flex justify-between pt-2.5 border-t border-slate-200 dark:border-slate-700 text-sm font-bold">
              <span className="text-slate-900 dark:text-white">Net Realized Pocket Profit</span>
              <span className="font-mono text-emerald-700 dark:text-emerald-400">
                {formatInr(overallMetrics.cumulativeNetPnl, true)}
              </span>
            </div>
          </div>

          <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between text-xs tabular-nums">
            <span className="text-slate-600 dark:text-slate-400">
              Total Friction Drag: <strong className="font-mono text-slate-900 dark:text-white">{formatInr(totalTaxAndCostDrag)}</strong>
            </span>
            <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
              {retentionPct.toFixed(1)}% Kept
            </span>
          </div>
        </div>

        {/* Multi-Factor Filter Rejection Attribution (7 cols) */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-red-700 dark:text-red-400" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Multi-Factor Trap Rejection Attribution
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Kaunse Fundamental, Technical, Price Action, ya Event filter ne retail traps ko block kiya
                </p>
              </div>
            </div>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {overallMetrics.skippedCount} SKIP Trades Blocked
            </span>
          </div>

          {rejectionRows.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">
              No rejected trades in the current ledger.
            </p>
          ) : (
            <div className="space-y-2.5">
              {rejectionRows.map((row) => (
                <div key={row.tag} className="space-y-1">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {row.tag}
                      </span>
                      <span className="text-[10px] font-mono uppercase text-slate-400 dark:text-slate-500 shrink-0">
                        · {row.factor}
                      </span>
                    </div>
                    <span className="font-mono text-slate-700 dark:text-slate-300 tabular-nums shrink-0">
                      {row.count} flags ({row.sharePct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-blue-700 dark:bg-blue-500"
                      style={{ width: `${Math.min(100, Math.max(4, row.sharePct))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3. Calendar-Year Performance Breakdown (2021–2025 Audited) */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Calendar-Year Performance Breakdown (2021 – 2025 Audited)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Year-by-year consistency, holding duration, slippage/tax friction, and net pocket profit.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4 font-semibold">Year</th>
                <th className="py-2.5 px-3 font-semibold text-right">PASS / SKIP</th>
                <th className="py-2.5 px-3 font-semibold text-right">Win Rate</th>
                <th className="py-2.5 px-3 font-semibold text-right">Avg Hold</th>
                <th className="py-2.5 px-3 font-semibold text-right">Avg Net ROI</th>
                <th className="py-2.5 px-3 font-semibold text-right">Cost (0.45%)</th>
                <th className="py-2.5 px-3 font-semibold text-right">STCG (20.8%)</th>
                <th className="py-2.5 px-4 font-semibold text-right">Net P&amp;L (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
              {yearRows.map((row) => (
                <tr
                  key={row.year}
                  className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40 transition-colors"
                >
                  <td className="py-3 px-4 font-mono font-bold text-slate-900 dark:text-white">
                    {row.year}
                  </td>
                  <td className="py-3 px-3 text-right font-mono">
                    <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                      {row.passedCount}
                    </span>
                    <span className="text-slate-400"> / </span>
                    <span className="text-slate-500 dark:text-slate-400">{row.skippedCount}</span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900 dark:text-white">
                    {formatPct(row.winRatePct)}
                    <span className="text-[10px] text-slate-400 font-normal ml-1">
                      ({row.wins}W/{row.losses}L)
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-600 dark:text-slate-300">
                    {row.avgHoldingDays.toFixed(1)}d
                  </td>
                  <td
                    className={`py-3 px-3 text-right font-mono font-semibold ${
                      row.avgNetRoiPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatPct(row.avgNetRoiPct, true)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-amber-700 dark:text-amber-400">
                    -{formatInr(row.brokerageAndSlippage)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-red-700 dark:text-red-400">
                    -{formatInr(row.stcgTax)}
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-mono font-bold ${
                      row.netPnl >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatInr(row.netPnl, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
