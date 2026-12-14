import React from 'react';
import { AlertTriangle, CheckCircle2, Eye, ShieldAlert } from 'lucide-react';
import type { HealthLabelHistoryEntryV2, HealthLabelV2 } from '../types';

export function isHealthLabelUiEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  return metaEnv?.VITE_HEALTH_LABEL_ENABLED !== 'false';
}

export function getHealthLabelVisualSpec(label: HealthLabelV2): {
  displayText: string;
  colorName: 'green' | 'yellow' | 'orange' | 'red';
  boxClasses: string;
  badgeClasses: string;
  blockEntry: boolean;
} {
  switch (label) {
    case 'EXIT_SUGGESTED':
      return {
        displayText: 'EXIT SUGGESTED',
        colorName: 'red',
        boxClasses:
          'bg-red-50 dark:bg-red-950/45 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200',
        badgeClasses: 'bg-red-600 text-white',
        blockEntry: true,
      };
    case 'WARNING':
      return {
        displayText: 'WARNING',
        colorName: 'orange',
        boxClasses:
          'bg-orange-50 dark:bg-orange-950/40 border-orange-300 dark:border-orange-800 text-orange-900 dark:text-orange-200',
        badgeClasses: 'bg-orange-600 text-white',
        blockEntry: true,
      };
    case 'WATCH':
      return {
        displayText: 'WATCH',
        colorName: 'yellow',
        boxClasses:
          'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200',
        badgeClasses: 'bg-amber-500 text-slate-950',
        blockEntry: false,
      };
    default:
      return {
        displayText: 'HOLD',
        colorName: 'green',
        boxClasses:
          'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200',
        badgeClasses: 'bg-emerald-600 text-white',
        blockEntry: false,
      };
  }
}

interface HealthLabelBadgeProps {
  label: HealthLabelV2;
  reason?: string;
  history?: HealthLabelHistoryEntryV2[];
  showHistory?: boolean;
}

export const HealthLabelBadge: React.FC<HealthLabelBadgeProps> = ({
  label,
  reason,
  history,
  showHistory = false,
}) => {
  const spec = getHealthLabelVisualSpec(label);
  const Icon =
    label === 'EXIT_SUGGESTED'
      ? ShieldAlert
      : label === 'WARNING'
        ? AlertTriangle
        : label === 'WATCH'
          ? Eye
          : CheckCircle2;

  return (
    <div className={`rounded-xl border px-3 py-2 text-[11px] leading-snug space-y-1 ${spec.boxClasses}`}>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-extrabold tracking-wide ${spec.badgeClasses}`}>
          <Icon className="w-3 h-3 shrink-0" />
          <span>{spec.displayText}</span>
        </span>
        {spec.blockEntry && (
          <span className="text-[10.5px] font-bold">Entry mat lein</span>
        )}
      </div>
      {reason && <p className="opacity-95 leading-snug">{reason}</p>}
      {showHistory && history && history.length > 0 && (
        <div className="pt-1 border-t border-current/15 flex flex-wrap items-center gap-1 text-[10px] opacity-85 tabular-nums">
          <span className="font-semibold">History:</span>
          {history.slice(-5).map((h) => (
            <span
              key={`${h.dateIso}-${h.recordedAt}`}
              className="rounded bg-white/60 dark:bg-black/25 px-1.5 py-0.5"
            >
              {h.dateIso.slice(5)}: {h.label.replace('_', ' ')}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
