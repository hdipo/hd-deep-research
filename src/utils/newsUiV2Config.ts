import type { NewsIntradayCall, NewsIntradayStatus } from '../types';

/**
 * PART 8: UI V2 (flag UI_V2_ENABLED / VITE_UI_V2_ENABLED, pehle sirf News tab, sirf styling)
 *
 * Central styling configuration & semantic color mapping.
 * Rule 2: Default OFF (flag OFF = purana app).
 * Rule 8: All layout/typography/touch-target numbers in one config, never scattered.
 */

export const UI_V2_CONFIG = Object.freeze({
  MOBILE_MIN_WIDTH_PX: 360,
  MOBILE_MAX_WIDTH_PX: 412,
  MIN_TEXT_PX: 14,
  MIN_BUTTON_PX: 44,
  SCOPE_INITIAL: 'news' as const,
  APK_BANNER_DISMISS_LABEL: 'Dismiss APK banner',
});

export type UiV2SemanticColor = 'green' | 'red' | 'yellow' | 'blue';

export interface UiV2StatusStyle {
  label: string;
  semanticColor: UiV2SemanticColor;
  badgeClasses: string;
}

export function isUiV2Enabled(
  override?: boolean,
  env?: Record<string, string | undefined>
): boolean {
  if (typeof override === 'boolean') return override;
  if (env) {
    return env.VITE_UI_V2_ENABLED === 'true' || env.UI_V2_ENABLED === 'true';
  }
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  if (metaEnv && (metaEnv.VITE_UI_V2_ENABLED === 'true' || metaEnv.UI_V2_ENABLED === 'true')) {
    return true;
  }
  if (typeof process !== 'undefined' && process.env) {
    return process.env.VITE_UI_V2_ENABLED === 'true' || process.env.UI_V2_ENABLED === 'true';
  }
  return false;
}

/**
 * Semantic color mapping per PART 8 spec:
 * - green  (hara)  = hold / target (TRIGGERED, TARGET_HIT)
 * - red    (laal)  = SL / stop (SL_HIT, STOP FOR TODAY, SELL)
 * - yellow (peela) = watch (WATCHLIST, PENDING, MISSED_MOVE, NOT_TRIGGERED)
 * - blue   (neela) = info (CLOSED_1515, Entry, Details, Info)
 */
export function getNewsUiV2StatusStyle(status: NewsIntradayStatus): UiV2StatusStyle {
  switch (status) {
    case 'TARGET_HIT':
      return {
        label: 'TARGET HIT',
        semanticColor: 'green',
        badgeClasses:
          'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-slate-950',
      };
    case 'TRIGGERED':
      return {
        label: 'ACTIVE · HOLD',
        semanticColor: 'green',
        badgeClasses:
          'bg-emerald-100 text-emerald-900 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800',
      };
    case 'SL_HIT':
      return {
        label: 'SL HIT',
        semanticColor: 'red',
        badgeClasses:
          'bg-red-600 text-white dark:bg-red-500 dark:text-white',
      };
    case 'WATCHLIST':
      return {
        label: 'WATCH · 09:20',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-100 text-amber-950 border border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800',
      };
    case 'PENDING':
      return {
        label: 'SL-LIMIT 09:20',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-100 text-amber-950 border border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800',
      };
    case 'OUT_OF_RANGE':
      return {
        label: 'OUT OF RANGE',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'SL_TOUCHED_PRE_ENTRY':
      return {
        label: 'PRE-ENTRY SL',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'TARGET_TOUCHED_PRE_ENTRY':
      return {
        label: 'PRE-ENTRY TGT',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'CIRCUIT_AT_ENTRY':
      return {
        label: 'CIRCUIT SKIP',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'SKIPPED_CAP':
      return {
        label: 'SKIPPED CAP',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-slate-100 text-slate-800 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
      };
    case 'SKIPPED_KILL_SWITCH':
      return {
        label: 'KILL SWITCH',
        semanticColor: 'red',
        badgeClasses:
          'bg-red-100 text-red-900 border border-red-300 dark:bg-red-950/70 dark:text-red-200 dark:border-red-800',
      };
    case 'RR_FAILED_AT_ENTRY':
      return {
        label: 'R:R < 1.5 SKIP',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'DATA_MISSING_AT_ENTRY':
      return {
        label: 'DATA MISSING',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-slate-100 text-slate-700 border border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
    case 'MISSED_GAP_PAST_LIMIT':
      return {
        label: 'GAP PAST LIMIT',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'MISSED_MOVE':
      return {
        label: 'MISSED',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'NOT_TRIGGERED':
      return {
        label: 'NO ENTRY',
        semanticColor: 'yellow',
        badgeClasses:
          'bg-amber-50 text-amber-900 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
      };
    case 'CLOSED_1515':
    default:
      return {
        label: 'CLOSED 15:15',
        semanticColor: 'blue',
        badgeClasses:
          'bg-blue-100 text-blue-900 border border-blue-300 dark:bg-blue-950/70 dark:text-blue-200 dark:border-blue-800',
      };
  }
}

export function formatNewsCardLevelV2(
  call: Pick<NewsIntradayCall, 'status'>,
  value: number | null | undefined
): string {
  if (call.status === 'WATCHLIST') return '09:20';
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 'DATA NOT AVAILABLE';
  }
  return `₹${value.toLocaleString('en-IN', {
    minimumFractionDigits: value >= 1000 ? 0 : 2,
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  })}`;
}

export function formatNewsRankV2(call: Pick<NewsIntradayCall, 'status' | 'rank'>): string {
  if (call.status === 'WATCHLIST' || call.rank >= 999) return 'WL';
  return `#${call.rank}`;
}
