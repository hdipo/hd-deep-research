import type { LockedMarketSession, LockedSystemCall } from '../types';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MARKET_OPEN_MIN = 9 * 60 + 15;
const MARKET_CLOSE_MIN = 15 * 60 + 30;
const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/**
 * Client-side feature flag for Long/Swing Health Guard V2 UI:
 * Defaults ON; set VITE_LOCKED_HEALTH_GUARD_V2=0 or 'false' to restore legacy UI behavior.
 */
export function isLockedHealthGuardV2UiEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const envVal = (import.meta as { env?: Record<string, string | undefined> })?.env
    ?.VITE_LOCKED_HEALTH_GUARD_V2;
  const raw = String(envVal ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false';
}

function toIsoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Resolves NSE market open/closed state for Swing/Long Term cards.
 * Prefers server-computed `marketSession` (which includes the full NSE holiday calendar)
 * and falls back to IST weekday/hours when rendering cached data before sync completes.
 */
export function resolveClientMarketSession(
  serverSession?: LockedMarketSession | null,
  nowUtcMs: number = Date.now()
): LockedMarketSession {
  if (serverSession && typeof serverSession.isOpen === 'boolean' && serverSession.statusLabel) {
    return serverSession;
  }

  const shifted = new Date(nowUtcMs + IST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dow = shifted.getUTCDay();
  const minutesOfDay = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  const isWeekday = dow >= 1 && dow <= 5;
  const isOpen = isWeekday && minutesOfDay >= MARKET_OPEN_MIN && minutesOfDay <= MARKET_CLOSE_MIN;

  if (isOpen) {
    return {
      isOpen: true,
      statusLabel: 'LIVE',
      sessionWord: 'Aaj',
      lastTradingDate: toIsoDate(year, month, day),
    };
  }

  // Determine the most recent completed weekday trading session in IST
  let cursor = new Date(Date.UTC(year, month - 1, day));
  if (!(isWeekday && minutesOfDay > MARKET_CLOSE_MIN)) {
    cursor = new Date(Date.UTC(year, month - 1, day - 1));
  }
  while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) {
    cursor = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() - 1)
    );
  }

  const lastDow = cursor.getUTCDay();
  const dayName = WEEKDAY_NAMES[lastDow] ?? 'Friday';
  const lastTradingDate = toIsoDate(
    cursor.getUTCFullYear(),
    cursor.getUTCMonth() + 1,
    cursor.getUTCDate()
  );

  return {
    isOpen: false,
    statusLabel: `${dayName} close`,
    sessionWord: 'Last session',
    lastTradingDate,
  };
}

/**
 * Replaces "Aaj" with "Last session" when the market is closed (feature-flagged).
 */
export function formatSessionCopy(
  text: string | undefined,
  isMarketOpen: boolean,
  flagEnabled?: boolean
): string | undefined {
  if (!text) return text;
  if (!isLockedHealthGuardV2UiEnabled(flagEnabled) || isMarketOpen) return text;
  return text.replace(/\bAaj\b/g, 'Last session').replace(/\baaj\b/g, 'last session');
}

export interface LockedCallCardGuardState {
  showHealthBanner: boolean;
  isWarningExit: boolean;
  disableBoughtButton: boolean;
  showEntryMatLeinTag: boolean;
  activeStatusBadgeLabel: string;
  livePriceHeading: string;
  modalPriceHeading: string;
}

/**
 * Computes Swing/Long Term card & modal UI guard state behind the V2 feature flag.
 * When flag is OFF, preserves 100% legacy behavior without deleting old flows.
 */
export function getLockedCallCardGuardState(
  call: Pick<LockedSystemCall, 'isClosed' | 'daysHeld' | 'healthStatus' | 'parameterWarning'>,
  marketSession: LockedMarketSession,
  flagEnabled?: boolean
): LockedCallCardGuardState {
  const v2On = isLockedHealthGuardV2UiEnabled(flagEnabled);

  if (!v2On) {
    const legacyShowBanner = Boolean(
      !call.isClosed && call.healthStatus && call.healthStatus !== 'INTACT' && call.parameterWarning
    );
    return {
      showHealthBanner: legacyShowBanner,
      isWarningExit: false,
      disableBoughtButton: false,
      showEntryMatLeinTag: false,
      activeStatusBadgeLabel: 'LIVE',
      livePriceHeading: call.isClosed ? 'Exit' : 'Live',
      modalPriceHeading: call.isClosed ? 'Exit Price' : 'Live Market Price',
    };
  }

  const isOldOpenCall = !call.isClosed && (call.daysHeld ?? 0) >= 1;
  const showHealthBanner = Boolean(
    isOldOpenCall && call.healthStatus && call.healthStatus !== 'INTACT' && call.parameterWarning
  );
  const isWarningExit = isOldOpenCall && call.healthStatus === 'DETERIORATED_WARN';

  return {
    showHealthBanner,
    isWarningExit,
    disableBoughtButton: isWarningExit,
    showEntryMatLeinTag: isWarningExit,
    activeStatusBadgeLabel: marketSession.isOpen ? 'LIVE' : marketSession.statusLabel,
    livePriceHeading: call.isClosed
      ? 'Exit'
      : marketSession.isOpen
        ? 'Live'
        : marketSession.statusLabel,
    modalPriceHeading: call.isClosed
      ? 'Exit Price'
      : marketSession.isOpen
        ? 'Live Market Price'
        : `${marketSession.statusLabel} Price`,
  };
}
