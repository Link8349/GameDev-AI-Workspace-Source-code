import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
  WorkspaceDatabase,
} from '../backend/database/sqliteDatabase';
import { RecoveryService } from '../backend/history/recoveryService';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend', 'database', 'migrations');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function populateWalRows(db: WorkspaceDatabase, count: number): void {
  const raw = db.getConnection();
  const now = new Date().toISOString();
  const stmt = raw.prepare(
    'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  );
  raw.exec('BEGIN TRANSACTION;');
  for (let i = 0; i < count; i++) {
    stmt.run(`wal_test_${i}`, 'X'.repeat(2048), now);
  }
  raw.exec('COMMIT;');
}

function finalizeCleanup(
  testError: unknown,
  closers: Array<() => void>,
  dirToRemove: string,
): void {
  const cleanupErrors: unknown[] = [];
  for (const closeFn of closers) {
    try {
      closeFn();
    } catch (err) {
      cleanupErrors.push(err);
    }
  }
  try {
    fs.rmSync(dirToRemove, { recursive: true, force: true });
  } catch (err) {
    cleanupErrors.push(err);
  }
  if (cleanupErrors.length > 0) {
    if (testError) {
      throw new AggregateError(
        [testError, ...cleanupErrors],
        `Test failed and cleanup failed: ${testError instanceof Error ? testError.message : String(testError)} | ${cleanupErrors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ')}`,
      );
    }
    throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Cleanup failed');
  }
}

test('Phase 1 (QPO-01): preserves synchronous=FULL, default cache_size, WAL mode, and applies busy_timeout=5000', () => {
  const dir = makeTempDir('qpo-p1-pragmas-');
  const dbPath = path.join(dir, 'workspace.sqlite');
  let db: WorkspaceDatabase | null = null;
  let testError: unknown = null;
  try {
    db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    const raw = db.getConnection();
    const busy = raw.prepare('PRAGMA busy_timeout').get() as { timeout: number };
    const sync = raw.prepare('PRAGMA synchronous').get() as { synchronous: number };
    const cache = raw.prepare('PRAGMA cache_size').get() as { cache_size: number };
    const journal = raw.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    const fk = raw.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };

    assert.equal(busy.timeout, DEFAULT_SQLITE_BUSY_TIMEOUT_MS);
    assert.equal(busy.timeout, 5000);
    assert.equal(sync.synchronous, 2); // FULL
    assert.equal(cache.cache_size, -2000); // Unchanged SQLite default (~2 MB)
    assert.equal(journal.journal_mode, 'wal');
    assert.equal(fk.foreign_keys, 1);

    // TokenRepository shares this exact connection via getConnection(), so busy_timeout applies to it too.
    assert.equal(raw, db.getConnection());
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    finalizeCleanup(
      testError,
      [
        () => {
          if (db) {
            const handle = db;
            db = null;
            handle.close({ checkpointMode: 'NONE' });
          }
        },
      ],
      dir,
    );
  }
});

test('Phase 1 (QPO-01): concurrent write waits cleanly with busy_timeout=5000 instead of immediate SQLITE_BUSY', async () => {
  const dir = makeTempDir('qpo-p1-busy-');
  const dbPath = path.join(dir, 'concurrent.sqlite');
  let db: WorkspaceDatabase | null = null;
  let worker: Worker | null = null;
  let workerExited = false;
  let workerExitPromise: Promise<void> | null = null;
  let testError: unknown = null;

  const holderCode = `
    const { DatabaseSync } = require('node:sqlite');
    const { workerData, parentPort } = require('node:worker_threads');
    const conn = new DatabaseSync(workerData.dbPath);
    try {
      conn.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
      conn.exec('BEGIN IMMEDIATE;');
      conn.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run('holder_lock', 'held', new Date().toISOString());
      parentPort.postMessage('LOCKED');
      setTimeout(() => {
        try {
          conn.exec('COMMIT;');
        } finally {
          conn.close();
          parentPort.postMessage('RELEASED');
        }
      }, 150);
    } catch (err) {
      try { conn.close(); } catch {}
      throw err;
    }
  `;

  try {
    db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    worker = new Worker(holderCode, { eval: true, workerData: { dbPath } });
    // Register exit tracking immediately upon Worker creation so early exit can never cause a hang.
    let workerRuntimeError: unknown = null;
    workerExitPromise = new Promise<void>((resolve) => {
      worker!.once('exit', () => {
        workerExited = true;
        resolve();
      });
    });
    worker.on('error', (err) => {
      workerRuntimeError = err;
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const onMessage = (msg: unknown) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        if (msg === 'LOCKED') resolve();
        else reject(new Error(String(msg)));
      };
      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(err);
      };
      const onExit = (code: number) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(new Error(`Lock holder worker exited before sending LOCKED (code=${code})`));
      };
      const cleanupListeners = () => {
        worker?.off('message', onMessage);
        worker?.off('error', onError);
        worker?.off('exit', onExit);
      };
      worker!.on('message', onMessage);
      worker!.once('error', onError);
      worker!.once('exit', onExit);
    });

    const t0 = performance.now();
    db.setSetting('contender_key', 'ok');
    const elapsedMs = performance.now() - t0;

    // Must wait for lock release rather than failing immediately, and complete well below 5000ms.
    assert.ok(elapsedMs >= 100, `Expected wait for held lock, got ${elapsedMs.toFixed(1)}ms`);
    assert.ok(elapsedMs < 2000, `Unexpectedly long wait: ${elapsedMs.toFixed(1)}ms`);
    assert.equal(db.getSetting('contender_key'), 'ok');
    assert.equal(db.getSetting('holder_lock'), 'held');
    assert.equal(workerRuntimeError, null);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    const cleanupErrors: unknown[] = [];
    if (worker && workerExitPromise) {
      try {
        if (!workerExited && testError) {
          await worker.terminate();
        }
        await workerExitPromise;
      } catch (err) {
        cleanupErrors.push(err);
      }
    }
    if (db) {
      const handle = db;
      db = null;
      try {
        handle.close({ checkpointMode: 'TRUNCATE' });
      } catch (err) {
        cleanupErrors.push(err);
      }
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      cleanupErrors.push(err);
    }
    if (cleanupErrors.length > 0) {
      if (testError) {
        throw new AggregateError(
          [testError, ...cleanupErrors],
          `Test failed and cleanup failed: ${testError instanceof Error ? testError.message : String(testError)} | ${cleanupErrors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ')}`,
        );
      }
      throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Cleanup failed');
    }
  }
});

test('Phase 1 (QPO-01): PASSIVE and TRUNCATE checkpoint behavior with active reader vs after reader closes', () => {
  const dir = makeTempDir('qpo-p1-wal-');
  const dbPath = path.join(dir, 'wal.sqlite');
  const logs: string[] = [];
  let db: WorkspaceDatabase | null = null;
  let reader: DatabaseSync | null = null;
  let readerInTx = false;
  let testError: unknown = null;

  try {
    db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR, {
      logger: (msg) => logs.push(msg),
    });
    populateWalRows(db, 300);
    const walPath = `${dbPath}-wal`;
    assert.ok(fs.existsSync(walPath) && fs.statSync(walPath).size > 0, 'Expected non-empty WAL before checkpoint');

    // Second reader holds an open snapshot transaction
    reader = new DatabaseSync(dbPath, { readOnly: true });
    reader.exec('BEGIN;');
    readerInTx = true;
    const readerCount = (reader.prepare('SELECT COUNT(*) as c FROM app_settings').get() as { c: number }).c;
    assert.equal(readerCount, 300);

    // PASSIVE with active reader should complete non-blockingly without truncating WAL
    const passiveBusy = db.checkpointWal('PASSIVE');
    assert.equal(passiveBusy.mode, 'PASSIVE');
    assert.equal(passiveBusy.skipped, false);
    assert.equal(passiveBusy.truncated, false);
    assert.ok(fs.statSync(walPath).size > 0);

    // TRUNCATE with active reader MUST detect busy !== 0 promptly (no 5s stall) and MUST NOT claim truncation succeeded
    const tTrunc0 = performance.now();
    const truncBlocked = db.checkpointWal('TRUNCATE');
    const truncBlockedMs = performance.now() - tTrunc0;
    assert.ok(truncBlockedMs < 500, `Expected non-blocking TRUNCATE probe, took ${truncBlockedMs.toFixed(1)}ms`);
    assert.equal(truncBlocked.mode, 'TRUNCATE');
    assert.ok(truncBlocked.busy > 0, `Expected busy > 0, got ${truncBlocked.busy}`);
    assert.equal(truncBlocked.completed, false);
    assert.equal(truncBlocked.truncated, false);
    assert.equal(truncBlocked.reason, 'busy');
    assert.ok(logs.some((l) => l.includes('blocked by active reader')));
    // busy_timeout must be restored to 5000 after TRUNCATE probe
    const btRestored = db.getConnection().prepare('PRAGMA busy_timeout').get() as { timeout: number };
    assert.equal(btRestored.timeout, 5000);

    // Now close the reader connection cleanly (shutdown Step 4) and run TRUNCATE (Step 5)
    reader.exec('COMMIT;');
    readerInTx = false;
    const readerToClose = reader;
    reader = null;
    readerToClose.close();

    const truncClean = db.checkpointWal('TRUNCATE');
    assert.equal(truncClean.busy, 0);
    assert.equal(truncClean.log, 0);
    assert.equal(truncClean.checkpointed, 0);
    assert.equal(truncClean.completed, true);
    assert.equal(truncClean.truncated, true);
    assert.equal(fs.statSync(walPath).size, 0);

    // Verify full database integrity and row preservation after checkpointing
    const integrity = db.getConnection().prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    assert.equal(integrity.integrity_check, 'ok');
    const finalCount = (db.getConnection().prepare('SELECT COUNT(*) as c FROM app_settings').get() as { c: number }).c;
    assert.equal(finalCount, 300);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    finalizeCleanup(
      testError,
      [
        () => {
          if (reader) {
            const handle = reader;
            reader = null;
            try {
              if (readerInTx) {
                readerInTx = false;
                handle.exec('ROLLBACK;');
              }
            } finally {
              handle.close();
            }
          }
        },
        () => {
          if (db) {
            const handle = db;
            db = null;
            handle.close({ checkpointMode: 'NONE' });
          }
        },
      ],
      dir,
    );
  }
});

test('Phase 1 (QPO-01): read-only database checkpoint is safely skipped and logs truthfully', () => {
  const dir = makeTempDir('qpo-p1-ro-');
  const dbPath = path.join(dir, 'readonly.sqlite');
  const logs: string[] = [];
  let writer: WorkspaceDatabase | null = null;
  let roDb: WorkspaceDatabase | null = null;
  let testError: unknown = null;

  try {
    writer = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    writer.setSetting('ro_key', 'persisted');
    const writerToClose = writer;
    writer = null;
    writerToClose.close({ checkpointMode: 'TRUNCATE' });

    roDb = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR, {
      readOnly: true,
      logger: (msg) => logs.push(msg),
    });
    assert.equal(roDb.getSetting('ro_key'), 'persisted');
    const res = roDb.checkpointWal('TRUNCATE');
    assert.equal(res.skipped, true);
    assert.equal(res.completed, false);
    assert.equal(res.truncated, false);
    assert.equal(res.reason, 'readonly');
    assert.ok(logs.some((l) => l.includes('read-only')));
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    finalizeCleanup(
      testError,
      [
        () => {
          if (roDb) {
            const handle = roDb;
            roDb = null;
            handle.close();
          }
        },
        () => {
          if (writer) {
            const handle = writer;
            writer = null;
            handle.close({ checkpointMode: 'NONE' });
          }
        },
      ],
      dir,
    );
  }
});

test('Phase 1 (QPO-01): unexpected database errors during checkpointWal are NOT silently swallowed', () => {
  const dir = makeTempDir('qpo-p1-err-');
  const dbPath = path.join(dir, 'err.sqlite');
  let db: WorkspaceDatabase | null = null;
  let raw: DatabaseSync | null = null;
  let originalPrepare: DatabaseSync['prepare'] | null = null;
  let testError: unknown = null;

  try {
    db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    raw = db.getConnection();
    originalPrepare = raw.prepare.bind(raw);
    (raw as { prepare: typeof raw.prepare }).prepare = ((sql: string) => {
      if (sql.includes('wal_checkpoint')) {
        throw new Error('SIMULATED_SQLITE_IOERR_DISK_FAILURE');
      }
      return originalPrepare!(sql);
    }) as typeof raw.prepare;

    assert.throws(() => db!.checkpointWal('PASSIVE'), /SIMULATED_SQLITE_IOERR_DISK_FAILURE/);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    finalizeCleanup(
      testError,
      [
        () => {
          if (raw && originalPrepare) {
            (raw as { prepare: typeof raw.prepare }).prepare = originalPrepare;
          }
        },
        () => {
          if (db) {
            const handle = db;
            db = null;
            handle.close({ checkpointMode: 'NONE' });
          }
        },
      ],
      dir,
    );
  }
});

test('Phase 1 (QPO-01): existing migrations (001-011) and startup crash recovery remain functional', () => {
  const dir = makeTempDir('qpo-p1-recovery-');
  const dbPath = path.join(dir, 'recovery.sqlite');
  let db: WorkspaceDatabase | null = null;
  let testError: unknown = null;

  try {
    db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
    const migrations = db.getConnection().prepare('SELECT COUNT(*) as c FROM schema_migrations').get() as { c: number };
    assert.ok(migrations.c >= 11, `Expected at least 11 migrations, got ${migrations.c}`);

    const now = new Date().toISOString();
    db.upsertProject({
      id: 'proj_rec',
      name: 'Recovery Test',
      rootPath: dir,
      engineType: 'unity',
      engineVersion: '6000.0',
      gitInitialized: false,
      gitBranch: null,
      lastAccessedAt: now,
      createdAt: now,
    });
    db.createTask({
      id: 'task_interrupted',
      projectId: 'proj_rec',
      title: 'Interrupted task',
      status: 'in_progress',
      createdAt: now,
    });

    const recovery = new RecoveryService(db);
    const recovered = recovery.recoverInterruptedTasks();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].taskId, 'task_interrupted');
    assert.equal(recovered[0].projectId, 'proj_rec');

    const handleToClose = db;
    db = null;
    const closeRes = handleToClose.close({ checkpointMode: 'PASSIVE' });
    assert.ok(closeRes !== null);
    assert.equal(closeRes.skipped, false);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    finalizeCleanup(
      testError,
      [
        () => {
          if (db) {
            const handle = db;
            db = null;
            handle.close({ checkpointMode: 'NONE' });
          }
        },
      ],
      dir,
    );
  }
});
