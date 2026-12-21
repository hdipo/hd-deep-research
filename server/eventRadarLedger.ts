import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './safeJsonStore.ts';
import type { ClosedSavedEventLedgerEntry } from '../src/events/radarTypes.ts';

function mergeLedgerEntries(
  localEntries: ClosedSavedEventLedgerEntry[],
  remoteEntries: ClosedSavedEventLedgerEntry[]
): ClosedSavedEventLedgerEntry[] {
  const byId = new Map<string, ClosedSavedEventLedgerEntry>();
  const apply = (entry: ClosedSavedEventLedgerEntry) => {
    if (!entry || !entry.id || !entry.itemSnapshot?.record) return;
    const prev = byId.get(entry.id);
    if (!prev) {
      byId.set(entry.id, entry);
      return;
    }
    if (entry.status === 'EXITED' && prev.status !== 'EXITED') {
      byId.set(entry.id, {
        ...entry,
        savedAt: prev.savedAt || entry.savedAt,
      });
      return;
    }
    if (prev.status === 'EXITED' && entry.status !== 'EXITED') {
      return;
    }
    const prevMs = Date.parse(prev.updatedAt || prev.savedAt || '') || 0;
    const nextMs = Date.parse(entry.updatedAt || entry.savedAt || '') || 0;
    if (nextMs >= prevMs) {
      byId.set(entry.id, {
        ...entry,
        savedAt: prev.savedAt || entry.savedAt,
      });
    }
  };

  for (const e of remoteEntries) apply(e);
  for (const e of localEntries) apply(e);

  return Array.from(byId.values()).sort((a, b) => {
    const aKey = a.exitDate || a.updatedAt || a.savedAt || '';
    const bKey = b.exitDate || b.updatedAt || b.savedAt || '';
    return bKey.localeCompare(aKey);
  });
}

const DEFAULT_EVENT_RADAR_LEDGER_PATH = path.resolve(
  process.cwd(),
  'data',
  'event-radar-ledger.json'
);

export interface PersistedEventRadarLedgerFile {
  version: 1;
  updatedAt: string;
  entries: ClosedSavedEventLedgerEntry[];
}

function sanitizeLedgerEntry(raw: unknown): ClosedSavedEventLedgerEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Partial<ClosedSavedEventLedgerEntry>;
  if (typeof e.id !== 'string' || !e.id.trim()) return null;
  if (typeof e.symbol !== 'string' || !e.symbol.trim()) return null;
  if (!e.itemSnapshot || typeof e.itemSnapshot !== 'object' || !e.itemSnapshot.record) return null;

  const entryPrice = Number(e.entryPrice);
  const netPnlInr = Number(e.netPnlInr);
  const netPnlPct = Number(e.netPnlPct);
  const quantity = Math.max(1, Math.floor(Number(e.quantity) || 1));

  return {
    id: e.id.trim().slice(0, 120),
    symbol: e.symbol.trim().toUpperCase().slice(0, 32),
    stockName: String(e.stockName || e.symbol).trim().slice(0, 120),
    exchange: e.exchange === 'BSE' ? 'BSE' : 'NSE',
    eventType:
      e.eventType === 'BUYBACK' || e.eventType === 'SPLIT' || e.eventType === 'BONUS'
        ? e.eventType
        : e.itemSnapshot.record.eventType,
    recordOrExDate: String(e.recordOrExDate || e.itemSnapshot.record.recordOrExDate || '').slice(
      0,
      20
    ),
    tMinus1ExitDate: String(e.tMinus1ExitDate || e.itemSnapshot.record.tMinus1ExitDate || '').slice(
      0,
      20
    ),
    status: e.status === 'EXITED' ? 'EXITED' : 'SAVED_ACTIVE',
    entryPrice: Number.isFinite(entryPrice) && entryPrice > 0 ? Math.round(entryPrice * 100) / 100 : 0,
    entryDate: String(e.entryDate || '').slice(0, 20),
    quantity,
    targetPrice:
      typeof e.targetPrice === 'number' && Number.isFinite(e.targetPrice)
        ? Math.round(e.targetPrice * 100) / 100
        : 0,
    stopLossPrice:
      typeof e.stopLossPrice === 'number' && Number.isFinite(e.stopLossPrice)
        ? Math.round(e.stopLossPrice * 100) / 100
        : 0,
    exitPrice:
      typeof e.exitPrice === 'number' && Number.isFinite(e.exitPrice)
        ? Math.round(e.exitPrice * 100) / 100
        : null,
    exitDate: typeof e.exitDate === 'string' ? e.exitDate.slice(0, 20) : null,
    exitReason: String(e.exitReason || 'Saved Setup').slice(0, 180),
    netPnlInr: Number.isFinite(netPnlInr) ? Math.round(netPnlInr * 100) / 100 : 0,
    netPnlPct: Number.isFinite(netPnlPct) ? Math.round(netPnlPct * 100) / 100 : 0,
    latestCmp:
      typeof e.latestCmp === 'number' && Number.isFinite(e.latestCmp)
        ? Math.round(e.latestCmp * 100) / 100
        : undefined,
    latestCmpUpdatedAt:
      typeof e.latestCmpUpdatedAt === 'string' ? e.latestCmpUpdatedAt.slice(0, 40) : undefined,
    savedAt: typeof e.savedAt === 'string' && e.savedAt ? e.savedAt : new Date().toISOString(),
    updatedAt: typeof e.updatedAt === 'string' && e.updatedAt ? e.updatedAt : new Date().toISOString(),
    itemSnapshot: e.itemSnapshot,
  };
}

export function readEventRadarLedger(
  filePath: string = DEFAULT_EVENT_RADAR_LEDGER_PATH
): PersistedEventRadarLedgerFile {
  const fallback: PersistedEventRadarLedgerFile = {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    entries: [],
  };
  const parsed = readJsonSafe<Partial<PersistedEventRadarLedgerFile>>(filePath, fallback);
  const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
  const cleanEntries = rawEntries
    .map(sanitizeLedgerEntry)
    .filter((x): x is ClosedSavedEventLedgerEntry => Boolean(x));

  return {
    version: 1,
    updatedAt:
      typeof parsed.updatedAt === 'string' && parsed.updatedAt
        ? parsed.updatedAt
        : fallback.updatedAt,
    entries: cleanEntries,
  };
}

export async function upsertEventRadarLedgerEntry(
  rawEntry: unknown,
  filePath: string = DEFAULT_EVENT_RADAR_LEDGER_PATH
): Promise<PersistedEventRadarLedgerFile> {
  const clean = sanitizeLedgerEntry(rawEntry);
  if (!clean) {
    throw new Error('Invalid Event Radar ledger entry.');
  }
  const current = readEventRadarLedger(filePath);
  const merged = mergeLedgerEntries([clean], current.entries).slice(0, 500);
  const next: PersistedEventRadarLedgerFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: merged,
  };
  await writeJsonAtomic(filePath, next);
  return next;
}

export async function syncEventRadarLedgerEntries(
  rawIncoming: unknown[],
  filePath: string = DEFAULT_EVENT_RADAR_LEDGER_PATH
): Promise<PersistedEventRadarLedgerFile> {
  const incomingClean = rawIncoming
    .slice(0, 500)
    .map(sanitizeLedgerEntry)
    .filter((x): x is ClosedSavedEventLedgerEntry => Boolean(x));
  const current = readEventRadarLedger(filePath);
  const merged = mergeLedgerEntries(incomingClean, current.entries).slice(0, 500);
  const next: PersistedEventRadarLedgerFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: merged,
  };
  await writeJsonAtomic(filePath, next);
  return next;
}

export async function deleteEventRadarLedgerEntry(
  id: string,
  filePath: string = DEFAULT_EVENT_RADAR_LEDGER_PATH
): Promise<PersistedEventRadarLedgerFile> {
  const targetId = String(id || '').trim();
  const current = readEventRadarLedger(filePath);
  const filtered = current.entries.filter((e) => e.id !== targetId);
  const next: PersistedEventRadarLedgerFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: filtered,
  };
  await writeJsonAtomic(filePath, next);
  return next;
}
