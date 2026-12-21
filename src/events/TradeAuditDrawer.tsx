import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  HelpCircle,
  ShieldAlert,
  ShieldCheck,
  Target,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { EvaluatedEventTrade } from './types';
import {
  buildEventV2DecisionJson,
  eventTypeLabel,
  formatInr,
  formatPct,
  formatPrice,
} from './engine';

interface TradeAuditDrawerProps {
  trade: EvaluatedEventTrade | null;
  onClose: () => void;
  onDeleteCustom?: (id: string) => void;
}

export const TradeAuditDrawer: React.FC<TradeAuditDrawerProps> = ({
  trade,
  onClose,
  onDeleteCustom,
}) => {
  const [showJson, setShowJson] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const v2Json = useMemo(() => (trade ? buildEventV2DecisionJson(trade) : null), [trade]);

  if (!trade) return null;

  const { record } = trade;
  const isPass = trade.status === 'PASS';
  const isPending = trade.status === 'PENDING_VERIFICATION';
  const isPreWatch = trade.status === 'PRE_WATCHLIST';
  const passedCount = trade.rules.filter((r) => r.passed).length;

  const statusTone = isPass
    ? 'text-emerald-700 dark:text-emerald-400'
    : isPending || isPreWatch
      ? 'text-amber-700 dark:text-amber-400'
      : 'text-red-700 dark:text-red-400';

  const handleCopyJson = async () => {
    if (!v2Json) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(v2Json, null, 2));
      setCopiedJson(true);
      window.setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      // ignore clipboard errors in restricted iframes
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 md:backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Trade Audit Drawer for ${record.stockName}`}
    >
      <div
        className="w-full max-w-xl h-full overflow-y-auto bg-white dark:bg-[#131A26] border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 bg-white dark:bg-[#131A26] md:bg-white/95 md:dark:bg-[#131A26]/95 md:backdrop-blur border-b border-slate-200 dark:border-slate-800 px-5 py-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                {record.symbol}
              </span>
              <span aria-hidden="true">·</span>
              <span>{record.exchange}</span>
              <span aria-hidden="true">·</span>
              <span>{eventTypeLabel(record.eventType)}</span>
              <span aria-hidden="true">·</span>
              <span className={`font-mono font-bold ${statusTone}`}>
                {trade.status}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-600 dark:text-slate-300">
                Score {trade.aiConvictionScore}/100
              </span>
            </div>
            <h3 className="text-lg font-display font-bold text-slate-900 dark:text-white mt-0.5 truncate">
              {record.stockName}
            </h3>
            {record.notes && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {record.notes}
              </p>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {record.isCustom && onDeleteCustom && (
              <button
                type="button"
                onClick={() => {
                  onDeleteCustom(record.id);
                  onClose();
                }}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                title="Delete custom saved trade"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close trade audit drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 flex-1">
          {/* 1. Outcome Summary Banner */}
          <div
            className={`rounded-xl border p-4 flex items-center justify-between gap-3 ${
              isPass
                ? trade.netPnl >= 0
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20'
                  : 'border-red-200 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/20'
                : isPending || isPreWatch
                  ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {isPass ? (
                <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
              ) : isPending || isPreWatch ? (
                <HelpCircle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-red-700 dark:text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 dark:text-white">
                  {isPass
                    ? trade.exitLabel
                    : isPreWatch
                      ? 'Pre-Watchlist (Board Approval / Record Date Pending — Fresh Buy Blocked)'
                      : isPending
                        ? 'Pending Verification (All-India V2 Gate: Verify Missing Data Before Buy)'
                        : 'Blocked by V2 7-Filter Risk Audit (0 Capital Risked)'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                  {passedCount}/{trade.rules.length} Rules Passed · Announce {record.announceDate || 'Date N/A'}
                  {trade.bearishRegimeHalved ? ' · Bearish Regime (-50% Size)' : ''}
                </div>
              </div>
            </div>
            <div className="text-right tabular-nums shrink-0">
              <div
                className={`text-base font-mono font-bold ${
                  !isPass
                    ? isPending || isPreWatch
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-500 dark:text-slate-400'
                    : trade.netPnl >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-700 dark:text-red-400'
                }`}
              >
                {isPass
                  ? formatInr(trade.netPnl, true)
                  : isPreWatch
                    ? 'PRE-WATCH'
                    : isPending
                      ? 'VERIFY'
                      : 'SKIPPED'}
              </div>
              {isPass && (
                <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
                  Net ROI {formatPct(trade.netRoiPct, true)}
                </div>
              )}
            </div>
          </div>

          {/* Unverified Fields Alert */}
          {trade.missingUnverifiedFields.length > 0 && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <span className="font-semibold">Missing / Unverified All-India V2 Metrics: </span>
                {trade.missingUnverifiedFields.join(', ')}
              </div>
            </div>
          )}

          {/* SEBI Auto-Trim Red Warning */}
          {trade.sebiLimitWarning && (
            <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 p-3.5 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="text-xs text-red-800 dark:text-red-300 leading-relaxed">
                <span className="font-semibold">SEBI ₹2L Retail Limit Warning: </span>
                {trade.sebiLimitWarning}
              </div>
            </div>
          )}

          {/* 2. Exact Buy-to-Sell Execution Timeline & Risk Levels */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-4 space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
              Exact Buy-to-Sell Execution Plan
            </h4>
            <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <Calendar className="w-3 h-3" /> Buy Date &amp; Entry
                </div>
                <div className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                  {record.buyDate} @ {formatPrice(record.entryPrice)}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {trade.buyDateTimeLabel.replace(`${record.buyDate} · `, '')}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Sell Date (T-1) &amp; Hold
                </div>
                <div className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                  {record.tMinus1ExitDate} · {trade.holdingCalendarDays} Days
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Ex/Record Date: {record.recordOrExDate}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Hard Stop Loss (-{trade.stopLossPct}%)
                </div>
                <div className="font-mono font-semibold text-red-700 dark:text-red-400 mt-0.5">
                  {formatPrice(trade.stopLossPrice)} (Max Risk -{formatInr(trade.maxRiskInr)})
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <Target className="w-3 h-3" /> Target Price ({formatPct(trade.targetPct, true)})
                </div>
                <div className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                  {formatPrice(trade.targetPrice)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Position Size &amp; Capital
                </div>
                <div className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                  {trade.quantity} Qty · {formatInr(trade.investedAmount)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Effective Exit Price
                </div>
                <div className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                  {isPass ? formatPrice(trade.effectiveExitPrice) : '—'}
                </div>
              </div>
            </div>

            {record.eventType === 'BUYBACK' && (
              <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 gap-3 text-xs tabular-nums">
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    95% Open-Market Target
                  </div>
                  <div className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatPrice(trade.buybackTarget95Price ?? 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Unaccepted Shares Breakeven
                  </div>
                  <div className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                    {formatPrice(trade.unacceptedBreakevenPrice ?? 0)} ({trade.acceptedShares ?? 0} acc / {trade.unacceptedShares ?? 0} rem)
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 3. Gross-to-Net Pocket Profit Waterfall (FY 2026-27) */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] p-4 space-y-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
              Gross-to-Net Pocket Profit Waterfall (FY 2026-27)
            </h4>
            <div className="space-y-1.5 text-xs tabular-nums">
              <div className="flex justify-between text-slate-600 dark:text-slate-300">
                <span>Capital Deployed ({trade.quantity} shares)</span>
                <span className="font-mono">{formatInr(trade.investedAmount)}</span>
              </div>
              <div className="flex justify-between text-slate-600 dark:text-slate-300">
                <span>Gross Exit Proceeds</span>
                <span className="font-mono">{isPass ? formatInr(trade.grossProceeds) : '—'}</span>
              </div>
              <div className="flex justify-between font-medium text-slate-900 dark:text-white pt-1 border-t border-slate-100 dark:border-slate-800">
                <span>Gross P&amp;L ({formatPct(trade.grossRoiPct, true)})</span>
                <span className="font-mono">{isPass ? formatInr(trade.grossPnl, true) : '₹0'}</span>
              </div>
              <div className="flex justify-between text-amber-700 dark:text-amber-400">
                <span>Less: Statutory Cost, STT, DP &amp; Slippage (0.45%)</span>
                <span className="font-mono">-{formatInr(trade.brokerageAndSlippage)}</span>
              </div>
              <div className="flex justify-between text-red-700 dark:text-red-400">
                <span>Less: STCG Tax + 4% Cess (20.8% on Positive Net Gain)</span>
                <span className="font-mono">-{formatInr(trade.stcgTax)}</span>
              </div>
              <div className="flex justify-between text-sm font-bold pt-2 border-t border-slate-200 dark:border-slate-800">
                <span className="text-slate-900 dark:text-white">Final Net Pocket Profit</span>
                <span
                  className={`font-mono ${
                    !isPass
                      ? 'text-slate-500'
                      : trade.netPnl >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  {isPass
                    ? `${formatInr(trade.netPnl, true)} (${formatPct(trade.netRoiPct, true)})`
                    : `₹0 (${trade.status})`}
                </span>
              </div>
            </div>
          </div>

          {/* 4. Rule-by-Rule Multi-Factor Checklist (V2 7-Universal + Strategy) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                FY 2026-27 Safety Gate &amp; Strategy Audit
              </h4>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {passedCount}/{trade.rules.length} PASS
              </span>
            </div>

            <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              {trade.rules.map((rule) => (
                <div
                  key={rule.id}
                  className="px-3.5 py-2.5 bg-white dark:bg-[#0B0F17] flex items-start justify-between gap-3"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    {rule.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    ) : rule.unverified ? (
                      <HelpCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-1.5 text-xs">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {rule.label}
                        </span>
                        <span className="text-[10px] font-mono uppercase text-slate-400 dark:text-slate-500">
                          · {rule.factor}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        Required: {rule.required} · Actual:{' '}
                        <span className="font-mono text-slate-700 dark:text-slate-300">
                          {rule.actual}
                        </span>
                      </div>
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-mono font-bold uppercase shrink-0 mt-0.5 ${
                      rule.passed
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : rule.unverified
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {rule.passed ? 'PASS' : rule.unverified ? 'VERIFY' : 'FAIL'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 5. V2 Strict JSON Decision Payload */}
          {v2Json && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17] overflow-hidden">
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowJson((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200"
                >
                  <Code2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>{showJson ? 'Hide V2 Strict JSON' : 'Show V2 Strict JSON Decision'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyJson()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131A26] text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30"
                >
                  {copiedJson ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedJson ? 'Copied' : 'Copy JSON'}</span>
                </button>
              </div>
              {showJson && (
                <pre className="px-3.5 pb-3.5 pt-1 text-[11px] font-mono text-slate-700 dark:text-slate-300 overflow-x-auto max-h-80 border-t border-slate-200 dark:border-slate-800">
                  {JSON.stringify(v2Json, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
