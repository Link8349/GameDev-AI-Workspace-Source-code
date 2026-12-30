import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { SQLITE_MIGRATION_COUNT } from '../shared/migrationRegistry';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend', 'database', 'migrations');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedProjectAndTask(db: WorkspaceDatabase, projectId: string, taskId: string, rootDir: string): void {
  const now = new Date().toISOString();
  db.upsertProject({
    id: projectId,
    name: `Project ${projectId}`,
    rootPath: rootDir,
    engineType: 'unity',
    engineVersion: '6000.0',
    gitInitialized: false,
    gitBranch: null,
    lastAccessedAt: now,
    createdAt: now,
  });
  db.createTask({
    id: taskId,
    projectId,
    title: `Task ${taskId}`,
    status: 'completed',
    createdAt: now,
  });
}

test('Phase 3 Migration 012: adds ONLY C1 index with exact columns/order and leaves integrity + FKs clean', () => {
  const dir = makeTempDir('qpo-p3-m012-');
  const dbPath = path.join(dir, 'm012.sqlite');
  const db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  try {
    const raw = db.getConnection();

    // Verify Migration 012 is registered alongside all shipped migrations (001–013)
    const migrations = raw
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: string }>;
    assert.ok(migrations.length >= 12);
    assert.equal(migrations[11].version, '012_snapshots_project_created_index.sql');

    // Verify C1 index exists with exact columns and sort directions (project_id ASC, created_at DESC)
    const xinfo = raw
      .prepare('PRAGMA index_xinfo(idx_snapshots_project_created)')
      .all() as Array<{ seqno: number; name: string | null; desc: number; key: number }>;
    const keyCols = xinfo.filter((c) => c.key === 1).sort((a, b) => a.seqno - b.seqno);
    assert.equal(keyCols.length, 2);
    assert.equal(keyCols[0].name, 'project_id');
    assert.equal(keyCols[0].desc, 0);
    assert.equal(keyCols[1].name, 'created_at');
    assert.equal(keyCols[1].desc, 1);

    // Confirm rejected/conditional indexes (C2, C3, C4) were NOT added
    const allIdxNames = (
      raw.prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all() as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    assert.equal(allIdxNames.length, 65); // 56 pre-existing + 1 (012 C1) + 8 (013 trusted identity & shared mind)
    assert.ok(allIdxNames.includes('idx_snapshots_project_created'));
    assert.ok(allIdxNames.includes('idx_snapshots_task')); // Existing index preserved
    assert.ok(!allIdxNames.includes('idx_snapshots_task_created'));
    assert.ok(!allIdxNames.includes('idx_exec_tasks_state_updated'));
    assert.ok(!allIdxNames.includes('idx_exec_locks_project_acquired'));

    // Confirm integrity and foreign keys
    const integrity = raw.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    assert.equal(integrity.integrity_check, 'ok');
    const fkIssues = raw.prepare('PRAGMA foreign_key_check').all();
    assert.equal(fkIssues.length, 0);

    // Confirm EXPLAIN QUERY PLAN for actual production query uses C1 with NO temp B-tree sort
    const plan = (
      raw
        .prepare('EXPLAIN QUERY PLAN SELECT * FROM file_snapshots WHERE project_id = ? ORDER BY created_at DESC')
        .all('proj_a') as Array<{ detail: string }>
    ).map((r) => r.detail);
    assert.ok(plan.some((p) => p.includes('idx_snapshots_project_created')), `Unexpected plan: ${plan.join(' | ')}`);
    assert.ok(!plan.some((p) => p.includes('TEMP B-TREE')), `Unexpected temp sort: ${plan.join(' | ')}`);
  } finally {
    db.close({ checkpointMode: 'NONE' });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 3 Migration 012: snapshot create, DESC ordering, filtering, and delete behave accurately', () => {
  const dir = makeTempDir('qpo-p3-crud-');
  const dbPath = path.join(dir, 'crud.sqlite');
  const db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  try {
    seedProjectAndTask(db, 'proj_a', 'task_a', path.join(dir, 'proj_a'));
    seedProjectAndTask(db, 'proj_b', 'task_b', path.join(dir, 'proj_b'));

    const timestamps = [
      '2026-12-01T10:00:00.000Z',
      '2026-12-01T10:05:00.000Z',
      '2026-12-01T10:02:00.000Z',
    ];
    for (let i = 0; i < timestamps.length; i++) {
      db.insertFileSnapshot({
        id: `snap_a_${i}`,
        taskId: 'task_a',
        projectId: 'proj_a',
        relativePath: `Assets/A_${i}.cs`,
        existedBefore: true,
        beforeContent: `// ${i}`,
        beforeSha256: `sha_${i}`,
        afterSha256: `asha_${i}`,
        createdAt: timestamps[i],
      });
    }
    db.insertFileSnapshot({
      id: 'snap_b_0',
      taskId: 'task_b',
      projectId: 'proj_b',
      relativePath: 'Assets/B_0.cs',
      existedBefore: true,
      beforeContent: '// b',
      beforeSha256: 'sha_b',
      afterSha256: 'asha_b',
      createdAt: '2026-12-01T11:00:00.000Z',
    });

    const listA = db.listFileSnapshots('proj_a');
    assert.deepEqual(
      listA.map((s) => s.id),
      ['snap_a_1', 'snap_a_2', 'snap_a_0'],
    );
    const listB = db.listFileSnapshots('proj_b');
    assert.deepEqual(listB.map((s) => s.id), ['snap_b_0']);

    // Deletion removes target row cleanly without affecting other snapshots
    db.getConnection().prepare('DELETE FROM file_snapshots WHERE id = ?').run('snap_a_2');
    assert.deepEqual(
      db.listFileSnapshots('proj_a').map((s) => s.id),
      ['snap_a_1', 'snap_a_0'],
    );
  } finally {
    db.close({ checkpointMode: 'NONE' });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 3 Migration 012: upgrades 001–011 DB cleanly without data loss and reopens idempotently', () => {
  const dir = makeTempDir('qpo-p3-upgrade-');
  const preMigDir = path.join(dir, 'migrations-001-011');
  fs.mkdirSync(preMigDir, { recursive: true });
  for (const file of fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    if (file < '012_') {
      fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(preMigDir, file));
    }
  }

  const dbPath = path.join(dir, 'upgrade.sqlite');
  const preDb = new WorkspaceDatabase(dbPath, preMigDir);
  seedProjectAndTask(preDb, 'proj_up', 'task_up', dir);
  preDb.insertFileSnapshot({
    id: 'snap_pre_1',
    taskId: 'task_up',
    projectId: 'proj_up',
    relativePath: 'Assets/KeepMe.cs',
    existedBefore: true,
    beforeContent: 'class KeepMe {}',
    beforeSha256: 'keep_sha',
    afterSha256: 'keep_after',
    createdAt: '2026-12-01T09:00:00.000Z',
  });
  preDb.close({ checkpointMode: 'TRUNCATE' });

  // Upgrade to 001–012
  const upgraded = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  try {
    const snaps = upgraded.listFileSnapshots('proj_up');
    assert.equal(snaps.length, 1);
    assert.equal(snaps[0].id, 'snap_pre_1');
    assert.equal(snaps[0].beforeContent, 'class KeepMe {}');

    const raw = upgraded.getConnection();
    const mCount = (raw.prepare('SELECT COUNT(*) as c FROM schema_migrations').get() as { c: number }).c;
    assert.equal(mCount, SQLITE_MIGRATION_COUNT);
    assert.equal((raw.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    assert.equal(raw.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    upgraded.close({ checkpointMode: 'TRUNCATE' });
  }

  // Reopen already-migrated DB idempotently
  const reopened = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);
  try {
    assert.equal(reopened.listFileSnapshots('proj_up').length, 1);
    assert.equal(
      (reopened.getConnection().prepare('SELECT COUNT(*) as c FROM schema_migrations').get() as { c: number }).c,
      SQLITE_MIGRATION_COUNT,
    );
  } finally {
    reopened.close({ checkpointMode: 'NONE' });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
