import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { PermissionDeniedError, PermissionManager } from '../backend/permissions/permissionManager';

test('PermissionManager enforces READ/PROPOSE/EXECUTE boundary and blocks tampered payloads', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdw-perm-'));
  const migrationsDir = path.resolve(process.cwd(), 'backend/database/migrations');
  const db = new WorkspaceDatabase(':memory:', migrationsDir);
  const pm = new PermissionManager(db);

  try {
    const now = new Date().toISOString();
    db.upsertProject({
      id: 'proj_1',
      name: 'TestUnity',
      rootPath: tmpDir,
      engineType: 'unity',
      engineVersion: '6000.0.28f1',
      gitInitialized: false,
      gitBranch: null,
      lastAccessedAt: now,
      createdAt: now,
    });
    db.createTask({
      id: 'task_1',
      projectId: 'proj_1',
      title: 'Prototype movement',
      status: 'awaiting_approval',
      createdAt: now,
    });

    // Mode escalation check
    assert.throws(() => pm.assertModeAllows('READ', 'EXECUTE'), PermissionDeniedError);
    assert.throws(() => pm.assertModeAllows('PROPOSE', 'EXECUTE'), PermissionDeniedError);
    assert.doesNotThrow(() => pm.assertModeAllows('EXECUTE', 'EXECUTE'));

    // Malicious path traversal inside proposed batch is rejected upfront
    assert.throws(() =>
      pm.proposeBatch({
        projectId: 'proj_1',
        projectRoot: tmpDir,
        taskId: 'task_1',
        title: 'Malicious proposal',
        summary: 'Should fail',
        operations: [
          {
            operationType: 'file_modify',
            targetPath: '../../Windows/win.ini',
            description: 'Escape attempt',
            consequences: 'None',
            beforeContent: '',
            afterContent: 'hacked',
          },
        ],
      }),
    );

    const batch = pm.proposeBatch({
      projectId: 'proj_1',
      projectRoot: tmpDir,
      taskId: 'task_1',
      title: 'Add dash script',
      summary: 'Creates Dash.cs',
      operations: [
        {
          operationType: 'file_create',
          targetPath: 'Assets/Scripts/Dash.cs',
          description: 'Create Dash script',
          consequences: 'Triggers Unity C# compile',
          beforeContent: null,
          afterContent: 'public class Dash {}',
        },
      ],
    });

    const op = batch.operations[0];

    // Cannot execute before explicit approval
    assert.throws(
      () =>
        pm.verifyAuthorizedExecution(op.id, {
          projectId: 'proj_1',
          operationType: 'file_create',
          targetPath: 'Assets/Scripts/Dash.cs',
          afterContent: 'public class Dash {}',
        }),
      PermissionDeniedError,
    );

    // Approve explicitly
    pm.recordDecision(op.id, 'approve');

    // Tampering with payload after approval MUST fail integrity hash check
    assert.throws(
      () =>
        pm.verifyAuthorizedExecution(op.id, {
          projectId: 'proj_1',
          operationType: 'file_create',
          targetPath: 'Assets/Scripts/Dash.cs',
          afterContent: 'public class Dash { /* injected malicious code */ }',
        }),
      PermissionDeniedError,
    );

    // Exact approved payload passes verification
    const verified = pm.verifyAuthorizedExecution(op.id, {
      projectId: 'proj_1',
      operationType: 'file_create',
      targetPath: 'Assets/Scripts/Dash.cs',
      afterContent: 'public class Dash {}',
    });
    assert.equal(verified.status, 'approved');
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
