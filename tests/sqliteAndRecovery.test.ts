import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { RecoveryService } from '../backend/history/recoveryService';

test('SQLite rejects storing credentials and RecoveryService restores files, rolls back tasks, and handles crash recovery', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-rec-'));
  const migrationsDir = path.resolve(process.cwd(), 'backend/database/migrations');
  let db: WorkspaceDatabase | null = null;
  let testError: unknown = null;

  try {
    const activeDb = new WorkspaceDatabase(':memory:', migrationsDir);
    db = activeDb;
    const recovery = new RecoveryService(activeDb);

    // Database must refuse to persist secrets/API keys
    assert.throws(() => activeDb.setSetting('gemini_api_key', 'AIzaFake'), /credentials/i);
    activeDb.setSetting('active_gemini_model', 'gemini-2.5-pro');
    assert.equal(activeDb.getSetting('active_gemini_model'), 'gemini-2.5-pro');

    const now = new Date().toISOString();
    db.upsertProject({
      id: 'proj_rec',
      name: 'RecoveryTest',
      rootPath: tmpDir,
      engineType: 'unity',
      engineVersion: '6000.0.28f1',
      gitInitialized: false,
      gitBranch: null,
      lastAccessedAt: now,
      createdAt: now,
    });
    db.createTask({
      id: 'task_rec_1',
      projectId: 'proj_rec',
      title: 'Modify Motor & Create Profile',
      status: 'in_progress',
      createdAt: now,
    });

    // Seed original file + an unrelated user file
    fs.mkdirSync(path.join(tmpDir, 'Assets/Scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Motor.cs'), '// original motor');
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/UserNotes.cs'), '// unrelated user edits');

    // Capture pre-change snapshots for modified file + newly created file
    const snapExisting = recovery.capturePreChangeSnapshot('proj_rec', tmpDir, 'task_rec_1', 'Assets/Scripts/Motor.cs', '// new motor');
    const snapNew = recovery.capturePreChangeSnapshot('proj_rec', tmpDir, 'task_rec_1', 'Assets/Scripts/Profile.cs', '// new profile');

    // Apply agent changes
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Motor.cs'), '// new motor');
    fs.writeFileSync(path.join(tmpDir, 'Assets/Scripts/Profile.cs'), '// new profile');

    // Simulate crash recovery detecting in_progress task
    const recovered = recovery.recoverInterruptedTasks();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].taskId, 'task_rec_1');

    // Roll back entire task: Motor.cs restored, Profile.cs removed, UserNotes.cs untouched
    const rollback = recovery.rollbackTask('proj_rec', tmpDir, 'task_rec_1');
    assert.equal(rollback.restoredCount, 2);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'Assets/Scripts/Motor.cs'), 'utf8'), '// original motor');
    assert.equal(fs.existsSync(path.join(tmpDir, 'Assets/Scripts/Profile.cs')), false);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'Assets/Scripts/UserNotes.cs'), 'utf8'), '// unrelated user edits');

    // Verify restore itself was logged
    const logs = db.listActivityLogs('proj_rec');
    assert.ok(logs.some((l) => l.eventType === 'restore_executed'));
    assert.ok(snapExisting.id && snapNew.id);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    const cleanupErrors: unknown[] = [];
    if (db) {
      const handle = db;
      db = null;
      try {
        handle.close();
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
});
