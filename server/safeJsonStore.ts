import fs from 'node:fs';
import path from 'node:path';

const writeLocks = new Map<string, Promise<void>>();

export interface AtomicWriteOptions {
  mode?: number;
}

/**
 * Serialized in-memory lock queue + atomic temp write + fsync + rename.
 * Ensures concurrent callers never interleave partial JSON or leave corrupt state on crash.
 */
export async function writeJsonAtomic<T>(
  filePath: string,
  data: T,
  options?: AtomicWriteOptions
): Promise<void> {
  const absPath = path.resolve(filePath);
  const dir = path.dirname(absPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const previousLock = writeLocks.get(absPath) || Promise.resolve();

  const nextLock = previousLock.then(async () => {
    const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const tmpPath = `${absPath}.${suffix}.tmp`;
    const payload = JSON.stringify(data, null, 2);

    try {
      const fd = await fs.promises.open(tmpPath, 'w', options?.mode);
      try {
        await fd.writeFile(payload, 'utf8');
        await fd.sync();
      } finally {
        await fd.close();
      }

      if (typeof options?.mode === 'number') {
        try {
          await fs.promises.chmod(tmpPath, options.mode);
        } catch {
          // Ignore chmod failures on filesystems that don't support POSIX modes
        }
      }

      await fs.promises.rename(tmpPath, absPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          await fs.promises.unlink(tmpPath);
        }
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  });

  writeLocks.set(
    absPath,
    nextLock.catch(() => {})
  );

  return nextLock;
}

/**
 * Synchronous atomic temp write + fsyncSync + renameSync for legacy synchronous callers.
 */
export function writeJsonAtomicSync<T>(
  filePath: string,
  data: T,
  options?: AtomicWriteOptions
): void {
  const absPath = path.resolve(filePath);
  const dir = path.dirname(absPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${absPath}.${suffix}.tmp`;
  const payload = JSON.stringify(data, null, 2);

  try {
    const fd = fs.openSync(tmpPath, 'w', options?.mode);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    if (typeof options?.mode === 'number') {
      try {
        fs.chmodSync(tmpPath, options.mode);
      } catch {
        // Ignore chmod failures on filesystems that don't support POSIX modes
      }
    }

    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

/**
 * Corruption-safe synchronous JSON reader returning `fallback` on missing/empty/corrupt files.
 */
export function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.error(`[SafeJsonStore] Read failed for ${filePath}:`, err);
    return fallback;
  }
}

export function getPendingWriteLock(filePath: string): Promise<void> {
  return writeLocks.get(path.resolve(filePath)) || Promise.resolve();
}
