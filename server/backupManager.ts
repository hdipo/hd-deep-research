import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reloadNewsStoreV3FromDisk } from './newsCallsStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', 'data');

// Strictly allowlisted non-secret data files. Auth/credentials (`app-auth.json`) are NEVER backed up or exposed.
export const BACKUP_ALLOWLIST_FILES = [
  'locked-calls.json',
  'news-v3-ledger.json',
  'event-radar-ledger.json',
  'hd-research-data.json',
  'app-config.json',
] as const;

export type BackupAllowedFileName = (typeof BACKUP_ALLOWLIST_FILES)[number];

const ALLOWLIST_SET = new Set<string>(BACKUP_ALLOWLIST_FILES);
const SNAPSHOT_ID_RE = /^snap_[A-Za-z0-9_-]{6,72}$/;
const MAX_SNAPSHOTS_RETAINED = 15;
const MAX_BACKUP_PAYLOAD_BYTES = 12 * 1024 * 1024; // 12 MB safety cap

export interface BackupCountsSummary {
  swingLive: number;
  longTermLive: number;
  closedCalls: number;
  newsCalls: number;
}

export interface BackupSnapshotMetadata {
  id: string;
  createdAt: string;
  label: string;
  sizeBytes: number;
  filesIncluded: BackupAllowedFileName[];
  counts: BackupCountsSummary;
}

export interface BackupSnapshotPayload {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  label: string;
  counts: BackupCountsSummary;
  files: Partial<Record<BackupAllowedFileName, unknown>>;
}

function getDirs(baseDataDir?: string): { dataDir: string; backupsDir: string } {
  const dataDir = path.resolve(baseDataDir || DEFAULT_DATA_DIR);
  const backupsDir = path.resolve(dataDir, 'backups');
  return { dataDir, backupsDir };
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  ensureDir(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const serialized = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmpPath, serialized, 'utf-8');
  fs.renameSync(tmpPath, targetPath);
}

function sanitizeLabel(raw?: string): string {
  const cleaned = String(raw || '')
    .replace(/[^\w\s.\-()]/g, '')
    .trim()
    .slice(0, 60);
  return cleaned || 'Manual Safety Backup';
}

function computeCountsFromFiles(
  files: Partial<Record<BackupAllowedFileName, unknown>>
): BackupCountsSummary {
  let swingLive = 0;
  let longTermLive = 0;
  let closedCalls = 0;
  let newsCalls = 0;

  const locked = files['locked-calls.json'] as { calls?: Array<{ section?: string; isClosed?: boolean }> } | undefined;
  if (locked && Array.isArray(locked.calls)) {
    for (const c of locked.calls) {
      if (!c || typeof c !== 'object') continue;
      if (c.isClosed) {
        closedCalls += 1;
      } else if (c.section === 'swing') {
        swingLive += 1;
      } else if (c.section === 'long_term') {
        longTermLive += 1;
      }
    }
  }

  const news = files['news-v3-ledger.json'] as { calls?: unknown[] } | undefined;
  if (news && Array.isArray(news.calls)) {
    newsCalls = news.calls.length;
  }

  return { swingLive, longTermLive, closedCalls, newsCalls };
}

function resolveSnapshotPath(id: string, backupsDir: string): string {
  const trimmed = String(id || '').trim();
  if (!SNAPSHOT_ID_RE.test(trimmed)) {
    throw new Error('Invalid backup snapshot ID.');
  }
  const resolved = path.resolve(backupsDir, `${trimmed}.json`);
  if (!resolved.startsWith(backupsDir + path.sep)) {
    throw new Error('Invalid backup snapshot path.');
  }
  return resolved;
}

export function buildLiveBackupPayload(
  label?: string,
  baseDataDir?: string
): BackupSnapshotPayload {
  const { dataDir } = getDirs(baseDataDir);
  const files: Partial<Record<BackupAllowedFileName, unknown>> = {};

  for (const fileName of BACKUP_ALLOWLIST_FILES) {
    const filePath = path.resolve(dataDir, fileName);
    if (!filePath.startsWith(dataDir + path.sep)) continue;
    if (!fs.existsSync(filePath)) continue;
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      files[fileName] = JSON.parse(raw) as unknown;
    } catch {
      // Skip unreadable/corrupt file rather than crashing backup creation
    }
  }

  const now = new Date();
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  const suffix = crypto.randomBytes(3).toString('hex');
  const id = `snap_${stamp}_${suffix}`;

  return {
    schemaVersion: 1,
    id,
    createdAt: now.toISOString(),
    label: sanitizeLabel(label),
    counts: computeCountsFromFiles(files),
    files,
  };
}

function pruneOldSnapshots(backupsDir: string): void {
  if (!fs.existsSync(backupsDir)) return;
  const entries = fs
    .readdirSync(backupsDir)
    .filter((f) => f.endsWith('.json') && SNAPSHOT_ID_RE.test(f.slice(0, -5)))
    .map((f) => {
      const fullPath = path.resolve(backupsDir, f);
      const stat = fs.statSync(fullPath);
      return { fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const extra of entries.slice(MAX_SNAPSHOTS_RETAINED)) {
    try {
      fs.unlinkSync(extra.fullPath);
    } catch {
      // Best-effort cleanup
    }
  }
}

export function createBackupSnapshot(
  label?: string,
  baseDataDir?: string
): { metadata: BackupSnapshotMetadata; payload: BackupSnapshotPayload } {
  const { backupsDir } = getDirs(baseDataDir);
  ensureDir(backupsDir);

  const payload = buildLiveBackupPayload(label, baseDataDir);
  const filePath = resolveSnapshotPath(payload.id, backupsDir);
  atomicWriteJson(filePath, payload);
  pruneOldSnapshots(backupsDir);

  const sizeBytes = fs.statSync(filePath).size;
  const filesIncluded = Object.keys(payload.files).filter((k): k is BackupAllowedFileName =>
    ALLOWLIST_SET.has(k)
  );

  return {
    metadata: {
      id: payload.id,
      createdAt: payload.createdAt,
      label: payload.label,
      sizeBytes,
      filesIncluded,
      counts: payload.counts,
    },
    payload,
  };
}

export function listBackupSnapshots(baseDataDir?: string): BackupSnapshotMetadata[] {
  const { backupsDir } = getDirs(baseDataDir);
  if (!fs.existsSync(backupsDir)) return [];

  const result: BackupSnapshotMetadata[] = [];
  const names = fs.readdirSync(backupsDir);
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!SNAPSHOT_ID_RE.test(id)) continue;
    const fullPath = path.resolve(backupsDir, name);
    if (!fullPath.startsWith(backupsDir + path.sep)) continue;
    try {
      const stat = fs.statSync(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<BackupSnapshotPayload>;
      const filesObj =
        parsed.files && typeof parsed.files === 'object'
          ? (parsed.files as Partial<Record<BackupAllowedFileName, unknown>>)
          : {};
      const filesIncluded = Object.keys(filesObj).filter((k): k is BackupAllowedFileName =>
        ALLOWLIST_SET.has(k)
      );
      result.push({
        id,
        createdAt:
          typeof parsed.createdAt === 'string' && parsed.createdAt
            ? parsed.createdAt
            : stat.mtime.toISOString(),
        label: sanitizeLabel(parsed.label),
        sizeBytes: stat.size,
        filesIncluded,
        counts:
          parsed.counts && typeof parsed.counts === 'object'
            ? {
                swingLive: Number(parsed.counts.swingLive || 0),
                longTermLive: Number(parsed.counts.longTermLive || 0),
                closedCalls: Number(parsed.counts.closedCalls || 0),
                newsCalls: Number(parsed.counts.newsCalls || 0),
              }
            : computeCountsFromFiles(filesObj),
      });
    } catch {
      // Skip malformed snapshot file
    }
  }

  return result.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function readBackupSnapshot(
  id: string,
  baseDataDir?: string
): BackupSnapshotPayload {
  const { backupsDir } = getDirs(baseDataDir);
  const fullPath = resolveSnapshotPath(id, backupsDir);
  if (!fs.existsSync(fullPath)) {
    throw new Error('Backup snapshot nahi mila.');
  }
  const raw = fs.readFileSync(fullPath, 'utf-8');
  const parsed = JSON.parse(raw) as BackupSnapshotPayload;
  if (!parsed || typeof parsed !== 'object' || !parsed.files || typeof parsed.files !== 'object') {
    throw new Error('Backup snapshot format invalid hai.');
  }
  return parsed;
}

export function deleteBackupSnapshot(id: string, baseDataDir?: string): void {
  const { backupsDir } = getDirs(baseDataDir);
  const fullPath = resolveSnapshotPath(id, backupsDir);
  if (!fs.existsSync(fullPath)) {
    throw new Error('Backup snapshot nahi mila.');
  }
  fs.unlinkSync(fullPath);
}

export function restoreFromBackupPayload(
  incoming: unknown,
  options?: { baseDataDir?: string; skipReloadNewsStore?: boolean }
): {
  restoredFiles: BackupAllowedFileName[];
  preRestoreSnapshot: BackupSnapshotMetadata;
  counts: BackupCountsSummary;
} {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    throw new Error('Invalid backup JSON file.');
  }
  const serializedCheck = JSON.stringify(incoming);
  if (Buffer.byteLength(serializedCheck, 'utf-8') > MAX_BACKUP_PAYLOAD_BYTES) {
    throw new Error('Backup file size limit (12 MB) se zyada hai.');
  }

  const record = incoming as {
    schemaVersion?: number;
    files?: Record<string, unknown>;
  };

  if (record.schemaVersion !== 1 || !record.files || typeof record.files !== 'object' || Array.isArray(record.files)) {
    throw new Error('Valid HD Backup file (schemaVersion: 1) chahiye.');
  }

  // Strictly accept ONLY allowlisted non-secret data files
  const entriesToRestore: Array<[BackupAllowedFileName, unknown]> = [];
  for (const [key, value] of Object.entries(record.files)) {
    if (!ALLOWLIST_SET.has(key)) continue;
    if (value === null || value === undefined || typeof value !== 'object') continue;
    entriesToRestore.push([key as BackupAllowedFileName, value]);
  }

  if (entriesToRestore.length === 0) {
    throw new Error('Backup file me koi valid restore-able data file nahi mili.');
  }

  // Always capture an automatic pre-restore safety snapshot before overwriting live data!
  const { metadata: preRestoreSnapshot } = createBackupSnapshot(
    'Auto Pre-Restore Safety Backup',
    options?.baseDataDir
  );

  const { dataDir } = getDirs(options?.baseDataDir);
  ensureDir(dataDir);

  const restoredFiles: BackupAllowedFileName[] = [];
  const restoredMap: Partial<Record<BackupAllowedFileName, unknown>> = {};

  for (const [fileName, value] of entriesToRestore) {
    const targetPath = path.resolve(dataDir, fileName);
    if (!targetPath.startsWith(dataDir + path.sep)) {
      throw new Error(`Unsafe restore path rejected: ${fileName}`);
    }
    atomicWriteJson(targetPath, value);
    restoredFiles.push(fileName);
    restoredMap[fileName] = value;
  }

  if (!options?.skipReloadNewsStore && restoredFiles.includes('news-v3-ledger.json')) {
    reloadNewsStoreV3FromDisk();
  }

  return {
    restoredFiles,
    preRestoreSnapshot,
    counts: computeCountsFromFiles(restoredMap),
  };
}

export function restoreBackupById(
  id: string,
  options?: { baseDataDir?: string; skipReloadNewsStore?: boolean }
): {
  restoredFiles: BackupAllowedFileName[];
  preRestoreSnapshot: BackupSnapshotMetadata;
  counts: BackupCountsSummary;
} {
  const payload = readBackupSnapshot(id, options?.baseDataDir);
  return restoreFromBackupPayload(payload, options);
}

function getIstTodayDateIso(nowUtcMs = Date.now()): string {
  const shifted = new Date(nowUtcMs + 5.5 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Ensures at least one automatic daily backup exists for the current IST date.
 * Safe to call repeatedly (server boot / periodic check) — no-ops if today's auto backup already exists.
 */
export function ensureAutoDailyBackup(
  baseDataDir?: string,
  nowUtcMs = Date.now()
): { created: boolean; metadata?: BackupSnapshotMetadata } {
  if (process.env.NODE_ENV === 'test' && !baseDataDir) {
    return { created: false };
  }
  const todayIso = getIstTodayDateIso(nowUtcMs);
  const expectedLabel = `Auto Daily Backup (${todayIso})`;
  const existing = listBackupSnapshots(baseDataDir);
  const alreadyExists = existing.some((s) => s.label === expectedLabel);
  if (alreadyExists) {
    return { created: false };
  }
  const { metadata } = createBackupSnapshot(expectedLabel, baseDataDir);
  return { created: true, metadata };
}

