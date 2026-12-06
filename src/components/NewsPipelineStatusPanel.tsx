import React from 'react';
import { Activity, AlertTriangle, CheckCircle2, KeyRound, ShieldAlert } from 'lucide-react';
import type { NewsPipelineStatusSnapshot } from '../types';

interface NewsPipelineStatusPanelProps {
  status?: NewsPipelineStatusSnapshot;
}

function formatFunnelValue(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : 'DATA NOT AVAILABLE';
}

/**
 * PART 1c — PIPELINE STATUS panel (strictly behind VITE_PIPELINE_STATUS_PANEL_ENABLED, default OFF).
 * Displays real scheduler telemetry, funnel progression, top reject reasons, and CRON_SECRET presence (never the value).
 */
export const NewsPipelineStatusPanel: React.FC<NewsPipelineStatusPanelProps> = ({ status }) => {
  if (!status) {
    return (
      <section
        aria-label="Pipeline Status"
        className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3.5 py-3 text-xs text-slate-600 dark:text-slate-300"
      >
        <div className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
          <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>PIPELINE STATUS</span>
        </div>
        <p className="mt-1 text-slate-500 dark:text-slate-400">DATA NOT AVAILABLE</p>
      </section>
    );
  }

  const schedulerOk = status.schedulerStatus === 'OK';
  const funnelSteps: Array<{ label: string; value: number | null }> = [
    { label: 'Fetched', value: status.funnel.fetched },
    { label: 'Verified', value: status.funnel.verified },
    { label: 'Score >= 6', value: status.funnel.scorePassed },
    { label: 'Priced-in', value: status.funnel.pricedInPassed },
    { label: 'Liquidity', value: status.funnel.liquidityPassed },
    { label: 'WATCHLIST', value: status.funnel.watchlist },
  ];

  return (
    <section
      aria-label="Pipeline Status"
      className="rounded-xl bg-slate-50 dark:bg-[#0B0F17] border border-slate-200/80 dark:border-slate-800 px-3.5 py-3 space-y-2.5 text-xs text-slate-700 dark:text-slate-200"
    >
      {/* Header Row: Title + Scheduler Status + CRON_SECRET Status */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white tracking-tight">
          <Activity className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>PIPELINE STATUS</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold border ${
              schedulerOk
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                : 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800'
            }`}
          >
            {schedulerOk ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>Scheduler: {status.schedulerStatus}</span>
          </span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold border ${
              status.cronSecretConfigured
                ? 'bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
                : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-800'
            }`}
          >
            <KeyRound className="w-3 h-3 shrink-0" />
            <span>CRON_SECRET: {status.cronSecretConfigured ? 'set' : 'not set'}</span>
          </span>
        </div>
      </div>

      {/* Meta Row: Last Ingest + Fetched Count */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums border-t border-slate-200/70 dark:border-slate-800 pt-2">
        <div>
          <span className="font-semibold text-slate-800 dark:text-slate-100">Last ingest: </span>
          <span>{status.lastIngestAtIst ?? 'DATA NOT AVAILABLE'}</span>
          {typeof status.minutesSinceLastIngest === 'number' && (
            <span className="text-slate-500 dark:text-slate-400">
              {' '}
              ({status.minutesSinceLastIngest}m ago · stale &ge; {status.schedulerStaleThresholdMin}m)
            </span>
          )}
        </div>
        <div>
          <span className="font-semibold text-slate-800 dark:text-slate-100">News fetched: </span>
          <span className="font-mono font-semibold">{formatFunnelValue(status.newsFetchedCount)}</span>
        </div>
      </div>

      {/* Funnel Row: Fetched > Verified > Score >= 6 > Priced-in > Liquidity > WATCHLIST */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
        {funnelSteps.map((step, idx) => (
          <React.Fragment key={step.label}>
            <div className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">{step.label}</span>
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                {formatFunnelValue(step.value)}
              </span>
            </div>
            {idx < funnelSteps.length - 1 && (
              <span className="text-slate-400 dark:text-slate-600 font-bold" aria-hidden="true">
                &gt;
              </span>
            )}
          </React.Fragment>
        ))}
      </div>

      {/* Top Reject Reasons */}
      <div className="border-t border-slate-200/70 dark:border-slate-800 pt-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 dark:text-slate-200 mb-1">
          <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span>Top reject kaaran</span>
        </div>
        {status.topRejectReasons.length === 0 ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">DATA NOT AVAILABLE</p>
        ) : (
          <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
            {status.topRejectReasons.map((item) => (
              <li key={item.reason} className="flex items-center justify-between gap-2">
                <span className="truncate">{item.reason}</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-100 shrink-0 tabular-nums">
                  {item.count}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
