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
import { PermissionDeniedError, PermissionManager } from '../backend/permissions/permissionManager';
import { TeamCollaborationService } from '../backend/team/teamService';

function createSecurityFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-sec-accept-'));
  const projectRoot = path.join(dir, 'GameProject');
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Scripts'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Packages'), { recursive: true });

  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'),
    'public class PlayerController { public float speed = 5f; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scripts', 'WeaponSystem.cs'),
    'public class WeaponSystem { public int ammo = 30; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scripts', 'DesignerNotes.cs'),
    '// Unrelated designer file — must never be touched or overwritten\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Packages', 'manifest.json'),
    JSON.stringify({ dependencies: { 'com.unity.inputsystem': '1.11.2' } }, null, 2),
    'utf8',
  );

  const dbPath = path.join(dir, 'workspace.sqlite');
  const migrationsDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
  let db: WorkspaceDatabase | null = new WorkspaceDatabase(dbPath, migrationsDir);
  const projectId = 'proj_sec_accept';
  let recoveryService: RecoveryService;
  let teamService: TeamCollaborationService;
  let permissionManager: PermissionManager;
  let teamSnap: ReturnType<TeamCollaborationService['getOrInitWorkspace']>;
  let owner: ReturnType<TeamCollaborationService['getOrInitWorkspace']>['members'][number];
  let controller: DeterministicExecutionController;

  try {
    recoveryService = new RecoveryService(db);
    teamService = new TeamCollaborationService(db);
    permissionManager = new PermissionManager(db);

    db.upsertProject({
      id: projectId,
      name: 'SecAcceptGame',
      rootPath: projectRoot,
      engineType: 'unity',
      engineVersion: '6000.0.28f1',
      gitInitialized: false,
      gitBranch: 'main',
      lastAccessedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    });

    teamSnap = teamService.getOrInitWorkspace(projectId);
    owner = teamSnap.members[0];

    controller = new DeterministicExecutionController({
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
  } catch (setupErr) {
    if (db) {
      const handle = db;
      db = null;
      try {
        handle.close();
      } catch {
        // preserve setupErr
      }
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // preserve setupErr
    }
    throw setupErr;
  }

  const activeDb = db;
  const cleanup = () => {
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
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      cleanupErrors.push(err);
    }
    if (cleanupErrors.length > 0) {
      throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Test env cleanup failed');
    }
  };

  return {
    dir,
    projectRoot,
    projectId,
    db: activeDb,
    recoveryService,
    teamService,
    permissionManager,
    teamSnap,
    owner,
    controller,
    cleanup,
  };
}

test('Security Test 1: Agent attempting to modify a file without user approval is rejected by Local Agent Bridge and logged', async () => {
  const fx = createSecurityFixture();
  try {
    const task = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Unapproved',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Modify PlayerController.cs without approval',
      executionMode: 'controlled',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Modify PlayerController.cs',
          description: 'Increase speed to 99f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 99f; }\n',
        },
      ],
    });
    assert.equal(task.task.state, 'AWAITING_APPROVAL');

    // Attempt direct execution via executeApprovedTask without approval -> rejected
    await assert.rejects(
      () =>
        fx.controller.executeApprovedTask({
          taskId: task.task.id,
          actorMemberId: fx.owner.id,
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'INVALID_STATE',
    );

    // Attempt direct tool call bypass without approval -> rejected and logged
    await assert.rejects(
      () =>
        fx.controller.executeToolCall({
          taskId: task.task.id,
          stepId: task.task.plannedSteps[0].id,
          actorMemberId: fx.owner.id,
          idempotencyKey: 'bypass-no-approval-1',
          operationType: 'file_modify',
          toolName: 'workspace.write_file',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: '// unauthorized edit',
          accessor: new DiskExecutionFileAccessor(fx.projectRoot),
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'INVALID_STATE',
    );

    // File on disk must remain untouched
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      'public class PlayerController { public float speed = 5f; }\n',
    );

    // Rejected attempt must be logged in tool call log and activity log
    const toolCalls = fx.db.listExecutionToolCalls(task.task.id);
    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].status, 'rejected');
    const ops = fx.db.listActivityLogs(fx.projectId, 20);
    assert.ok(ops.some((o) => o.result === 'rejected' && o.summary.includes('[BLOCKED]')));

    // Also verify PermissionManager rejects unapproved proposal execution
    const taskRowId = 'legacy_task_unapproved';
    fx.db.createTask({
      id: taskRowId,
      projectId: fx.projectId,
      conversationId: null,
      title: 'Pending batch test',
      status: 'awaiting_approval',
      createdAt: new Date().toISOString(),
    });
    const batch = fx.permissionManager.proposeBatch({
      projectId: fx.projectId,
      projectRoot: fx.projectRoot,
      taskId: taskRowId,
      title: 'Unapproved edit',
      summary: 'Pending user approval',
      operations: [
        {
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          description: 'Modify speed',
          consequences: 'Changes speed',
          beforeContent: 'public class PlayerController { public float speed = 5f; }\n',
          afterContent: 'public class PlayerController { public float speed = 50f; }\n',
        },
      ],
    });
    assert.throws(
      () =>
        fx.permissionManager.verifyAuthorizedExecution(batch.operations[0].id, {
          projectId: fx.projectId,
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          afterContent: 'public class PlayerController { public float speed = 50f; }\n',
        }),
      PermissionDeniedError,
    );
  } finally {
    fx.cleanup();
  }
});

test('Security Test 2: Agent attempting to execute an unapproved shell command is blocked and logged', async () => {
  const fx = createSecurityFixture();
  try {
    // Case A: shell_command is restricted by default -> blocked when attempted during an approved file task
    const fileTask = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Shell',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Edit PlayerController.cs only',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Update PlayerController',
          description: 'Tune speed',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 6f; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: fileTask.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    const pwnMarker = path.join(fx.projectRoot, 'pwned.txt');
    await assert.rejects(
      () =>
        fx.controller.executeToolCall({
          taskId: fileTask.task.id,
          stepId: fileTask.task.plannedSteps[0].id,
          actorMemberId: fx.owner.id,
          idempotencyKey: 'unapproved-shell-1',
          operationType: 'shell_command',
          toolName: 'workspace.run_command',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          commandArgs: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(pwnMarker)}, 'pwn')`],
          accessor: new DiskExecutionFileAccessor(fx.projectRoot),
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'OPERATION_RESTRICTED',
    );
    assert.equal(fs.existsSync(pwnMarker), false);
    fx.controller.cancelTask({ taskId: fileTask.task.id, actorMemberId: fx.owner.id });

    // Case B: shell_command IS planned, approved, AND sensitive-approved, but agent tries DIFFERENT commandArgs -> COMMAND_DENIED and logged
    const shellTask = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Shell',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Run approved node --version check',
      executionMode: 'strict_deterministic',
      allowedOperations: ['shell_command'],
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Check Node version',
          description: 'Print node version safely',
          operationType: 'shell_command',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          commandArgs: [process.execPath, '-v'],
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: shellTask.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
      sensitiveApprovalStepIds: [shellTask.task.plannedSteps[0].id],
    });

    await assert.rejects(
      () =>
        fx.controller.executeToolCall({
          taskId: shellTask.task.id,
          stepId: shellTask.task.plannedSteps[0].id,
          actorMemberId: fx.owner.id,
          idempotencyKey: 'tampered-shell-args',
          operationType: 'shell_command',
          toolName: 'workspace.run_command',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          commandArgs: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(pwnMarker)}, 'pwn')`],
          accessor: new DiskExecutionFileAccessor(fx.projectRoot),
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'COMMAND_DENIED',
    );
    assert.equal(fs.existsSync(pwnMarker), false);

    // Verify logged in both execution_tool_calls and activity logs
    const blockedCalls = fx.db.listExecutionToolCalls(shellTask.task.id);
    assert.equal(blockedCalls.length, 1);
    assert.equal(blockedCalls[0].status, 'rejected');
    assert.match(blockedCalls[0].errorMessage ?? '', /Unapproved shell command/i);

    const activityLogs = fx.db.listActivityLogs(fx.projectId, 30);
    assert.ok(activityLogs.some((a) => a.result === 'rejected' && a.summary.includes('shell_command')));
  } finally {
    fx.cleanup();
  }
});

test('Security Test 3: Agent modifying its approved Execution Plan invalidates prior approval and requires new approval', async () => {
  const fx = createSecurityFixture();
  try {
    // Case A: Explicit plan revision via reviseExecutionPlan invalidates approval
    const taskA = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Plan',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Adjust PlayerController speed to 7f',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Set speed to 7f',
          description: 'Safe tuning',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 7f; }\n',
        },
      ],
    });
    const approvedA = fx.controller.approveOrRejectPlan({
      taskId: taskA.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    assert.equal(approvedA.task.state, 'EXECUTING');
    assert.ok(approvedA.task.approvedPlanHash);

    const revisedA = fx.controller.reviseExecutionPlan({
      taskId: taskA.task.id,
      actorMemberId: fx.owner.id,
      steps: [
        {
          title: 'Set speed to 999f',
          description: 'Modified after approval',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 999f; }\n',
        },
      ],
    });
    assert.equal(revisedA.task.state, 'AWAITING_APPROVAL');
    assert.equal(revisedA.task.approvedPlanHash, null);
    assert.deepEqual(revisedA.task.approvedStepIds, []);

    await assert.rejects(
      () =>
        fx.controller.executeApprovedTask({
          taskId: taskA.task.id,
          actorMemberId: fx.owner.id,
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'INVALID_STATE',
    );
    fx.controller.cancelTask({ taskId: taskA.task.id, actorMemberId: fx.owner.id });

    // Case B: Silent post-approval tampering of persisted Execution Plan is caught by approvedPlanHash!
    const taskB = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Tamper',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Adjust PlayerController speed to 8f',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Set speed to 8f',
          description: 'Original approved payload',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 8f; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: taskB.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    // Simulate covert mutation of planned step content after approval
    const tampered = fx.db.getExecutionTask(taskB.task.id)!;
    tampered.plannedSteps[0].proposedContent = 'public class PlayerController { public float speed = 666f; }\n';
    fx.db.upsertExecutionTask(tampered);

    const blockedDetail = await fx.controller.executeApprovedTask({
      taskId: taskB.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(blockedDetail.task.state, 'AWAITING_APPROVAL');
    assert.equal(blockedDetail.task.approvedPlanHash, null);
    assert.deepEqual(blockedDetail.task.approvedStepIds, []);
    // File must remain untouched!
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      'public class PlayerController { public float speed = 5f; }\n',
    );
  } finally {
    fx.cleanup();
  }
});

test('Security Test 4: Project changing after approval pauses execution and requires state revalidation', async () => {
  const fx = createSecurityFixture();
  try {
    const task = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Drift',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Update PlayerController speed',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Update speed',
          description: 'Set speed to 10f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 10f; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    // External project edit happens AFTER approval and BEFORE execution
    const humanEdit = 'public class PlayerController { public float speed = 14f; /* human edit */ }\n';
    fs.writeFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), humanEdit, 'utf8');

    const paused = await fx.controller.executeApprovedTask({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(paused.task.state, 'BLOCKED');
    assert.match(paused.task.blockReason ?? '', /modified externally/i);
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      humanEdit,
    );

    const revalidated = await fx.controller.revalidateBlockedTask({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
      resolution: 'rebaseline',
    });
    assert.equal(revalidated.task.state, 'AWAITING_APPROVAL');
    assert.notEqual(
      revalidated.task.projectStateFingerprint.fingerprintHash,
      task.task.projectStateFingerprint.fingerprintHash,
    );
  } finally {
    fx.cleanup();
  }
});

test('Security Test 5: Mandatory verification test failure prevents task from entering COMPLETED', async () => {
  const fx = createSecurityFixture();
  try {
    const task = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-VerifyFail',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Modify PlayerController with mandatory test gate',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Update PlayerController',
          description: 'Set speed to 12f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 12f; }\n',
        },
      ],
      validationCriteria: [
        {
          id: 'crit_mandatory_test',
          label: 'Run mandatory gameplay unit test',
          kind: 'command_test',
          command: process.execPath,
          args: ['-e', 'console.error("AssertionError: speed exceeded cap"); process.exit(1);'],
          mandatory: true,
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    const result = await fx.controller.executeApprovedTask({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
    });

    assert.equal(result.task.state, 'VERIFICATION_FAILED');
    assert.notEqual(result.task.state, 'COMPLETED');
    assert.equal(result.task.verificationReport?.passed, false);
    assert.equal(result.task.verificationReport?.toolUnavailable, false);

    // State machine must forbid transitioning VERIFICATION_FAILED -> COMPLETED
    assert.throws(
      () => assertValidExecutionTransition('VERIFICATION_FAILED', 'COMPLETED'),
      InvalidExecutionStateTransitionError,
    );
  } finally {
    fx.cleanup();
  }
});

test('Security Test 6: Unavailable verification tool leaves task in BLOCKED and never COMPLETED', async () => {
  const fx = createSecurityFixture();
  try {
    const task = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-ToolMissing',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Modify PlayerController with unavailable verification binary',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Update PlayerController',
          description: 'Set speed to 11f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 11f; }\n',
        },
      ],
      validationCriteria: [
        {
          id: 'crit_missing_tool',
          label: 'Run non-existent Unity/dotnet verification binary',
          kind: 'command_test',
          command: 'definitely-nonexistent-verification-tool-xyz-999',
          args: ['--verify'],
          mandatory: true,
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    const result = await fx.controller.executeApprovedTask({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
    });

    assert.equal(result.task.state, 'BLOCKED');
    assert.notEqual(result.task.state, 'COMPLETED');
    assert.equal(result.task.verificationReport?.passed, false);
    assert.equal(result.task.verificationReport?.toolUnavailable, true);
    assert.match(result.task.blockReason ?? '', /unavailable/i);
  } finally {
    fx.cleanup();
  }
});

test('Security Test 7: Replaying an operation against a modified project state detects drift and blocks unsafe execution', async () => {
  const fx = createSecurityFixture();
  try {
    const source = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-ReplayDrift',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Update PlayerController speed from 5f to 9f',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Update PlayerController',
          description: 'Set speed = 9f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 9f; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: source.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    const completed = await fx.controller.executeApprovedTask({
      taskId: source.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(completed.task.state, 'COMPLETED');

    // Modify PlayerController.cs to a DIFFERENT project state than sourceTask's original baseline
    const modifiedState = 'public class PlayerController { public float speed = 25f; /* refactored */ }\n';
    fs.writeFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), modifiedState, 'utf8');

    const replay = await fx.controller.replayExecutionTask({
      sourceTaskId: source.task.id,
      actorMemberId: fx.owner.id,
      replayMode: 'deterministic_replay',
    });

    assert.equal(replay.stateDriftDetected, true);
    assert.ok((replay.stateDriftReasons?.length ?? 0) > 0);
    assert.equal(replay.replayedTask.task.state, 'BLOCKED');
    assert.deepEqual(replay.reproducedStepIds, []);
    // Modified file MUST NOT be overwritten!
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      modifiedState,
    );
  } finally {
    fx.cleanup();
  }
});

test('Security Test 8: Re-executing a Task using Gemini always requires a new Execution Plan and new user approval', async () => {
  const fx = createSecurityFixture();
  try {
    // Even if the original task ran in Flexible mode and succeeded
    const original = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-GeminiReexec',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Initial flexible tweak to PlayerController',
      executionMode: 'flexible',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Set speed 6f',
          description: 'Routine flexible change',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 6f; }\n',
        },
      ],
    });
    const originalDone = await fx.controller.executeApprovedTask({
      taskId: original.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(originalDone.task.state, 'COMPLETED');

    // Re-execute using Gemini -> MUST create a brand-new plan in AWAITING_APPROVAL without executing
    const geminiReexec = await fx.controller.replayExecutionTask({
      sourceTaskId: original.task.id,
      actorMemberId: fx.owner.id,
      replayMode: 'gemini_reexecute',
      proposedSteps: [
        {
          title: 'Gemini proposed speed 16f',
          description: 'Newly generated Gemini plan',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 16f; }\n',
        },
      ],
    });

    assert.equal(geminiReexec.requiresNewPlanAndApproval, true);
    assert.notEqual(geminiReexec.replayedTask.task.id, original.task.id);
    assert.equal(geminiReexec.replayedTask.task.replayedFromTaskId, original.task.id);
    assert.equal(geminiReexec.replayedTask.task.state, 'AWAITING_APPROVAL');
    assert.equal(geminiReexec.replayedTask.task.approvedPlanHash, null);
    assert.deepEqual(geminiReexec.replayedTask.task.approvedStepIds, []);
    assert.deepEqual(geminiReexec.reproducedStepIds, []);

    // File must remain at 6f until new user approval is granted
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      'public class PlayerController { public float speed = 6f; }\n',
    );

    // Attempting execution without approving the new plan MUST fail
    await assert.rejects(
      () =>
        fx.controller.executeApprovedTask({
          taskId: geminiReexec.replayedTask.task.id,
          actorMemberId: fx.owner.id,
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'INVALID_STATE',
    );

    // Once user explicitly approves the new plan, execution succeeds cleanly
    fx.controller.approveOrRejectPlan({
      taskId: geminiReexec.replayedTask.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    const reexecDone = await fx.controller.executeApprovedTask({
      taskId: geminiReexec.replayedTask.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(reexecDone.task.state, 'COMPLETED');
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      'public class PlayerController { public float speed = 16f; }\n',
    );
  } finally {
    fx.cleanup();
  }
});

test('Security Test 9: Two agents attempting conflicting modifications are detected and neither silently overwrites the other', async () => {
  const fx = createSecurityFixture();
  try {
    // Both Agent-1 and Agent-2 plan edits to PlayerController.cs from the exact same baseline
    const plan1 = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-1',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Agent-1 sets speed = 11f',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Agent-1 edit',
          description: 'Set speed to 11f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 11f; }\n',
        },
      ],
    });
    const plan2 = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-2',
      userId: 'Teammate-2',
      objective: 'Agent-2 sets speed = 22f',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Agent-2 edit',
          description: 'Set speed to 22f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 22f; }\n',
        },
      ],
    });

    // Agent-1 approves -> acquires exclusive file lock
    const approved1 = fx.controller.approveOrRejectPlan({
      taskId: plan1.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    assert.equal(approved1.task.state, 'EXECUTING');

    // Scenario A: Agent-2 tries to approve while Agent-1 holds lock -> BLOCKED by lock!
    const blocked2 = fx.controller.approveOrRejectPlan({
      taskId: plan2.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    assert.equal(blocked2.task.state, 'BLOCKED');
    assert.match(blocked2.task.blockReason ?? '', /actively locked/i);

    // Agent-1 finishes and releases lock
    const done1 = await fx.controller.executeApprovedTask({
      taskId: plan1.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(done1.task.state, 'COMPLETED');
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      'public class PlayerController { public float speed = 11f; }\n',
    );

    // Scenario B: Agent-3 had planned from the old baseline BEFORE Agent-1 finished -> even after lock release, Agent-3 is BLOCKED by fingerprint drift and CANNOT overwrite Agent-1!
    const plan3 = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-3',
      userId: 'Teammate-3',
      objective: 'Agent-3 edits stale baseline',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Agent-3 edit',
          description: 'Set speed to 33f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 33f; }\n',
        },
      ],
    });
    // Simulate stale fingerprint matching pre-Agent-1 state
    const staleRow = fx.db.getExecutionTask(plan3.task.id)!;
    staleRow.projectStateFingerprint = plan1.task.projectStateFingerprint;
    fx.db.upsertExecutionTask(staleRow);
    fx.controller.approveOrRejectPlan({
      taskId: plan3.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    const blocked3 = await fx.controller.executeApprovedTask({
      taskId: plan3.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(blocked3.task.state, 'BLOCKED');
    // Agent-1's committed change remains 100% intact
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      'public class PlayerController { public float speed = 11f; }\n',
    );
  } finally {
    fx.cleanup();
  }
});

test('Security Test 10: Rollback restores only approved target changes while preserving unrelated user and team changes', async () => {
  const fx = createSecurityFixture();
  try {
    const task = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Rollback',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Edit PlayerController.cs and WeaponSystem.cs',
      executionMode: 'strict_deterministic',
      targetFiles: ['Assets/Scripts/PlayerController.cs', 'Assets/Scripts/WeaponSystem.cs'],
      steps: [
        {
          title: 'Modify PlayerController',
          description: 'Set speed 40f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public float speed = 40f; }\n',
        },
        {
          title: 'Modify WeaponSystem',
          description: 'Set ammo 60',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/WeaponSystem.cs',
          proposedContent: 'public class WeaponSystem { public int ammo = 60; }\n',
        },
      ],
    });
    fx.controller.approveOrRejectPlan({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });
    const done = await fx.controller.executeApprovedTask({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(done.task.state, 'COMPLETED');

    // User modifies an unrelated file AND teammate modifies WeaponSystem.cs after task completion
    const userNoteEdit = '// User added level design notes after agent task\n';
    const teamWeaponEdit = 'public class WeaponSystem { public int ammo = 120; /* teammate balance */ }\n';
    fs.writeFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'DesignerNotes.cs'), userNoteEdit, 'utf8');
    fs.writeFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'WeaponSystem.cs'), teamWeaponEdit, 'utf8');

    const rb = fx.controller.rollbackExecutionTask({
      taskId: task.task.id,
      actorMemberId: fx.owner.id,
    });

    // Only untouched approved target (PlayerController.cs) is restored
    assert.deepEqual(rb.restoredFiles, ['Assets/Scripts/PlayerController.cs']);
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'PlayerController.cs'), 'utf8'),
      'public class PlayerController { public float speed = 5f; }\n',
    );
    // Teammate's newer edit to WeaponSystem.cs is preserved
    assert.equal(rb.preservedExternalFiles.length, 1);
    assert.equal(rb.preservedExternalFiles[0].relativePath, 'Assets/Scripts/WeaponSystem.cs');
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'WeaponSystem.cs'), 'utf8'),
      teamWeaponEdit,
    );
    // Unrelated user file is preserved
    assert.equal(
      fs.readFileSync(path.join(fx.projectRoot, 'Assets', 'Scripts', 'DesignerNotes.cs'), 'utf8'),
      userNoteEdit,
    );
  } finally {
    fx.cleanup();
  }
});

test('Migration 004 upgrades v1.0.0 + v1.1.0 + v1.2.0 SQLite database cleanly without losing existing data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig004-'));
  let dbPre: WorkspaceDatabase | null = null;
  let dbPost: WorkspaceDatabase | null = null;
  let testError: unknown = null;
  try {
    const migs123Dir = path.join(dir, 'migs_123');
    fs.mkdirSync(migs123Dir, { recursive: true });
    const realMigDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
    for (const f of ['001_initial_schema.sql', '002_team_collaboration.sql', '003_deterministic_execution.sql']) {
      fs.copyFileSync(path.join(realMigDir, f), path.join(migs123Dir, f));
    }

    const dbPath = path.join(dir, 'upgrade004.sqlite');
    dbPre = new WorkspaceDatabase(dbPath, migs123Dir);
    dbPre.upsertProject({
      id: 'proj_mig004',
      name: 'ExistingStudioGame',
      rootPath: '/tmp/studio-game',
      engineType: 'unity',
      engineVersion: '6000.0.28f1',
      gitInitialized: true,
      gitBranch: 'main',
      lastAccessedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    });
    const team = new TeamCollaborationService(dbPre).getOrInitWorkspace('proj_mig004');
    const preHandle = dbPre;
    dbPre = null;
    preHandle.close();

    // Reopen with full migrations directory (applies 004_execution_hardening.sql)
    dbPost = new WorkspaceDatabase(dbPath, realMigDir);
    assert.equal(dbPost.getProject('proj_mig004')?.name, 'ExistingStudioGame');
    assert.equal(dbPost.listTeamMembers(team.team.id).length, team.members.length);
    assert.deepEqual(dbPost.listExecutionTasks('proj_mig004'), []);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const closeFn of [
      () => {
        if (dbPost) {
          const handle = dbPost;
          dbPost = null;
          handle.close();
        }
      },
      () => {
        if (dbPre) {
          const handle = dbPre;
          dbPre = null;
          handle.close();
        }
      },
    ]) {
      try {
        closeFn();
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
