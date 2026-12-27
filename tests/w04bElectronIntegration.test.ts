import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase.ts';
import { RecoveryService } from '../backend/history/recoveryService.ts';
import { computeDataRootLockId, type PortableDataRootFsOps } from '../backend/utils/appDataPaths.ts';
import {
  bootstrapElectronStorageAndLock,
  createSafeShutdownController,
  type ElectronAppLike,
  type ElectronDialogLike,
} from '../electron/main/storageBootstrap.ts';

const MIGRATIONS_DIR = path.resolve('backend/database/migrations');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeErrno(code: string): NodeJS.ErrnoException {
  const err = new Error(`Simulated ${code}`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function createFakeElectronHarness(opts: {
  isPackaged: boolean;
  appData: string;
  temp: string;
  heldUserDataLocks?: Set<string>;
}) {
  const events: string[] = [];
  const paths = new Map<string, string>([
    ['appData', opts.appData],
    ['temp', opts.temp],
    ['userData', `${opts.appData}\\default-electron`],
    ['sessionData', `${opts.appData}\\default-electron`],
  ]);
  const dialogs: Array<{ title: string; content: string }> = [];
  const exits: number[] = [];
  let quits = 0;
  const lockRegistry = opts.heldUserDataLocks ?? new Set<string>();

  const app: ElectronAppLike = {
    isPackaged: opts.isPackaged,
    getPath(name) {
      events.push(`getPath:${name}`);
      return paths.get(name) ?? '';
    },
    setPath(name, value) {
      events.push(`setPath:${name}=${value}`);
      paths.set(name, value);
    },
    requestSingleInstanceLock(additionalData) {
      const currentUserData = (paths.get('userData') ?? '').toLowerCase();
      events.push(`requestSingleInstanceLock:${currentUserData}:lockId=${String(additionalData?.lockId ?? '')}`);
      if (lockRegistry.has(currentUserData)) {
        return false;
      }
      lockRegistry.add(currentUserData);
      return true;
    },
    exit(code = 0) {
      events.push(`exit:${code}`);
      exits.push(code);
    },
    quit() {
      events.push('quit');
      quits++;
    },
  };

  const dialog: ElectronDialogLike = {
    showErrorBox(title, content) {
      events.push(`showErrorBox:${title}`);
      dialogs.push({ title, content });
    },
  };

  return { app, dialog, events, paths, dialogs, exits, getQuits: () => quits, lockRegistry };
}

function createAlwaysWritableFsOps(): PortableDataRootFsOps {
  return {
    statSync: () => ({ isDirectory: () => true }),
    mkdirSync: () => {},
    openSync: () => 99,
    writeSync: (_fd, buf) => buf.length,
    fsyncSync: () => {},
    closeSync: () => {},
    unlinkSync: () => {},
  };
}

describe('W-04B — Early Storage Bootstrap & Single-Instance Isolation', () => {
  it('configures userData and sessionData strictly BEFORE requestSingleInstanceLock for Portable', () => {
    const h = createFakeElectronHarness({
      isPackaged: true,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
    });

    const res = bootstrapElectronStorageAndLock({
      app: h.app,
      dialog: h.dialog,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: 'D:\\Tools\\GameDevPortable',
        PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\GameDevPortable\\GameDev-Portable.exe',
      },
      execPath: 'C:\\Users\\Alice\\AppData\\Local\\Temp\\2abcd\\GameDev AI Workspace.exe',
      fsOps: createAlwaysWritableFsOps(),
    });

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.paths.mode, 'portable');
      assert.equal(res.paths.dataRoot, 'D:\\Tools\\GameDevPortable\\data');
      assert.equal(res.paths.sessionDataDir, 'D:\\Tools\\GameDevPortable\\data\\session-data');
      assert.equal(h.paths.get('userData'), 'D:\\Tools\\GameDevPortable\\data');
      assert.equal(h.paths.get('sessionData'), 'D:\\Tools\\GameDevPortable\\data\\session-data');
    }

    const setUserIdx = h.events.findIndex((e) => e.startsWith('setPath:userData='));
    const setSessIdx = h.events.findIndex((e) => e.startsWith('setPath:sessionData='));
    const lockIdx = h.events.findIndex((e) => e.startsWith('requestSingleInstanceLock:'));
    assert.ok(setUserIdx >= 0 && setSessIdx > setUserIdx && lockIdx > setSessIdx);
    assert.equal(h.dialogs.length, 0);
    assert.equal(h.exits.length, 0);
  });

  it('isolates Portable A, Portable B, NSIS, and Development into independent locks and storage roots simultaneously', () => {
    const sharedLocks = new Set<string>();
    const fsOps = createAlwaysWritableFsOps();

    const portableA = createFakeElectronHarness({
      isPackaged: true,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      heldUserDataLocks: sharedLocks,
    });
    const resA = bootstrapElectronStorageAndLock({
      app: portableA.app,
      dialog: portableA.dialog,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_DIR: 'D:\\PortableA' },
      fsOps,
    });

    const portableB = createFakeElectronHarness({
      isPackaged: true,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      heldUserDataLocks: sharedLocks,
    });
    const resB = bootstrapElectronStorageAndLock({
      app: portableB.app,
      dialog: portableB.dialog,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_DIR: 'E:\\USB\\PortableB' },
      fsOps,
    });

    const nsis = createFakeElectronHarness({
      isPackaged: true,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      heldUserDataLocks: sharedLocks,
    });
    const resNsis = bootstrapElectronStorageAndLock({
      app: nsis.app,
      dialog: nsis.dialog,
      platform: 'win32',
      env: {},
      execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
      fsOps,
    });

    const dev = createFakeElectronHarness({
      isPackaged: false,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      heldUserDataLocks: sharedLocks,
    });
    const resDev = bootstrapElectronStorageAndLock({
      app: dev.app,
      dialog: dev.dialog,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_DIR: 'D:\\PortableA' }, // ignored in dev
      fsOps,
    });

    assert.equal(resA.ok && resB.ok && resNsis.ok && resDev.ok, true);
    if (resA.ok && resB.ok && resNsis.ok && resDev.ok) {
      const lockIds = new Set([resA.lockId, resB.lockId, resNsis.lockId, resDev.lockId]);
      assert.equal(lockIds.size, 4, 'All 4 installations must have distinct lock IDs');
      assert.equal(resNsis.paths.dataRoot, 'C:\\Users\\Alice\\AppData\\Roaming\\GameDev AI Workspace');
      assert.equal(resDev.paths.dataRoot, 'C:\\Users\\Alice\\AppData\\Roaming\\gamedev-ai-workspace-dev');
    }

    // Second launch of the SAME Portable A directory (with different casing) must be blocked by single-instance lock
    const portableADup = createFakeElectronHarness({
      isPackaged: true,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      heldUserDataLocks: sharedLocks,
    });
    const resADup = bootstrapElectronStorageAndLock({
      app: portableADup.app,
      dialog: portableADup.dialog,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_DIR: 'd:\\portablea' },
      fsOps,
    });

    assert.equal(resADup.ok, false);
    if (!resADup.ok && resA.ok) {
      assert.equal(resADup.reason, 'single_instance_exists');
      assert.equal(resADup.lockId, resA.lockId);
    }
    assert.equal(portableADup.getQuits(), 1);
    assert.equal(portableADup.dialogs.length, 0);
  });

  it('fails closed with native error dialog and exit(1) on UNC path or unwritable root without leaking secrets or falling back', () => {
    const logs: string[] = [];
    const hUnc = createFakeElectronHarness({
      isPackaged: true,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
    });

    const uncRes = bootstrapElectronStorageAndLock({
      app: hUnc.app,
      dialog: hUnc.dialog,
      platform: 'win32',
      env: {
        PORTABLE_EXECUTABLE_DIR: '\\\\fileserver\\share\\GameDev',
        GEMINI_API_KEY: 'SUPER_SECRET_KEY_12345',
      },
      logger: (m) => logs.push(m),
    });

    assert.equal(uncRes.ok, false);
    if (!uncRes.ok) {
      assert.equal(uncRes.reason, 'resolution_failed');
      assert.equal(uncRes.errorCode, 'PORTABLE_NETWORK_SHARE_UNSUPPORTED');
    }
    assert.equal(hUnc.dialogs.length, 1);
    assert.deepEqual(hUnc.exits, [1]);
    assert.equal(hUnc.events.some((e) => e.startsWith('setPath:')), false);
    assert.equal(hUnc.events.some((e) => e.startsWith('requestSingleInstanceLock:')), false);
    assert.equal(logs.join('\n').includes('SUPER_SECRET_KEY_12345'), false);

    // Unwritable Portable directory
    const hRo = createFakeElectronHarness({
      isPackaged: true,
      appData: 'C:\\Users\\Alice\\AppData\\Roaming',
      temp: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
    });
    const roRes = bootstrapElectronStorageAndLock({
      app: hRo.app,
      dialog: hRo.dialog,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_DIR: 'C:\\Program Files\\ReadOnlyPortable' },
      fsOps: {
        ...createAlwaysWritableFsOps(),
        openSync: () => {
          throw makeErrno('EACCES');
        },
      },
      logger: (m) => logs.push(m),
    });

    assert.equal(roRes.ok, false);
    if (!roRes.ok) {
      assert.equal(roRes.reason, 'validation_failed');
      assert.equal(roRes.errorCode, 'PORTABLE_DATA_ROOT_UNWRITABLE');
    }
    assert.equal(hRo.dialogs.length, 1);
    assert.deepEqual(hRo.exits, [1]);
    assert.equal(hRo.events.some((e) => e.startsWith('setPath:')), false);
  });

  it('computeDataRootLockId is deterministic and case-insensitive on win32', () => {
    const id1 = computeDataRootLockId('D:\\Tools\\GameDev\\data', 'win32');
    const id2 = computeDataRootLockId('d:\\tools\\gamedev\\data\\', 'win32');
    const id3 = computeDataRootLockId('E:\\Tools\\GameDev\\data', 'win32');
    assert.equal(id1, id2);
    assert.notEqual(id1, id3);
  });
});

function cleanupW04bTest(
  testError: unknown,
  closers: Array<() => void>,
  tmpDir: string,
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
    fs.rmSync(tmpDir, { recursive: true, force: true });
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

describe('W-04B — Safe Shutdown, SQLite Durability & Recovery', () => {
  it('preserves WAL + synchronous=FULL + foreign_keys=ON + busy_timeout=5000 and cleanly shuts down & reopens', async () => {
    const tmp = makeTempDir('qpo-w04b-db-');
    const dbPath = path.join(tmp, 'data', 'gamedev-ai-workspace.sqlite');
    let db: WorkspaceDatabase | null = null;
    let reopened: WorkspaceDatabase | null = null;
    let testError: unknown = null;
    try {
      db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      const conn = db.getConnection();
      assert.equal((conn.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
      assert.equal((conn.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous, 2);
      assert.equal((conn.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
      assert.equal((conn.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout, 5000);

      db.setSetting('w04b_marker', 'durable-value');

      let cancelledCount = 0;
      const controller = createSafeShutdownController({
        getDatabase: () => db,
        getGeminiAdapter: () => ({
          cancelAll: () => {
            cancelledCount = 2;
            return 2;
          },
        }),
      });

      assert.doesNotThrow(() => controller.assertOperationsAllowed());
      const report = await controller.shutdown('before-quit');
      if (report.databaseClosed) {
        db = null;
      }
      assert.throws(() => controller.assertOperationsAllowed(), /shutdown is in progress/i);

      assert.equal(report.alreadyCompleted, false);
      assert.equal(report.cancelledAgents, 2);
      assert.equal(cancelledCount, 2);
      assert.equal(report.databaseClosed, true);
      assert.equal(report.errorMessage, null);
      assert.equal(report.checkpointResult?.mode, 'PASSIVE');
      assert.equal(report.checkpointResult?.completed, true);

      // Idempotent second shutdown call
      const second = await controller.shutdown('second-quit');
      assert.equal(second.alreadyCompleted, true);

      // Reopen and verify durability
      reopened = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      assert.equal(reopened.getSetting('w04b_marker'), 'durable-value');
      const integrity = reopened.getConnection().prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      assert.equal(integrity.integrity_check, 'ok');
      const reopenedHandle = reopened;
      reopened = null;
      reopenedHandle.close();
    } catch (err) {
      testError = err;
      throw err;
    } finally {
      cleanupW04bTest(
        testError,
        [
          () => {
            if (reopened) {
              const handle = reopened;
              reopened = null;
              handle.close();
            }
          },
          () => {
            if (db) {
              const handle = db;
              db = null;
              handle.close();
            }
          },
        ],
        tmp,
      );
    }
  });

  it('handles shutdown with an active SQLite reader without stalling or corrupting data', async () => {
    const tmp = makeTempDir('qpo-w04b-reader-');
    const dbPath = path.join(tmp, 'data', 'gamedev-ai-workspace.sqlite');
    let db: WorkspaceDatabase | null = null;
    let reader: DatabaseSync | null = null;
    let readerInTx = false;
    let reopened: WorkspaceDatabase | null = null;
    let testError: unknown = null;
    try {
      db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      db.setSetting('before_read', 'v1');

      // Open concurrent reader holding a WAL read snapshot
      reader = new DatabaseSync(dbPath, { readOnly: true });
      reader.exec('BEGIN TRANSACTION;');
      readerInTx = true;
      reader.prepare('SELECT value FROM app_settings WHERE key = ?').get('before_read');

      // Perform a write while reader snapshot is active
      db.setSetting('during_read', 'v2');

      const controller = createSafeShutdownController({
        getDatabase: () => db,
        logger: () => {},
      });

      const started = Date.now();
      const report = await controller.shutdown('before-quit-active-reader');
      const elapsedMs = Date.now() - started;
      if (report.databaseClosed) {
        db = null;
      }

      assert.equal(report.databaseClosed, true);
      assert.equal(report.errorMessage, null);
      assert.equal(report.checkpointResult?.mode, 'PASSIVE');
      assert.ok(elapsedMs < 2000, `PASSIVE shutdown must not stall behind busy_timeout (took ${elapsedMs}ms)`);

      reader.exec('COMMIT;');
      readerInTx = false;
      const readerHandle = reader;
      reader = null;
      readerHandle.close();

      // Reopen verifies both writes survived cleanly
      reopened = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      assert.equal(reopened.getSetting('before_read'), 'v1');
      assert.equal(reopened.getSetting('during_read'), 'v2');
      const reopenedHandle = reopened;
      reopened = null;
      reopenedHandle.close();
    } catch (err) {
      testError = err;
      throw err;
    } finally {
      cleanupW04bTest(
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
            if (reopened) {
              const handle = reopened;
              reopened = null;
              handle.close();
            }
          },
          () => {
            if (db) {
              const handle = db;
              db = null;
              handle.close();
            }
          },
        ],
        tmp,
      );
    }
  });

  it('recovers interrupted in-progress tasks after shutdown and handles repeated startup/shutdown cycles', async () => {
    const tmp = makeTempDir('qpo-w04b-cycles-');
    const dbPath = path.join(tmp, 'data', 'gamedev-ai-workspace.sqlite');
    let db1: WorkspaceDatabase | null = null;
    let db2: WorkspaceDatabase | null = null;
    let cycleDb: WorkspaceDatabase | null = null;
    let verifyDb: WorkspaceDatabase | null = null;
    let testError: unknown = null;
    try {
      // Seed a project and an in_progress task, then shut down cleanly
      db1 = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      const now = new Date().toISOString();
      db1.upsertProject({
        id: 'proj-1',
        name: 'TestGame',
        rootPath: path.join(tmp, 'ext-proj'),
        engineType: 'unity',
        engineVersion: '2022.3',
        gitInitialized: false,
        gitBranch: null,
        lastAccessedAt: now,
        createdAt: now,
      });
      db1.createTask({
        id: 'task-interrupted',
        projectId: 'proj-1',
        title: 'Interrupted Refactor',
        status: 'in_progress',
        createdAt: now,
      });
      const ctrl1 = createSafeShutdownController({ getDatabase: () => db1 });
      const rep1 = await ctrl1.shutdown('unexpected-quit');
      if (rep1.databaseClosed) {
        db1 = null;
      }

      // Reopen & run startup recovery
      db2 = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      const recovery = new RecoveryService(db2);
      const recovered = recovery.recoverInterruptedTasks();
      assert.equal(recovered.length, 1);
      assert.equal(recovered[0]?.taskId, 'task-interrupted');
      const db2Handle = db2;
      db2 = null;
      db2Handle.close();

      // 5 consecutive startup/write/shutdown cycles
      for (let i = 1; i <= 5; i++) {
        cycleDb = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
        cycleDb.setSetting(`cycle_${i}`, `ok_${i}`);
        const cycleCtrl = createSafeShutdownController({ getDatabase: () => cycleDb });
        const rep = await cycleCtrl.shutdown(`cycle-${i}`);
        if (rep.databaseClosed) {
          cycleDb = null;
        }
        assert.equal(rep.databaseClosed, true);
        assert.equal(rep.errorMessage, null);
      }

      verifyDb = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      for (let i = 1; i <= 5; i++) {
        assert.equal(verifyDb.getSetting(`cycle_${i}`), `ok_${i}`);
      }
      assert.equal(
        (verifyDb.getConnection().prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
        'ok',
      );
      const verifyHandle = verifyDb;
      verifyDb = null;
      verifyHandle.close();
    } catch (err) {
      testError = err;
      throw err;
    } finally {
      cleanupW04bTest(
        testError,
        [
          () => {
            if (verifyDb) {
              const handle = verifyDb;
              verifyDb = null;
              handle.close();
            }
          },
          () => {
            if (cycleDb) {
              const handle = cycleDb;
              cycleDb = null;
              handle.close();
            }
          },
          () => {
            if (db2) {
              const handle = db2;
              db2 = null;
              handle.close();
            }
          },
          () => {
            if (db1) {
              const handle = db1;
              db1 = null;
              handle.close();
            }
          },
        ],
        tmp,
      );
    }
  });

  it('catches simulated filesystem/drive failure during shutdown without hanging Electron exit', async () => {
    const logs: string[] = [];
    const controller = createSafeShutdownController({
      getDatabase: () => ({
        close: () => {
          throw new Error('SQLITE_IOERR: removable drive disconnected');
        },
      }),
      logger: (m) => logs.push(m),
    });

    const report = await controller.shutdown('drive-removed');
    assert.equal(controller.isCompleted(), true);
    assert.equal(report.databaseClosed, false);
    assert.match(report.errorMessage ?? '', /SQLITE_IOERR/);
    assert.ok(logs.some((l) => l.includes('SQLITE_IOERR')));
  });

  it('verifies electron/main/index.ts wires W-04B bootstrap before app.whenReady() and safe shutdown on before-quit', () => {
    const src = fs.readFileSync(path.resolve('electron/main/index.ts'), 'utf8');
    const bootstrapIdx = src.indexOf('bootstrapElectronStorageAndLock(');
    const whenReadyIdx = src.indexOf('app.whenReady().then(');
    const beforeQuitIdx = src.indexOf("app.on('before-quit'");
    assert.ok(bootstrapIdx > -1 && whenReadyIdx > bootstrapIdx, 'bootstrapElectronStorageAndLock must execute before app.whenReady()');
    assert.ok(beforeQuitIdx > -1, 'before-quit handler must be registered');
    assert.ok(src.includes('resolvedPaths.databasePath'));
    assert.ok(src.includes('resolvedPaths.animationArtifactsDir'));
    assert.ok(src.includes('resolvedPaths.virtualUnityProjectsDir'));
  });
});
