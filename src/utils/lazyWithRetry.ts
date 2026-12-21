import React, { lazy } from 'react';

const CHUNK_RELOAD_TS_KEY = 'hd_auto_heal_reload_ts_v1';
const CHUNK_RELOAD_COOLDOWN_MS = 20_000;

export function isChunkLoadError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : String(error || '');
  const lower = msg.toLowerCase();
  return (
    lower.includes('chunkloaderror') ||
    lower.includes('loading chunk') ||
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed') ||
    lower.includes('error loading dynamically imported module')
  );
}

export function triggerGuardedChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_TS_KEY) || '0');
    if (Number.isFinite(last) && now - last < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_TS_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/**
 * Resilient React.lazy wrapper that retries transient dynamic import failures
 * (e.g., dev server restart or stale chunk hash after deploy) before React
 * permanently caches a rejected lazy slot, and falls back to a single guarded
 * page reload if the browser's module map is stale.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  maxAttempts = 3
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await importer();
      } catch (err) {
        lastError = err;
        if (!isChunkLoadError(err)) {
          throw err;
        }
        if (attempt < maxAttempts && typeof window !== 'undefined') {
          await sleep(attempt === 1 ? 400 : 1000);
        }
      }
    }

    if (isChunkLoadError(lastError) && triggerGuardedChunkReload()) {
      // Keep Suspense fallback visible while browser reloads cleanly
      return new Promise<{ default: T }>(() => {});
    }

    throw lastError;
  });
}
