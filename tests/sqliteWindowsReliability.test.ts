import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
  WorkspaceDatabase,
  validateAndSortMigrationFiles,
} from '../backend/database/sqliteDatabase';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend', 'database', 'migrations');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyCanonicalMigrations(destDir: string, maxPrefixInclusive: number): string[] {
  fs.mkdirSync(destDir, { recursive: true });
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => {
      const m = /^(\d{3,})_/.exec(f);
      return m ? Number.parseInt(m[1], 10) <= maxPrefixInclusive : false;
    });
  for (const file of files) {
    fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(destDir, file));
  }
  return files;
}

// ============================================================================
// Test A — Constructor failure cleanup
// ============================================================================

test('Phase 2 Test A: WorkspaceDatabase closes handle on migration failure, preserves original error, and releases Windows file locks', () => {
  const dir = makeTempDir('qpo-sqlite-ctor-fail-');
  const migDir = path.join(dir, 'migrations');
  const dbPath = path.join(dir, 'ctor-fail.sqlite');
  const renamedDbPath = path.join(dir, 'ctor-fail-renamed.sqlite');

  try {
    copyCanonicalMigrations(migDir, 1);
    fs.writeFileSync(
      path.join(migDir, '002_deliberate_failure.sql'),
      'ALTER TABLE intentionally_missing_table ADD COLUMN broken_col TEXT;\n',
      'utf8',
    );

    assert.throws(
      () => new WorkspaceDatabase(dbPath, migDir),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /no such table:\s*intentionally_missing_table/i);
        return true;
      },
    );

    // Verify 001 committed and 002 rolled back cleanly, then close read-only probe in finally
    let probe: DatabaseSync | null = null;
    try {
      probe = new DatabaseSync(dbPath, { readOnly: true });
      const applied = probe
        .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
        .all() as Array<{ version: string }>;
      assert.deepEqual(
        applied.map((r) => r.version),
        ['001_initial_schema.sql'],
      );
    } finally {
      probe?.close();
    }

    // On Windows NTFS, renameSync/unlinkSync/rmSync fail with EPERM/EBUSY if any SQLite/WAL/SHM handle leaked open.
    fs.renameSync(dbPath, renamedDbPath);
    assert.equal(fs.existsSync(renamedDbPath), true);
    assert.equal(fs.existsSync(dbPath), false);

    // Cleanly delete sidecar WAL/SHM if present and the entire directory
    for (const suffix of ['', '-wal', '-shm']) {
      const candidate = suffix === '' ? renamedDbPath : `${dbPath}${suffix}`;
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(dir), false);
});

test('Phase 2 Test A (memory & read-only): constructor failure cleans up cleanly for :memory: and corrupt read-only files', () => {
  const dir = makeTempDir('qpo-sqlite-ctor-mem-ro-');
  const migDir = path.join(dir, 'migrations');
  const badFile = path.join(dir, 'not-a-sqlite-db.sqlite');

  try {
    fs.mkdirSync(migDir, { recursive: true });
    fs.writeFileSync(path.join(migDir, '001_bad_memory_sql.sql'), 'CREATE TABLE (INVALID SYNTAX;\n', 'utf8');

    assert.throws(
      () => new WorkspaceDatabase(':memory:', migDir),
      (err: unknown) => err instanceof Error && /syntax error/i.test(err.message),
    );

    // Corrupt non-SQLite file opened read-write fails during PRAGMA journal_mode = WAL and must close handle cleanly
    fs.writeFileSync(badFile, 'NOT A VALID SQLITE DATABASE HEADER', 'utf8');
    assert.throws(
      () => new WorkspaceDatabase(badFile, MIGRATIONS_DIR),
      (err: unknown) => err instanceof Error && /not a database|malformed|corrupt/i.test(err.message),
    );
    // File must be removable without EPERM/EBUSY
    fs.unlinkSync(badFile);
    assert.equal(fs.existsSync(badFile), false);

    // Read-only mode against missing file throws cleanly without leaking handles, and valid read-only DB opens/closes cleanly
    const missingFile = path.join(dir, 'does-not-exist.sqlite');
    assert.throws(() => new WorkspaceDatabase(missingFile, MIGRATIONS_DIR, { readOnly: true }));

    const validFile = path.join(dir, 'valid-ro.sqlite');
    let rw: WorkspaceDatabase | null = null;
    try {
      rw = new WorkspaceDatabase(validFile, MIGRATIONS_DIR);
    } finally {
      rw?.close({ checkpointMode: 'TRUNCATE' });
    }
    let ro: WorkspaceDatabase | null = null;
    try {
      ro = new WorkspaceDatabase(validFile, MIGRATIONS_DIR, { readOnly: true });
      assert.ok(ro.getConnection());
    } finally {
      ro?.close({ checkpointMode: 'NONE' });
    }
    fs.unlinkSync(validFile);
    assert.equal(fs.existsSync(validFile), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// Test B — Duplicate migration prefix & canonical filename validation
// ============================================================================

test('Phase 2 Test B: duplicate numeric migration prefixes fail fast before applying any migration and list both filenames', () => {
  const dir = makeTempDir('qpo-sqlite-dup-prefix-');
  const migDir = path.join(dir, 'migrations');
  const dbPath = path.join(dir, 'dup-prefix.sqlite');

  try {
    copyCanonicalMigrations(migDir, 4);
    fs.writeFileSync(
      path.join(migDir, '004_duplicate_shadow.sql'),
      'ALTER TABLE execution_tasks ADD COLUMN approved_plan_hash TEXT;\n',
      'utf8',
    );

    assert.throws(
      () => new WorkspaceDatabase(dbPath, migDir),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Duplicate SQLite migration numeric prefix/i);
        assert.ok(err.message.includes('004_execution_hardening.sql'), `Missing original filename in: ${err.message}`);
        assert.ok(err.message.includes('004_duplicate_shadow.sql'), `Missing duplicate filename in: ${err.message}`);
        return true;
      },
    );

    // Confirm ZERO migrations were executed (schema_migrations must not even have been created)
    let probe: DatabaseSync | null = null;
    try {
      probe = new DatabaseSync(dbPath, { readOnly: true });
      const tables = probe
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      assert.deepEqual(tables, []);
    } finally {
      probe?.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(dir), false);
});

test('Phase 2 Test B (variants): rejects zero-padded duplicate prefixes and non-canonical stray filenames', () => {
  assert.throws(
    () =>
      validateAndSortMigrationFiles('/tmp/migs', [
        '001_initial_schema.sql',
        '004_execution_hardening.sql',
        '0004_execution_hardening_alt.sql',
      ]),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes('004_execution_hardening.sql') &&
      err.message.includes('0004_execution_hardening_alt.sql'),
  );

  assert.throws(
    () =>
      validateAndSortMigrationFiles('/tmp/migs', [
        '001_initial_schema.sql',
        '004_execution_hardening (1).sql',
      ]),
    (err: unknown) =>
      err instanceof Error &&
      /Invalid SQLite migration filename/i.test(err.message) &&
      err.message.includes('004_execution_hardening (1).sql'),
  );
});

// ============================================================================
// Test C — Migration concurrency (two real processes opening same unmigrated DB)
// ============================================================================

function runConcurrentInitializerProcess(dbPath: string, migrationsDir: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const dbModuleUrl = pathToFileURL(path.resolve(process.cwd(), 'backend', 'database', 'sqliteDatabase.ts')).href;
    const script = `
      import { WorkspaceDatabase } from ${JSON.stringify(dbModuleUrl)};
      const db = new WorkspaceDatabase(process.env.QPO_TEST_DB_PATH, process.env.QPO_TEST_MIG_DIR);
      try {
        const rows = db.getConnection().prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all();
        console.log(JSON.stringify({ ok: true, count: rows.length }));
      } finally {
        db.close({ checkpointMode: 'NONE' });
      }
    `;

    // Invoke via the exact same node + tsx loader active in the parent test process
    const child = spawn(
      process.execPath,
      [...process.execArgv, '--input-type=module', '-e', script],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          QPO_TEST_DB_PATH: dbPath,
          QPO_TEST_MIG_DIR: migrationsDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

test('Phase 2 Test C: two concurrent processes initializing the same unmigrated SQLite DB apply each migration exactly once', async () => {
  const dir = makeTempDir('qpo-sqlite-concurrency-');
  const expectedFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  try {
    // Run 2 independent concurrent-startup trials against fresh unmigrated DBs
    for (let trial = 1; trial <= 2; trial++) {
      const dbPath = path.join(dir, `concurrent-trial-${trial}.sqlite`);

      const [resA, resB] = await Promise.all([
        runConcurrentInitializerProcess(dbPath, MIGRATIONS_DIR),
        runConcurrentInitializerProcess(dbPath, MIGRATIONS_DIR),
      ]);

      assert.equal(resA.code, 0, `Trial ${trial} process A failed (code=${resA.code}): ${resA.stderr}`);
      assert.equal(resB.code, 0, `Trial ${trial} process B failed (code=${resB.code}): ${resB.stderr}`);

      let verifyDb: WorkspaceDatabase | null = null;
      try {
        verifyDb = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
        const conn = verifyDb.getConnection();

        const applied = conn
          .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
          .all() as Array<{ version: string }>;
        assert.deepEqual(
          applied.map((r) => r.version),
          expectedFiles,
          `Trial ${trial} expected exact 12 migrations applied once`,
        );

        const integrity = conn.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
        assert.equal(integrity.integrity_check, 'ok');

        const fkViolations = conn.prepare('PRAGMA foreign_key_check').all();
        assert.equal(fkViolations.length, 0);

        const journal = conn.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
        const sync = conn.prepare('PRAGMA synchronous').get() as { synchronous: number };
        const busy = conn.prepare('PRAGMA busy_timeout').get() as { timeout: number };
        assert.equal(journal.journal_mode, 'wal');
        assert.equal(sync.synchronous, 2);
        assert.equal(busy.timeout, DEFAULT_SQLITE_BUSY_TIMEOUT_MS);
      } finally {
        verifyDb?.close({ checkpointMode: 'TRUNCATE' });
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(dir), false);
});

// ============================================================================
// Test D — Existing 001–012 migration chain & incremental upgrade compatibility
// ============================================================================

test('Phase 2 Test D: full 001–012 chain and incremental upgrades (001–003 -> 001–005 -> 001–012) preserve all data and durability pragmas', () => {
  const dir = makeTempDir('qpo-sqlite-compat-');
  const mig001To003 = path.join(dir, 'mig-001-003');
  const mig001To005 = path.join(dir, 'mig-001-005');
  const dbPath = path.join(dir, 'incremental-upgrade.sqlite');
  const now = '2026-12-27T00:00:00.000Z';

  try {
    copyCanonicalMigrations(mig001To003, 3);
    copyCanonicalMigrations(mig001To005, 5);

    // Stage 1: Initialize with 001–003 and seed project + conversation + message + settings
    let dbStage1: WorkspaceDatabase | null = null;
    try {
      dbStage1 = new WorkspaceDatabase(dbPath, mig001To003);
      dbStage1.upsertProject({
        id: 'proj_compat_1',
        name: 'CompatStudio',
        rootPath: 'C:\\Projects\\CompatStudio',
        engineType: 'unity',
        engineVersion: '6000.0.28f1',
        gitInitialized: true,
        gitBranch: 'main',
        lastAccessedAt: now,
        createdAt: now,
      });
      dbStage1.createConversation({
        id: 'conv_compat_1',
        projectId: 'proj_compat_1',
        title: 'Compat Thread',
        cliSessionId: null,
        model: 'gemini-2.5-pro',
        createdAt: now,
        updatedAt: now,
      });
      dbStage1.setSetting('compat_flag', 'preserved_v1');
    } finally {
      dbStage1?.close({ checkpointMode: 'TRUNCATE' });
    }

    // Stage 2: Upgrade to 001–005 (applies 004_execution_hardening + 005_hybrid_execution_providers)
    let dbStage2: WorkspaceDatabase | null = null;
    try {
      dbStage2 = new WorkspaceDatabase(dbPath, mig001To005);
      const cols = dbStage2
        .getConnection()
        .prepare('PRAGMA table_info(execution_tasks)')
        .all() as Array<{ name: string }>;
      const colNames = new Set(cols.map((c) => c.name));
      assert.ok(colNames.has('approved_plan_hash'), '004 must add approved_plan_hash column');
      assert.ok(colNames.has('execution_provider'), '005 must add execution_provider column');
      assert.equal(dbStage2.getProject('proj_compat_1')?.name, 'CompatStudio');
      assert.equal(dbStage2.getSetting('compat_flag'), 'preserved_v1');
    } finally {
      dbStage2?.close({ checkpointMode: 'TRUNCATE' });
    }

    // Stage 3: Upgrade to full 001–012
    let dbStage3: WorkspaceDatabase | null = null;
    try {
      dbStage3 = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
      const conn = dbStage3.getConnection();

      const applied = conn
        .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
        .all() as Array<{ version: string }>;
      assert.equal(applied.length, 13);
      assert.equal(applied[0].version, '001_initial_schema.sql');
      assert.equal(applied[3].version, '004_execution_hardening.sql');
      assert.equal(applied[11].version, '012_snapshots_project_created_index.sql');
      assert.equal(applied[12].version, '013_trusted_identity_and_shared_project_mind.sql');

      assert.equal(dbStage3.getProject('proj_compat_1')?.name, 'CompatStudio');
      assert.equal(dbStage3.listConversations('proj_compat_1').length, 1);
      assert.equal(dbStage3.getSetting('compat_flag'), 'preserved_v1');

      const integrity = conn.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      assert.equal(integrity.integrity_check, 'ok');
      assert.equal(conn.prepare('PRAGMA foreign_key_check').all().length, 0);
      assert.equal((conn.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
      assert.equal((conn.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
      assert.equal((conn.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous, 2);
      assert.equal((conn.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout, 5000);
    } finally {
      dbStage3?.close({ checkpointMode: 'TRUNCATE' });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(dir), false);
});
