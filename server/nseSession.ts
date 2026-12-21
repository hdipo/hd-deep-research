import { canAttemptSourceRequest, trackedFetch } from './sourceHealthTracker.ts';

const DEFAULT_NSE_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const NSE_COOKIE_TTL_MS = 4 * 60_000; // 4 minutes
const NSE_AKAMAI_BLOCK_COOLDOWN_MS = 15 * 60_000; // 15 minutes cooldown after Akamai 401/403

let cachedCookie: { cookie: string; expiresAtMs: number } | null = null;
let akamaiBlockedUntilMs = 0;
let inFlightCookiePromise: Promise<string> | null = null;

export interface NseRequestOptions {
  timeoutMs?: number;
  userAgent?: string;
  headers?: Record<string, string>;
  nowMs?: number;
}

export function isNseAkamaiBlocked(nowMs: number = Date.now()): boolean {
  return akamaiBlockedUntilMs > nowMs;
}

export function getNseSessionStatus(nowMs: number = Date.now()): {
  hasCookie: boolean;
  akamaiBlocked: boolean;
  akamaiBlockedRemainingSec: number;
} {
  const blocked = akamaiBlockedUntilMs > nowMs;
  return {
    hasCookie: Boolean(cachedCookie && cachedCookie.expiresAtMs > nowMs),
    akamaiBlocked: blocked,
    akamaiBlockedRemainingSec: blocked ? Math.max(0, Math.ceil((akamaiBlockedUntilMs - nowMs) / 1000)) : 0,
  };
}

export function markNseAkamaiBlocked(nowMs: number = Date.now()): void {
  cachedCookie = null;
  akamaiBlockedUntilMs = Math.max(akamaiBlockedUntilMs, nowMs + NSE_AKAMAI_BLOCK_COOLDOWN_MS);
}

export function resetNseSessionForTest(): void {
  cachedCookie = null;
  akamaiBlockedUntilMs = 0;
  inFlightCookiePromise = null;
}

/**
 * Acquires a shared NSE session cookie from https://www.nseindia.com/ with:
 * - Single-flight deduplication across concurrent modules
 * - Strict `home.ok` verification (ignores Akamai `AKA_A2=A` cookies on HTTP 403/401 responses)
 * - 15-minute shared Akamai cooldown so datacenter IPs do not hammer NSE with repeated 403s
 */
export async function getNseSessionCookie(options: NseRequestOptions = {}): Promise<string> {
  const nowMs = options.nowMs ?? Date.now();

  if (akamaiBlockedUntilMs > nowMs) {
    return '';
  }
  if (cachedCookie && cachedCookie.expiresAtMs > nowMs) {
    return cachedCookie.cookie;
  }
  if (!canAttemptSourceRequest('nse', nowMs)) {
    return '';
  }
  if (inFlightCookiePromise) {
    return inFlightCookiePromise;
  }

  const ua = options.userAgent || DEFAULT_NSE_BROWSER_UA;
  const timeoutMs = Math.max(1000, Math.min(8000, options.timeoutMs ?? 3000));

  inFlightCookiePromise = (async () => {
    try {
      const home = await trackedFetch(
        'nse',
        'https://www.nseindia.com/',
        {
          headers: {
            'User-Agent': ua,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-IN,en;q=0.9',
            ...options.headers,
          },
        },
        { timeoutMs }
      );

      if (!home || !home.ok) {
        if (home && (home.status === 401 || home.status === 403)) {
          // Akamai WAF often attaches AKA_A2=A Set-Cookie even on HTTP 403 blocks — never treat it as valid
          markNseAkamaiBlocked(Date.now());
        }
        return '';
      }

      const rawCookies =
        typeof home.headers.getSetCookie === 'function' ? home.headers.getSetCookie() : [];
      const cookie = rawCookies
        .map((c) => c.split(';')[0]?.trim() || '')
        .filter(Boolean)
        .join('; ');

      if (!cookie) {
        return '';
      }

      cachedCookie = { cookie, expiresAtMs: Date.now() + NSE_COOKIE_TTL_MS };
      akamaiBlockedUntilMs = 0;
      return cookie;
    } catch {
      return '';
    } finally {
      inFlightCookiePromise = null;
    }
  })();

  return inFlightCookiePromise;
}

/**
 * Fetches an NSE JSON endpoint only if a valid 2xx NSE homepage session cookie was obtained.
 * Never fires follow-up `/api/*` requests when NSE homepage returned 403/401 or circuit is OPEN.
 */
export async function fetchNseJson<T>(
  url: string,
  options: NseRequestOptions = {}
): Promise<T | null> {
  const nowMs = options.nowMs ?? Date.now();
  if (akamaiBlockedUntilMs > nowMs || !canAttemptSourceRequest('nse', nowMs)) {
    return null;
  }

  const timeoutMs = Math.max(1500, options.timeoutMs ?? 4500);
  const cookie = await getNseSessionCookie({
    timeoutMs: Math.min(3000, timeoutMs),
    userAgent: options.userAgent,
  });
  if (!cookie) {
    return null;
  }

  const ua = options.userAgent || DEFAULT_NSE_BROWSER_UA;
  try {
    const res = await trackedFetch(
      'nse',
      url,
      {
        headers: {
          'User-Agent': ua,
          Accept: 'application/json,text/plain,*/*',
          'Accept-Language': 'en-IN,en;q=0.9',
          Referer: 'https://www.nseindia.com/',
          ...options.headers,
          Cookie: cookie,
        },
      },
      { timeoutMs }
    );

    if (!res || !res.ok) {
      if (res && (res.status === 401 || res.status === 403)) {
        markNseAkamaiBlocked(Date.now());
      }
      return null;
    }

    return (await res.json()) as T;
  } catch {
    return null;
  }
}
