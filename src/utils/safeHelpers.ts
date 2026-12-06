/**
 * Shared IST date, safe external URL, and NSE/BSE symbol normalization helpers.
 * Pure browser-safe utilities with zero external dependencies.
 */

const IST_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Returns YYYY-MM-DD in Asia/Kolkata (IST) instead of UTC.
 * Prevents off-by-one-day dates between 00:00 and 05:29 IST.
 */
export function getIstDateIso(date: Date = new Date()): string {
  return IST_DATE_FORMATTER.format(date);
}

/**
 * Validates that an external URL uses http: or https: protocol.
 * Rejects javascript:, data:, vbscript:, file:, or malformed URLs.
 */
export function toSafeHttpUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Normalizes Indian stock ticker symbols by trimming, uppercasing,
 * and stripping common Yahoo/exchange suffixes (.NS, .BO).
 */
export function normalizeExchangeSymbol(sym?: string | null): string {
  if (!sym || typeof sym !== 'string') return '';
  return sym.trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
}
