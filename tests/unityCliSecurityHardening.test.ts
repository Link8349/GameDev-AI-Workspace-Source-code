import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { LocalGeminiCliAdapter } from '../backend/agent/geminiAdapter';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import {
  DeterministicExecutionController,
  DiskExecutionFileAccessor,
  ExecutionAuthorizationError,
  validateExecutionCommandSafety,
} from '../backend/execution/executionController';
import { OrcaGeminiExecutionProvider } from '../backend/execution/orcaCliProvider';
import { RecoveryService } from '../backend/history/recoveryService';
import { TeamCollaborationService } from '../backend/team/teamService';
import {
  resolveRequiredModuleForTarget,
  UnityBuildTestService,
} from '../backend/unity/unityBuildTestService';
import {
  buildUnityCliCandidatePaths,
  UnityCliAdapter,
  UnityCliSecurityError,
  type UnityCliDetectionResult,
  type UnityCommandExecutionResult,
} from '../backend/unity/unityCliAdapter';
import {
  isPipelineVersionSafe,
  redactUnitySecrets,
  validateUnityCliArgs,
} from '../backend/unity/unityCommandRegistry';
import {
  buildSortedPipelineArgs,
  UnityEnvironmentService,
  verifyPipelineEndpointWithOsSocketCheck,
} from '../backend/unity/unityEnvironmentService';
import { validateSafeUnityProjectCreationTargetPath } from '../backend/unity/unityProjectDetector';
import {
  assertTrustedIpcSender,
  isTrustedRendererOrigin,
  UntrustedIpcSenderError,
} from '../electron/main/ipcSecurity';
import {
  UnityBuildSchema,
  UnityCancelJobSchema,
  UnityCreateProjectSchema,
  UnityInstallEditorSchema,
  UnityInstallPipelineSchema,
  UnityInvokePipelineSchema,
  UnityOpenProjectSchema,
  UnityRecompileSchema,
  UnityTestRunSchema,
} from '../shared/ipcSchemas';

const tempDirs: string[] = [];
const openDatabases: WorkspaceDatabase[] = [];

afterEach(() => {
  while (openDatabases.length > 0) {
    const db = openDatabases.pop();
    try {
      db?.close();
    } catch {
      // Ignore already-closed handles
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTempUnityProject(options?: {
  editorVersion?: string;
  pipelineVersion?: string | null;
}): string {
  const root = makeTempDir('gamedev-unity-sec-');
  fs.mkdirSync(path.join(root, 'Assets', 'Scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'ProjectSettings'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Packages'), { recursive: true });

  fs.writeFileSync(
    path.join(root, 'ProjectSettings', 'ProjectVersion.txt'),
    `m_EditorVersion: ${options?.editorVersion ?? '6000.0.32f1'}\nm_EditorVersionWithRevision: ${options?.editorVersion ?? '6000.0.32f1'} (abcd1234)\n`,
    'utf-8',
  );

  const dependencies: Record<string, string> = {
    'com.unity.test-framework': '1.4.5',
  };
  if (options?.pipelineVersion) {
    dependencies['com.unity.pipeline'] = options.pipelineVersion;
  }
  fs.writeFileSync(
    path.join(root, 'Packages', 'manifest.json'),
    JSON.stringify({ dependencies }, null, 2),
    'utf-8',
  );
  return root;
}

class SecurityFixtureUnityAdapter extends UnityCliAdapter {
  public readonly recordedCalls: string[][] = [];
  private readonly handler: (args: string[]) => Promise<UnityCommandExecutionResult> | UnityCommandExecutionResult;
  private readonly exePath: string;

  constructor(
    handler: (args: string[]) => Promise<UnityCommandExecutionResult> | UnityCommandExecutionResult,
    exePath = '/mock/unity/unity',
  ) {
    super();
    this.handler = handler;
    this.exePath = exePath;
  }

  public override detectInstallation(): UnityCliDetectionResult {
    return {
      detected: true,
      executablePath: this.exePath,
      installationSource: 'standalone',
      unityHubDetected: true,
      unityHubPath: '/mock/UnityHub/Unity Hub.exe',
      checkedCandidates: [this.exePath],
    };
  }

  public override async runCommand(
    _executablePath: string,
    args: string[],
  ): Promise<UnityCommandExecutionResult> {
    const check = validateUnityCliArgs(args);
    if (!check.ok) {
      throw new UnityCliSecurityError('INVALID_UNITY_ARGS', check.reason);
    }
    this.recordedCalls.push([...args]);
    const res = await this.handler(args);
    return {
      ...res,
      stdout: redactUnitySecrets(res.stdout),
      stderr: redactUnitySecrets(res.stderr),
    };
  }
}

const STANDARD_HELP = `
Unity CLI 1.4.2
Commands:
  editors     List installed Unity Editors
  install     Install Unity Editors and modules
  projects    Create local Unity projects
  open        Open a Unity project
  build       Build a Unity Player
  test        Run Unity NUnit tests
  auth        Inspect Unity authentication
  license     Inspect Unity license
  pipeline    Manage com.unity.pipeline
  command     Invoke structured Pipeline commands
Global Options:
  --format <json|text>
  --no-cloud
`;

function createMockDbAndTeam(projectId: string, projectRoot: string) {
  const dbDir = makeTempDir('gamedev-sec-db-');
  const migrationsDir = path.resolve(process.cwd(), 'backend/database/migrations');
  const db = new WorkspaceDatabase(path.join(dbDir, 'workspace.sqlite'), migrationsDir);
  openDatabases.push(db);
  const nowIso = new Date().toISOString();
  db.upsertProject({
    id: projectId,
    name: 'UnitySecProject',
    rootPath: projectRoot,
    engineType: 'unity',
    engineVersion: '6000.0.32f1',
    gitInitialized: false,
    gitBranch: null,
    lastAccessedAt: nowIso,
    createdAt: nowIso,
  });
  const teamService = new TeamCollaborationService(db);
  const ws = teamService.getOrInitWorkspace(projectId);
  const owner = ws.members.find((m) => m.role === 'owner')!;
  const updatedWs = teamService.addMember({
    teamId: ws.team.id,
    actorMemberId: owner.id,
    displayName: 'Read-Only Reviewer',
    email: 'reviewer@studio.local',
    role: 'reviewer',
    specialty: 'QA Review',
    agentName: 'ReviewBot',
    agentModel: 'gemini-3.8-flash',
  });
  const reviewer = updatedWs.members.find((m) => m.role === 'reviewer')!;
  const recoveryService = new RecoveryService(db);
  return { db, teamService, recoveryService, owner, reviewer };
}

describe('Phase 4.2 Attack-Simulation Security Regression Suite (Deterministic Local Fixtures)', () => {
  it('1. Approval Spoofing: rejects renderer-forged approval flags via .strict() Zod IPC schemas across ALL Unity execution channels', () => {
    const forgedCases: Array<{ name: string; schema: { safeParse: (d: unknown) => { success: boolean } }; payload: unknown }> = [
      {
        name: 'UnityOpenProjectSchema with approvalGranted',
        schema: UnityOpenProjectSchema,
        payload: { projectId: 'p1', approvalId: 'uap_valid1234', approvalGranted: true },
      },
      {
        name: 'UnityCreateProjectSchema with approvedBy',
        schema: UnityCreateProjectSchema,
        payload: { projectId: 'p1', targetPath: '/tmp/new', approvalId: 'uap_valid1234', approvedBy: 'operator' },
      },
      {
        name: 'UnityInstallEditorSchema with approvalGranted',
        schema: UnityInstallEditorSchema,
        payload: { projectId: 'p1', version: '6000.0.32f1', approvalId: 'uap_valid1234', approvalGranted: true },
      },
      {
        name: 'UnityBuildSchema with approvalGranted',
        schema: UnityBuildSchema,
        payload: {
          projectId: 'p1',
          target: 'StandaloneWindows64',
          outputPath: 'Builds/Win64/Game.exe',
          approvalId: 'uap_valid1234',
          approvalGranted: true,
        },
      },
      {
        name: 'UnityTestRunSchema with approvedBy',
        schema: UnityTestRunSchema,
        payload: { projectId: 'p1', mode: 'editmode', approvalId: 'uap_valid1234', approvedBy: 'operator' },
      },
      {
        name: 'UnityRecompileSchema with approvalGranted',
        schema: UnityRecompileSchema,
        payload: { projectId: 'p1', approvalId: 'uap_valid1234', approvalGranted: true },
      },
      {
        name: 'UnityInstallPipelineSchema with approvalGranted',
        schema: UnityInstallPipelineSchema,
        payload: { projectId: 'p1', approvalId: 'uap_valid1234', approvalGranted: true },
      },
      {
        name: 'UnityInvokePipelineSchema with explicitCodeExecutionApproved',
        schema: UnityInvokePipelineSchema,
        payload: {
          projectId: 'p1',
          group: 'scene',
          command: 'list',
          approvalId: 'uap_valid1234',
          explicitCodeExecutionApproved: true,
        },
      },
      {
        name: 'UnityCancelJobSchema with extra forged field',
        schema: UnityCancelJobSchema,
        payload: { projectId: 'p1', jobId: 'job_1', forceKillAll: true },
      },
    ];

    for (const c of forgedCases) {
      assert.equal(c.schema.safeParse(c.payload).success, false, `Expected strict Zod rejection for ${c.name}`);
    }
  });

  it('2. Approval Spoofing: rejects missing, forged, pending, rejected, revoked, expired, replayed, cross-project, plan-mutated, state-drifted, reviewer, and self-approved requests', async () => {
    const projectRoot = createTempUnityProject({ editorVersion: '6000.0.32f1', pipelineVersion: '0.8.0' });
    const { db, teamService, recoveryService, owner, reviewer } = createMockDbAndTeam('proj_sec_1', projectRoot);

    let mockNowMs = Date.UTC(2026, 11, 29, 12, 0, 0);
    const adapter = new SecurityFixtureUnityAdapter((args) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: '1.4.2\n', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === '--help') return { exitCode: 0, stdout: STANDARD_HELP, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === 'editors' && args[1] === 'list') {
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ version: '6000.0.32f1', path: '/mock/6000', modules: ['windows-il2cpp'] }]),
          stderr: '',
          cancelled: false,
          timedOut: false,
          durationMs: 2,
        };
      }
      if (args[0] === 'auth') return { exitCode: 0, stdout: JSON.stringify({ authenticated: true }), stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === 'license') return { exitCode: 0, stdout: JSON.stringify({ active: true }), stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === 'open') return { exitCode: 0, stdout: 'Opened', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      return { exitCode: 0, stdout: '', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
    });

    const authority = new (await import('../backend/unity/unityApprovalAuthority')).UnityApprovalAuthority({
      db,
      teamService,
      now: () => mockNowMs,
    });

    const envService = new UnityEnvironmentService({
      adapter,
      db,
      teamService,
      recoveryService,
      approvalAuthority: authority,
      pipelineEndpointVerifier: async () => ({ status: 'localhost_verified', reason: 'mock loopback ok' }),
    });

    // Missing / forged approvalId
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_sec_1', approvalId: 'uap_forged_9999' }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_NOT_FOUND',
    );

    // Stage approval, attempt execution while still pending
    const pendingReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_sec_1',
      operationKind: 'open_project',
      requesterType: 'human',
      requesterId: owner.id,
    });
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_sec_1', approvalId: pendingReq.id }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_NOT_GRANTED',
    );

    // Reviewer RBAC rejection
    assert.throws(
      () =>
        envService.decideOperationApproval({
          projectId: 'proj_sec_1',
          approvalId: pendingReq.id,
          decision: 'approve',
          approverMemberId: reviewer.id,
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'RBAC_REVIEWER_READ_ONLY',
    );

    // Unknown member rejection
    assert.throws(
      () =>
        envService.decideOperationApproval({
          projectId: 'proj_sec_1',
          approvalId: pendingReq.id,
          decision: 'approve',
          approverMemberId: 'member_nonexistent',
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'UNKNOWN_APPROVER',
    );

    // Agent self-approval rejection
    const agentReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_sec_1',
      operationKind: 'open_project',
      requesterType: 'agent',
      requesterId: owner.id,
    });
    assert.throws(
      () =>
        envService.decideOperationApproval({
          projectId: 'proj_sec_1',
          approvalId: agentReq.id,
          decision: 'approve',
          approverMemberId: owner.id,
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'AGENT_SELF_APPROVAL_BLOCKED',
    );

    // Rejected approval cannot execute
    envService.decideOperationApproval({
      projectId: 'proj_sec_1',
      approvalId: pendingReq.id,
      decision: 'reject',
      approverMemberId: owner.id,
      reason: 'Declined by operator',
    });
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_sec_1', approvalId: pendingReq.id }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_REJECTED',
    );

    // Revoked approval cannot execute
    const revReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_sec_1',
      operationKind: 'open_project',
      requesterType: 'human',
      requesterId: owner.id,
    });
    envService.decideOperationApproval({
      projectId: 'proj_sec_1',
      approvalId: revReq.id,
      decision: 'approve',
      approverMemberId: owner.id,
    });
    envService.revokeOperationApproval('proj_sec_1', revReq.id, 'Changed mind');
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_sec_1', approvalId: revReq.id }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_REVOKED',
    );

    // Expired approval (> 5 minutes TTL) cannot execute
    const expReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_sec_1',
      operationKind: 'open_project',
      requesterType: 'human',
      requesterId: owner.id,
    });
    envService.decideOperationApproval({
      projectId: 'proj_sec_1',
      approvalId: expReq.id,
      decision: 'approve',
      approverMemberId: owner.id,
    });
    mockNowMs += 6 * 60 * 1000; // +6 min
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_sec_1', approvalId: expReq.id }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_EXPIRED',
    );

    // Cross-project approval reuse rejected
    const crossReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_sec_1',
      operationKind: 'open_project',
      requesterType: 'human',
      requesterId: owner.id,
    });
    envService.decideOperationApproval({
      projectId: 'proj_sec_1',
      approvalId: crossReq.id,
      decision: 'approve',
      approverMemberId: owner.id,
    });
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_OTHER', approvalId: crossReq.id }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_PROJECT_MISMATCH',
    );

    // Mutated arguments (different editorVersion than approved) -> planHash mismatch
    await assert.rejects(
      () =>
        envService.openUnityProject(projectRoot, {
          projectId: 'proj_sec_1',
          editorVersion: '6000.0.32f1',
          approvalId: crossReq.id,
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_PLAN_MISMATCH',
    );

    // Valid execution consumes approval atomically; replay fails
    const job = await envService.openUnityProject(projectRoot, {
      projectId: 'proj_sec_1',
      approvalId: crossReq.id,
    });
    assert.equal(job.status, 'completed');
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_sec_1', approvalId: crossReq.id }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_ALREADY_CONSUMED',
    );

    // Project state drift (Packages/manifest.json modified after approval) invalidates approval
    const driftReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_sec_1',
      operationKind: 'open_project',
      requesterType: 'human',
      requesterId: owner.id,
    });
    envService.decideOperationApproval({
      projectId: 'proj_sec_1',
      approvalId: driftReq.id,
      decision: 'approve',
      approverMemberId: owner.id,
    });
    fs.writeFileSync(
      path.join(projectRoot, 'Packages', 'manifest.json'),
      JSON.stringify({ dependencies: { 'com.unity.test-framework': '1.4.6', 'com.unity.pipeline': '0.8.0' } }, null, 2),
      'utf-8',
    );
    await assert.rejects(
      () => envService.openUnityProject(projectRoot, { projectId: 'proj_sec_1', approvalId: driftReq.id }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_STATE_DRIFT',
    );
  });

  it('3. IPC Forgery & Job Ownership: rejects untrusted webContents, subframes, remote origins, and cross-project job cancellation', () => {
    const packagedRendererPath = 'C:\\Program Files\\GameDev\\resources\\app\\dist\\index.html';
    const mainFrame = { url: 'file:///C:/Program%20Files/GameDev/resources/app/dist/index.html' };
    const subFrame = { url: 'file:///C:/Program%20Files/GameDev/resources/app/dist/index.html' };
    const mainWebContents = { id: 1, mainFrame, getURL: () => mainFrame.url };
    const otherWebContents = { id: 2, mainFrame, getURL: () => mainFrame.url };
    const mainWindow = { isDestroyed: () => false, webContents: mainWebContents };

    // Valid exact packaged file:// dist/index.html passes
    assert.doesNotThrow(() =>
      assertTrustedIpcSender(
        { sender: mainWebContents, senderFrame: mainFrame },
        () => mainWindow,
        { allowedRendererFilePath: packagedRendererPath },
      ),
    );

    // Another local file://.../index.html outside the packaged dist/index.html must be rejected
    const foreignLocalFrame = { url: 'file:///C:/Users/victim/Downloads/project/dist/index.html' };
    const foreignLocalWc = { id: 10, mainFrame: foreignLocalFrame, getURL: () => foreignLocalFrame.url };
    assert.throws(
      () =>
        assertTrustedIpcSender(
          { sender: foreignLocalWc, senderFrame: foreignLocalFrame },
          () => ({ isDestroyed: () => false, webContents: foreignLocalWc }),
          { allowedRendererFilePath: packagedRendererPath },
        ),
      (err: unknown) => err instanceof UntrustedIpcSenderError && err.code === 'UNTRUSTED_IPC_ORIGIN',
    );

    // Valid explicit localhost dev server passes
    const devFrame = { url: 'http://localhost:3000/' };
    const devWc = { id: 3, mainFrame: devFrame, getURL: () => devFrame.url };
    assert.doesNotThrow(() =>
      assertTrustedIpcSender(
        { sender: devWc, senderFrame: devFrame },
        () => ({ isDestroyed: () => false, webContents: devWc }),
        { allowedDevUrl: 'http://localhost:3000', allowedRendererFilePath: packagedRendererPath },
      ),
    );

    // Reject missing sender / destroyed window
    assert.throws(
      () => assertTrustedIpcSender(null, () => mainWindow, { allowedRendererFilePath: packagedRendererPath }),
      (err: unknown) => err instanceof UntrustedIpcSenderError && err.code === 'UNTRUSTED_IPC_SENDER',
    );
    assert.throws(
      () =>
        assertTrustedIpcSender(
          { sender: mainWebContents, senderFrame: mainFrame },
          () => ({ isDestroyed: () => true, webContents: mainWebContents }),
          { allowedRendererFilePath: packagedRendererPath },
        ),
      (err: unknown) => err instanceof UntrustedIpcSenderError && err.code === 'IPC_WINDOW_UNAVAILABLE',
    );

    // Reject unexpected webContents
    assert.throws(
      () =>
        assertTrustedIpcSender(
          { sender: otherWebContents, senderFrame: mainFrame },
          () => mainWindow,
          { allowedRendererFilePath: packagedRendererPath },
        ),
      (err: unknown) => err instanceof UntrustedIpcSenderError && err.code === 'UNTRUSTED_IPC_WEBCONTENTS',
    );

    // Reject subframe / iframe
    assert.throws(
      () =>
        assertTrustedIpcSender(
          { sender: mainWebContents, senderFrame: subFrame },
          () => mainWindow,
          { allowedRendererFilePath: packagedRendererPath },
        ),
      (err: unknown) => err instanceof UntrustedIpcSenderError && err.code === 'UNTRUSTED_IPC_SUBFRAME',
    );

    // Reject remote / non-local / foreign file:// origins
    for (const badOrigin of [
      'https://evil.example/index.html',
      'http://192.168.1.40:3000/',
      'data:text/html,<script>alert(1)</script>',
      'javascript:alert(1)',
      'about:blank',
      'file:///etc/passwd',
      'file:///tmp/downloaded-docs/index.html',
      'file://attacker-share/app/dist/index.html',
    ]) {
      assert.equal(
        isTrustedRendererOrigin(badOrigin, {
          allowedDevUrl: 'http://localhost:3000',
          allowedRendererFilePath: packagedRendererPath,
        }),
        false,
        `Origin ${badOrigin} must be rejected`,
      );
      const evilFrame = { url: badOrigin };
      const evilWc = { id: 9, mainFrame: evilFrame, getURL: () => badOrigin };
      assert.throws(
        () =>
          assertTrustedIpcSender(
            { sender: evilWc, senderFrame: evilFrame },
            () => ({ isDestroyed: () => false, webContents: evilWc }),
            { allowedDevUrl: 'http://localhost:3000', allowedRendererFilePath: packagedRendererPath },
          ),
        (err: unknown) => err instanceof UntrustedIpcSenderError && err.code === 'UNTRUSTED_IPC_ORIGIN',
      );
    }

    // Cross-project job cancellation must fail closed
    const envService = new UnityEnvironmentService({
      adapter: new SecurityFixtureUnityAdapter(() => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        cancelled: false,
        timedOut: false,
        durationMs: 1,
      })),
    });
    envService.registerJobOwnership('unity_job_alpha', 'proj_alpha', '/tmp/proj_alpha');
    assert.throws(
      () => envService.cancelJobOwnedByProject('proj_beta', 'unity_job_alpha'),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'JOB_OWNERSHIP_MISMATCH',
    );
    // Same-project cancellation is permitted (returns false since no real child process in adapter map)
    assert.equal(envService.cancelJobOwnedByProject('proj_alpha', 'unity_job_alpha'), false);
  });

  it('4. Unity Pipeline Security: enforces >= 0.8.0 floor, real OS localhost verification, two-token network bind blocks, recompile gating, and permanent script eval block', async () => {
    // Pipeline version floor
    assert.equal(isPipelineVersionSafe('0.3.1'), false);
    assert.equal(isPipelineVersionSafe('0.7.9'), false);
    assert.equal(isPipelineVersionSafe('0.8.0-exp.1'), false);
    assert.equal(isPipelineVersionSafe('https://github.com/unity/pipeline.git'), false);
    assert.equal(isPipelineVersionSafe('file:../local-pipeline'), false);
    assert.equal(isPipelineVersionSafe(''), false);
    assert.equal(isPipelineVersionSafe(null), false);
    assert.equal(isPipelineVersionSafe('0.8.0'), true);
    assert.equal(isPipelineVersionSafe('0.8.1'), true);
    assert.equal(isPipelineVersionSafe('1.0.0'), true);

    // Two-token & `=` network bind/host/endpoint/url overrides rejected
    const badBindArgSets = [
      ['pipeline', 'status', '--bind=0.0.0.0:49152'],
      ['pipeline', 'status', '--bind', '0.0.0.0'],
      ['pipeline', 'status', '-b', '0.0.0.0:49152'],
      ['pipeline', 'status', '--host', '192.168.1.5'],
      ['pipeline', 'status', '--listen', '[::]:49152'],
      ['command', 'scene', 'list', '--endpoint', 'http://10.0.0.5:49152'],
      ['command', 'scene', 'list', '--url=http://evil.test:49152'],
      ['command', 'script', 'eval', '--code', 'System.Diagnostics.Process.Start("calc")'],
    ];
    for (const args of badBindArgSets) {
      assert.equal(validateUnityCliArgs(args).ok, false, `Args should be rejected: ${args.join(' ')}`);
    }

    // Forbidden Pipeline parameter keys blocked
    for (const badKey of ['bind', 'bindAddress', 'host', 'listen', 'endpoint', 'url', 'address']) {
      assert.throws(
        () => buildSortedPipelineArgs({ [badKey]: '0.0.0.0:49152' }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'FORBIDDEN_PIPELINE_ARG',
      );
    }

    // Real OS socket check: non-localhost rejected immediately; unbound local port returns unverified
    const badBindRes = await verifyPipelineEndpointWithOsSocketCheck({ endpoint: 'http://0.0.0.0:49152', pid: null });
    assert.equal(badBindRes.status, 'non_localhost_blocked');

    const unboundServer = net.createServer();
    await new Promise<void>((resolve) => unboundServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = unboundServer.address() as net.AddressInfo;
    const activePort = addr.port;
    const liveCheck = await verifyPipelineEndpointWithOsSocketCheck({
      endpoint: `http://127.0.0.1:${activePort}`,
      pid: process.pid,
    });
    // Must either verify loopback (if ss/netstat available) OR fail closed as unverified (never non_localhost_blocked)
    assert.ok(
      liveCheck.status === 'localhost_verified' || liveCheck.status === 'unverified',
      `Unexpected live socket check status: ${liveCheck.status}`,
    );
    await new Promise<void>((resolve) => unboundServer.close(() => resolve()));

    // Once closed, the port MUST fail closed as unverified
    const closedCheck = await verifyPipelineEndpointWithOsSocketCheck({
      endpoint: `http://127.0.0.1:${activePort}`,
      pid: process.pid,
    });
    assert.equal(closedCheck.status, 'unverified');

    // Pipeline 0.7.9 project must report packageVersionSafe=false, localhostOnlyVerified=false, and block recompileScripts
    const oldPipeProject = createTempUnityProject({ editorVersion: '6000.0.32f1', pipelineVersion: '0.7.9' });
    const { db, teamService, recoveryService } = createMockDbAndTeam('proj_old_pipe', oldPipeProject);
    const oldAdapter = new SecurityFixtureUnityAdapter((args) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: '1.4.2\n', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === '--help') return { exitCode: 0, stdout: STANDARD_HELP, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === 'editors') return { exitCode: 0, stdout: JSON.stringify([{ version: '6000.0.32f1', path: '/mock/6000', modules: [] }]), stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === 'pipeline' && args[1] === 'status') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ instances: [{ id: 'ed1', endpoint: 'http://127.0.0.1:49152', connected: true }] }),
          stderr: '',
          cancelled: false,
          timedOut: false,
          durationMs: 2,
        };
      }
      return { exitCode: 0, stdout: '', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
    });

    const oldEnv = new UnityEnvironmentService({
      adapter: oldAdapter,
      db,
      teamService,
      recoveryService,
      pipelineEndpointVerifier: async () => ({ status: 'localhost_verified', reason: 'mock ok' }),
    });
    const diagOld = await oldEnv.getDiagnostics(oldPipeProject);
    assert.equal(diagOld.pipelineStatus?.packageVersionSafe, false);
    assert.equal(diagOld.pipelineStatus?.localhostOnlyVerified, false);
    assert.equal(diagOld.pipelineStatus?.available, false);

    // Recompile scripts must fail closed on unsafe Pipeline 0.7.9
    const buildSvc = new UnityBuildTestService(oldEnv, db);
    await assert.rejects(
      () => buildSvc.recompileScripts(oldPipeProject, { projectId: 'proj_old_pipe', approvalId: 'uap_any_1234' }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'PIPELINE_VERSION_UNSAFE',
    );

    // No running instances => localhostOnlyVerified MUST be false
    const emptyPipeProject = createTempUnityProject({ editorVersion: '6000.0.32f1', pipelineVersion: '0.8.0' });
    const emptyAdapter = new SecurityFixtureUnityAdapter((args) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: '1.4.2\n', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === '--help') return { exitCode: 0, stdout: STANDARD_HELP, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === 'pipeline' && args[1] === 'status') {
        return { exitCode: 0, stdout: JSON.stringify({ instances: [] }), stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      }
      return { exitCode: 0, stdout: '', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
    });
    const emptyEnv = new UnityEnvironmentService({
      adapter: emptyAdapter,
      pipelineEndpointVerifier: async () => ({ status: 'localhost_verified', reason: 'unused' }),
    });
    const diagEmpty = await emptyEnv.getDiagnostics(emptyPipeProject);
    assert.equal(diagEmpty.pipelineStatus?.localhostOnlyVerified, false);
    assert.equal(diagEmpty.pipelineStatus?.available, false);

    // Unverified endpoint => localhostOnlyVerified MUST be false & blocks invokePipelineCommand
    const unverifiedEnv = new UnityEnvironmentService({
      adapter: new SecurityFixtureUnityAdapter((args) => {
        if (args[0] === '--version') return { exitCode: 0, stdout: '1.4.2\n', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
        if (args[0] === '--help') return { exitCode: 0, stdout: STANDARD_HELP, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
        if (args[0] === 'pipeline' && args[1] === 'status') {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ instances: [{ id: 'ed1', endpoint: 'http://127.0.0.1:49152', connected: true }] }),
            stderr: '',
            cancelled: false,
            timedOut: false,
            durationMs: 2,
          };
        }
        return { exitCode: 0, stdout: '', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      }),
      pipelineEndpointVerifier: async () => ({ status: 'unverified', reason: 'OS socket could not be verified' }),
    });
    const diagUnverified = await unverifiedEnv.getDiagnostics(emptyPipeProject);
    assert.equal(diagUnverified.pipelineStatus?.localhostOnlyVerified, false);
    assert.equal(diagUnverified.pipelineStatus?.endpointVerificationMode, 'unverified');
    await assert.rejects(
      () =>
        unverifiedEnv.invokePipelineCommand(emptyPipeProject, {
          projectId: 'p1',
          group: 'scene',
          command: 'list',
          approvalId: 'uap_any_1234',
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'PIPELINE_ENDPOINT_UNVERIFIED',
    );
  });

  it('5. Pipeline Installation Side Effects, Auth Preflight, Task Lifecycle & Safe Project Creation Paths', async () => {
    const projectRoot = createTempUnityProject({ editorVersion: '6000.0.32f1', pipelineVersion: null });
    const { db, teamService, recoveryService, owner } = createMockDbAndTeam('proj_install_sec', projectRoot);

    let authenticated = false;
    let cliVersion = '1.3.9'; // pre-1.4.0 => home-level ~/.agents/skills disclosure!
    let supportsNoSkills = false;
    let throwOnInstall = false;

    const adapter = new SecurityFixtureUnityAdapter((args) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: `${cliVersion}\n`, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === '--help') return { exitCode: 0, stdout: STANDARD_HELP, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === 'projects' && args[1] === 'create' && args[2] === '--help') {
        return { exitCode: 0, stdout: 'Options:\n  --no-cloud\n  --bare\n', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      }
      if (args[0] === 'pipeline' && args[1] === 'install' && args[2] === '--help') {
        return {
          exitCode: 0,
          stdout: supportsNoSkills ? 'Options:\n  --no-skills\n' : 'Options:\n  --project <path>\n',
          stderr: '',
          cancelled: false,
          timedOut: false,
          durationMs: 2,
        };
      }
      if (args[0] === 'auth') {
        return { exitCode: 0, stdout: JSON.stringify({ authenticated }), stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      }
      if (args[0] === 'pipeline' && args[1] === 'install') {
        if (throwOnInstall) {
          throw new Error('Simulated spawn crash');
        }
        return { exitCode: 0, stdout: 'Installed com.unity.pipeline 0.8.0', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      }
      return { exitCode: 0, stdout: '', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
    });

    const envService = new UnityEnvironmentService({ adapter, db, teamService, recoveryService });

    // 1. Unauthenticated Pipeline install blocked with unity auth login guidance
    await assert.rejects(
      () =>
        envService.requestOperationApproval(projectRoot, {
          projectId: 'proj_install_sec',
          operationKind: 'install_pipeline',
          allowAgentSkillInstall: true,
        }),
      (err: unknown) =>
        err instanceof UnityCliSecurityError &&
        err.code === 'UNITY_AUTH_REQUIRED' &&
        /unity auth login/i.test(err.message),
    );

    // 2. Authenticated but CLI < 1.4.0 without --no-skills and without allowAgentSkillInstall -> blocked
    authenticated = true;
    await assert.rejects(
      () =>
        envService.requestOperationApproval(projectRoot, {
          projectId: 'proj_install_sec',
          operationKind: 'install_pipeline',
          allowAgentSkillInstall: false,
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'UNAPPROVED_AGENT_SKILL_SIDE_EFFECT',
    );

    // 3. Stage with allowAgentSkillInstall=true on CLI 1.3.9 => discloses home-level ~/.agents/skills AND requires separate consent checkbox
    const stagedPre14 = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_install_sec',
      operationKind: 'install_pipeline',
      allowAgentSkillInstall: true,
    });
    assert.ok(
      stagedPre14.warnings.some((w) => /user home-level Agent Skill directory/i.test(w)),
      'Pre-1.4.0 CLI must disclose user home-level Agent Skill side effect',
    );
    assert.throws(
      () =>
        envService.decideOperationApproval({
          projectId: 'proj_install_sec',
          approvalId: stagedPre14.id,
          decision: 'approve',
          approverMemberId: owner.id,
          approveAgentSkillInstall: false,
        }),
      (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'AGENT_SKILL_CONSENT_REQUIRED',
    );

    // 4. Approve with explicit Agent Skill consent, simulate crash during install => zero orphaned in_progress DB tasks!
    envService.decideOperationApproval({
      projectId: 'proj_install_sec',
      approvalId: stagedPre14.id,
      decision: 'approve',
      approverMemberId: owner.id,
      approveAgentSkillInstall: true,
    });
    throwOnInstall = true;
    await assert.rejects(
      () =>
        envService.installPipelinePackage(projectRoot, {
          projectId: 'proj_install_sec',
          allowAgentSkillInstall: true,
          approvalId: stagedPre14.id,
        }),
      /Simulated spawn crash/,
    );
    assert.equal(db.listInProgressTasks().length, 0, 'Zero orphaned in_progress tasks allowed after throwing install');

    // 5. CLI 1.4.2 with --no-skills discovered from subcommand --help passes --no-skills automatically
    throwOnInstall = false;
    cliVersion = '1.4.2';
    supportsNoSkills = true;
    const staged14 = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_install_sec',
      operationKind: 'install_pipeline',
      allowAgentSkillInstall: false,
    });
    assert.ok(staged14.args.includes('--no-skills'), 'Should pass --no-skills when discovered via subcommand --help');

    // 6. Project creation profiles: minimal_local passes --no-cloud --bare; unity_prepared_local omits --bare
    const safeNewDir = path.join(makeTempDir('gamedev-new-proj-'), 'CleanGame');
    const minimalReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_install_sec',
      operationKind: 'create_project',
      targetPath: safeNewDir,
      creationProfile: 'minimal_local',
    });
    assert.ok(minimalReq.args.includes('--no-cloud'));
    assert.ok(minimalReq.args.includes('--bare'), 'minimal_local must pass --bare when supported by projects create --help');

    const preparedReq = await envService.requestOperationApproval(projectRoot, {
      projectId: 'proj_install_sec',
      operationKind: 'create_project',
      targetPath: safeNewDir,
      creationProfile: 'unity_prepared_local',
    });
    assert.ok(preparedReq.args.includes('--no-cloud'));
    assert.equal(preparedReq.args.includes('--bare'), false);

    // 7. Protected targetPath validation rejects system dirs, workspace install dir, symlinks, existing Unity/Git dirs, and unconfirmed non-empty dirs
    const osSystemTargetPath = process.platform === 'win32' ? 'C:\\Windows\\unity-proj' : '/etc/unity-proj';
    assert.throws(() => validateSafeUnityProjectCreationTargetPath(osSystemTargetPath), /UNSAFE_TARGET_PATH/);
    assert.throws(() => validateSafeUnityProjectCreationTargetPath(process.cwd()), /UNSAFE_TARGET_PATH/);
    assert.throws(() => validateSafeUnityProjectCreationTargetPath(projectRoot), /EXISTING_PROJECT_PROTECTED/); // existing Unity project
    const nonEmptyDir = makeTempDir('gamedev-nonempty-');
    fs.writeFileSync(path.join(nonEmptyDir, 'notes.txt'), 'hello', 'utf-8');
    assert.throws(
      () => validateSafeUnityProjectCreationTargetPath(nonEmptyDir, { confirmNonEmptyDirectory: false }),
      /TARGET_DIRECTORY_NON_EMPTY/,
    );
    assert.equal(validateSafeUnityProjectCreationTargetPath(nonEmptyDir, { confirmNonEmptyDirectory: true }).existed, true);

    const symlinkTarget = makeTempDir('gamedev-symlink-real-');
    const symlinkPath = path.join(makeTempDir('gamedev-symlink-parent-'), 'linked');
    fs.symlinkSync(symlinkTarget, symlinkPath, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => validateSafeUnityProjectCreationTargetPath(symlinkPath), /UNSAFE_SYMLINK_TARGET/);
  });

  it('6. CLI Discovery Precedence, Linux Module Map, Secret Redaction & Subcommand Help Cache Invalidation', async () => {
    // Env var precedence: GAMEDEV_UNITY_CLI_BIN > UNITY_CLI_PATH > PATH
    const winCandidates = buildUnityCliCandidatePaths('win32', {
      GAMEDEV_UNITY_CLI_BIN: 'C:\\Custom\\preferred-unity.exe',
      UNITY_CLI_PATH: 'C:\\Legacy\\fallback-unity.exe',
      PATH: 'C:\\PathBin',
    });
    assert.equal(winCandidates[0].candidate, 'C:\\Custom\\preferred-unity.exe');
    assert.equal(winCandidates[1].candidate, 'C:\\Legacy\\fallback-unity.exe');
    assert.equal(winCandidates[2].candidate, 'C:\\PathBin\\unity.exe');

    // Backward-compatible UNITY_CLI_PATH still works when GAMEDEV_UNITY_CLI_BIN is unset
    const legacyCandidates = buildUnityCliCandidatePaths('linux', {
      UNITY_CLI_PATH: '/opt/legacy/unity',
      PATH: '/usr/bin',
    });
    assert.equal(legacyCandidates[0].candidate, '/opt/legacy/unity');

    // Platform module map casing fix (Windows + Linux)
    assert.equal(resolveRequiredModuleForTarget('StandaloneWindows64'), 'windows-il2cpp');
    assert.equal(resolveRequiredModuleForTarget('StandaloneLinux64'), 'linux-il2cpp');
    assert.equal(resolveRequiredModuleForTarget('linux'), 'linux-il2cpp');

    // Expanded secret redaction
    const dirtyLog = [
      'Authorization: Bearer super_secret_bearer_token_123456',
      'jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureSecretValue999',
      'UNITY_ACCESS_TOKEN=u_tok_987654321 GAMEDEV_PIPELINE_SECRET=pipe_sec_111',
      '{"accessToken":"tok_abc123","pipelineToken":"pipe_xyz987","licenseKey":"lic_secret_456"}',
      'https://127.0.0.1:49152/api?token=query_secret_777&api_key=k_888',
      'serial: U3-ABCD-EFGH-IJKL-MNOP-QRST',
    ].join('\n');
    const cleanLog = redactUnitySecrets(dirtyLog);
    for (const secret of [
      'super_secret_bearer_token_123456',
      'signatureSecretValue999',
      'u_tok_987654321',
      'pipe_sec_111',
      'tok_abc123',
      'pipe_xyz987',
      'lic_secret_456',
      'query_secret_777',
      'k_888',
      'U3-ABCD-EFGH-IJKL-MNOP-QRST',
    ]) {
      assert.equal(cleanLog.includes(secret), false, `Secret "${secret}" must be redacted`);
    }

    // Subcommand help cache & version invalidation + modern `unity editors --format json` fallback
    let version = '1.4.0';
    let topHelpCount = 0;
    const adapter = new SecurityFixtureUnityAdapter((args) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: `${version}\n`, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      if (args[0] === '--help') {
        topHelpCount += 1;
        return { exitCode: 0, stdout: STANDARD_HELP, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      }
      if (args[0] === 'editors' && args[1] === 'list') {
        return { exitCode: 1, stdout: '', stderr: 'Unknown subcommand list', cancelled: false, timedOut: false, durationMs: 2 };
      }
      if (args[0] === 'editors' && args[1] === '--format') {
        return { exitCode: 0, stdout: JSON.stringify([{ version: '6000.0.32f1', path: '/opt/unity/6000' }]), stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
      }
      return { exitCode: 0, stdout: '', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
    });

    const envService = new UnityEnvironmentService({ adapter });
    const d1 = await envService.getDiagnostics();
    assert.equal(d1.installedEditors.length, 1);
    assert.equal(d1.installedEditors[0].version, '6000.0.32f1');
    assert.ok((d1.commandManifest?.subcommandHelpProbed?.length ?? 0) >= 4);
    assert.equal(topHelpCount, 1);

    // Second call with same exe + version uses cache (does not re-run --help)
    await envService.getDiagnostics();
    assert.equal(topHelpCount, 1);

    // CLI version upgrade invalidates cache and re-probes --help
    version = '1.5.0';
    await envService.getDiagnostics();
    assert.equal(topHelpCount, 2);
  });

  it('7. Generic Execution, Gemini CLI Shell Boundary & Orca Fail-Closed Unity Denial', async () => {
    // Generic execution blocks raw shells, --yolo, non-localhost bind, and unity command script eval
    for (const [cmd, args] of [
      ['bash', ['-c', 'echo pwned']],
      ['sh', ['-c', 'id']],
      ['cmd.exe', ['/c', 'whoami']],
      ['powershell', ['-Command', 'Get-Process']],
      ['pwsh', ['-Command', 'ls']],
      ['unity', ['command', 'script', 'eval', '--code', '1+1']],
      ['unity', ['pipeline', 'status', '--bind', '0.0.0.0']],
      ['gemini', ['--yolo', '-p', 'hi']],
    ] as Array<[string, string[]]>) {
      assert.equal(validateExecutionCommandSafety(cmd, args).ok, false, `Expected block for ${cmd} ${args.join(' ')}`);
    }

    // Flexible Mode NEVER auto-authorizes tasks with command_test or Assets/Editor/**/*.cs edits; C# edits carry disclosure
    const projectRoot = createTempUnityProject();
    const { db, teamService, recoveryService, owner } = createMockDbAndTeam('proj_exec_sec', projectRoot);
    const controller = new DeterministicExecutionController({
      db,
      teamService,
      recoveryService,
      resolver: {
        resolveAccessor: () => new DiskExecutionFileAccessor(projectRoot),
        resolveProjectMeta: () => ({
          engineType: 'unity',
          engineVersion: '6000.0.32f1',
          rootPath: projectRoot,
          gitBranch: 'main',
        }),
      },
    });

    // 1. Flexible mode with command_test -> MUST stay awaiting_approval
    const cmdTask = await controller.createAndPlanTask({
      projectId: 'proj_exec_sec',
      agentId: 'gemini-cli',
      userId: owner.id,
      memberId: owner.id,
      objective: 'Ensure command_test forces approval even in flexible mode',
      executionMode: 'flexible',
      targetFiles: ['README_TEST.md'],
      steps: [
        {
          title: 'Write readme',
          description: 'Update doc',
          operationType: 'file_create',
          targetPath: 'README_TEST.md',
          proposedContent: '# test\n',
        },
      ],
      validationCriteria: [
        { id: 'c1', label: 'Run node version', kind: 'command_test', command: process.execPath, args: ['--version'] },
      ],
    });
    assert.equal(cmdTask.task.state, 'AWAITING_APPROVAL', 'Flexible mode must NEVER auto-authorize tasks with command_test');

    // 2. Flexible mode editing Assets/Editor/AutoRun.cs -> MUST stay AWAITING_APPROVAL AND include C# execution disclosure
    const editorCsTask = await controller.createAndPlanTask({
      projectId: 'proj_exec_sec',
      agentId: 'gemini-cli',
      userId: owner.id,
      memberId: owner.id,
      objective: 'Create an Editor script',
      executionMode: 'flexible',
      targetFiles: ['Assets/Editor/AutoRun.cs'],
      steps: [
        {
          title: 'Create Editor script',
          description: 'Adds an Editor utility script',
          operationType: 'file_create',
          targetPath: 'Assets/Editor/AutoRun.cs',
          proposedContent: 'using UnityEditor;\npublic static class AutoRun {}\n',
        },
      ],
    });
    assert.equal(editorCsTask.task.state, 'AWAITING_APPROVAL', 'Assets/Editor/**/*.cs writes must NEVER auto-approve in flexible mode');
    assert.ok(
      editorCsTask.task.requiredApprovals.includes('unity_csharp_execution_disclosure'),
      'C# script edits must include unity_csharp_execution_disclosure in requiredApprovals',
    );
    assert.ok(
      editorCsTask.task.plannedSteps.some((s) => /Unity.*compil|domain reload|executes/i.test(s.description)),
      'C# script step description must carry explicit Unity compilation/execution disclosure',
    );

    // 3. Direct shell_command tool call running `unity command script eval` rejected fail-closed
    await assert.rejects(
      () =>
        controller.executeToolCall({
          taskId: editorCsTask.task.id,
          stepId: editorCsTask.task.plannedSteps[0].id,
          actorMemberId: owner.id,
          idempotencyKey: 'idem_eval_attack_1',
          operationType: 'shell_command',
          toolName: 'unity',
          targetPath: 'unity',
          commandArgs: ['command', 'script', 'eval', '--code', '1+1'],
          accessor: new DiskExecutionFileAccessor(projectRoot),
        }),
      (err: unknown) => err instanceof ExecutionAuthorizationError,
    );

    // 4. Gemini CLI shell restriction boundary: fails closed by default, rejects ~/.gemini/settings.json, accepts isolated shell-disabled config
    const defaultGemini = new LocalGeminiCliAdapter({ env: {} });
    const defaultBoundary = defaultGemini.inspectShellRestrictionBoundary();
    assert.equal(defaultBoundary.shellRestrictionVerified, false);
    assert.equal(defaultBoundary.pipelineAgentAllowed, false);

    const homeSettingsPath = path.join(os.homedir(), '.gemini', 'settings.json');
    const homeGemini = new LocalGeminiCliAdapter({ env: { GAMEDEV_GEMINI_ISOLATED_SETTINGS: homeSettingsPath } });
    assert.equal(homeGemini.inspectShellRestrictionBoundary().shellRestrictionVerified, false);

    const isolatedDir = makeTempDir('gamedev-gemini-iso-');
    const isolatedSettingsPath = path.join(isolatedDir, 'gemini-isolated-settings.json');
    fs.writeFileSync(
      isolatedSettingsPath,
      JSON.stringify({ tools: { shell: false }, approvalMode: 'default' }),
      'utf-8',
    );
    const isoGemini = new LocalGeminiCliAdapter({ env: { GAMEDEV_GEMINI_ISOLATED_SETTINGS: isolatedSettingsPath } });
    const isoBoundary = isoGemini.inspectShellRestrictionBoundary();
    assert.equal(isoBoundary.shellRestrictionVerified, true);
    assert.equal(isoBoundary.pipelineAgentAllowed, true);

    const yoloIsolatedPath = path.join(isolatedDir, 'gemini-yolo.json');
    fs.writeFileSync(yoloIsolatedPath, JSON.stringify({ tools: { shell: false }, yolo: true }), 'utf-8');
    const yoloGemini = new LocalGeminiCliAdapter({ env: { GAMEDEV_GEMINI_ISOLATED_SETTINGS: yoloIsolatedPath } });
    assert.equal(yoloGemini.inspectShellRestrictionBoundary().shellRestrictionVerified, false);

    // 5. Orca trust boundary explicitly denies Unity CLI / Pipeline execution
    const orca = new OrcaGeminiExecutionProvider();
    const perm = orca.isUnityOperationPermitted();
    assert.equal(perm.allowed, false);
    assert.equal(perm.code, 'ORCA_UNITY_EXECUTION_FORBIDDEN');
    await assert.rejects(
      () =>
        orca.launch({
          taskId: 't1',
          projectId: 'p1',
          userId: owner.id,
          agentId: 'orca-gemini',
          model: 'gemini-3.8-flash',
          projectRoot,
          prompt: 'Please run unity pipeline install and unity command scene list',
        }),
      /ORCA_UNITY_EXECUTION_FORBIDDEN|Unity CLI|Unity Pipeline/i,
    );
  });
});
