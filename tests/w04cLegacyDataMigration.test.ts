import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase.ts';
import {
  MIGRATION_MANIFEST_FILENAME,
  MIGRATION_RECEIPT_FILENAME,
  MIGRATION_STAGING_SUBDIR,
  RECOVERY_ARCHIVE_MANIFEST_FILENAME,
  RECOVERY_ARCHIVE_SNAPSHOT_SUBDIR,
  archiveAndClearIncompleteStaging,
  executeLegacyMigrationToPortable,
  finalizePromotedDatabaseReceipt,
  inspectPortableMigrationState,
  resolveLegacyAppDataRoot,
  validateSqliteDatabaseFile,
  verifyRecoveryArchive,
} from '../backend/storage/legacyDataMigration.ts';
import { BACKUPS_SUBDIR, SQLITE_DB_FILENAME } from '../backend/utils/appDataPaths.ts';
import {
  runPortableLegacyMigrationGate,
  type MigrationDialogLike,
} from '../electron/main/legacyMigrationPrompt.ts';

const MIGRATIONS_DIR = path.resolve('backend/database/migrations');

function makeTempDir(prefix = 'qpo-w04c-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupW04cTest(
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

function seedLegacyWorkspace(appDataDir: string, options?: { keepOpen?: boolean; withArtifacts?: boolean }) {
  const legacyRoot = resolveLegacyAppDataRoot(appDataDir, process.platform);
  fs.mkdirSync(legacyRoot, { recursive: true });
  const dbPath = path.join(legacyRoot, SQLITE_DB_FILENAME);
  let db: WorkspaceDatabase | null = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  try {
    const now = new Date().toISOString();
    db.upsertProject({
      id: 'legacy-proj-1',
      name: 'LegacyUnityGame',
      rootPath: 'C:\\Games\\LegacyUnityGame',
      engineType: 'unity',
      engineVersion: '2022.3.15f1',
      gitInitialized: true,
      gitBranch: 'main',
      lastAccessedAt: now,
      createdAt: now,
    });
    db.setSetting('theme_variant', 'obsidian');

    if (options?.withArtifacts) {
      // Allowlisted application-owned artifacts
      const animDir = path.join(legacyRoot, 'animation-artifacts', 'legacy-proj-1', 'import-backups', 'imp-1');
      fs.mkdirSync(animDir, { recursive: true });
      fs.writeFileSync(path.join(animDir, 'manifest.json'), JSON.stringify({ id: 'imp-1', ok: true }), 'utf8');
      fs.writeFileSync(path.join(animDir, 'hero_idle.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

      const vUnityDir = path.join(legacyRoot, 'virtual-unity-projects', 'legacy-proj-1', 'Assets');
      fs.mkdirSync(vUnityDir, { recursive: true });
      fs.writeFileSync(path.join(vUnityDir, 'Hero.anim'), '%YAML 1.1\n--- !u!74 &7400000\n', 'utf8');

      const backupsDir = path.join(legacyRoot, 'backups');
      fs.mkdirSync(backupsDir, { recursive: true });
      fs.writeFileSync(path.join(backupsDir, 'snapshot.json'), '{"snap":1}', 'utf8');

      // Non-migrated items: Chromium caches & sensitive credential files
      const cacheDir = path.join(legacyRoot, 'Cache');
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, 'chromium_blob.bin'), 'cache-bytes', 'utf8');

      const gpuCacheDir = path.join(legacyRoot, 'GPUCache');
      fs.mkdirSync(gpuCacheDir, { recursive: true });
      fs.writeFileSync(path.join(gpuCacheDir, 'shader.bin'), 'gpu-bytes', 'utf8');

      const sessionDataDir = path.join(legacyRoot, 'session-data');
      fs.mkdirSync(sessionDataDir, { recursive: true });
      fs.writeFileSync(path.join(sessionDataDir, 'Cookies'), 'cookie-bytes', 'utf8');

      // Credential file placed inside an allowlisted dir MUST still be excluded
      fs.writeFileSync(path.join(backupsDir, '.env'), 'GEMINI_API_KEY=DO_NOT_COPY', 'utf8');
      fs.writeFileSync(path.join(backupsDir, 'oauth_credentials.json'), '{"secret":"no"}', 'utf8');
    }

    if (!options?.keepOpen) {
      const handle = db;
      db = null;
      handle.close();
      return { legacyRoot, dbPath, openDb: null as WorkspaceDatabase | null };
    }
    const openHandle = db;
    db = null;
    return { legacyRoot, dbPath, openDb: openHandle };
  } catch (err) {
    if (db) {
      const handle = db;
      db = null;
      try {
        handle.close();
      } catch {
        // preserve seed error
      }
    }
    throw err;
  }
}

function createFakeDialog(buttonChoice: number): {
  dialog: MigrationDialogLike;
  prompts: Array<{ title: string; message: string; detail?: string; buttons: string[] }>;
  errors: Array<{ title: string; content: string }>;
} {
  const prompts: Array<{ title: string; message: string; detail?: string; buttons: string[] }> = [];
  const errors: Array<{ title: string; content: string }> = [];
  const dialog: MigrationDialogLike = {
    showMessageBoxSync(opts) {
      prompts.push({ title: opts.title, message: opts.message, detail: opts.detail, buttons: opts.buttons });
      return buttonChoice;
    },
    showErrorBox(title, content) {
      errors.push({ title, content });
    },
  };
  return { dialog, prompts, errors };
}

describe('W-04C — Legacy Data Migration & Recovery', () => {
  it('1. starts fresh with zero dialog when no legacy AppData database exists', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(appData, { recursive: true });
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { dialog, prompts, errors } = createFakeDialog(0);
      const res = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog,
      });
      assert.equal(res.proceed, true);
      assert.equal(res.outcome, 'fresh_no_legacy');
      assert.equal(prompts.length, 0);
      assert.equal(errors.length, 0);
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_RECEIPT_FILENAME)), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. Option A starts a fresh Portable workspace while leaving legacy AppData untouched', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { dbPath } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const beforeLegacyBytes = fs.readFileSync(dbPath);
      const { dialog, prompts } = createFakeDialog(0); // Option A

      const res = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog,
      });

      assert.equal(res.proceed, true);
      assert.equal(res.outcome, 'fresh_user_choice');
      assert.equal(prompts.length, 1);
      assert.match(prompts[0]!.detail ?? '', /relink/i);
      assert.equal(prompts[0]!.detail?.includes('DO_NOT_COPY') ?? false, false);
      assert.equal(fs.existsSync(path.join(portableData, SQLITE_DB_FILENAME)), false);
      assert.deepEqual(fs.readFileSync(dbPath), beforeLegacyBytes);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('3. copies legacy DB + allowlisted artifacts while excluding Chromium caches and credentials, and preserves NSIS independence', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot, dbPath: legacyDbPath } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const { dialog, prompts, errors } = createFakeDialog(1); // Option B

      const res = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog,
      });

      assert.equal(res.proceed, true);
      assert.equal(res.outcome, 'migrated_from_legacy');
      assert.equal(prompts.length, 1);
      assert.equal(errors.length, 0);

      // Verify allowlisted artifacts were copied
      assert.equal(
        fs.existsSync(path.join(portableData, 'animation-artifacts', 'legacy-proj-1', 'import-backups', 'imp-1', 'manifest.json')),
        true,
      );
      assert.equal(
        fs.existsSync(path.join(portableData, 'virtual-unity-projects', 'legacy-proj-1', 'Assets', 'Hero.anim')),
        true,
      );
      assert.equal(fs.existsSync(path.join(portableData, 'backups', 'snapshot.json')), true);

      // Verify Chromium caches & credential files were EXCLUDED
      assert.equal(fs.existsSync(path.join(portableData, 'Cache')), false);
      assert.equal(fs.existsSync(path.join(portableData, 'GPUCache')), false);
      assert.equal(fs.existsSync(path.join(portableData, 'session-data', 'Cookies')), false);
      assert.equal(fs.existsSync(path.join(portableData, 'backups', '.env')), false);
      assert.equal(fs.existsSync(path.join(portableData, 'backups', 'oauth_credentials.json')), false);

      // Staging dir cleaned up after successful receipt write
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_STAGING_SUBDIR)), false);
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_RECEIPT_FILENAME)), true);

      // Verify Portable and NSIS databases diverge independently after migration
      let portableDb: WorkspaceDatabase | null = null;
      let nsisDb: WorkspaceDatabase | null = null;
      try {
        portableDb = new WorkspaceDatabase(path.join(portableData, SQLITE_DB_FILENAME), MIGRATIONS_DIR);
        nsisDb = new WorkspaceDatabase(legacyDbPath, MIGRATIONS_DIR);
        assert.equal(portableDb.getSetting('theme_variant'), 'obsidian');
        assert.equal(portableDb.listProjects().length, 1);

        portableDb.setSetting('only_portable', 'p-val');
        nsisDb.setSetting('only_nsis', 'n-val');

        assert.equal(portableDb.getSetting('only_nsis'), null);
        assert.equal(nsisDb.getSetting('only_portable'), null);
        assert.equal(fs.existsSync(path.join(legacyRoot, 'Cache', 'chromium_blob.bin')), true);
      } finally {
        if (nsisDb) {
          const handle = nsisDb;
          nsisDb = null;
          handle.close();
        }
        if (portableDb) {
          const handle = portableDb;
          portableDb = null;
          handle.close();
        }
      }

      // Repeated launch hits fast-path with zero dialog
      const { dialog: d2, prompts: p2 } = createFakeDialog(1);
      const second = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog: d2,
      });
      assert.equal(second.proceed, true);
      assert.equal(second.outcome, 'already_initialized');
      assert.equal(p2.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('4. captures active uncheckpointed WAL transactions consistently without deleting or mutating source WAL/SHM', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    let openDb: WorkspaceDatabase | null = null;
    let portableDb: WorkspaceDatabase | null = null;
    let testError: unknown = null;
    try {
      fs.mkdirSync(portableData, { recursive: true });
      const seeded = seedLegacyWorkspace(appData, { keepOpen: true });
      openDb = seeded.openDb;
      const { legacyRoot, dbPath } = seeded;
      assert.ok(openDb);
      openDb.setSetting('wal_live_key', 'from-active-wal');
      assert.equal(fs.existsSync(`${dbPath}-wal`), true, 'Source WAL file must exist during live write');

      const res = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
      });

      assert.equal(res.ok, true);
      // Source WAL and SHM must still exist untouched
      assert.equal(fs.existsSync(`${dbPath}-wal`), true);
      assert.equal(fs.existsSync(`${dbPath}-shm`), true);

      portableDb = new WorkspaceDatabase(path.join(portableData, SQLITE_DB_FILENAME), MIGRATIONS_DIR);
      assert.equal(portableDb.getSetting('wal_live_key'), 'from-active-wal');
      const pHandle = portableDb;
      portableDb = null;
      pHandle.close();
    } catch (err) {
      testError = err;
      throw err;
    } finally {
      cleanupW04cTest(
        testError,
        [
          () => {
            if (portableDb) {
              const handle = portableDb;
              portableDb = null;
              handle.close();
            }
          },
          () => {
            if (openDb) {
              const handle = openDb;
              openDb = null;
              handle.close();
            }
          },
        ],
        tmp,
      );
    }
  });

  it('5. handles read-only source DB file cleanly without modifying source', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    const { legacyRoot, dbPath } = seedLegacyWorkspace(appData);
    try {
      fs.chmodSync(dbPath, 0o444);
      const res = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
      });
      assert.equal(res.ok, true);
      const validation = validateSqliteDatabaseFile(path.join(portableData, SQLITE_DB_FILENAME));
      assert.equal(validation.ok, true);
      assert.equal(validation.integrityOk, true);
      assert.equal(validation.foreignKeyViolations, 0);
    } finally {
      try {
        fs.chmodSync(dbPath, 0o644);
      } catch {
        // ignore
      }
      const promotedDbPath = path.join(portableData, SQLITE_DB_FILENAME);
      if (fs.existsSync(promotedDbPath)) {
        try {
          fs.chmodSync(promotedDbPath, 0o644);
        } catch {
          // ignore
        }
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('6. fails closed on corrupt source database, insufficient disk space, staging write error, and SHA-256 hash mismatch', () => {
    const tmp = makeTempDir();
    try {
      // 6a. Corrupt source DB
      const corruptAppData = path.join(tmp, 'corrupt-appdata');
      const corruptLegacy = resolveLegacyAppDataRoot(corruptAppData, process.platform);
      fs.mkdirSync(corruptLegacy, { recursive: true });
      fs.writeFileSync(path.join(corruptLegacy, SQLITE_DB_FILENAME), 'NOT A SQLITE DATABASE', 'utf8');
      const targetA = path.join(tmp, 'target-a');
      fs.mkdirSync(targetA, { recursive: true });

      const corruptRes = executeLegacyMigrationToPortable({
        legacyAppDataRoot: corruptLegacy,
        targetDataRoot: targetA,
      });
      assert.equal(corruptRes.ok, false);
      if (!corruptRes.ok) {
        assert.equal(corruptRes.code, 'SOURCE_DB_CORRUPT');
        assert.equal(corruptRes.legacyPreserved, true);
      }
      assert.equal(fs.existsSync(path.join(targetA, SQLITE_DB_FILENAME)), false);

      // Seed valid legacy source for 6b, 6c, 6d
      const validAppData = path.join(tmp, 'valid-appdata');
      const { legacyRoot } = seedLegacyWorkspace(validAppData, { withArtifacts: true });

      // 6b. Insufficient disk space
      const targetB = path.join(tmp, 'target-b');
      fs.mkdirSync(targetB, { recursive: true });
      const spaceRes = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: targetB,
        hooks: { getAvailableBytes: () => 1024 },
      });
      assert.equal(spaceRes.ok, false);
      if (!spaceRes.ok) assert.equal(spaceRes.code, 'INSUFFICIENT_DISK_SPACE');
      assert.equal(fs.existsSync(path.join(targetB, SQLITE_DB_FILENAME)), false);

      // 6c. Staging write failure
      const targetC = path.join(tmp, 'target-c');
      fs.mkdirSync(targetC, { recursive: true });
      const writeErrRes = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: targetC,
        hooks: {
          copyFile: () => {
            throw new Error('EIO: simulated write error in staging');
          },
        },
      });
      assert.equal(writeErrRes.ok, false);
      if (!writeErrRes.ok) {
        assert.equal(writeErrRes.code, 'STAGING_WRITE_FAILED');
        assert.equal(writeErrRes.stage, 'copying_artifacts');
      }
      assert.equal(fs.existsSync(path.join(targetC, SQLITE_DB_FILENAME)), false);

      // 6d. Hash mismatch in staging prevents promotion
      const targetD = path.join(tmp, 'target-d');
      fs.mkdirSync(targetD, { recursive: true });
      const hashRes = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: targetD,
        hooks: {
          copyFile: (_src, dest) => {
            fs.writeFileSync(dest, 'corrupted-artifact-bytes', 'utf8');
          },
        },
      });
      assert.equal(hashRes.ok, false);
      if (!hashRes.ok) {
        assert.equal(hashRes.code, 'HASH_MISMATCH');
        assert.equal(hashRes.stage, 'verifying');
      }
      assert.equal(fs.existsSync(path.join(targetD, SQLITE_DB_FILENAME)), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('7. detects interrupted copy and interrupted promotion on next launch and recovers cleanly on retry', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });

      // Simulate interruption during promotion before DB rename
      const interrupted = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (stage) => {
            if (stage === 'promoting') {
              throw new Error('Simulated power loss before DB promotion');
            }
          },
        },
      });
      assert.equal(interrupted.ok, false);
      if (!interrupted.ok) {
        assert.equal(interrupted.code, 'PROMOTION_FAILED');
        assert.equal(fs.existsSync(interrupted.stagingDir), true, 'Incomplete staging must be preserved');
      }
      assert.equal(fs.existsSync(path.join(portableData, SQLITE_DB_FILENAME)), false);

      // Next launch MUST detect incomplete staging and block automatic startup
      const inspection = inspectPortableMigrationState({
        targetDataRoot: portableData,
        legacyAppDataRoot: legacyRoot,
      });
      assert.equal(inspection.action, 'recover_incomplete_staging');

      // User chooses Retry (button 0) via native recovery gate
      const { dialog, prompts, errors } = createFakeDialog(0);
      const retryGate = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog,
      });
      assert.equal(retryGate.proceed, true);
      assert.equal(retryGate.outcome, 'recovered_and_migrated');
      assert.equal(prompts.length, 1);
      assert.equal(errors.length, 0);
      assert.equal(fs.existsSync(path.join(portableData, SQLITE_DB_FILENAME)), true);

      // Archived incomplete manifest is preserved under data/backups/
      const backupDirs = fs.readdirSync(path.join(portableData, 'backups'));
      assert.ok(backupDirs.some((d) => d.startsWith('incomplete-migration-')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('8. never overwrites an existing Portable DB (valid skips dialog; corrupt blocks safely without AppData fallback)', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const validPortable = path.join(tmp, 'PortableValid', 'data');
    const corruptPortable = path.join(tmp, 'PortableCorrupt', 'data');
    fs.mkdirSync(validPortable, { recursive: true });
    fs.mkdirSync(corruptPortable, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData);

      // 8a. Existing valid Portable DB
      let existingDb: WorkspaceDatabase | null = null;
      try {
        existingDb = new WorkspaceDatabase(path.join(validPortable, SQLITE_DB_FILENAME), MIGRATIONS_DIR);
        existingDb.setSetting('portable_own', 'keep-this');
      } finally {
        if (existingDb) {
          const handle = existingDb;
          existingDb = null;
          handle.close();
        }
      }

      const { dialog: dValid, prompts: pValid } = createFakeDialog(1);
      const resValid = runPortableLegacyMigrationGate({
        targetDataRoot: validPortable,
        appDataDir: appData,
        dialog: dValid,
      });
      assert.equal(resValid.proceed, true);
      assert.equal(resValid.outcome, 'already_initialized');
      assert.equal(pValid.length, 0);

      // Direct migration call also refuses to overwrite
      const directAttempt = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: validPortable,
      });
      assert.equal(directAttempt.ok, false);
      if (!directAttempt.ok) assert.equal(directAttempt.code, 'PORTABLE_DB_ALREADY_EXISTS');

      // 8b. Existing corrupt Portable DB blocks startup and NEVER replaces with legacy AppData
      fs.writeFileSync(path.join(corruptPortable, SQLITE_DB_FILENAME), 'CORRUPT_PORTABLE_BYTES', 'utf8');
      const { dialog: dCorrupt, errors: eCorrupt } = createFakeDialog(1);
      const resCorrupt = runPortableLegacyMigrationGate({
        targetDataRoot: corruptPortable,
        appDataDir: appData,
        dialog: dCorrupt,
      });
      assert.equal(resCorrupt.proceed, false);
      assert.equal(resCorrupt.outcome, 'portable_db_corrupt');
      assert.equal(eCorrupt.length, 1);
      assert.equal(fs.readFileSync(path.join(corruptPortable, SQLITE_DB_FILENAME), 'utf8'), 'CORRUPT_PORTABLE_BYTES');

      // 8c. User cancelling initial prompt exits safely without modifying anything
      const freshPortable = path.join(tmp, 'PortableCancel', 'data');
      fs.mkdirSync(freshPortable, { recursive: true });
      const { dialog: dCancel } = createFakeDialog(2); // Exit Safely
      const resCancel = runPortableLegacyMigrationGate({
        targetDataRoot: freshPortable,
        appDataDir: appData,
        dialog: dCancel,
      });
      assert.equal(resCancel.proceed, false);
      assert.equal(resCancel.outcome, 'user_cancelled');
      assert.equal(fs.existsSync(path.join(freshPortable, SQLITE_DB_FILENAME)), false);
      assert.equal(fs.existsSync(path.join(freshPortable, MIGRATION_RECEIPT_FILENAME)), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('9. archiveAndClearIncompleteStaging archives full staging with verification before clearing', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const failed = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'copying_artifacts') throw new Error('interrupted copy');
          },
        },
      });
      assert.equal(failed.ok, false);

      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action === 'recover_incomplete_staging') {
        const res = archiveAndClearIncompleteStaging({
          targetDataRoot: portableData,
          incompleteStaging: inspect.incompleteStaging,
        });
        assert.equal(res.ok, true);
        if (res.ok) {
          assert.equal(fs.existsSync(res.archiveDir), true);
          assert.equal(fs.existsSync(res.manifestPath), true);
          assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), false);
          assert.equal(res.alreadyArchived, false);
          assert.equal(res.cleanupCompleted, true);
          const verify = verifyRecoveryArchive(res.archiveDir);
          assert.equal(verify.ok, true);
          if (verify.ok) {
            assert.equal(verify.manifest.verified, true);
            const rels = verify.manifest.files.map((f) => f.relativePath);
            assert.ok(rels.includes(MIGRATION_MANIFEST_FILENAME));
            assert.ok(rels.includes(SQLITE_DB_FILENAME));
          }
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('10. Verified recovery archive captures staged DB, all staged artifacts, and manifest with deterministic hashes', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const failed = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('interrupted after staging DB and artifacts');
          },
        },
      });
      assert.equal(failed.ok, false);

      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      const res = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
      });
      if (!res.ok) throw new Error(`Expected archive ok, got ${res.code}: ${res.message}`);

      const verified = verifyRecoveryArchive(res.archiveDir);
      if (!verified.ok) throw new Error(`Expected verifyRecoveryArchive ok: ${verified.message}`);
      const relPaths = verified.manifest.files.map((f) => f.relativePath);
      assert.ok(relPaths.includes(MIGRATION_MANIFEST_FILENAME));
      assert.ok(relPaths.includes(SQLITE_DB_FILENAME));
      assert.ok(relPaths.some((p) => p.includes('animation-artifacts/legacy-proj-1/import-backups/imp-1/hero_idle.png')));
      assert.ok(relPaths.some((p) => p.includes('virtual-unity-projects/legacy-proj-1/Assets/Hero.anim')));
      assert.ok(relPaths.some((p) => p.includes('backups/snapshot.json')));
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('11. Missing archived file fails independent verification and preserves staging untouched', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      const res = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          beforeVerifyArchive: (tempArchiveDir) => {
            fs.unlinkSync(path.join(tempArchiveDir, RECOVERY_ARCHIVE_SNAPSHOT_SUBDIR, SQLITE_DB_FILENAME));
          },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'ARCHIVE_VERIFICATION_FAILED');
        assert.equal(res.stagingPreserved, true);
        assert.equal(res.verifiedArchivePreserved, false);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
      assert.equal(fs.existsSync(path.join(inspect.incompleteStaging.stagingDir, SQLITE_DB_FILENAME)), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('12. Modified archived file (same size, flipped byte SHA-256 mismatch) fails closed and preserves staging', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      const res = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          beforeVerifyArchive: (tempArchiveDir) => {
            const archivedSprite = path.join(
              tempArchiveDir,
              RECOVERY_ARCHIVE_SNAPSHOT_SUBDIR,
              'animation-artifacts',
              'legacy-proj-1',
              'import-backups',
              'imp-1',
              'hero_idle.png',
            );
            const buf = fs.readFileSync(archivedSprite);
            buf[0] = buf[0] ^ 0xff; // same byte length, different SHA-256
            fs.writeFileSync(archivedSprite, buf);
          },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'ARCHIVE_VERIFICATION_FAILED');
        assert.equal(res.stagingPreserved, true);
        assert.match(res.message, /SHA-256 mismatch/i);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('13. Archived file size mismatch fails closed and preserves staging', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      const res = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          beforeVerifyArchive: (tempArchiveDir) => {
            const archivedManifest = path.join(
              tempArchiveDir,
              RECOVERY_ARCHIVE_SNAPSHOT_SUBDIR,
              MIGRATION_MANIFEST_FILENAME,
            );
            fs.appendFileSync(archivedManifest, ' EXTRA_BYTES');
          },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'ARCHIVE_VERIFICATION_FAILED');
        assert.equal(res.stagingPreserved, true);
        assert.match(res.message, /size mismatch/i);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('14. Archive creation failure preserves staging and cleans up incomplete temp archive', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      const res = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          copyArchiveFile: () => {
            throw new Error('simulated EIO archive write error');
          },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'ARCHIVE_CREATION_FAILED');
        assert.equal(res.stagingPreserved, true);
        assert.equal(res.verifiedArchivePreserved, false);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
      const backupsDir = path.join(portableData, BACKUPS_SUBDIR);
      const leftoverTemps = fs.existsSync(backupsDir)
        ? fs.readdirSync(backupsDir).filter((n) => n.startsWith('.archive-tmp-'))
        : [];
      assert.equal(leftoverTemps.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('15. Corrupt archive-manifest.json or verification exception fails closed and preserves staging', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      const resCorruptManifest = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          beforeVerifyArchive: (_tempDir, manifestPath) => {
            fs.writeFileSync(manifestPath, '{INVALID_JSON', 'utf8');
          },
        },
      });
      assert.equal(resCorruptManifest.ok, false);
      if (!resCorruptManifest.ok) {
        assert.equal(resCorruptManifest.code, 'ARCHIVE_VERIFICATION_FAILED');
        assert.equal(resCorruptManifest.stagingPreserved, true);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);

      const resThrown = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          beforeVerifyArchive: () => {
            throw new Error('simulated verifier crash');
          },
        },
      });
      assert.equal(resThrown.ok, false);
      if (!resThrown.ok) {
        assert.equal(resThrown.code, 'ARCHIVE_VERIFICATION_FAILED');
        assert.equal(resThrown.stagingPreserved, true);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('16. Staging cleanup failure after verified archiving preserves both verified archive and staging', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      const res = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          removeStagingDir: () => {
            throw new Error('EBUSY: file locked by antivirus');
          },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'STAGING_CLEANUP_FAILED');
        assert.equal(res.stagingPreserved, true);
        assert.equal(res.verifiedArchivePreserved, true);
        assert.ok(res.archiveDir && fs.existsSync(res.archiveDir));
        const verify = verifyRecoveryArchive(res.archiveDir);
        assert.equal(verify.ok, true);
        if (verify.ok) assert.equal(verify.manifest.verified, true);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('17. Retry after cleanup failure reuses verified archive without overwriting it and finishes cleanup', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      // First attempt archives & verifies, then fails cleanup
      const attempt1 = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          removeStagingDir: () => {
            throw new Error('EBUSY transient lock');
          },
        },
      });
      assert.equal(attempt1.ok, false);
      if (attempt1.ok || !attempt1.archiveDir) throw new Error('expected STAGING_CLEANUP_FAILED with archiveDir');

      const manifestPath = path.join(attempt1.archiveDir, RECOVERY_ARCHIVE_MANIFEST_FILENAME);
      const originalManifestRaw = fs.readFileSync(manifestPath, 'utf8');
      const originalMtimeMs = fs.statSync(manifestPath).mtimeMs;

      // Second attempt retries cleanup without overwriting the previously verified archive
      let copyCalledOnRetry = false;
      const attempt2 = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        hooks: {
          copyArchiveFile: () => {
            copyCalledOnRetry = true;
          },
        },
      });
      if (!attempt2.ok) throw new Error(`Expected retry archive ok, got ${attempt2.code}: ${attempt2.message}`);
      assert.equal(attempt2.alreadyArchived, true);
      assert.equal(attempt2.cleanupCompleted, true);
      assert.equal(copyCalledOnRetry, false);
      assert.equal(fs.readFileSync(manifestPath, 'utf8'), originalManifestRaw);
      assert.equal(fs.statSync(manifestPath).mtimeMs, originalMtimeMs);
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('18. Existing archive collision (mismatched/unverified pre-existing dir) fails closed without overwriting', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      // Pre-create a colliding directory with distinct contents
      const collidingDir = path.join(
        portableData,
        BACKUPS_SUBDIR,
        `incomplete-migration-${inspect.incompleteStaging.migrationId}`,
      );
      fs.mkdirSync(collidingDir, { recursive: true });
      const sentinelFile = path.join(collidingDir, 'do-not-overwrite.txt');
      fs.writeFileSync(sentinelFile, 'PRECIOUS_EXISTING_BACKUP', 'utf8');

      const res = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'ARCHIVE_COLLISION');
        assert.equal(res.stagingPreserved, true);
        assert.equal(res.verifiedArchivePreserved, false);
      }
      assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'PRECIOUS_EXISTING_BACKUP');
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('19. Symlinks and path traversal attempts fail closed with ARCHIVE_SECURITY_VIOLATION', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    const outsideSecret = path.join(tmp, 'outside-secret.txt');
    fs.mkdirSync(portableData, { recursive: true });
    fs.writeFileSync(outsideSecret, 'TOP_SECRET_OUTSIDE_DATA', 'utf8');
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          onStage: (s) => {
            if (s === 'verifying') throw new Error('stop before promotion');
          },
        },
      });
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_incomplete_staging');
      if (inspect.action !== 'recover_incomplete_staging') throw new Error('expected recover_incomplete_staging');

      // 19a. Path traversal in archiveName
      const badArchiveName = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
        archiveName: '../escaped-dir',
      });
      assert.equal(badArchiveName.ok, false);
      if (!badArchiveName.ok) assert.equal(badArchiveName.code, 'ARCHIVE_SECURITY_VIOLATION');

      // 19b. Path traversal in migrationId
      const badMigrationId = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: {
          ...inspect.incompleteStaging,
          migrationId: '..\\..\\escape',
        },
      });
      assert.equal(badMigrationId.ok, false);
      if (!badMigrationId.ok) assert.equal(badMigrationId.code, 'ARCHIVE_SECURITY_VIOLATION');

      // 19c. stagingDir outside migration-staging boundary
      const badStagingDir = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: {
          ...inspect.incompleteStaging,
          stagingDir: tmp,
        },
      });
      assert.equal(badStagingDir.ok, false);
      if (!badStagingDir.ok) assert.equal(badStagingDir.code, 'ARCHIVE_SECURITY_VIOLATION');

      // 19d. Symlink / junction placed inside staging directory pointing outside
      const symlinkPath = path.join(
        inspect.incompleteStaging.stagingDir,
        process.platform === 'win32' ? 'sneaky-junction' : 'sneaky-link.txt',
      );
      if (process.platform === 'win32') {
        const outsideDir = path.join(tmp, 'outside-secret-dir');
        fs.mkdirSync(outsideDir, { recursive: true });
        fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8');
        fs.symlinkSync(outsideDir, symlinkPath, 'junction');
      } else {
        fs.symlinkSync(outsideSecret, symlinkPath);
      }
      const resSymlink = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
      });
      assert.equal(resSymlink.ok, false);
      if (!resSymlink.ok) {
        assert.equal(resSymlink.code, 'ARCHIVE_SECURITY_VIOLATION');
        assert.equal(resSymlink.stagingPreserved, true);
      }
      assert.equal(fs.existsSync(inspect.incompleteStaging.stagingDir), true);
      fs.rmSync(symlinkPath, { recursive: true, force: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('20. Promoted DB with failed receipt write enters DATABASE_PROMOTED_RECEIPT_PENDING and preserves both DB and staging', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const res = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          writeReceipt: () => {
            throw new Error('simulated EIO during receipt write after DB rename');
          },
        },
      });

      assert.equal(res.ok, false);
      if (res.ok) throw new Error('expected receipt write failure');
      assert.equal(res.code, 'DATABASE_PROMOTED_RECEIPT_PENDING');
      assert.equal(res.stage, 'receipt_pending');
      assert.equal(res.databasePromoted, true);
      assert.equal(res.legacyPreserved, true);

      // Both promoted DB and staging directory must exist, receipt must NOT exist
      assert.equal(fs.existsSync(path.join(portableData, SQLITE_DB_FILENAME)), true);
      assert.equal(fs.existsSync(res.stagingDir), true);
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_RECEIPT_FILENAME)), false);

      // Startup inspection must expose explicit recover_database_promoted_receipt_pending
      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_database_promoted_receipt_pending');
      if (inspect.action !== 'recover_database_promoted_receipt_pending') {
        throw new Error('expected recover_database_promoted_receipt_pending');
      }
      assert.equal(inspect.code, 'DATABASE_PROMOTED_RECEIPT_PENDING');
      assert.equal(inspect.incompleteStaging.databasePromoted, true);
      assert.ok(inspect.incompleteStaging.expectedDbSha256);

      // Ordinary staging cleanup must refuse to delete staging while receipt is pending
      const blockedCleanup = archiveAndClearIncompleteStaging({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
      });
      assert.equal(blockedCleanup.ok, false);
      if (!blockedCleanup.ok) {
        assert.equal(blockedCleanup.code, 'DATABASE_PROMOTED_RECEIPT_PENDING');
        assert.equal(blockedCleanup.stagingPreserved, true);
      }
      assert.equal(fs.existsSync(res.stagingDir), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('21. Receipt recovery verifies promoted DB SHA-256, writes atomic receipt, and cleans up staging cleanly', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const failed = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          writeReceipt: () => {
            throw new Error('transient EIO on receipt write');
          },
        },
      });
      assert.equal(failed.ok, false);

      // Next startup via runPortableLegacyMigrationGate prompts user to verify DB & finalize receipt (button 0)
      const { dialog, prompts, errors } = createFakeDialog(0);
      const gateRes = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog,
      });
      assert.equal(gateRes.proceed, true);
      assert.equal(gateRes.outcome, 'recovered_receipt_finalized');
      assert.equal(prompts.length, 1);
      assert.equal(errors.length, 0);
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_RECEIPT_FILENAME)), true);
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_STAGING_SUBDIR)), false);

      // Subsequent normal launch proceeds silently via already_initialized
      const { dialog: d2, prompts: p2 } = createFakeDialog(0);
      const gate2 = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog: d2,
      });
      assert.equal(gate2.proceed, true);
      assert.equal(gate2.outcome, 'already_initialized');
      assert.equal(p2.length, 0);

      // Verify promoted Portable DB contents remain intact
      const portableDb = new WorkspaceDatabase(path.join(portableData, SQLITE_DB_FILENAME), MIGRATIONS_DIR);
      try {
        assert.equal(portableDb.getSetting('theme_variant'), 'obsidian');
        assert.equal(portableDb.listProjects().length, 1);
      } finally {
        portableDb.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('22. Mismatched promoted DB (tampered DB or missing expected SHA-256) fails closed and preserves all files', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const failed = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          writeReceipt: () => {
            throw new Error('transient EIO on receipt write');
          },
        },
      });
      assert.equal(failed.ok, false);
      if (failed.ok) throw new Error('expected receipt write failure');

      // Tamper with the promoted Portable DB so its SHA-256 no longer matches stagedDbSha256
      const portableDbPath = path.join(portableData, SQLITE_DB_FILENAME);
      let altDb: WorkspaceDatabase | null = null;
      try {
        altDb = new WorkspaceDatabase(portableDbPath, MIGRATIONS_DIR);
        altDb.setSetting('tampered_key', 'unexpected-value');
      } finally {
        if (altDb) {
          const handle = altDb;
          altDb = null;
          handle.close();
        }
      }

      const inspect = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect.action, 'recover_database_promoted_receipt_pending');
      if (inspect.action !== 'recover_database_promoted_receipt_pending') {
        throw new Error('expected recover_database_promoted_receipt_pending');
      }

      const directFail = finalizePromotedDatabaseReceipt({
        targetDataRoot: portableData,
        incompleteStaging: inspect.incompleteStaging,
      });
      assert.equal(directFail.ok, false);
      if (!directFail.ok) {
        assert.equal(directFail.code, 'PROMOTED_DB_MISMATCH');
        assert.equal(directFail.preservedPromotedDb, true);
        assert.equal(directFail.preservedStaging, true);
      }
      assert.equal(fs.existsSync(portableDbPath), true);
      assert.equal(fs.existsSync(failed.stagingDir), true);
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_RECEIPT_FILENAME)), false);

      // Gate also blocks startup and preserves both files
      const { dialog, errors } = createFakeDialog(0);
      const gateFail = runPortableLegacyMigrationGate({
        targetDataRoot: portableData,
        appDataDir: appData,
        dialog,
      });
      assert.equal(gateFail.proceed, false);
      assert.equal(gateFail.outcome, 'receipt_recovery_failed');
      assert.equal(errors.length, 1);
      assert.equal(fs.existsSync(portableDbPath), true);
      assert.equal(fs.existsSync(failed.stagingDir), true);

      // Missing expected SHA-256 in manifest also fails closed with PROMOTED_DB_MISMATCH
      const manifestRaw = JSON.parse(fs.readFileSync(inspect.incompleteStaging.manifestPath, 'utf8'));
      delete manifestRaw.stagedDbSha256;
      fs.writeFileSync(inspect.incompleteStaging.manifestPath, JSON.stringify(manifestRaw, null, 2), 'utf8');
      const missingHashInspect = inspectPortableMigrationState({
        targetDataRoot: portableData,
        legacyAppDataRoot: legacyRoot,
      });
      assert.equal(missingHashInspect.action, 'recover_database_promoted_receipt_pending');
      if (missingHashInspect.action === 'recover_database_promoted_receipt_pending') {
        const missingHashFail = finalizePromotedDatabaseReceipt({
          targetDataRoot: portableData,
          incompleteStaging: missingHashInspect.incompleteStaging,
        });
        assert.equal(missingHashFail.ok, false);
        if (!missingHashFail.ok) assert.equal(missingHashFail.code, 'PROMOTED_DB_MISMATCH');
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('23. Repeated receipt recovery retries succeed without overwriting verified archive or losing data', () => {
    const tmp = makeTempDir();
    const appData = path.join(tmp, 'AppData');
    const portableData = path.join(tmp, 'Portable', 'data');
    fs.mkdirSync(portableData, { recursive: true });
    try {
      const { legacyRoot } = seedLegacyWorkspace(appData, { withArtifacts: true });
      const failed = executeLegacyMigrationToPortable({
        legacyAppDataRoot: legacyRoot,
        targetDataRoot: portableData,
        hooks: {
          writeReceipt: () => {
            throw new Error('initial receipt EIO');
          },
        },
      });
      assert.equal(failed.ok, false);

      const inspect1 = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect1.action, 'recover_database_promoted_receipt_pending');
      if (inspect1.action !== 'recover_database_promoted_receipt_pending') {
        throw new Error('expected recover_database_promoted_receipt_pending');
      }

      // Retry 1: receipt write still fails transiently — both DB and staging remain preserved
      const retry1 = finalizePromotedDatabaseReceipt({
        targetDataRoot: portableData,
        incompleteStaging: inspect1.incompleteStaging,
        hooks: {
          writeReceipt: () => {
            throw new Error('second transient receipt EIO');
          },
        },
      });
      assert.equal(retry1.ok, false);
      if (!retry1.ok) {
        assert.equal(retry1.code, 'DATABASE_PROMOTED_RECEIPT_PENDING');
        assert.equal(retry1.preservedPromotedDb, true);
        assert.equal(retry1.preservedStaging, true);
      }

      // Retry 2: receipt writes & verifies, archive writes & verifies, staging cleanup fails transiently
      const retry2 = finalizePromotedDatabaseReceipt({
        targetDataRoot: portableData,
        incompleteStaging: inspect1.incompleteStaging,
        hooks: {
          archiveHooks: {
            removeStagingDir: () => {
              throw new Error('EBUSY staging dir');
            },
          },
        },
      });
      if (!retry2.ok) throw new Error(`Expected retry2 ok, got ${retry2.code}: ${retry2.message}`);
      assert.equal(retry2.cleanupCompleted, false);
      assert.ok(retry2.cleanupWarning);
      const manifestBeforeRetry3 = fs.readFileSync(
        path.join(retry2.archiveDir, RECOVERY_ARCHIVE_MANIFEST_FILENAME),
        'utf8',
      );

      // Retry 3: finishes removing staging without overwriting the previously verified archive
      const inspect3 = inspectPortableMigrationState({ targetDataRoot: portableData, legacyAppDataRoot: legacyRoot });
      assert.equal(inspect3.action, 'recover_database_promoted_receipt_pending');
      if (inspect3.action !== 'recover_database_promoted_receipt_pending') {
        throw new Error('expected recover_database_promoted_receipt_pending before final cleanup');
      }
      const retry3 = finalizePromotedDatabaseReceipt({
        targetDataRoot: portableData,
        incompleteStaging: inspect3.incompleteStaging,
      });
      if (!retry3.ok) throw new Error(`Expected retry3 ok, got ${retry3.code}: ${retry3.message}`);
      assert.equal(retry3.cleanupCompleted, true);
      assert.equal(
        fs.readFileSync(path.join(retry3.archiveDir, RECOVERY_ARCHIVE_MANIFEST_FILENAME), 'utf8'),
        manifestBeforeRetry3,
      );
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_STAGING_SUBDIR)), false);
      assert.equal(fs.existsSync(path.join(portableData, MIGRATION_RECEIPT_FILENAME)), true);

      // Final inspection confirms clean already_completed state
      const inspectFinal = inspectPortableMigrationState({
        targetDataRoot: portableData,
        legacyAppDataRoot: legacyRoot,
      });
      assert.equal(inspectFinal.action, 'none');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
