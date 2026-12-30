import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { RecoveryService } from '../backend/history/recoveryService';
import {
  parseNUnitTestResults,
  parseUnityCompileDiagnostics,
  UnityBuildTestService,
} from '../backend/unity/unityBuildTestService';
import {
  UnityCliAdapter,
  UnityCliSecurityError,
  type UnityCliDetectionResult,
  type UnityCommandExecutionResult,
} from '../backend/unity/unityCliAdapter';
import {
  isLocalhostPipelineAddress,
  isUnity6OrLater,
  parseUnityHelpOutput,
  redactUnitySecrets,
  validateUnityCliArgs,
} from '../backend/unity/unityCommandRegistry';
import { UnityEnvironmentService } from '../backend/unity/unityEnvironmentService';
import { TeamCollaborationService } from '../backend/team/teamService';
import type { UnityRequestApprovalInput } from '../shared/unityTypes';
import {
  inspectUnityProjectOnDisk,
  parsePackagesManifest,
  parseProjectVersionTxt,
  resolvePathInsideProject,
} from '../backend/unity/unityProjectDetector';

/**
 * Deterministic mock Unity CLI fixture adapter.
 * NOTE: This test suite validates Unity CLI parsing, security boundaries, approval gates,
 * snapshot capture, collision detection, and NUnit/compiler diagnostics using deterministic
 * mock CLI fixtures (NOT a real Windows 11 Unity CLI or Unity Editor installation).
 */
class MockUnityCliAdapter extends UnityCliAdapter {
  public readonly recordedCalls: Array<{ executable: string; args: string[]; cwd?: string }> = [];
  private readonly installed: boolean;
  private readonly handler: (args: string[]) => Promise<UnityCommandExecutionResult> | UnityCommandExecutionResult;

  constructor(options: {
    installed?: boolean;
    handler?: (args: string[]) => Promise<UnityCommandExecutionResult> | UnityCommandExecutionResult;
  }) {
    super();
    this.installed = options.installed ?? true;
    this.handler =
      options.handler ??
      (() => ({
        exitCode: 0,
        stdout: '',
        stderr: '',
        cancelled: false,
        timedOut: false,
        durationMs: 5,
      }));
  }

  public override detectInstallation(): UnityCliDetectionResult {
    if (!this.installed) {
      return {
        detected: false,
        executablePath: null,
        installationSource: 'none',
        unityHubDetected: false,
        unityHubPath: null,
        checkedCandidates: [],
      };
    }
    return {
      detected: true,
      executablePath: '/mock/unity/unity',
      installationSource: 'standalone',
      unityHubDetected: true,
      unityHubPath: '/mock/UnityHub/Unity Hub.exe',
      checkedCandidates: ['/mock/unity/unity'],
    };
  }

  public override async runCommand(
    executablePath: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number; jobId?: string },
  ): Promise<UnityCommandExecutionResult> {
    // Still run real argument safety validation before dispatching to the mock fixture!
    const check = validateUnityCliArgs(args);
    if (!check.ok) {
      throw new UnityCliSecurityError('INVALID_UNITY_ARGS', check.reason);
    }
    this.recordedCalls.push({ executable: executablePath, args: [...args], cwd: options?.cwd });
    const result = await this.handler(args);
    return {
      ...result,
      stdout: redactUnitySecrets(result.stdout),
      stderr: redactUnitySecrets(result.stderr),
    };
  }
}

const SAMPLE_UNITY_HELP = `
Unity CLI (Experimental) 0.4.2
Usage: unity <command> [options]

Commands:
  editors     List installed Unity Editors and available releases
  install     Install Unity Editors and platform build modules
  modules     List build modules for a Unity Editor
  projects    Create or manage local Unity projects (--no-cloud)
  open        Open a Unity project in a matching Editor
  build       Build a Unity Player for a target platform
  test        Run Edit Mode and Play Mode NUnit tests
  auth        Check Unity authentication status
  license     Check local Unity license status
  pipeline    Manage optional Unity 6.0+ Pipeline package & localhost sessions
  command     Execute structured Unity Pipeline Editor commands

Global Options:
  --format <json|tsv|text>   Output format
  --no-cloud                 Keep project strictly local
`;

const tempDirs: string[] = [];

function createTempUnityProject(options?: {
  version?: string;
  includePipeline?: boolean;
  nonUnity?: boolean;
}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-unity-test-'));
  tempDirs.push(dir);
  if (options?.nonUnity) {
    fs.writeFileSync(path.join(dir, 'README.md'), '# Not a Unity project\n', 'utf8');
    return dir;
  }
  fs.mkdirSync(path.join(dir, 'Assets', 'Scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'ProjectSettings'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Packages'), { recursive: true });

  const version = options?.version ?? '6000.0.40f1';
  fs.writeFileSync(
    path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'),
    `m_EditorVersion: ${version}\nm_EditorVersionWithRevision: ${version} (abcdef123456)\n`,
    'utf8',
  );
  const deps: Record<string, string> = {
    'com.unity.render-pipelines.universal': '17.0.3',
    'com.unity.test-framework': '1.4.5',
  };
  if (options?.includePipeline) {
    deps['com.unity.pipeline'] = '0.8.0';
  }
  fs.writeFileSync(
    path.join(dir, 'Packages', 'manifest.json'),
    JSON.stringify({ dependencies: deps }, null, 2),
    'utf8',
  );
  return dir;
}

function createStandardMockHandler(options?: {
  editors?: Array<{ version: string; path: string; modules: string[]; isDefault?: boolean }>;
  pipelineEndpoint?: string;
  pipelineConnected?: boolean;
  buildResult?: UnityCommandExecutionResult;
  testResult?: UnityCommandExecutionResult;
}) {
  const editors = options?.editors ?? [
    {
      version: '6000.0.40f1',
      path: 'C:\\Program Files\\Unity\\Hub\\Editor\\6000.0.40f1\\Editor\\Unity.exe',
      modules: ['windows-il2cpp', 'webgl'],
      isDefault: true,
    },
  ];
  return (args: string[]): UnityCommandExecutionResult => {
    const cmd = args[0];
    if (cmd === '--version') {
      return { exitCode: 0, stdout: '0.4.2\n', stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
    }
    if (cmd === '--help') {
      return { exitCode: 0, stdout: SAMPLE_UNITY_HELP, stderr: '', cancelled: false, timedOut: false, durationMs: 2 };
    }
    if (cmd === 'editors') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ installed: editors, releases: [{ version: '6000.0.40f1', type: 'lts' }] }),
        stderr: '',
        cancelled: false,
        timedOut: false,
        durationMs: 2,
      };
    }
    if (cmd === 'auth') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ authenticated: true, token: 'SECRET_TOKEN_SHOULD_BE_REDACTED' }),
        stderr: '',
        cancelled: false,
        timedOut: false,
        durationMs: 2,
      };
    }
    if (cmd === 'license') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ active: true, type: 'Personal', serial: 'UNITY-SECRET-SERIAL-999' }),
        stderr: '',
        cancelled: false,
        timedOut: false,
        durationMs: 2,
      };
    }
    if (cmd === 'pipeline' && args[1] === 'status') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          instances:
            options?.pipelineConnected === false
              ? []
              : [
                  {
                    id: 'ed_1',
                    editorVersion: '6000.0.40f1',
                    pid: 4242,
                    connected: true,
                    endpoint: options?.pipelineEndpoint ?? 'http://127.0.0.1:49152',
                  },
                ],
        }),
        stderr: '',
        cancelled: false,
        timedOut: false,
        durationMs: 2,
      };
    }
    if (cmd === 'command' && args[1] === '--list') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          commands: [
            { group: 'scene', name: 'list', description: 'List open scenes', mutatesProject: false, parameters: [] },
            { group: 'script', name: 'eval', description: 'Evaluate C# code', mutatesProject: true, parameters: [] },
          ],
        }),
        stderr: '',
        cancelled: false,
        timedOut: false,
        durationMs: 2,
      };
    }
    if (cmd === 'build' && options?.buildResult) {
      return options.buildResult;
    }
    if ((cmd === 'test' || cmd === 'tests') && options?.testResult) {
      return options.testResult;
    }
    return {
      exitCode: 0,
      stdout: JSON.stringify({ ok: true, args }),
      stderr: '',
      cancelled: false,
      timedOut: false,
      durationMs: 4,
    };
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createApprovalTestHarness(projectDir: string, projectId = 'proj_1'): {
  db: WorkspaceDatabase;
  teamService: TeamCollaborationService;
  recovery: RecoveryService;
  ownerId: string;
  reviewerId: string;
  cleanup: () => void;
} {
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-unity-db-'));
  tempDirs.push(dbDir);
  const db = new WorkspaceDatabase(
    path.join(dbDir, 'workspace.db'),
    path.resolve(process.cwd(), 'backend', 'database', 'migrations'),
  );
  const now = new Date().toISOString();
  db.upsertProject({
    id: projectId,
    name: 'Unity Test Project',
    rootPath: projectDir,
    engineType: 'unity',
    engineVersion: '6000.0.40f1',
    gitInitialized: false,
    gitBranch: null,
    lastAccessedAt: now,
    createdAt: now,
  });
  const teamService = new TeamCollaborationService(db);
  const workspace = teamService.getOrInitWorkspace(projectId);
  const owner = workspace.members.find((m) => m.role === 'owner') ?? workspace.members[0];
  assert.ok(owner, 'Expected default owner member');
  const reviewerId = 'mem_qa_reviewer';
  db.upsertTeamMember({
    id: reviewerId,
    teamId: workspace.team.id,
    displayName: 'QA Reviewer',
    email: 'qa-reviewer@local.test',
    role: 'reviewer',
    specialty: 'QA Verification',
    agentName: 'Reviewer-Gemini',
    agentModel: 'gemini-3.0-flash',
    agentStatus: 'idle',
    activeBranch: 'main',
    activeTask: 'Reviewing',
    claimedFiles: [],
    lastSeenAt: now,
    createdAt: now,
  });
  const recovery = new RecoveryService(db);
  return {
    db,
    teamService,
    recovery,
    ownerId: owner.id,
    reviewerId,
    cleanup: () => db.close(),
  };
}

async function approveUnityAction(
  envService: UnityEnvironmentService,
  projectDir: string,
  ownerId: string,
  input: UnityRequestApprovalInput,
  options?: { approveAgentSkillInstall?: boolean },
): Promise<string> {
  const staged = await envService.requestOperationApproval(projectDir, input);
  const decided = envService.decideOperationApproval({
    projectId: input.projectId,
    approvalId: staged.id,
    decision: 'approve',
    approverMemberId: ownerId,
    approveAgentSkillInstall: options?.approveAgentSkillInstall,
    actorType: 'human',
  });
  assert.equal(decided.status, 'approved');
  return decided.id;
}

describe('Native Unity CLI & Optional Unity Pipeline Integration (Mock CLI Fixtures)', () => {
  it('parses dynamic unity --help commands, detects Unity 6.0+, and validates localhost addresses', () => {
    const manifest = parseUnityHelpOutput(SAMPLE_UNITY_HELP, '0.4.2');
    assert.equal(manifest.cliVersion, '0.4.2');
    assert.equal(manifest.supportsNoCloudFlag, true);
    assert.equal(manifest.supportsPipelineSubcommand, true);
    assert.equal(manifest.supportsBuildSubcommand, true);
    assert.equal(manifest.supportsTestSubcommand, true);
    assert.ok(manifest.commands.some((c) => c.name === 'build'));

    assert.equal(isUnity6OrLater('6000.0.40f1'), true);
    assert.equal(isUnity6OrLater('6000.1.0b2'), true);
    assert.equal(isUnity6OrLater('2022.3.50f1'), false);
    assert.equal(isUnity6OrLater(null), false);

    assert.equal(isLocalhostPipelineAddress('http://127.0.0.1:49152'), true);
    assert.equal(isLocalhostPipelineAddress('http://localhost:49152'), true);
    assert.equal(isLocalhostPipelineAddress('http://[::1]:49152'), true);
    assert.equal(isLocalhostPipelineAddress('http://0.0.0.0:49152'), false);
    assert.equal(isLocalhostPipelineAddress('http://192.168.1.44:49152'), false);
    assert.equal(isLocalhostPipelineAddress('https://example.com:49152'), false);
  });

  it('reports missing official Unity CLI cleanly with actionable install guidance and zero fake availability', async () => {
    const projectDir = createTempUnityProject({ version: '6000.0.40f1' });
    const adapter = new MockUnityCliAdapter({ installed: false });
    const envService = new UnityEnvironmentService({ adapter, runtime: 'electron-desktop' });

    const report = await envService.getDiagnostics(projectDir);
    assert.equal(report.detected, false);
    assert.equal(report.executablePath, null);
    assert.equal(report.auth.status, 'unavailable');
    assert.equal(report.projectInspection?.isUnityProject, true);
    assert.equal(report.projectInspection?.requiredUnityVersion, '6000.0.40f1');
    assert.ok(report.installGuidance.length >= 3);
    assert.ok(report.missingDependencies.some((m) => m.includes('Unity CLI')));
  });

  it('parses ProjectVersion.txt and Packages/manifest.json and rejects path traversal outside project root', () => {
    const projectDir = createTempUnityProject({ version: '6000.0.40f1', includePipeline: true });
    const versionInfo = parseProjectVersionTxt(
      fs.readFileSync(path.join(projectDir, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8'),
    );
    assert.equal(versionInfo.version, '6000.0.40f1');
    assert.equal(versionInfo.revisionHash, 'abcdef123456');

    const manifestInfo = parsePackagesManifest(
      fs.readFileSync(path.join(projectDir, 'Packages', 'manifest.json'), 'utf8'),
    );
    assert.equal(manifestInfo.valid, true);
    assert.equal(manifestInfo.pipelinePackageVersion, '0.8.0');

    const inspection = inspectUnityProjectOnDisk(projectDir, []);
    assert.equal(inspection.isUnityProject, true);
    assert.equal(inspection.supportsPipelineByEditorVersion, true);
    assert.equal(inspection.pipelinePackageInstalled, true);

    assert.throws(
      () => resolvePathInsideProject(projectDir, '../../etc/passwd'),
      /escapes the active Unity project boundary/i,
    );
  });

  it('enforces local-only --no-cloud project creation, blocks Unity Cloud linkage, and rejects Editor version mismatch on open', async () => {
    const projectDir = createTempUnityProject({ version: '6000.0.40f1' });
    const harness = createApprovalTestHarness(projectDir, 'proj_1');
    try {
      const adapter = new MockUnityCliAdapter({
        handler: createStandardMockHandler({
          editors: [{ version: '2022.3.50f1', path: '/mock/2022', modules: [] }],
        }),
      });
      const envService = new UnityEnvironmentService({
        adapter,
        db: harness.db,
        teamService: harness.teamService,
        recoveryService: harness.recovery,
      });

      // Mismatched Editor version blocks silent open
      await assert.rejects(
        () =>
          envService.requestOperationApproval(projectDir, {
            projectId: 'proj_1',
            operationKind: 'open_project',
            requesterType: 'human',
            requesterId: harness.ownerId,
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'EDITOR_VERSION_MISMATCH',
      );

      // Local project creation enforces --no-cloud
      const createTarget = path.join(projectDir, 'SubGame');
      const createApprovalId = await approveUnityAction(envService, projectDir, harness.ownerId, {
        projectId: 'proj_1',
        operationKind: 'create_project',
        requesterType: 'human',
        requesterId: harness.ownerId,
        targetPath: createTarget,
        template: '3d-urp',
      });
      const createJob = await envService.createLocalUnityProject({
        projectId: 'proj_1',
        targetPath: createTarget,
        template: '3d-urp',
        approvalId: createApprovalId,
      });
      assert.equal(createJob.status, 'completed');
      assert.ok(createJob.commandPreview.includes('--no-cloud'));

      // Cloud linkage blocked by default (even before approval staging)
      await assert.rejects(
        () =>
          envService.requestOperationApproval(projectDir, {
            projectId: 'proj_1',
            operationKind: 'create_project',
            requesterType: 'human',
            requesterId: harness.ownerId,
            targetPath: createTarget,
            allowUnityCloud: true,
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'CLOUD_POLICY_GUARD',
      );
    } finally {
      harness.cleanup();
    }
  });

  it('blocks build output overwrite unless explicitly confirmed, checks missing modules, and parses C# compile errors', async () => {
    const projectDir = createTempUnityProject({ version: '6000.0.40f1' });
    const harness = createApprovalTestHarness(projectDir, 'proj_1');
    try {
      // Pre-create an existing build output to trigger collision check
      const existingOutDir = path.join(projectDir, 'Builds', 'Win64');
      fs.mkdirSync(existingOutDir, { recursive: true });
      fs.writeFileSync(path.join(existingOutDir, 'Game.exe'), 'old-binary', 'utf8');

      const adapter = new MockUnityCliAdapter({
        handler: createStandardMockHandler({
          buildResult: {
            exitCode: 1,
            stdout: 'Assets/Scripts/PlayerController.cs(42,13): error CS1002: ; expected\n',
            stderr: 'BuildFailedException: Compilation failed\n',
            cancelled: false,
            timedOut: false,
            durationMs: 120,
          },
        }),
      });
      const envService = new UnityEnvironmentService({
        adapter,
        db: harness.db,
        teamService: harness.teamService,
        recoveryService: harness.recovery,
      });
      const buildTest = new UnityBuildTestService(envService);

      // 1. Existing output collision must fail closed without confirmOverwrite
      const winNoOverwriteApproval = await approveUnityAction(envService, projectDir, harness.ownerId, {
        projectId: 'proj_1',
        operationKind: 'build_player',
        requesterType: 'human',
        requesterId: harness.ownerId,
        target: 'StandaloneWindows64',
        outputPath: 'Builds/Win64/Game.exe',
        confirmOverwrite: false,
      });
      await assert.rejects(
        () =>
          buildTest.runBuild(projectDir, {
            projectId: 'proj_1',
            target: 'StandaloneWindows64',
            outputPath: 'Builds/Win64/Game.exe',
            confirmOverwrite: false,
            approvalId: winNoOverwriteApproval,
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'BUILD_OUTPUT_EXISTS',
      );

      // 2. Missing Android module blocks build cleanly
      const androidApproval = await approveUnityAction(envService, projectDir, harness.ownerId, {
        projectId: 'proj_1',
        operationKind: 'build_player',
        requesterType: 'human',
        requesterId: harness.ownerId,
        target: 'Android',
        outputPath: 'Builds/Android/Game.apk',
        confirmOverwrite: false,
      });
      await assert.rejects(
        () =>
          buildTest.runBuild(projectDir, {
            projectId: 'proj_1',
            target: 'Android',
            outputPath: 'Builds/Android/Game.apk',
            confirmOverwrite: false,
            approvalId: androidApproval,
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'MISSING_BUILD_MODULE',
      );

      // 3. Confirmed overwrite runs build and captures structured C# compiler diagnostics
      const winOverwriteApproval = await approveUnityAction(envService, projectDir, harness.ownerId, {
        projectId: 'proj_1',
        operationKind: 'build_player',
        requesterType: 'human',
        requesterId: harness.ownerId,
        target: 'StandaloneWindows64',
        outputPath: 'Builds/Win64/Game.exe',
        confirmOverwrite: true,
      });
      const job = await buildTest.runBuild(projectDir, {
        projectId: 'proj_1',
        target: 'StandaloneWindows64',
        outputPath: 'Builds/Win64/Game.exe',
        confirmOverwrite: true,
        approvalId: winOverwriteApproval,
      });
      assert.equal(job.status, 'failed');
      assert.equal(job.compileDiagnostics.length, 2);
      assert.equal(job.compileDiagnostics[0].filePath, 'Assets/Scripts/PlayerController.cs');
      assert.equal(job.compileDiagnostics[0].line, 42);
      assert.equal(job.compileDiagnostics[0].code, 'CS1002');
    } finally {
      harness.cleanup();
    }
  });

  it('parses NUnit XML and JSON test runs and NEVER marks crashed or incomplete runs as passed', async () => {
    const xmlReport = `
      <test-run id="1" total="2" passed="1" failed="1" skipped="0">
        <test-case name="JumpHeightTest" fullname="MovementTests.JumpHeightTest" result="Passed" duration="0.012"/>
        <test-case name="DashCooldownTest" fullname="MovementTests.DashCooldownTest" result="Failed" duration="0.025">
          <failure>
            <message><![CDATA[Expected 2.0f but got 0.0f]]></message>
            <stack-trace><![CDATA[at MovementTests.DashCooldownTest () in Assets/Tests/MovementTests.cs:88]]></stack-trace>
          </failure>
        </test-case>
      </test-run>
    `;
    const parsedXml = parseNUnitTestResults(xmlReport, 1, false, false);
    assert.ok(parsedXml);
    assert.equal(parsedXml.total, 2);
    assert.equal(parsedXml.passed, 1);
    assert.equal(parsedXml.failed, 1);
    assert.equal(parsedXml.completedNormally, true);
    assert.equal(parsedXml.cases[1].sourceFile, 'Assets/Tests/MovementTests.cs');
    assert.equal(parsedXml.cases[1].sourceLine, 88);

    // Truncated / crashed run without </test-run> must NEVER be marked completedNormally or passed
    const truncatedXml = `<test-run id="1" total="2"><test-case name="OnlyOne" result="Passed"/>`;
    const parsedTruncated = parseNUnitTestResults(truncatedXml, 0, false, false);
    assert.ok(parsedTruncated);
    assert.equal(parsedTruncated.completedNormally, false);

    // Verify runTests service marks a crashed / incomplete test run as failed even if exitCode were 0
    const projectDir = createTempUnityProject({ version: '6000.0.40f1' });
    const harness = createApprovalTestHarness(projectDir, 'proj_1');
    try {
      const adapter = new MockUnityCliAdapter({
        handler: createStandardMockHandler({
          testResult: {
            exitCode: 0,
            stdout: truncatedXml,
            stderr: '',
            cancelled: false,
            timedOut: false,
            durationMs: 15,
          },
        }),
      });
      const envService = new UnityEnvironmentService({
        adapter,
        db: harness.db,
        teamService: harness.teamService,
        recoveryService: harness.recovery,
      });
      const buildTest = new UnityBuildTestService(envService);
      const testApproval = await approveUnityAction(envService, projectDir, harness.ownerId, {
        projectId: 'proj_1',
        operationKind: 'run_tests',
        requesterType: 'human',
        requesterId: harness.ownerId,
        mode: 'editmode',
      });
      const job = await buildTest.runTests(projectDir, {
        projectId: 'proj_1',
        mode: 'editmode',
        approvalId: testApproval,
      });
      assert.equal(job.status, 'failed');
      assert.match(job.errorMessage ?? '', /NOT marked as passed/i);
    } finally {
      harness.cleanup();
    }

    const standaloneCompile = parseUnityCompileDiagnostics('Assets/Scripts/Enemy.cs(10,5): warning CS0168: unused var');
    assert.equal(standaloneCompile.length, 1);
    assert.equal(standaloneCompile[0].severity, 'warning');
  });

  it('enforces Unity 6.0+ gate, localhost-only Pipeline verification, manifest.json pre-change snapshot, and permanent script eval block', async () => {
    // 1. Unity 2022.3 LTS must be rejected for Unity Pipeline installation
    const oldProjectDir = createTempUnityProject({ version: '2022.3.50f1' });
    const oldHarness = createApprovalTestHarness(oldProjectDir, 'proj_old');
    try {
      const oldAdapter = new MockUnityCliAdapter({ handler: createStandardMockHandler() });
      const oldEnv = new UnityEnvironmentService({
        adapter: oldAdapter,
        db: oldHarness.db,
        teamService: oldHarness.teamService,
        recoveryService: oldHarness.recovery,
      });
      await assert.rejects(
        () =>
          oldEnv.requestOperationApproval(oldProjectDir, {
            projectId: 'proj_old',
            operationKind: 'install_pipeline',
            requesterType: 'human',
            requesterId: oldHarness.ownerId,
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'UNSUPPORTED_EDITOR_FOR_PIPELINE',
      );
    } finally {
      oldHarness.cleanup();
    }

    // 2. Unity 6.0+ Pipeline install captures a pre-change snapshot of Packages/manifest.json in SQLite and closes DB task
    const u6Dir = createTempUnityProject({ version: '6000.0.40f1', includePipeline: false });
    const u6Harness = createApprovalTestHarness(u6Dir, 'proj_u6');
    try {
      const u6Adapter = new MockUnityCliAdapter({ handler: createStandardMockHandler() });
      const u6Env = new UnityEnvironmentService({
        adapter: u6Adapter,
        db: u6Harness.db,
        teamService: u6Harness.teamService,
        recoveryService: u6Harness.recovery,
      });

      const installApproval = await approveUnityAction(
        u6Env,
        u6Dir,
        u6Harness.ownerId,
        {
          projectId: 'proj_u6',
          operationKind: 'install_pipeline',
          requesterType: 'human',
          requesterId: u6Harness.ownerId,
          allowAgentSkillInstall: true,
        },
        { approveAgentSkillInstall: true },
      );
      const installJob = await u6Env.installPipelinePackage(u6Dir, {
        projectId: 'proj_u6',
        allowAgentSkillInstall: true,
        approvalId: installApproval,
      });
      assert.equal(installJob.status, 'completed');
      assert.equal(installJob.canRollbackFiles, true);
      assert.ok(installJob.snapshotId, 'Expected a pre-change snapshot ID for Packages/manifest.json');
      const savedSnaps = u6Harness.db.listFileSnapshots('proj_u6');
      assert.ok(savedSnaps.some((s) => s.id === installJob.snapshotId && s.relativePath === 'Packages/manifest.json'));
      const orphaned = u6Harness.db.listInProgressTasks();
      assert.equal(orphaned.length, 0, 'installPipelinePackage must not leave an orphaned in_progress task');
    } finally {
      u6Harness.cleanup();
    }

    // 3. Non-localhost Pipeline endpoint MUST be blocked
    const u6InstalledDir = createTempUnityProject({ version: '6000.0.40f1', includePipeline: true });
    const nonLocalHarness = createApprovalTestHarness(u6InstalledDir, 'proj_u6');
    try {
      const nonLocalAdapter = new MockUnityCliAdapter({
        handler: createStandardMockHandler({ pipelineEndpoint: 'http://0.0.0.0:49152' }),
      });
      const nonLocalEnv = new UnityEnvironmentService({
        adapter: nonLocalAdapter,
        db: nonLocalHarness.db,
        teamService: nonLocalHarness.teamService,
      });
      const nonLocalDiag = await nonLocalEnv.getDiagnostics(u6InstalledDir);
      assert.equal(nonLocalDiag.pipelineStatus?.localhostOnlyVerified, false);
      assert.equal(nonLocalDiag.pipelineStatus?.connectedInstance, null);
      const sceneApproval = await approveUnityAction(nonLocalEnv, u6InstalledDir, nonLocalHarness.ownerId, {
        projectId: 'proj_u6',
        operationKind: 'invoke_pipeline_command',
        requesterType: 'human',
        requesterId: nonLocalHarness.ownerId,
        group: 'scene',
        command: 'list',
      });
      await assert.rejects(
        () =>
          nonLocalEnv.invokePipelineCommand(u6InstalledDir, {
            projectId: 'proj_u6',
            group: 'scene',
            command: 'list',
            approvalId: sceneApproval,
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'NON_LOCALHOST_PIPELINE_BLOCKED',
      );
    } finally {
      nonLocalHarness.cleanup();
    }

    // 4. Verified localhost Pipeline allows structured command, and PERMANENTLY blocks `script eval`
    const localHarness = createApprovalTestHarness(u6InstalledDir, 'proj_u6');
    try {
      const localAdapter = new MockUnityCliAdapter({
        handler: createStandardMockHandler({ pipelineEndpoint: 'http://127.0.0.1:49152' }),
      });
      const localEnv = new UnityEnvironmentService({
        adapter: localAdapter,
        db: localHarness.db,
        teamService: localHarness.teamService,
        pipelineEndpointVerifier: async ({ endpoint }) => ({
          status: endpoint && isLocalhostPipelineAddress(endpoint) ? 'localhost_verified' : 'non_localhost_blocked',
          reason: 'Mock OS loopback listener verified in unit test.',
        }),
      });

      const sceneApproval = await approveUnityAction(localEnv, u6InstalledDir, localHarness.ownerId, {
        projectId: 'proj_u6',
        operationKind: 'invoke_pipeline_command',
        requesterType: 'human',
        requesterId: localHarness.ownerId,
        group: 'scene',
        command: 'list',
      });
      const sceneJob = await localEnv.invokePipelineCommand(u6InstalledDir, {
        projectId: 'proj_u6',
        group: 'scene',
        command: 'list',
        approvalId: sceneApproval,
      });
      assert.equal(sceneJob.status, 'completed');

      await assert.rejects(
        () =>
          localEnv.requestOperationApproval(u6InstalledDir, {
            projectId: 'proj_u6',
            operationKind: 'invoke_pipeline_command',
            requesterType: 'human',
            requesterId: localHarness.ownerId,
            group: 'script',
            command: 'eval',
            args: { code: 'Debug.Log("hi");' },
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'SCRIPT_EVAL_PERMANENTLY_BLOCKED',
      );

      await assert.rejects(
        () =>
          localEnv.invokePipelineCommand(u6InstalledDir, {
            projectId: 'proj_u6',
            group: 'script',
            command: 'eval',
            args: { code: 'Debug.Log("hi");' },
            approvalId: 'uap_forged_eval',
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'SCRIPT_EVAL_PERMANENTLY_BLOCKED',
      );
    } finally {
      localHarness.cleanup();
    }
  });

  it('rejects shell injection, forbidden flags, agent self-approval, reviewer approval, unapproved execution, and redacts secrets', async () => {
    // 1. Forbidden flags & shell metacharacters rejected
    const yoloCheck = validateUnityCliArgs(['build', '--yolo']);
    assert.equal(yoloCheck.ok, false);
    const injectCheck = validateUnityCliArgs(['open', 'C:\\Proj; rm -rf /']);
    assert.equal(injectCheck.ok, false);
    const bindAllCheck = validateUnityCliArgs(['pipeline', 'status', '--bind=0.0.0.0']);
    assert.equal(bindAllCheck.ok, false);

    // 2. Secret redaction removes Bearer tokens, Pipeline tokens, and serial keys
    const leaked = 'Authorization: Bearer secret_abc_1234567890 UNITY_PIPELINE_TOKEN=tok_999999 serial: "ABCD-1234-5678"';
    const cleaned = redactUnitySecrets(leaked);
    assert.ok(!cleaned.includes('secret_abc_1234567890'));
    assert.ok(!cleaned.includes('tok_999999'));
    assert.ok(!cleaned.includes('ABCD-1234-5678'));
    assert.ok(cleaned.includes('[REDACTED]'));

    // 3. Unapproved execution, forged approvalId, reviewer RBAC, and agent self-approval rejected
    const projectDir = createTempUnityProject({ version: '6000.0.40f1' });
    const harness = createApprovalTestHarness(projectDir, 'proj_1');
    try {
      const adapter = new MockUnityCliAdapter({ handler: createStandardMockHandler() });
      const envService = new UnityEnvironmentService({
        adapter,
        db: harness.db,
        teamService: harness.teamService,
      });

      await assert.rejects(
        () =>
          envService.openUnityProject(projectDir, {
            projectId: 'proj_1',
            approvalId: 'uap_does_not_exist',
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'APPROVAL_NOT_FOUND',
      );

      const staged = await envService.requestOperationApproval(projectDir, {
        projectId: 'proj_1',
        operationKind: 'open_project',
        requesterType: 'agent',
        requesterId: 'gemini-agent',
      });

      // Agent self-approval rejected
      assert.throws(
        () =>
          envService.decideOperationApproval({
            projectId: 'proj_1',
            approvalId: staged.id,
            decision: 'approve',
            approverMemberId: harness.ownerId,
            actorType: 'agent',
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'AGENT_SELF_APPROVAL_BLOCKED',
      );

      // Reviewer role rejected by RBAC
      assert.throws(
        () =>
          envService.decideOperationApproval({
            projectId: 'proj_1',
            approvalId: staged.id,
            decision: 'approve',
            approverMemberId: harness.reviewerId,
            actorType: 'human',
          }),
        (err: unknown) => err instanceof UnityCliSecurityError && err.code === 'RBAC_REVIEWER_READ_ONLY',
      );

      // 4. Agent tool proposal surfaces permission category, rollback disclosure, and high-privilege warnings
      const evalProposal = envService.buildAgentToolProposal({
        projectId: 'proj_1',
        operationKind: 'pipeline_script_eval',
        title: 'Run C# snippet',
        rationale: 'Inspect scene object',
        parameters: { code: '1+1' },
      });
      assert.equal(evalProposal.permissionCategory, 'editor_code_execution');
      assert.equal(evalProposal.requiresApproval, true);
      assert.equal(evalProposal.rollbackCapability, 'external_no_auto_rollback');
      assert.ok(evalProposal.warnings.some((w) => /DISABLED|HIGH PRIVILEGE/i.test(w)));
    } finally {
      harness.cleanup();
    }
  });
});
