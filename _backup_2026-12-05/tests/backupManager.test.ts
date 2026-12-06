import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createBackupSnapshot,
  deleteBackupSnapshot,
  ensureAutoDailyBackup,
  listBackupSnapshots,
  readBackupSnapshot,
  restoreBackupById,
  restoreFromBackupPayload,
} from '../server/backupManager.ts';

function makeTempDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hd-backup-test-'));
}

test('BackupManager: creates snapshot, excludes app-auth.json, restores data & auto-saves pre-restore safety snapshot', () => {
  const tmpDir = makeTempDataDir();
  try {
    // Seed allowlisted data files + sensitive auth file that must NEVER be backed up
    fs.writeFileSync(
      path.join(tmpDir, 'locked-calls.json'),
      JSON.stringify({
        version: 1,
        calls: [
          { id: 's1', section: 'swing', isClosed: false, symbol: 'TCS' },
          { id: 'l1', section: 'long_term', isClosed: false, symbol: 'HDFCBANK' },
        ],
      })
    );
    fs.writeFileSync(
      path.join(tmpDir, 'app-auth.json'),
      JSON.stringify({ ownerHash: 'SUPER_SECRET_HASH', ownerSalt: 'SUPER_SECRET_SALT' })
    );

    const { metadata, payload } = createBackupSnapshot('Working Baseline', tmpDir);
    assert.equal(metadata.label, 'Working Baseline');
    assert.equal(metadata.counts.swingLive, 1);
    assert.equal(metadata.counts.longTermLive, 1);
    assert.equal('locked-calls.json' in payload.files, true);
    assert.equal('app-auth.json' in (payload.files as Record<string, unknown>), false);

    // Mutate live locked-calls.json to simulate accidental corruption/change
    fs.writeFileSync(
      path.join(tmpDir, 'locked-calls.json'),
      JSON.stringify({ version: 1, calls: [] })
    );

    // Restore from snapshot -> live data returns AND a pre-restore safety snapshot is auto-created
    const restoreRes = restoreBackupById(metadata.id, {
      baseDataDir: tmpDir,
      skipReloadNewsStore: true,
    });
    assert.equal(restoreRes.restoredFiles.includes('locked-calls.json'), true);
    assert.equal(restoreRes.preRestoreSnapshot.label, 'Auto Pre-Restore Safety Backup');

    const restoredLocked = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'locked-calls.json'), 'utf-8')
    ) as { calls: Array<{ symbol: string }> };
    assert.equal(restoredLocked.calls.length, 2);
    assert.equal(restoredLocked.calls[0].symbol, 'TCS');

    const allSnaps = listBackupSnapshots(tmpDir);
    assert.equal(allSnaps.length, 2);

    // Delete original snapshot cleanly
    deleteBackupSnapshot(metadata.id, tmpDir);
    assert.equal(listBackupSnapshots(tmpDir).length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BackupManager: strictly rejects path traversal IDs and non-allowlisted files on restore', () => {
  const tmpDir = makeTempDataDir();
  try {
    assert.throws(() => readBackupSnapshot('../app-auth', tmpDir), /Invalid backup snapshot ID/);
    assert.throws(() => readBackupSnapshot('../../etc/passwd', tmpDir), /Invalid backup snapshot ID/);
    assert.throws(() => deleteBackupSnapshot('../locked-calls', tmpDir), /Invalid backup snapshot ID/);

    // Attempt to inject app-auth.json via uploaded restore payload -> must be ignored/rejected
    assert.throws(
      () =>
        restoreFromBackupPayload(
          {
            schemaVersion: 1,
            files: {
              'app-auth.json': { ownerHash: 'HACKED' },
              '../evil.json': { bad: true },
            },
          },
          { baseDataDir: tmpDir, skipReloadNewsStore: true }
        ),
      /koi valid restore-able data file nahi mili/
    );
    assert.equal(fs.existsSync(path.join(tmpDir, 'app-auth.json')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BackupManager: ensureAutoDailyBackup creates once per IST day and skips duplicates on same day', () => {
  const tmpDir = makeTempDataDir();
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'locked-calls.json'),
      JSON.stringify({ version: 1, calls: [] })
    );
    const fixedUtcMs = Date.UTC(2026, 11, 5, 9, 0, 0); // 2026-12-05 14:30 IST
    const first = ensureAutoDailyBackup(tmpDir, fixedUtcMs);
    assert.equal(first.created, true);
    assert.equal(first.metadata?.label, 'Auto Daily Backup (2026-12-05)');

    const second = ensureAutoDailyBackup(tmpDir, fixedUtcMs + 3600_000);
    assert.equal(second.created, false);
    assert.equal(listBackupSnapshots(tmpDir).length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

