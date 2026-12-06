import type { LockedCallSection, LockedDeskResponse, LockedSystemCall } from '../types';

const VAULT_STORAGE_PREFIX = 'hd_locked_vault_v1_';

/**
 * Client-side feature flag for PART 4 Sticky Live Calls (default OFF).
 */
export function isStickyLiveCallsUiEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  return metaEnv?.VITE_STICKY_LIVE_CALLS_ENABLED === 'true';
}

export function normalizeVaultSymbol(symbol: string): string {
  return String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '');
}

function vaultKey(section: LockedCallSection): string {
  return `${VAULT_STORAGE_PREFIX}${section}`;
}

export function loadLockedVault(section: LockedCallSection): LockedSystemCall[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(vaultKey(section));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is LockedSystemCall =>
        Boolean(c) &&
        typeof c === 'object' &&
        (c as LockedSystemCall).section === section &&
        typeof (c as LockedSystemCall).id === 'string' &&
        typeof (c as LockedSystemCall).symbol === 'string'
    );
  } catch {
    return [];
  }
}

export function saveLockedVault(section: LockedCallSection, calls: LockedSystemCall[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(vaultKey(section), JSON.stringify(calls.slice(0, 120)));
  } catch {
    // Ignore localStorage quota/private-mode errors
  }
}

function rankLiveCalls(calls: LockedSystemCall[]): LockedSystemCall[] {
  return [...calls]
    .sort((a, b) => {
      const accDiff = (b.accuracyScore ?? 0) - (a.accuracyScore ?? 0);
      if (accDiff !== 0) return accDiff;
      const ratingDiff = (b.hdRating ?? 0) - (a.hdRating ?? 0);
      if (ratingDiff !== 0) return ratingDiff;
      return (Date.parse(a.calledAt) || 0) - (Date.parse(b.calledAt) || 0);
    })
    .map((c, idx) => ({ ...c, rank: idx + 1 }));
}

export function mergeVaultSources(
  section: LockedCallSection,
  localVault: LockedSystemCall[],
  cloudCalls: LockedSystemCall[]
): LockedSystemCall[] {
  const bySymbol = new Map<string, LockedSystemCall>();
  const ingest = (call: LockedSystemCall) => {
    if (!call || call.section !== section) return;
    const sym = normalizeVaultSymbol(call.symbol);
    if (!sym) return;
    const existing = bySymbol.get(sym);
    if (!existing) {
      bySymbol.set(sym, call);
      return;
    }
    // Closed state always wins over active state (never resurrect a closed trade)
    if (call.isClosed && !existing.isClosed) {
      bySymbol.set(sym, call);
      return;
    }
    if (!call.isClosed && existing.isClosed) {
      return;
    }
    // Keep richer / more recently checked record while preserving earlier calledAt
    const existingChecked = Date.parse(existing.lastCheckedAt || existing.calledAt) || 0;
    const incomingChecked = Date.parse(call.lastCheckedAt || call.calledAt) || 0;
    if (incomingChecked > existingChecked) {
      bySymbol.set(sym, call);
    }
  };

  for (const c of localVault) ingest(c);
  for (const c of cloudCalls) ingest(c);
  return Array.from(bySymbol.values());
}

/**
 * Pure monotonic reconciler between a server response and the persistent client/cloud vault:
 * 1. If a server response is missing an active locked call that is NOT in server.closedCalls
 *    (e.g. after a stateless Cloud Run container cold start / scale-out), NEVER drop it from UI;
 *    keep it pinned in mergedDesk.liveCalls AND return it in missingActiveCalls so the client
 *    can immediately re-hydrate the server via POST /api/locked-calls/reconcile.
 * 2. If the server confirms a call is CLOSED (SL_HIT, TARGET_2_HIT, T1_CLOSED_PROFIT, EXPIRED),
 *    promote it cleanly to closed in the vault so it leaves Live Calls permanently.
 */
export function reconcileDeskWithVault(params: {
  serverDesk: LockedDeskResponse;
  vaultCalls: LockedSystemCall[];
  nowMs?: number;
}): {
  mergedDesk: LockedDeskResponse;
  missingActiveCalls: LockedSystemCall[];
  nextVaultCalls: LockedSystemCall[];
} {
  const { serverDesk, vaultCalls } = params;
  const nowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const section = serverDesk.section;

  const serverLiveBySym = new Map<string, LockedSystemCall>();
  for (const c of serverDesk.liveCalls || []) {
    if (c.section !== section) continue;
    const sym = normalizeVaultSymbol(c.symbol);
    if (sym && !serverLiveBySym.has(sym)) {
      serverLiveBySym.set(sym, c);
    }
  }

  const serverClosedBySym = new Map<string, LockedSystemCall>();
  for (const c of serverDesk.closedCalls || []) {
    if (c.section !== section) continue;
    const sym = normalizeVaultSymbol(c.symbol);
    if (sym && !serverClosedBySym.has(sym)) {
      serverClosedBySym.set(sym, c);
    }
  }

  const missingActiveCalls: LockedSystemCall[] = [];
  const preservedClosedCalls: LockedSystemCall[] = [];
  const seenVaultSyms = new Set<string>();

  for (const vc of vaultCalls) {
    if (!vc || vc.section !== section) continue;
    const sym = normalizeVaultSymbol(vc.symbol);
    if (!sym || seenVaultSyms.has(sym)) continue;
    seenVaultSyms.add(sym);

    if (serverClosedBySym.has(sym)) {
      // Server confirmed genuine close — never resurrect
      continue;
    }
    if (serverLiveBySym.has(sym)) {
      // Server already has fresh live copy
      continue;
    }

    if (vc.isClosed) {
      const retentionMs = vc.retentionUntil ? Date.parse(vc.retentionUntil) : NaN;
      if (!Number.isFinite(retentionMs) || nowMs < retentionMs) {
        preservedClosedCalls.push(vc);
      }
      continue;
    }

    // Active locked call missing from BOTH server.liveCalls AND server.closedCalls!
    // Never silently drop an active trade mid-way — keep pinned & queue server reconciliation.
    missingActiveCalls.push(vc);
  }

  const mergedLive = rankLiveCalls([...Array.from(serverLiveBySym.values()), ...missingActiveCalls]);
  const mergedClosed = [...Array.from(serverClosedBySym.values()), ...preservedClosedCalls].sort(
    (a, b) => Date.parse(b.closedAt || b.calledAt) - Date.parse(a.closedAt || a.calledAt)
  );

  const winsCount = mergedClosed.filter(
    (c) => c.status !== 'MANUAL_EXIT' && c.outcome === 'WIN'
  ).length;
  const lossesCount = mergedClosed.filter(
    (c) => c.status !== 'MANUAL_EXIT' && c.outcome === 'LOSS'
  ).length;
  const decidedCount = winsCount + lossesCount;
  const winRatePct =
    decidedCount > 0 ? Math.round((winsCount / decidedCount) * 10000) / 100 : null;
  const deterioratedCount = mergedLive.filter(
    (c) => c.healthStatus === 'DETERIORATED_WARN' || c.healthStatus === 'CAUTION_WATCH'
  ).length;

  const openOnlyLive = mergedLive.filter((c) => !c.isClosed);

  const mergedDesk: LockedDeskResponse = {
    ...serverDesk,
    liveCalls: openOnlyLive,
    closedCalls: mergedClosed,
    summary: {
      ...serverDesk.summary,
      liveCount: openOnlyLive.length,
      closedCount: mergedClosed.length,
      winsCount,
      lossesCount,
      t2HitCount: mergedClosed.filter((c) => c.status === 'TARGET_2_HIT').length,
      t1BookedCount: mergedClosed.filter((c) => c.status === 'T1_CLOSED_PROFIT').length,
      slHitCount: mergedClosed.filter((c) => c.status === 'SL_HIT').length,
      winRatePct,
      deterioratedCount,
    },
  };

  const nextVaultCalls = [...openOnlyLive, ...mergedClosed];
  return { mergedDesk, missingActiveCalls, nextVaultCalls };
}

