import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { APP_VERSION_TAG } from '../shared/workspaceCapabilities';
import {
  DeterministicExecutionController,
  DiskExecutionFileAccessor,
  ExecutionAuthorizationError,
} from '../backend/execution/executionController';
import {
  FailClosedOrcaProviderDescriptor,
  NativeGeminiExecutionProvider,
} from '../backend/execution/nativeGeminiProvider';
import {
  ExecutionProviderRegistry,
  ProviderSelectionError,
  type AgentExecutionProvider,
  type ProviderDetectionResult,
} from '../backend/execution/providerInterface';
import { GitService } from '../backend/git/gitService';
import { RecoveryService } from '../backend/history/recoveryService';
import { TeamCollaborationService } from '../backend/team/teamService';
import type {
  AgentSessionSnapshot,
  NormalizedExecutionEvent,
  ProviderCapabilities,
  ProviderHealthReport,
} from '../shared/types';

function runGitSync(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createGitProjectFixture(customRegistry?: ExecutionProviderRegistry) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-phase1-'));
  const projectRoot = path.join(dir, 'UnityRepo');
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Scripts'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Packages'), { recursive: true });
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scripts', 'Player.cs'),
    'public class Player { public float moveSpeed = 6f; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Packages', 'manifest.json'),
    JSON.stringify({ dependencies: { 'com.unity.inputsystem': '1.11.2' } }, null, 2),
    'utf8',
  );

  // Initialize a real Git repository with an initial commit
  runGitSync(['init', '-b', 'main'], projectRoot);
  runGitSync(['config', 'user.email', 'dev@gamedev.local'], projectRoot);
  runGitSync(['config', 'user.name', 'GameDev Test'], projectRoot);
  runGitSync(['add', '.'], projectRoot);
  runGitSync(['commit', '-m', 'Initial Unity project commit'], projectRoot);
  const headCommit = runGitSync(['rev-parse', 'HEAD'], projectRoot);

  const dbPath = path.join(dir, 'workspace.sqlite');
  const migrationsDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
  const db = new WorkspaceDatabase(dbPath, migrationsDir);
  const recoveryService = new RecoveryService(db);
  const teamService = new TeamCollaborationService(db);
  const gitService = new GitService();

  const projectId = 'proj_phase1_test';
  db.upsertProject({
    id: projectId,
    name: 'Phase1Unity',
    rootPath: projectRoot,
    engineType: 'unity',
    engineVersion: '6000.0.28f1',
    gitInitialized: true,
    gitBranch: 'main',
    lastAccessedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  });

  const teamSnap = teamService.getOrInitWorkspace(projectId);
  const owner = teamSnap.members[0];

  const controller = new DeterministicExecutionController({
    db,
    teamService,
    gitService,
    recoveryService,
    providerRegistry: customRegistry,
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

  return {
    dir,
    projectRoot,
    projectId,
    headCommit,
    db,
    dbPath,
    teamService,
    teamSnap,
    owner,
    gitService,
    controller,
    cleanup,
  };
}

test('Unified provider registry discovers Native Agent Bridge as verified and Orca as fail-closed unavailable', async () => {
  const fx = createGitProjectFixture();
  try {
    const reports = await fx.controller.listExecutionProviders();
    assert.equal(reports.length, 2);

    const nativeReport = reports.find((r) => r.id === 'native_gemini');
    const orcaReport = reports.find((r) => r.id === 'orca_gemini');

    assert.ok(nativeReport, 'Native Gemini provider report must be present');
    assert.equal(nativeReport.available, true);
    assert.equal(nativeReport.approvalEnforcementLevel, 'FULL');
    assert.equal(nativeReport.executionTrustLevel, 'VERIFIED');
    assert.equal(nativeReport.capabilities.approvalEnforcement, 'VERIFIED');
    assert.equal(nativeReport.capabilities.filesystemOperationControl, 'VERIFIED');
    assert.equal(nativeReport.capabilities.worktreeManagement, 'VERIFIED');

    assert.ok(orcaReport, 'Fail-closed Orca provider report must be present');
    assert.equal(orcaReport.available, false);
    assert.equal(orcaReport.connected, false);
    assert.equal(orcaReport.approvalEnforcementLevel, 'INSUFFICIENT');
    assert.equal(orcaReport.executionTrustLevel, 'UNVERIFIED');
    assert.equal(orcaReport.capabilities.approvalEnforcement, 'UNVERIFIED');
    assert.match(orcaReport.unavailableReason ?? '', /Orca CLI|Global Phase 2/i);

    // Default provider persists per project
    assert.equal(fx.controller.getDefaultExecutionProvider(fx.projectId), 'native_gemini');
    const updatedSnap = await fx.controller.setDefaultExecutionProvider(fx.projectId, 'native_gemini');
    assert.equal(updatedSnap.defaultProvider, 'native_gemini');
    assert.equal(updatedSnap.providers.length, 2);

    // Health checks were persisted to SQLite provider_health_checks table
    const rawDb = new DatabaseSync(fx.dbPath);
    try {
      const countRow = rawDb.prepare('SELECT COUNT(*) as cnt FROM provider_health_checks').get() as { cnt: number };
      assert.ok(countRow.cnt >= 2, 'Provider health checks must be persisted');
    } finally {
      rawDb.close();
    }
  } finally {
    fx.cleanup();
  }
});

test('Fail-closed provider selection rejects unavailable Orca with zero silent fallback', async () => {
  const fx = createGitProjectFixture();
  try {
    // Setting default provider to unavailable Orca must fail closed
    await assert.rejects(
      () => fx.controller.setDefaultExecutionProvider(fx.projectId, 'orca_gemini'),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_UNAVAILABLE',
    );
    assert.equal(fx.controller.getDefaultExecutionProvider(fx.projectId), 'native_gemini');

    // Creating a task explicitly targeting unavailable Orca must reject without falling back to native_gemini
    await assert.rejects(
      () =>
        fx.controller.createAndPlanTask({
          projectId: fx.projectId,
          agentId: 'Agent-Orca-Test',
          userId: fx.owner.displayName,
          memberId: fx.owner.id,
          objective: 'Attempt task with unavailable Orca provider',
          executionMode: 'controlled',
          executionProvider: 'orca_gemini',
          targetFiles: ['Assets/Scripts/Player.cs'],
          steps: [
            {
              title: 'Edit Player.cs',
              description: 'Update speed',
              operationType: 'file_modify',
              targetPath: 'Assets/Scripts/Player.cs',
              proposedContent: 'public class Player { public float moveSpeed = 9f; }\n',
            },
          ],
        }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_UNAVAILABLE',
    );

    // Verify no task was silently created under native_gemini
    assert.equal(fx.db.listExecutionTasks(fx.projectId).length, 0);
  } finally {
    fx.cleanup();
  }
});

test('Strict Deterministic Mode blocks any provider whose approval enforcement is not FULL/VERIFIED', async () => {
  const partialCaps: ProviderCapabilities = {
    agentLaunch: 'VERIFIED',
    structuredOutput: 'LIMITED',
    sessionInspection: 'VERIFIED',
    sessionMessaging: 'VERIFIED',
    sessionTermination: 'VERIFIED',
    terminalControl: 'LIMITED',
    worktreeManagement: 'VERIFIED',
    filesystemOperationControl: 'UNVERIFIED',
    approvalEnforcement: 'UNVERIFIED',
    operationLogging: 'LIMITED',
    verificationIntegration: 'LIMITED',
    replaySupport: 'LIMITED',
    recoverySupport: 'LIMITED',
  };

  const mockPartialOrca: AgentExecutionProvider = {
    id: 'orca_gemini',
    displayName: 'Test Partial Orca Provider',
    configVersion: 'test-partial-v0',
    capabilities: partialCaps,
    async detect(): Promise<ProviderDetectionResult> {
      return {
        available: true,
        connected: true,
        version: '0.1.0-test',
        executablePath: '/usr/local/bin/orca',
        capabilities: partialCaps,
        approvalEnforcementLevel: 'PARTIAL',
        executionTrustLevel: 'UNVERIFIED',
        warnings: ['Simulated partial enforcement provider for test only.'],
        unavailableReason: null,
      };
    },
    async connect(): Promise<ProviderHealthReport> {
      throw new Error('Not used in this test');
    },
    async disconnect(): Promise<void> {},
    async launch(): Promise<AgentSessionSnapshot> {
      throw new Error('Must not launch in strict mode');
    },
    async inspect(sessionId: string): Promise<AgentSessionSnapshot> {
      return {
        sessionId,
        launchOperationId: null,
        providerId: 'orca_gemini',
        taskId: '',
        projectId: '',
        worktreeId: null,
        status: 'unknown',
        confirmed: false,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastMessage: null,
      };
    },
    async read(): Promise<string[]> {
      return [];
    },
    async send(): Promise<void> {},
    async stop(): Promise<void> {},
    async getEvents(): Promise<NormalizedExecutionEvent[]> {
      return [];
    },
  };

  const registry = new ExecutionProviderRegistry();
  registry.register(new NativeGeminiExecutionProvider());
  registry.register(mockPartialOrca);

  const fx = createGitProjectFixture(registry);
  try {
    await assert.rejects(
      () =>
        fx.controller.createAndPlanTask({
          projectId: fx.projectId,
          agentId: 'Agent-Partial',
          userId: fx.owner.displayName,
          memberId: fx.owner.id,
          objective: 'Attempt Strict Deterministic Mode on unverified provider',
          executionMode: 'strict_deterministic',
          executionProvider: 'orca_gemini',
          targetFiles: ['Assets/Scripts/Player.cs'],
          steps: [
            {
              title: 'Edit Player.cs',
              description: 'Blocked by strict enforcement',
              operationType: 'file_modify',
              targetPath: 'Assets/Scripts/Player.cs',
              proposedContent: 'public class Player { public float moveSpeed = 12f; }\n',
            },
          ],
        }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_ENFORCEMENT_INSUFFICIENT',
    );
  } finally {
    fx.cleanup();
  }
});

test('Provider-aware task contract and normalized provider_operation_events persist across task lifecycle and replay', async () => {
  const fx = createGitProjectFixture();
  try {
    const planned = await fx.controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'Agent-Native',
      userId: fx.owner.displayName,
      memberId: fx.owner.id,
      objective: 'Increase Player moveSpeed deterministically',
      executionMode: 'strict_deterministic',
      executionProvider: 'native_gemini',
      seed: 1337,
      targetFiles: ['Assets/Scripts/Player.cs'],
      steps: [
        {
          title: 'Update Player.cs',
          description: 'Set moveSpeed = 8.5f',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/Player.cs',
          proposedContent: 'public class Player { public float moveSpeed = 8.5f; }\n',
        },
      ],
    });

    assert.equal(planned.task.executionProvider, 'native_gemini');
    assert.equal(planned.task.approvalEnforcementLevel, 'FULL');
    assert.equal(planned.task.executionTrustLevel, 'VERIFIED');
    assert.equal(planned.task.providerConfigurationVersion, 'native-bridge-v1');
    assert.equal(planned.task.attemptNumber, 1);
    assert.ok(planned.task.providerCapabilities);
    assert.equal(planned.task.providerCapabilities?.approvalEnforcement, 'VERIFIED');

    fx.controller.approveOrRejectPlan({
      taskId: planned.task.id,
      actorMemberId: fx.owner.id,
      decision: 'approve',
    });

    const executed = await fx.controller.executeApprovedTask({
      taskId: planned.task.id,
      actorMemberId: fx.owner.id,
    });

    assert.equal(executed.task.state, 'COMPLETED');
    const providerEvents = executed.providerEvents ?? [];
    assert.ok(providerEvents.length >= 6, 'Expected normalized lifecycle events');

    const eventTypes = new Set(providerEvents.map((e) => e.eventType));
    assert.ok(eventTypes.has('TASK_CREATED'));
    assert.ok(eventTypes.has('PROVIDER_SELECTED'));
    assert.ok(eventTypes.has('PLAN_GENERATED'));
    assert.ok(eventTypes.has('APPROVAL_REQUESTED'));
    assert.ok(eventTypes.has('APPROVAL_GRANTED'));
    assert.ok(eventTypes.has('VERIFICATION_STARTED'));
    assert.ok(eventTypes.has('VERIFICATION_PASSED'));
    assert.ok(providerEvents.every((e) => e.confirmed === true));
    assert.ok(providerEvents.every((e) => e.executionProvider === 'native_gemini'));

    // Roll back then replay and confirm REPLAY_STARTED normalized event is recorded
    fx.controller.rollbackExecutionTask({ taskId: planned.task.id, actorMemberId: fx.owner.id });
    const replayed = await fx.controller.replayExecutionTask({
      sourceTaskId: planned.task.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(replayed.replayedTask.task.state, 'COMPLETED');
    const replayEventTypes = new Set((replayed.replayedTask.providerEvents ?? []).map((e) => e.eventType));
    assert.ok(replayEventTypes.has('REPLAY_STARTED'));
  } finally {
    fx.cleanup();
  }
});

test('Safe Git Worktree lifecycle: creation, unmanaged detection, dirty removal protection, clean removal, RBAC, and conflict detection', async () => {
  const fx = createGitProjectFixture();
  try {
    // 1. Create a managed isolated Git worktree
    const created = await fx.controller.createManagedWorktree({
      projectId: fx.projectId,
      userId: fx.owner.id,
      agentId: 'Agent-Worktree',
      executionProvider: 'native_gemini',
      branchName: 'task/player-dash',
      worktreeName: 'player-dash',
    });

    assert.equal(created.branchName, 'task/player-dash');
    assert.equal(created.lifecycleState, 'active');
    assert.equal(created.isDirty, false);
    assert.equal(fs.existsSync(created.worktreePath), true);

    // 2. Create an external unmanaged Git worktree directly via git CLI to verify honest detection
    const unmanagedPath = path.join(fx.dir, 'manual-unmanaged-wt');
    runGitSync(['worktree', 'add', '-b', 'manual/external-exp', unmanagedPath], fx.projectRoot);

    const listed = await fx.controller.listManagedWorktrees(fx.projectId);
    const managedEntry = listed.worktrees.find((w) => w.id === created.id);
    const canonicalKey = (p: string) => {
      const resolved = path.resolve(p);
      let real = resolved;
      try {
        real = fs.realpathSync.native(resolved);
      } catch {
        // fallback to path.resolve
      }
      return process.platform === 'win32' ? real.toLowerCase() : real;
    };
    const unmanagedKey = canonicalKey(unmanagedPath);
    const unmanagedEntry = listed.worktrees.find(
      (w) => canonicalKey(w.worktreePath) === unmanagedKey,
    );
    const mainEntry = listed.worktrees.find((w) => w.isMain);

    assert.ok(managedEntry, 'Managed worktree must be listed');
    assert.equal(managedEntry.lifecycleState, 'active');
    assert.ok(unmanagedEntry, 'Unmanaged external worktree must be discovered');
    assert.equal(unmanagedEntry.lifecycleState, 'unmanaged');
    assert.ok(mainEntry, 'Main repository working tree must be listed');
    assert.equal(mainEntry.isMain, true);

    // 3. Main working tree removal must ALWAYS be blocked
    await assert.rejects(
      () => fx.gitService.removeWorktreeSafely(fx.projectRoot, fx.projectRoot),
      /main Git repository working tree/i,
    );

    // 4. Write an uncommitted file inside the managed worktree -> removal MUST fail and preserve the file
    const dirtyFilePath = path.join(created.worktreePath, 'Assets', 'Scripts', 'UnsavedDash.cs');
    const unsavedContent = '// Important uncommitted developer work\npublic class UnsavedDash {}\n';
    fs.writeFileSync(dirtyFilePath, unsavedContent, 'utf8');

    const listedDirty = await fx.controller.listManagedWorktrees(fx.projectId);
    const dirtyEntry = listedDirty.worktrees.find((w) => w.id === created.id);
    assert.equal(dirtyEntry?.lifecycleState, 'dirty');
    assert.equal(dirtyEntry?.isDirty, true);
    assert.ok((dirtyEntry?.uncommittedFiles ?? []).some((f) => f.includes('UnsavedDash.cs')));

    await assert.rejects(
      () =>
        fx.controller.removeManagedWorktree({
          projectId: fx.projectId,
          worktreeId: created.id,
          actorMemberId: fx.owner.id,
        }),
      /dirty Git worktree/i,
    );
    // Uncommitted file MUST still exist untouched on disk
    assert.equal(fs.existsSync(dirtyFilePath), true);
    assert.equal(fs.readFileSync(dirtyFilePath, 'utf8'), unsavedContent);

    // 5. Conflict detection: add a teammate on the same branch with claimed files
    const withTeammate = fx.teamService.addMember({
      teamId: fx.teamSnap.team.id,
      actorMemberId: fx.owner.id,
      displayName: 'Maya Gameplay',
      email: 'maya@studio.dev',
      role: 'developer',
      specialty: 'Gameplay',
      agentName: 'Gameplay-Agent',
      agentModel: 'gemini-2.5-pro',
    });
    const maya = withTeammate.members.find((m) => m.email === 'maya@studio.dev')!;
    fx.teamService.updateMember({
      teamId: fx.teamSnap.team.id,
      actorMemberId: fx.owner.id,
      memberId: maya.id,
      activeBranch: 'task/player-dash',
    });
    fx.teamService.setFileClaim({
      teamId: fx.teamSnap.team.id,
      memberId: maya.id,
      relativePath: 'Assets/Scripts/Player.cs',
      action: 'claim',
    });

    const conflictCheck = await fx.controller.listManagedWorktrees(fx.projectId);
    assert.ok(
      conflictCheck.conflicts.some((c) => c.branchName === 'task/player-dash'),
      'Expected team branch overlap conflict warning',
    );

    // 6. Reviewer role is blocked from creating or removing worktrees
    const withReviewer = fx.teamService.addMember({
      teamId: fx.teamSnap.team.id,
      actorMemberId: fx.owner.id,
      displayName: 'Lee Reviewer',
      email: 'lee@studio.dev',
      role: 'reviewer',
      specialty: 'QA',
      agentName: 'QA-Agent',
      agentModel: 'gemini-2.5-flash',
    });
    const reviewer = withReviewer.members.find((m) => m.email === 'lee@studio.dev')!;

    await assert.rejects(
      () =>
        fx.controller.createManagedWorktree({
          projectId: fx.projectId,
          userId: reviewer.id,
          branchName: 'task/reviewer-denied',
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'ROLE_DENIED',
    );
    await assert.rejects(
      () =>
        fx.controller.removeManagedWorktree({
          projectId: fx.projectId,
          worktreeId: created.id,
          actorMemberId: reviewer.id,
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError && err.code === 'ROLE_DENIED',
    );

    // 7. Once the uncommitted file is cleaned up, safe removal succeeds cleanly
    fs.unlinkSync(dirtyFilePath);
    const removed = await fx.controller.removeManagedWorktree({
      projectId: fx.projectId,
      worktreeId: created.id,
      actorMemberId: fx.owner.id,
    });
    assert.equal(removed.removedWorktreeId, created.id);
    assert.equal(fs.existsSync(created.worktreePath), false);
    assert.equal(fx.db.getManagedWorktree(created.id)?.lifecycleState, 'removed');

    // Clean up our manual unmanaged worktree before tmpdir removal
    await fx.gitService.removeWorktreeSafely(fx.projectRoot, unmanagedPath);
  } finally {
    fx.cleanup();
  }
});

test('Migration 005 upgrades a pre-existing v1.2.0 (001-004) SQLite database without losing existing tasks or data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig005-'));
  try {
    const mig001To004Dir = path.join(dir, 'migs_1234');
    fs.mkdirSync(mig001To004Dir, { recursive: true });
    const realMigDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');

    for (const file of [
      '001_initial_schema.sql',
      '002_team_collaboration.sql',
      '003_deterministic_execution.sql',
      '004_execution_hardening.sql',
    ]) {
      fs.copyFileSync(path.join(realMigDir, file), path.join(mig001To004Dir, file));
    }

    const dbPath = path.join(dir, 'legacy-v120.sqlite');
    const legacyDb = new WorkspaceDatabase(dbPath, mig001To004Dir);
    const now = new Date().toISOString();
    legacyDb.upsertProject({
      id: 'proj_v120',
      name: 'LegacyV120Game',
      rootPath: '/tmp/legacy-v120',
      engineType: 'unity',
      engineVersion: '6000.0.28f1',
      gitInitialized: true,
      gitBranch: 'main',
      lastAccessedAt: now,
      createdAt: now,
    });
    legacyDb.close();

    // Insert a pre-005 execution_tasks row using only columns that existed in Migration 001-004
    const raw = new DatabaseSync(dbPath);
    try {
      raw
        .prepare(
          `INSERT INTO execution_tasks (
            id, project_id, agent_id, user_id, base_git_commit,
            project_state_fingerprint, objective, execution_mode, state,
            allowed_operations_json, restricted_operations_json, target_files_json,
            planned_steps_json, required_approvals_json, validation_criteria_json,
            expected_outcomes_json, environment_snapshot_json, seed, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'task_legacy_001',
          'proj_v120',
          'Legacy-Agent',
          'Alex Lead',
          'abc1234',
          JSON.stringify({
            fingerprintHash: 'cafebabe',
            gitCommit: 'abc1234',
            gitBranch: 'main',
            uncommittedFiles: [],
            engineType: 'unity',
            engineVersion: '6000.0.28f1',
            dependencyManifestHash: null,
            fileHashes: [],
            capturedAt: now,
          }),
          'Existing pre-migration task',
          'controlled',
          'COMPLETED',
          '["file_modify"]',
          '["shell_command"]',
          '["Assets/Scripts/Player.cs"]',
          '[]',
          '[]',
          '[]',
          '[]',
          JSON.stringify({
            model: 'gemini-2.5-pro',
            promptVersion: 'v1.2.0',
            executionMode: 'controlled',
            seed: 1337,
            availableTools: ['file_modify'],
            engineType: 'unity',
            engineVersion: '6000.0.28f1',
            nodeVersion: 'v22.0.0',
            platform: 'linux',
            dependencies: {},
            contextSummary: 'legacy',
            capturedAt: now,
          }),
          1337,
          now,
          now,
        );
    } finally {
      raw.close();
    }

    // Reopen with full migrations directory (applies 005_hybrid_execution_providers.sql)
    const upgradedDb = new WorkspaceDatabase(dbPath, realMigDir);
    try {
      const project = upgradedDb.getProject('proj_v120');
      assert.equal(project?.name, 'LegacyV120Game');

      const task = upgradedDb.getExecutionTask('task_legacy_001');
      assert.ok(task, 'Pre-existing execution task must survive Migration 005');
      assert.equal(task.objective, 'Existing pre-migration task');
      assert.equal(task.state, 'COMPLETED');
      assert.equal(task.executionProvider, 'native_gemini');
      assert.equal(task.approvalEnforcementLevel, 'FULL');
      assert.equal(task.executionTrustLevel, 'VERIFIED');
      assert.equal(task.attemptNumber, 1);

      // Verify new Phase 1 tables are operational
      assert.equal(upgradedDb.getDefaultExecutionProvider('proj_v120'), 'native_gemini');
      assert.deepEqual(upgradedDb.listManagedWorktrees('proj_v120'), []);
      assert.deepEqual(upgradedDb.listProviderOperationEvents('task_legacy_001'), []);
    } finally {
      upgradedDb.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Standalone User Guide exists with version header, feature availability labels, and Chapters A-E', () => {
  const guidePath = path.resolve(process.cwd(), 'docs', 'USER_GUIDE.md');
  assert.equal(fs.existsSync(guidePath), true, 'docs/USER_GUIDE.md must exist');
  const content = fs.readFileSync(guidePath, 'utf8');

  assert.ok(content.includes(APP_VERSION_TAG), `Expected docs/USER_GUIDE.md to include ${APP_VERSION_TAG}`);
  assert.match(content, /Feature Availability Matrix/i);
  assert.match(content, /Available with limitations/i);
  assert.match(content, /Planned \/ Not yet implemented/i);
  assert.match(content, /Chapter A — Getting Started/i);
  assert.match(content, /Chapter B — Main Workspace and Project Explorer/i);
  assert.match(content, /Chapter C — Agent Execution and Deterministic Framework/i);
  assert.match(content, /Chapter D — Team Workspace and Collaboration/i);
  assert.match(content, /Chapter E — Git and Version Control/i);
  assert.match(content, /Tutorial 1:/i);
  assert.match(content, /Tutorial 5:/i);
});
