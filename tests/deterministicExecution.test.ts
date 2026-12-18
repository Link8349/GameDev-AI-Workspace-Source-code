import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import {
  DeterministicExecutionController,
  DiskExecutionFileAccessor,
  ExecutionAuthorizationError,
} from '../backend/execution/executionController';
import {
  InvalidExecutionStateTransitionError,
  assertValidExecutionTransition,
} from '../backend/execution/stateMachine';
import { RecoveryService } from '../backend/history/recoveryService';
import { TeamCollaborationService } from '../backend/team/teamService';

function createTempProjectFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-det-exec-'));
  const projectRoot = path.join(dir, 'UnityGame');
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Scripts'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Packages'), { recursive: true });
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scripts', 'Motor.cs'),
    'public class Motor { public float speed = 5f; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scripts', 'Combat.cs'),
    'public class Combat { public int damage = 10; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scripts', 'UserNotes.cs'),
    '// Unrelated user file that must never be modified or clobbered\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Packages', 'manifest.json'),
    JSON.stringify({ dependencies: { 'com.unity.inputsystem': '1.11.2' } }, null, 2),
    'utf8',
  );

  const dbPath = path.join(dir, 'workspace.sqlite');
  const migrationsDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
  const db = new WorkspaceDatabase(dbPath, migrationsDir);
  const recoveryService = new RecoveryService(db);
  const teamService = new TeamCollaborationService(db);

  const projectId = 'proj_det_test';
  db.upsertProject({
    id: projectId,
    name: 'DetTestUnity',
    rootPath: projectRoot,
    engineType: 'unity',
    engineVersion: '6000.0.28f1',
    gitInitialized: false,
    gitBranch: 'main',
    lastAccessedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  });

  const teamSnap = teamService.getOrInitWorkspace(projectId);
  const owner = teamSnap.members[0];

  const controller = new DeterministicExecutionController({
    db,
    teamService,
    recoveryService,
    resolver: {
      resolveAccessor: () => new DiskExecutionFileAccessor(projectRoot),
      resolveProjectMeta: () => ({
        engineType: 'unity',
        engineVersion: '6000.0.28f1',
        rootPath: projectRoot,
        gitBranch: 'main',
      }),
    },
  });

  const cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { dir, projectRoot, projectId, db, teamService, teamSnap, owner, controller, cleanup };
}

test('Migration 003 upgrades v1.0.0 + v1.1.0 database without losing existing data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig003-'));
  const mig001And002Dir = path.join(dir, 'migs_12');
  fs.mkdirSync(mig001And002Dir, { recursive: true });
  const realMigDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
  fs.copyFileSync(path.join(realMigDir, '001_initial_schema.sql'), path.join(mig001And002Dir, '001_initial_schema.sql'));
  fs.copyFileSync(path.join(realMigDir, '002_team_collaboration.sql'), path.join(mig001And002Dir, '002_team_collaboration.sql'));

  const dbPath = path.join(dir, 'upgrade.sqlite');
  const dbV11 = new WorkspaceDatabase(dbPath, mig001And002Dir);
  dbV11.upsertProject({
    id: 'proj_legacy',
    name: 'LegacyGame',
    rootPath: '/tmp/legacy',
    engineType: 'unity',
    engineVersion: '6000.0.28f1',
    gitInitialized: false,
    gitBranch: null,
    lastAccessedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  });
  const teamV11 = new TeamCollaborationService(dbV11).getOrInitWorkspace('proj_legacy');
  dbV11.close();

  // Reopen with full migrations directory (includes 003_deterministic_execution.sql)
  const dbV12 = new WorkspaceDatabase(dbPath, realMigDir);
  assert.equal(dbV12.getProject('proj_legacy')?.name, 'LegacyGame');
  assert.equal(dbV12.listTeamMembers(teamV11.team.id).length, teamV11.members.length);
  assert.deepEqual(dbV12.listExecutionTasks('proj_legacy'), []);
  dbV12.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('State machine strictly rejects invalid lifecycle transitions', () => {
  assert.doesNotThrow(() => assertValidExecutionTransition('IDLE', 'PLANNING'));
  assert.doesNotThrow(() => assertValidExecutionTransition('EXECUTING', 'VERIFYING'));
  assert.throws(
    () => assertValidExecutionTransition('IDLE', 'COMPLETED'),
    InvalidExecutionStateTransitionError,
  );
  assert.throws(
    () => assertValidExecutionTransition('COMPLETED', 'EXECUTING'),
    InvalidExecutionStateTransitionError,
  );
  assert.throws(
    () => assertValidExecutionTransition('AWAITING_APPROVAL', 'VERIFYING'),
    InvalidExecutionStateTransitionError,
  );
});

test('Unauthorized operations: blocks traversal, read-only reviewer, unplanned edits, and unapproved sensitive ops', async () => {
  const fx = createTempProjectFixture();
  try {
    // 1. Path traversal blocked
    await assert.rejects(
      () =>
        fx.controller.createAndPlanTask({
          projectId: fx.projectId,
          agentId: 'Agent-A',
          userId: fx.owner.displayName,
          memberId: fx.owner.id,
          objective: 'Attempt traversal',
          executionMode: 'strict_deterministic',
          targetFiles: ['../outside-secret.txt'],
          steps: [
            {
              title: 'Escape root',
              description: 'Try writing outside project root',
              operationType: 'file_create',
              targetPath: '../outside-secret.txt',
              proposedContent: 'nope',
            },
          ],
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'PATH_BOUNDARY',
    );

    // 2. Read-only reviewer cannot create a mutating task
    const withReviewer = fx.teamService.addMember({
      teamId: fx.teamSnap.team.id,
      actorMemberId: fx.owner.id,
      displayName: 'Sam Reviewer',
      email: 'sam@studio.dev',
      role: 'reviewer',
      specialty: 'QA',
      agentName: 'QA-Agent',
      agentModel: 'gemini-2.5-flash',
    });
    const reviewer = withReviewer.members.find((m) => m.email === 'sam@studio.dev')!;

    const reviewerTask = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: reviewer.agentName,
      userId: reviewer.displayName,
      memberId: reviewer.id,
      objective: 'Reviewer tries to edit Motor.cs',
      executionMode: 'controlled',
      targetFiles: ['Assets/Scripts/Motor.cs'],
      steps: [
        {
          title: 'Edit Motor.cs',
          description: 'Unauthorized mutation',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: '// hacked',
        },
      ],
    });
    assert.equal(reviewerTask.task.state, 'REJECTED');
    assert.match(reviewerTask.task.errorMessage ?? '', /read-only/i);

    // 3. Unplanned file modification blocked in Strict Deterministic Mode
    const strictTask = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Strict',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Modify only Motor.cs',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/Motor.cs'],
      steps: [
        {
          title: 'Update Motor.cs',
          description: 'Tune speed',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 9f; }\n',
        },
      ],
    });
    assert.equal(strictTask.task.state, 'AWAITING_APPROVAL');
    fx.controller.approveOrRejectPlan({
      taskId: strictTask.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    await assert.rejects(
      () =>
        fx.controller.executeToolCall({
          taskId: strictTask.task.id,
          stepId: strictTask.task.plannedSteps[0].id,
          actorMemberId: fx.owner.id,
          idempotencyKey: 'unplanned-edit-key',
          operationType: 'file_modify',
          toolName: 'workspace.write_file',
          targetPath: 'Assets/Scripts/Combat.cs', // NOT in targetFiles!
          proposedContent: '// unplanned edit',
          accessor: new DiskExecutionFileAccessor(fx.projectRoot),
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'UNPLANNED_MODIFICATION',
    );
    fx.controller.cancelTask({ taskId: strictTask.task.id, actorMemberId: fx.owner.id });

    // 4. Sensitive operation requires explicit additional approval
    const sensitiveTask = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Sens',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Delete deprecated Combat.cs',
      executionMode: 'controlled',
      allowedOperations: ['file_delete'],
      targetFiles: ['Assets/Scripts/Combat.cs'],
      steps: [
        {
          title: 'Delete Combat.cs',
          description: 'Remove file',
          operationType: 'file_delete',
          targetPath: 'Assets/Scripts/Combat.cs',
        },
      ],
    });
    // Approve plan WITHOUT passing sensitiveApprovalStepIds
    fx.controller.approveOrRejectPlan({
      taskId: sensitiveTask.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    const paused = await fx.controller.executeApprovedTask({
      taskId: sensitiveTask.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(paused.task.state, 'AWAITING_APPROVAL');
    assert.equal(fs.existsSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Combat.cs')), true);
  } finally {
    fx.cleanup();
  }
});

test('Unexpected project state drift blocks execution and requires revalidation without overwriting external edits', async () => {
  const fx = createTempProjectFixture();
  try {
    const staged = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Drift',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Update Motor speed deterministically',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/Motor.cs'],
      steps: [
        {
          title: 'Modify Motor.cs',
          description: 'Set speed = 12f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 12f; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    // External teammate edit happens AFTER plan fingerprint was captured
    const externalEdit = 'public class Motor { public float speed = 99f; /* teammate edit */ }\n';
    fs.writeFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Motor.cs'), externalEdit, 'utf8');

    const blocked = await fx.controller.executeApprovedTask({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(blocked.task.state, 'BLOCKED');
    assert.match(blocked.task.blockReason ?? '', /modified externally/i);
    // Teammate edit MUST NOT be overwritten
    assert.equal(fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Motor.cs'), 'utf8'), externalEdit);

    // Explicit revalidation rebaselines fingerprint and returns to AWAITING_APPROVAL
    const revalidated = await fx.controller.revalidateBlockedTask({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
      resolution: 'rebaseline',
    });
    assert.equal(revalidated.task.state, 'AWAITING_APPROVAL');
    assert.notEqual(
      revalidated.task.projectStateFingerprint.fingerprintHash,
      staged.task.projectStateFingerprint.fingerprintHash,
    );
  } finally {
    fx.cleanup();
  }
});

test('Idempotency key prevents duplicate tool execution on retries', async () => {
  const fx = createTempProjectFixture();
  try {
    const staged = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Idem',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Idempotent update to Motor.cs',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/Motor.cs'],
      steps: [
        {
          title: 'Write Motor.cs',
          description: 'Single write',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 15f; }\n',
          idempotencyKey: 'idem-motor-write-001',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    const accessor = new DiskExecutionFileAccessor(fx.projectRoot);
    const step = staged.task.plannedSteps[0];

    const first = await fx.controller.executeToolCall({
      taskId: staged.task.id,
      stepId: step.id,
      actorMemberId: fx.owner.id,
      idempotencyKey: step.idempotencyKey,
      operationType: step.operationType,
      toolName: step.toolName,
      targetPath: step.targetPath,
      proposedContent: step.proposedContent,
      accessor,
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.record.status, 'succeeded');

    // Retry with identical idempotencyKey must NOT execute again
    const second = await fx.controller.executeToolCall({
      taskId: staged.task.id,
      stepId: step.id,
      actorMemberId: fx.owner.id,
      idempotencyKey: step.idempotencyKey,
      operationType: step.operationType,
      toolName: step.toolName,
      targetPath: step.targetPath,
      proposedContent: 'SHOULD_NEVER_OVERWRITE',
      accessor,
    });
    assert.equal(second.deduplicated, true);
    assert.equal(second.record.status, 'replayed_cached');
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Motor.cs'), 'utf8'),
      'public class Motor { public float speed = 15f; }\n',
    );
    assert.equal(fx.db.listExecutionToolCalls(staged.task.id).length, 1);
  } finally {
    fx.cleanup();
  }
});

test('Interrupted task recovery transitions crashed EXECUTING task to ROLLBACK_REQUIRED and releases locks', async () => {
  const fx = createTempProjectFixture();
  try {
    const staged = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Crash',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Multi-step interrupted task',
      executionMode: 'controlled',
      targetFiles: ['Assets/Scripts/Motor.cs', 'Assets/Scripts/Combat.cs'],
      steps: [
        {
          title: 'Step 1 Motor',
          description: 'Modify Motor',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 20f; }\n',
        },
        {
          title: 'Step 2 Combat',
          description: 'Modify Combat',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Combat.cs',
          proposedContent: 'public class Combat { public int damage = 35; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    // Execute only step 1, leaving task stuck in EXECUTING with active locks (simulating app crash)
    const partial = await fx.controller.executeApprovedTask({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
      stopAfterOneStep: true,
    });
    assert.equal(partial.task.state, 'EXECUTING');
    assert.equal(fx.db.listExecutionLocks(fx.projectId).length, 2);

    // Startup recovery runs
    const recovered = fx.controller.recoverInterruptedExecutionTasks();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].state, 'ROLLBACK_REQUIRED');
    assert.equal(fx.db.listExecutionLocks(fx.projectId).length, 0);

    // Safe rollback restores Motor.cs cleanly
    const rb = fx.controller.rollbackExecutionTask({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.deepEqual(rb.restoredFiles, ['Assets/Scripts/Motor.cs']);
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Motor.cs'), 'utf8'),
      'public class Motor { public float speed = 5f; }\n',
    );
  } finally {
    fx.cleanup();
  }
});

test('Concurrent agent modifications are blocked by task locks and teammate file claims', async () => {
  const fx = createTempProjectFixture();
  try {
    const taskA = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Alpha',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Alpha edits Motor.cs',
      executionMode: 'controlled',
      targetFiles: ['Assets/Scripts/Motor.cs'],
      steps: [
        {
          title: 'Modify Motor',
          description: 'Alpha change',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 8f; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: taskA.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    // Agent Beta tries to modify the same locked file -> BLOCKED
    const taskB = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Beta',
      userId: 'Teammate Beta',
      objective: 'Beta tries to edit Motor.cs simultaneously',
      executionMode: 'controlled',
      targetFiles: ['Assets/Scripts/Motor.cs'],
      steps: [
        {
          title: 'Conflicting Motor edit',
          description: 'Beta change',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 99f; }\n',
        },
      ],
    });
    assert.equal(taskB.task.state, 'BLOCKED');
    assert.match(taskB.task.blockReason ?? '', /actively locked/i);

    // Also test teammate file claim blocking
    const withTeammate = fx.teamService.addMember({
      teamId: fx.teamSnap.team.id,
      actorMemberId: fx.owner.id,
      displayName: 'Elena Combat Dev',
      email: 'elena@studio.dev',
      role: 'developer',
      specialty: 'Combat',
      agentName: 'Combat-Agent',
      agentModel: 'gemini-2.5-pro',
    });
    const elena = withTeammate.members.find((m) => m.email === 'elena@studio.dev')!;
    fx.teamService.setFileClaim({
      teamId: fx.teamSnap.team.id,
      memberId: elena.id,
      relativePath: 'Assets/Scripts/Combat.cs',
      action: 'claim',
    });

    const taskClaimConflict = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Alpha',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Edit file claimed by Elena',
      executionMode: 'controlled',
      targetFiles: ['Assets/Scripts/Combat.cs'],
      steps: [
        {
          title: 'Modify Combat.cs',
          description: 'Edit claimed file',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Combat.cs',
          proposedContent: '// conflict',
        },
      ],
    });
    assert.equal(taskClaimConflict.task.state, 'BLOCKED');
    assert.match(taskClaimConflict.task.blockReason ?? '', /claimed by teammate/i);
  } finally {
    fx.cleanup();
  }
});

test('Failed post-task validation transitions task to ROLLBACK_REQUIRED with diagnostic report', async () => {
  const fx = createTempProjectFixture();
  try {
    const staged = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Verify',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Update Motor.cs with strict verification criterion',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/Motor.cs'],
      steps: [
        {
          title: 'Write Motor.cs',
          description: 'Write code missing expected token',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 11f; }\n',
        },
      ],
      validationCriteria: [
        {
          id: 'crit_must_have_dash',
          label: 'Motor.cs must define DashImpulse',
          kind: 'file_contains',
          targetPath: 'Assets/Scripts/Motor.cs',
          expectedValue: 'DashImpulse',
        },
      ],
    });

    fx.controller.approveOrRejectPlan({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    const executed = await fx.controller.executeApprovedTask({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(executed.task.state, 'ROLLBACK_REQUIRED');
    assert.equal(executed.task.verificationReport?.passed, false);
    assert.equal(executed.task.verificationReport?.checks[0].passed, false);
  } finally {
    fx.cleanup();
  }
});

test('Rollback safety restores task files while preserving unrelated user files and newer external edits', async () => {
  const fx = createTempProjectFixture();
  try {
    const staged = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Rollback',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Modify Motor.cs and Combat.cs',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/Motor.cs', 'Assets/Scripts/Combat.cs'],
      steps: [
        {
          title: 'Modify Motor.cs',
          description: 'Task edit A',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Motor.cs',
          proposedContent: 'public class Motor { public float speed = 42f; }\n',
        },
        {
          title: 'Modify Combat.cs',
          description: 'Task edit B',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Combat.cs',
          proposedContent: 'public class Combat { public int damage = 42; }\n',
        },
      ],
    });

    fx.controller.approveOrRejectPlan({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    const completed = await fx.controller.executeApprovedTask({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(completed.task.state, 'COMPLETED');

    // Simulate a teammate making a NEWER edit to Combat.cs after the task finished
    const newerTeammateEdit = 'public class Combat { public int damage = 777; /* teammate newer */ }\n';
    fs.writeFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Combat.cs'), newerTeammateEdit, 'utf8');

    const rollback = fx.controller.rollbackExecutionTask({
      taskId: staged.task.id,
      actorMemberId: fx.owner.id,
    });

    // Motor.cs was untouched externally -> cleanly restored to original
    assert.deepEqual(rollback.restoredFiles, ['Assets/Scripts/Motor.cs']);
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Motor.cs'), 'utf8'),
      'public class Motor { public float speed = 5f; }\n',
    );
    // Combat.cs had a newer teammate edit -> preserved safely!
    assert.equal(rollback.preservedExternalFiles.length, 1);
    assert.equal(rollback.preservedExternalFiles[0].relativePath, 'Assets/Scripts/Combat.cs');
    assert.equal(fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Combat.cs'), 'utf8'), newerTeammateEdit);
    // Unrelated UserNotes.cs remains untouched
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'UserNotes.cs'), 'utf8'),
      '// Unrelated user file that must never be modified or clobbered\n',
    );
  } finally {
    fx.cleanup();
  }
});

test('Execution replay reproduces deterministic file steps and blocks non-idempotent ops without renewed authorization', async () => {
  const fx = createTempProjectFixture();
  try {
    // 1. Safe deterministic file creation replay
    const safeTask = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Replay',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Create deterministic Dash.cs',
      executionMode: 'strict_deterministic',
      seed: 2026,
      targetFiles: ['Assets/Scripts/Dash.cs'],
      steps: [
        {
          title: 'Create Dash.cs',
          description: 'Deterministic file creation',
          operationType: 'file_create',
          targetPath: 'Assets/Scripts/Dash.cs',
          proposedContent: 'public class Dash { public int seed = 2026; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: safeTask.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    const doneSafe = await fx.controller.executeApprovedTask({
      taskId: safeTask.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(doneSafe.task.state, 'COMPLETED');

    // Roll back Dash.cs so we verify replay genuinely reproduces it
    fx.controller.rollbackExecutionTask({ taskId: safeTask.task.id, actorMemberId: fx.owner.id });
    assert.equal(fs.existsSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Dash.cs')), false);

    const replaySafe = await fx.controller.replayExecutionTask({
      sourceTaskId: safeTask.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(replaySafe.replayedTask.task.state, 'COMPLETED');
    assert.equal(replaySafe.replayedTask.task.replayedFromTaskId, safeTask.task.id);
    assert.equal(replaySafe.reproducedStepIds.length, 1);
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Dash.cs'), 'utf8'),
      'public class Dash { public int seed = 2026; }\n',
    );

    // 2. Non-idempotent side-effect step (file_delete) blocked during replay unless renewed authorization is passed
    const deleteTask = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Replay',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Delete Dash.cs (non-idempotent)',
      executionMode: 'strict_deterministic',
      allowedOperations: ['file_delete'],
      targetFiles: ['Assets/Scripts/Dash.cs'],
      steps: [
        {
          title: 'Delete Dash.cs',
          description: 'Remove Dash script',
          operationType: 'file_delete',
          targetPath: 'Assets/Scripts/Dash.cs',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: deleteTask.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
      sensitiveApprovalStepIds: [deleteTask.task.plannedSteps[0].id],
    });
    const doneDelete = await fx.controller.executeApprovedTask({
      taskId: deleteTask.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(doneDelete.task.state, 'COMPLETED');

    // Recreate Dash.cs with its exact original baseline content and attempt replay WITHOUT reauthorization -> must NOT delete blindly
    fs.writeFileSync(
      path.join(fx.projectRoot, 'Assets', 'Scripts', 'Dash.cs'),
      'public class Dash { public int seed = 2026; }\n',
      'utf8',
    );
    const replayBlocked = await fx.controller.replayExecutionTask({
      sourceTaskId: deleteTask.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(replayBlocked.blockedNonIdempotentStepIds.length, 1);
    assert.equal(replayBlocked.replayedTask.task.state, 'AWAITING_APPROVAL');
    assert.equal(fs.existsSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Dash.cs')), true);

    // Cancel paused replay, then replay WITH explicit renewed authorization -> succeeds
    fx.controller.cancelTask({ taskId: replayBlocked.replayedTask.task.id, actorMemberId: fx.owner.id });
    const replayAuthorized = await fx.controller.replayExecutionTask({
      sourceTaskId: deleteTask.task.id,
      actorMemberId: fx.owner.id,
      reauthorizedStepIds: [deleteTask.task.plannedSteps[0].id],
    });
    assert.equal(replayAuthorized.blockedNonIdempotentStepIds.length, 0);
    assert.equal(replayAuthorized.replayedTask.task.state, 'COMPLETED');
    assert.equal(fs.existsSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'Dash.cs')), false);
  } finally {
    fx.cleanup();
  }
});
