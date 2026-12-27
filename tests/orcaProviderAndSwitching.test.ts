import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { DeterministicExecutionController } from '../backend/execution/executionController';
import {
  MINIMUM_SUPPORTED_ORCA_VERSION,
  OrcaGeminiExecutionProvider,
  assertSafeOrcaLaunchArgs,
  isVersionAtLeast,
  type OrcaCommandResult,
  type OrcaCommandRunner,
} from '../backend/execution/orcaCliProvider';
import { NativeGeminiExecutionProvider } from '../backend/execution/nativeGeminiProvider';
import {
  ExecutionProviderRegistry,
  ProviderSelectionError,
} from '../backend/execution/providerInterface';
import { GitService } from '../backend/git/gitService';
import type { ProviderSessionRecord } from '../shared/types';

interface Phase2Fixture {
  dir: string;
  repoDir: string;
  dbPath: string;
  db: WorkspaceDatabase;
  gitService: GitService;
  projectId: string;
  createController: (orcaProvider: OrcaGeminiExecutionProvider) => DeterministicExecutionController;
  cleanup: () => void;
}

function createPhase2Fixture(): Phase2Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-phase2-orca-'));
  const repoDir = path.join(dir, 'unity-repo');
  fs.mkdirSync(path.join(repoDir, 'Assets', 'Scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, 'Assets', 'Scripts', 'PlayerController.cs'),
    'public class PlayerController { public int speed = 5; }\n',
    'utf8',
  );
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Unity Test Project\n', 'utf8');

  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'phase2-test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Phase 2 Tester'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: repoDir, stdio: 'ignore' });

  const dbPath = path.join(dir, 'workspace.sqlite');
  const migrationsDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
  let db: WorkspaceDatabase | null = new WorkspaceDatabase(dbPath, migrationsDir);
  const projectId = 'proj_phase2_001';
  try {
    const now = new Date().toISOString();
    db.upsertProject({
      id: projectId,
      name: 'Phase 2 Unity Test',
      rootPath: repoDir,
      engineType: 'unity',
      engineVersion: '2022.3.42f1',
      gitInitialized: true,
      gitBranch: 'main',
      lastAccessedAt: now,
      createdAt: now,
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
  const gitService = new GitService();

  const createController = (orcaProvider: OrcaGeminiExecutionProvider) => {
    const registry = new ExecutionProviderRegistry();
    registry.register(new NativeGeminiExecutionProvider());
    registry.register(orcaProvider);
    return new DeterministicExecutionController({
      db: activeDb,
      gitService,
      providerRegistry: registry,
      resolver: {
        resolveAccessor: () => ({
          mode: 'disk',
          projectRoot: repoDir,
          exists: (rel) => fs.existsSync(path.join(repoDir, rel)),
          read: (rel) => fs.readFileSync(path.join(repoDir, rel), 'utf8'),
          write: (rel, content) => {
            const abs = path.join(repoDir, rel);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, content, 'utf8');
          },
          delete: (rel) => {
            const abs = path.join(repoDir, rel);
            if (fs.existsSync(abs)) fs.unlinkSync(abs);
          },
          rename: (fromRel, toRel) => {
            const fromAbs = path.join(repoDir, fromRel);
            const toAbs = path.join(repoDir, toRel);
            fs.mkdirSync(path.dirname(toAbs), { recursive: true });
            fs.renameSync(fromAbs, toAbs);
          },
          listAllRelativePaths: () => {
            const results: string[] = [];
            const walk = (cur: string, relBase: string) => {
              for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
                if (entry.name === '.git') continue;
                const nextRel = relBase ? `${relBase}/${entry.name}` : entry.name;
                const nextAbs = path.join(cur, entry.name);
                if (entry.isDirectory()) {
                  walk(nextAbs, nextRel);
                } else {
                  results.push(nextRel);
                }
              }
            };
            walk(repoDir, '');
            return results;
          },
        }),
        resolveProjectMeta: () => ({
          engineType: 'unity',
          engineVersion: '2022.3.42f1',
          rootPath: repoDir,
          gitBranch: 'main',
        }),
      },
    });
  };

  return {
    dir,
    repoDir,
    dbPath,
    db: activeDb,
    gitService,
    projectId,
    createController,
    cleanup: () => {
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
        throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Harness cleanup failed');
      }
    },
  };
}

function makeFakeOrcaRunner(handlers: {
  whereResult?: OrcaCommandResult;
  statusJson?: Record<string, unknown> | null;
  statusExitCode?: number;
  versionStdout?: string;
  agentsJson?: unknown;
  openResult?: OrcaCommandResult;
  launchHandler?: (args: string[]) => OrcaCommandResult;
  listSessions?: Array<Record<string, unknown>>;
  showHandler?: (sessionId: string) => OrcaCommandResult;
  stopHandler?: (sessionId: string) => OrcaCommandResult;
  readHandler?: (sessionId: string) => OrcaCommandResult;
  sendHandler?: (sessionId: string, msg: string) => OrcaCommandResult;
}): { runner: OrcaCommandRunner; calls: Array<{ executable: string; args: string[] }> } {
  const calls: Array<{ executable: string; args: string[] }> = [];

  const runner: OrcaCommandRunner = async (executable, args) => {
    calls.push({ executable, args: [...args] });

    if (executable === 'where' || executable === 'which') {
      return handlers.whereResult ?? { exitCode: 1, stdout: '', stderr: 'not found' };
    }
    if (args[0] === 'status') {
      if (handlers.statusExitCode !== undefined && handlers.statusExitCode !== 0) {
        return { exitCode: handlers.statusExitCode, stdout: '', stderr: 'daemon disconnected' };
      }
      return {
        exitCode: 0,
        stdout: handlers.statusJson ? JSON.stringify(handlers.statusJson) : '',
        stderr: '',
      };
    }
    if (args[0] === '--version') {
      return { exitCode: 0, stdout: handlers.versionStdout ?? '', stderr: '' };
    }
    if (args[0] === 'open') {
      return handlers.openResult ?? { exitCode: 0, stdout: JSON.stringify({ opened: true }), stderr: '' };
    }
    if (args[0] === 'agent' && args[1] === 'installed') {
      return {
        exitCode: 0,
        stdout: JSON.stringify(handlers.agentsJson ?? [{ id: 'gemini', installed: true }]),
        stderr: '',
      };
    }
    if (args[0] === 'agent' && args[1] === 'launch') {
      if (handlers.launchHandler) return handlers.launchHandler(args);
      return {
        exitCode: 0,
        stdout: JSON.stringify({ sessionId: 'orca_sess_001', status: 'working', message: 'Gemini ready' }),
        stderr: '',
      };
    }
    if (args[0] === 'agent' && args[1] === 'list') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ sessions: handlers.listSessions ?? [] }),
        stderr: '',
      };
    }
    if (args[0] === 'agent' && args[1] === 'show') {
      const sid = args[2];
      if (handlers.showHandler) return handlers.showHandler(sid);
      return {
        exitCode: 0,
        stdout: JSON.stringify({ sessionId: sid, status: 'waiting', message: 'Awaiting input' }),
        stderr: '',
      };
    }
    if (args[0] === 'agent' && args[1] === 'stop') {
      const sid = args[2];
      if (handlers.stopHandler) return handlers.stopHandler(sid);
      return { exitCode: 0, stdout: JSON.stringify({ stopped: true }), stderr: '' };
    }
    if (args[0] === 'agent' && args[1] === 'read') {
      const sid = args[2];
      if (handlers.readHandler) return handlers.readHandler(sid);
      return { exitCode: 0, stdout: JSON.stringify({ messages: ['line 1', 'line 2'] }), stderr: '' };
    }
    if (args[0] === 'agent' && args[1] === 'send') {
      const sid = args[2];
      const msg = args[3];
      if (handlers.sendHandler) return handlers.sendHandler(sid, msg);
      return { exitCode: 0, stdout: JSON.stringify({ sent: true }), stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: `Unhandled fake Orca CLI args: ${args.join(' ')}` };
  };

  return { runner, calls };
}

test('Section 14 #2: Orca installation detection works across missing binary, Windows where/LOCALAPPDATA, and GAMEDEV_ORCA_BIN', async () => {
  // 1. Missing binary -> fail closed honestly
  const missingRunner = makeFakeOrcaRunner({ whereResult: { exitCode: 1, stdout: '', stderr: '' } });
  const missingProvider = new OrcaGeminiExecutionProvider({
    commandRunner: missingRunner.runner,
    platform: 'linux',
    env: {},
  });
  const missingDiag = await missingProvider.getDiagnostics();
  assert.equal(missingDiag.installed, false);
  assert.equal(missingDiag.executablePath, null);
  assert.equal(missingDiag.versionSupported, false);
  assert.equal(missingDiag.runtimeConnected, false);
  assert.equal(missingDiag.yoloFlagBlocked, true);
  assert.equal(missingDiag.approvalEnforcementLevel, 'INSUFFICIENT');
  assert.equal(missingDiag.executionTrustLevel, 'UNVERIFIED');

  // 2. Windows `where orca` resolution
  const expectedOrcaPath = 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Orca\\orca.exe';
  const winRunner = makeFakeOrcaRunner({
    whereResult: { exitCode: 0, stdout: 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Orca\\orca.exe\r\n', stderr: '' },
    statusJson: { version: '0.7.1', connected: true, running: true, permissionMode: 'manual' },
  });
  const winProvider = new OrcaGeminiExecutionProvider({
    commandRunner: winRunner.runner,
    platform: 'win32',
    env: {},
    existsSync: (candidate) => candidate.toLowerCase() === expectedOrcaPath.toLowerCase(),
  });
  const winDiag = await winProvider.getDiagnostics();
  assert.equal(winDiag.installed, true);
  assert.equal(winDiag.executablePath, 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Orca\\orca.exe');
  assert.equal(winDiag.version, '0.7.1');
  assert.equal(winDiag.versionSupported, true);
  assert.equal(winDiag.runtimeConnected, true);
  assert.equal(winDiag.geminiAgentInstalled, true);
  assert.equal(winRunner.calls[0].executable, 'where');

  // 3. GAMEDEV_ORCA_BIN override
  const envProvider = new OrcaGeminiExecutionProvider({
    commandRunner: winRunner.runner,
    platform: 'win32',
    env: { GAMEDEV_ORCA_BIN: 'D:\\Tools\\Orca\\orca.exe' },
  });
  assert.equal(await envProvider.resolveExecutablePath(), 'D:\\Tools\\Orca\\orca.exe');
});

test('Section 14 #3: Unsupported Orca versions are rejected fail-closed', async () => {
  assert.equal(isVersionAtLeast('0.4.9', MINIMUM_SUPPORTED_ORCA_VERSION), false);
  assert.equal(isVersionAtLeast('0.5.0', MINIMUM_SUPPORTED_ORCA_VERSION), true);
  assert.equal(isVersionAtLeast('1.2.0', MINIMUM_SUPPORTED_ORCA_VERSION), true);

  const oldRunner = makeFakeOrcaRunner({
    statusJson: { version: '0.3.2', connected: true, running: true, permissionMode: 'manual' },
  });
  const provider = new OrcaGeminiExecutionProvider({
    explicitExecutablePath: '/usr/local/bin/orca',
    commandRunner: oldRunner.runner,
  });

  const diag = await provider.getDiagnostics();
  assert.equal(diag.installed, true);
  assert.equal(diag.version, '0.3.2');
  assert.equal(diag.versionSupported, false);
  assert.equal(diag.runtimeConnected, false);
  assert.equal(diag.approvalEnforcementLevel, 'INSUFFICIENT');
  assert.equal(diag.executionTrustLevel, 'UNVERIFIED');
  assert.match(diag.unavailableReason ?? '', /Unsupported Orca CLI version/i);

  const detected = await provider.detect();
  assert.equal(detected.available, false);

  await assert.rejects(
    () =>
      provider.launch({
        taskId: 't_old',
        projectId: 'p1',
        userId: 'u1',
        agentId: 'a1',
        model: 'gemini-2.5-pro',
        prompt: 'Test',
        projectRoot: '/tmp',
      }),
    (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_UNAVAILABLE',
  );
});

test('Section 14 #4: Disconnected Orca runtime is handled safely without auto-start or silent fallback, and explicit open works', async () => {
  const fx = createPhase2Fixture();
  try {
    let connected = false;
    const { runner, calls } = makeFakeOrcaRunner({
      versionStdout: 'orca 0.7.0',
      openResult: { exitCode: 0, stdout: JSON.stringify({ opened: true }), stderr: '' },
    });

    const dynamicRunner: OrcaCommandRunner = async (exe, args, opts) => {
      if (args[0] === 'status') {
        calls.push({ executable: exe, args: [...args] });
        return connected
          ? {
              exitCode: 0,
              stdout: JSON.stringify({
                version: '0.7.0',
                connected: true,
                running: true,
                permissionMode: 'manual',
              }),
              stderr: '',
            }
          : {
              exitCode: 0,
              stdout: JSON.stringify({
                version: '0.7.0',
                connected: false,
                running: false,
                status: 'disconnected',
              }),
              stderr: '',
            };
      }
      if (args[0] === 'open') {
        connected = true;
      }
      return runner(exe, args, opts);
    };

    const orca = new OrcaGeminiExecutionProvider({
      db: fx.db,
      explicitExecutablePath: '/usr/local/bin/orca',
      commandRunner: dynamicRunner,
    });
    const controller = fx.createController(orca);

    // Passive diagnostics MUST NOT call `orca open` automatically
    const beforeDiag = await controller.getOrcaDiagnostics();
    assert.equal(beforeDiag.installed, true);
    assert.equal(beforeDiag.versionSupported, true);
    assert.equal(beforeDiag.runtimeConnected, false);
    assert.equal(
      calls.some((c) => c.args[0] === 'open'),
      false,
      'Passive detection must never silently invoke `orca open`',
    );

    // Trying to select disconnected Orca MUST fail closed (no silent fallback to native_gemini)
    await assert.rejects(
      () =>
        controller.createAndPlanTask({
          projectId: fx.projectId,
          agentId: 'gemini-main',
          userId: 'lead',
          objective: 'Should block while Orca runtime is disconnected',
          executionMode: 'flexible',
          executionProvider: 'orca_gemini',
          targetFiles: ['Assets/Scripts/PlayerController.cs'],
          steps: [
            {
              title: 'Inspect player script',
              description: 'Read only',
              operationType: 'file_read',
              targetPath: 'Assets/Scripts/PlayerController.cs',
            },
          ],
        }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_UNAVAILABLE',
    );

    // Explicit user action `openOrcaApp()` invokes `orca open --json` and reconnects
    const opened = await controller.openOrcaApp();
    assert.equal(opened.opened, true);
    assert.equal(opened.diagnostics.runtimeConnected, true);
    assert.equal(
      calls.some((c) => c.args[0] === 'open' && c.args[1] === '--json'),
      true,
    );
  } finally {
    fx.cleanup();
  }
});

test('Section 14 #5: Orca-managed Gemini launches strictly without --yolo or any permission-bypass flags', async () => {
  // Direct guard tests
  for (const badFlag of [
    '--yolo',
    '-y',
    '--auto-approve',
    '--dangerously-skip-permissions',
    '--skip-permissions',
    '--no-confirm',
    '--allow-all',
    '--bypass-permissions',
    '--permissions=auto',
    '--approval-mode=yolo',
    '--custom-yolo-mode',
  ]) {
    assert.throws(
      () => assertSafeOrcaLaunchArgs(['agent', 'launch', '--agent', 'gemini', badFlag]),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_ENFORCEMENT_INSUFFICIENT',
      `Expected flag "${badFlag}" to be rejected`,
    );
  }
  assert.doesNotThrow(() =>
    assertSafeOrcaLaunchArgs(['agent', 'launch', '--agent', 'gemini', '--permissions=manual', '--json']),
  );

  // Full launch via OrcaGeminiExecutionProvider
  const fx = createPhase2Fixture();
  try {
    const { runner, calls } = makeFakeOrcaRunner({
      statusJson: { version: '0.8.0', connected: true, running: true, permissionMode: 'manual' },
    });
    const orca = new OrcaGeminiExecutionProvider({
      db: fx.db,
      explicitExecutablePath: '/usr/local/bin/orca',
      commandRunner: runner,
    });

    const snap = await orca.launch({
      taskId: 'task_safe_launch',
      projectId: fx.projectId,
      userId: 'dev_1',
      agentId: 'gemini-main',
      model: 'gemini-2.5-pro',
      prompt: 'Safe launch check',
      projectRoot: fx.repoDir,
      launchOperationId: 'op_safe_001',
    });

    assert.equal(snap.sessionId, 'orca_sess_001');
    assert.equal(snap.status, 'working');
    assert.equal(snap.confirmed, true);

    const launchCall = calls.find((c) => c.args[0] === 'agent' && c.args[1] === 'launch');
    assert.ok(launchCall, 'Expected `orca agent launch` invocation');
    assert.equal(launchCall.args.includes('--permissions=manual'), true);
    assert.equal(launchCall.args.includes('--operation-id'), true);
    assert.equal(launchCall.args.includes('--yolo'), false);
    assert.equal(launchCall.args.includes('-y'), false);
    assert.equal(launchCall.args.includes('--auto-approve'), false);

    // If Orca reports auto_or_bypass permissions, launch is blocked fail-closed
    const bypassRunner = makeFakeOrcaRunner({
      statusJson: { version: '0.8.0', connected: true, running: true, permissionMode: 'yolo' },
    });
    const bypassOrca = new OrcaGeminiExecutionProvider({
      db: fx.db,
      explicitExecutablePath: '/usr/local/bin/orca',
      commandRunner: bypassRunner.runner,
    });
    await assert.rejects(
      () =>
        bypassOrca.launch({
          taskId: 'task_bypass',
          projectId: fx.projectId,
          userId: 'dev_1',
          agentId: 'gemini-main',
          model: 'gemini-2.5-pro',
          prompt: 'Must block bypass mode',
          projectRoot: fx.repoDir,
        }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_ENFORCEMENT_INSUFFICIENT',
    );
  } finally {
    fx.cleanup();
  }
});

test('Section 14 #21 & Session Inspection: Lost launch reconciles via launchOperationId without duplicates, and missing sessions report UNKNOWN (never COMPLETED)', async () => {
  const fx = createPhase2Fixture();
  try {
    let launchCallCount = 0;
    let sessionsInOrca: Array<Record<string, unknown>> = [];

    const { runner } = makeFakeOrcaRunner({
      statusJson: { version: '0.8.0', connected: true, running: true, permissionMode: 'manual' },
      launchHandler: () => {
        launchCallCount += 1;
        // Simulate lost response (timeout / empty stdout) after Orca actually spawned the session
        return { exitCode: 1, stdout: '', stderr: 'IPC response timed out' };
      },
      showHandler: (sid) => {
        if (sid === 'orca_missing_999') {
          return { exitCode: 1, stdout: '', stderr: 'session not found' };
        }
        return { exitCode: 0, stdout: JSON.stringify({ sessionId: sid, status: 'working' }), stderr: '' };
      },
    });

    const dynamicRunner: OrcaCommandRunner = async (exe, args, opts) => {
      if (args[0] === 'agent' && args[1] === 'list') {
        return { exitCode: 0, stdout: JSON.stringify({ sessions: sessionsInOrca }), stderr: '' };
      }
      return runner(exe, args, opts);
    };

    const orca = new OrcaGeminiExecutionProvider({
      db: fx.db,
      explicitExecutablePath: '/usr/local/bin/orca',
      commandRunner: dynamicRunner,
    });

    // Attempt 1: launch response lost -> persists unknown launchOperationId
    await assert.rejects(
      () =>
        orca.launch({
          taskId: 'task_lost_launch',
          projectId: fx.projectId,
          userId: 'dev_1',
          agentId: 'gemini-main',
          model: 'gemini-2.5-pro',
          prompt: 'Test lost launch',
          projectRoot: fx.repoDir,
          launchOperationId: 'op_lost_001',
        }),
      /did not confirm a session ID/i,
    );
    assert.equal(launchCallCount, 1);

    // Attempt 2 while Orca has no matching session yet -> MUST block duplicate launch
    await assert.rejects(
      () =>
        orca.launch({
          taskId: 'task_lost_launch',
          projectId: fx.projectId,
          userId: 'dev_1',
          agentId: 'gemini-main',
          model: 'gemini-2.5-pro',
          prompt: 'Retry lost launch',
          projectRoot: fx.repoDir,
          launchOperationId: 'op_lost_001',
        }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_SWITCH_BLOCKED',
    );
    assert.equal(launchCallCount, 1, 'Must never spawn a duplicate launch when previous outcome is unknown');

    // Attempt 3: Orca agent list reveals the session for op_lost_001 -> reconciles without relaunching
    sessionsInOrca = [
      {
        sessionId: 'orca_reconciled_77',
        launchOperationId: 'op_lost_001',
        status: 'waiting',
        message: 'Recovered session',
      },
    ];
    const reconciled = await orca.launch({
      taskId: 'task_lost_launch',
      projectId: fx.projectId,
      userId: 'dev_1',
      agentId: 'gemini-main',
      model: 'gemini-2.5-pro',
      prompt: 'Reconcile lost launch',
      projectRoot: fx.repoDir,
      launchOperationId: 'op_lost_001',
    });
    assert.equal(reconciled.sessionId, 'orca_reconciled_77');
    assert.equal(reconciled.status, 'waiting');
    assert.equal(reconciled.confirmed, true);
    assert.equal(launchCallCount, 1, 'Reconciliation must reuse existing session without calling launch again');

    // Missing session inspection MUST return status='unknown', confirmed=false (NEVER 'completed')
    const missingInspect = await orca.inspect('orca_missing_999');
    assert.equal(missingInspect.status, 'unknown');
    assert.equal(missingInspect.confirmed, false);
    assert.notEqual(missingInspect.status, 'completed');
  } finally {
    fx.cleanup();
  }
});

test('Section 14 #13: Unverified Orca provider (Manual mode without verified interception) is blocked from claiming controlled completion or Strict Deterministic execution', async () => {
  const fx = createPhase2Fixture();
  try {
    // Orca is installed, v0.8.0, connected, manual mode, Gemini installed —
    // BUT without verified end-to-end mutation interception hooks!
    const { runner } = makeFakeOrcaRunner({
      statusJson: {
        version: '0.8.0',
        connected: true,
        running: true,
        permissionMode: 'manual',
        mutationInterceptionVerified: false,
        approvalCallbackVerified: false,
      },
    });
    const orca = new OrcaGeminiExecutionProvider({
      db: fx.db,
      explicitExecutablePath: '/usr/local/bin/orca',
      commandRunner: runner,
    });
    const controller = fx.createController(orca);

    const diag = await controller.getOrcaDiagnostics();
    assert.equal(diag.runtimeConnected, true);
    assert.equal(diag.permissionMode, 'manual');
    assert.equal(diag.approvalEnforcementLevel, 'INSUFFICIENT');
    assert.equal(diag.executionTrustLevel, 'UNVERIFIED');

    // 1. Strict Deterministic Mode MUST reject unverified Orca at task creation
    await assert.rejects(
      () =>
        controller.createAndPlanTask({
          projectId: fx.projectId,
          agentId: 'gemini-main',
          userId: 'lead',
          objective: 'Strict task must reject unverified Orca',
          executionMode: 'strict_deterministic',
          executionProvider: 'orca_gemini',
          targetFiles: ['Assets/Scripts/PlayerController.cs'],
          steps: [
            {
              title: 'Edit player controller',
              description: 'Update speed',
              operationType: 'file_modify',
              targetPath: 'Assets/Scripts/PlayerController.cs',
              proposedContent: 'public class PlayerController { public int speed = 10; }\n',
            },
          ],
        }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_ENFORCEMENT_INSUFFICIENT',
    );

    // 2. Even in Controlled Mode, unverified Orca is blocked fail-closed from executing/claiming COMPLETED
    const planned = await controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'gemini-main',
      userId: 'lead',
      objective: 'Controlled task on unverified Orca',
      executionMode: 'controlled',
      executionProvider: 'orca_gemini',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Edit player controller',
          description: 'Update speed',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public int speed = 10; }\n',
        },
      ],
    });
    assert.equal(planned.task.approvalEnforcementLevel, 'INSUFFICIENT');
    assert.equal(planned.task.executionTrustLevel, 'UNVERIFIED');

    controller.approveOrRejectPlan({
      taskId: planned.task.id,
      actorMemberId: 'lead',
      decision: 'approve',
    });

    const executed = await controller.executeApprovedTask({
      taskId: planned.task.id,
      actorMemberId: 'lead',
    });
    assert.equal(executed.task.state, 'BLOCKED');
    assert.notEqual(executed.task.state, 'COMPLETED');
    assert.match(executed.task.blockReason ?? '', /approvalEnforcementLevel=INSUFFICIENT/i);
    // File on disk must remain untouched
    const diskContent = fs.readFileSync(path.join(fx.repoDir, 'Assets/Scripts/PlayerController.cs'), 'utf8');
    assert.match(diskContent, /speed = 5/);
  } finally {
    fx.cleanup();
  }
});

test('Section 14 #6, #7, #12: One Task One Active Owner, Safe Reconciled Provider Switching, Unknown-State Switch Blocking, and External Change Detection', async () => {
  const fx = createPhase2Fixture();
  try {
    let orcaSessionState: 'working' | 'unknown' = 'unknown';
    const stoppedSessions: string[] = [];

    const { runner } = makeFakeOrcaRunner({
      statusJson: {
        version: '0.9.0',
        connected: true,
        running: true,
        permissionMode: 'manual',
        mutationInterceptionVerified: true,
        approvalCallbackVerified: true,
      },
      showHandler: (sid) => {
        if (orcaSessionState === 'unknown') {
          return { exitCode: 1, stdout: '', stderr: 'daemon timeout' };
        }
        return { exitCode: 0, stdout: JSON.stringify({ sessionId: sid, status: 'working' }), stderr: '' };
      },
      stopHandler: (sid) => {
        stoppedSessions.push(sid);
        return { exitCode: 0, stdout: JSON.stringify({ stopped: true }), stderr: '' };
      },
    });

    const orca = new OrcaGeminiExecutionProvider({
      db: fx.db,
      explicitExecutablePath: '/usr/local/bin/orca',
      commandRunner: runner,
    });
    const controller = fx.createController(orca);

    // Create and approve a task pinned to orca_gemini
    const created = await controller.createAndPlanTask({
      projectId: fx.projectId,
      agentId: 'gemini-main',
      userId: 'lead',
      objective: 'Switchable player speed update',
      executionMode: 'controlled',
      executionProvider: 'orca_gemini',
      targetFiles: ['Assets/Scripts/PlayerController.cs'],
      steps: [
        {
          title: 'Update player speed',
          description: 'Set speed to 8',
          operationType: 'file_modify',
          targetPath: 'Assets/Scripts/PlayerController.cs',
          proposedContent: 'public class PlayerController { public int speed = 8; }\n',
        },
      ],
    });
    const approved = controller.approveOrRejectPlan({
      taskId: created.task.id,
      actorMemberId: 'lead',
      decision: 'approve',
    });
    assert.ok(approved.task.approvedPlanHash);

    // Persist an active Orca session owned by this task
    const now = new Date().toISOString();
    const activeOrcaSession: ProviderSessionRecord = {
      id: 'psess_orca_active_1',
      launchOperationId: 'op_orca_active_1',
      providerSessionId: 'orca_live_sess_1',
      taskId: created.task.id,
      projectId: fx.projectId,
      teamId: null,
      userId: 'lead',
      agentId: 'gemini-main',
      executionProvider: 'orca_gemini',
      worktreeId: null,
      status: 'working',
      confirmed: true,
      attemptNumber: 1,
      lastMessage: 'Running',
      rawState: null,
      launchedAt: now,
      updatedAt: now,
      endedAt: null,
    };
    fx.db.upsertProviderSession(activeOrcaSession);

    // 1. Unknown previous session state MUST block provider switch until reconciled
    orcaSessionState = 'unknown';
    await assert.rejects(
      () =>
        controller.switchTaskProvider({
          taskId: created.task.id,
          targetProvider: 'native_gemini',
          actorMemberId: 'lead',
          reason: 'Try switching while Orca state is unknown',
        }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_SWITCH_BLOCKED',
    );

    // 2. Simulate external modification outside the approved execution path (e.g., edited in Orca terminal)
    fs.writeFileSync(
      path.join(fx.repoDir, 'Assets/Scripts/PlayerController.cs'),
      'public class PlayerController { public int speed = 999; /* external edit */ }\n',
      'utf8',
    );
    const extCheck = await controller.detectExternalChanges(created.task.id);
    assert.equal(extCheck.hasExternalChanges, true);
    assert.ok(extCheck.modifiedFiles.includes('Assets/Scripts/PlayerController.cs'));

    // 3. Reconcile Orca session state -> switchTaskProvider stops old session, records external changes,
    // increments attemptNumber, invalidates prior approval, and transitions to AWAITING_APPROVAL
    orcaSessionState = 'working';
    const switchResult = await controller.switchTaskProvider({
      taskId: created.task.id,
      targetProvider: 'native_gemini',
      actorMemberId: 'lead',
      reason: 'Move to Native Agent Bridge for strict controlled mutation',
    });

    assert.equal(stoppedSessions.includes('orca_live_sess_1'), true, 'Previous Orca session must be stopped');
    assert.equal(switchResult.requiresNewApproval, true);
    assert.equal(switchResult.taskDetail.task.executionProvider, 'native_gemini');
    assert.equal(switchResult.taskDetail.task.attemptNumber, 2);
    assert.equal(switchResult.taskDetail.task.state, 'AWAITING_APPROVAL');
    assert.equal(switchResult.taskDetail.task.approvedPlanHash, null, 'Prior approval must be invalidated');
    assert.equal(switchResult.taskDetail.task.approvedStepIds.length, 0);
    assert.ok(switchResult.externalChangesDetected.includes('Assets/Scripts/PlayerController.cs'));
    assert.equal(switchResult.switchAudit.fromProvider, 'orca_gemini');
    assert.equal(switchResult.switchAudit.toProvider, 'native_gemini');
    assert.equal(switchResult.switchAudit.newAttemptNumber, 2);
    assert.equal(
      switchResult.taskDetail.providerEvents?.some((e) => e.eventType === 'PROVIDER_SWITCHED'),
      true,
    );
    assert.equal(switchResult.taskDetail.providerSwitches?.length, 1);

    // 4. Attempting to execute WITHOUT new approval MUST fail
    await assert.rejects(
      () => controller.executeApprovedTask({ taskId: created.task.id, actorMemberId: 'lead' }),
      /AWAITING_APPROVAL/i,
    );

    // 5. One Task, One Active Execution Owner: if a foreign active session still exists, execution MUST block
    controller.approveOrRejectPlan({
      taskId: created.task.id,
      actorMemberId: 'lead',
      decision: 'approve',
    });
    fx.db.upsertProviderSession({
      ...activeOrcaSession,
      id: 'psess_orca_rogue_2',
      launchOperationId: 'op_orca_rogue_2',
      providerSessionId: 'orca_rogue_sess_2',
      status: 'working',
      endedAt: null,
    });
    await assert.rejects(
      () => controller.executeApprovedTask({ taskId: created.task.id, actorMemberId: 'lead' }),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_SWITCH_BLOCKED',
    );
  } finally {
    fx.cleanup();
  }
});

test('Section 14 #26: Migration 006 upgrades a pre-existing v1.3.0 (001-005) SQLite database without losing existing data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-mig006-'));
  let preDb: WorkspaceDatabase | null = null;
  let upgraded: WorkspaceDatabase | null = null;
  let rawCheck: DatabaseSync | null = null;
  let testError: unknown = null;
  try {
    const dbPath = path.join(dir, 'pre_phase2.sqlite');
    const realMigDir = path.resolve(process.cwd(), 'backend', 'database', 'migrations');
    const mig001To005Dir = path.join(dir, 'migrations-001-005');
    fs.mkdirSync(mig001To005Dir, { recursive: true });
    for (const file of [
      '001_initial_schema.sql',
      '002_team_collaboration.sql',
      '003_deterministic_execution.sql',
      '004_execution_hardening.sql',
      '005_hybrid_execution_providers.sql',
    ]) {
      fs.copyFileSync(path.join(realMigDir, file), path.join(mig001To005Dir, file));
    }

    preDb = new WorkspaceDatabase(dbPath, mig001To005Dir);
    const seedNow = '2026-04-01T00:00:00.000Z';
    preDb.upsertProject({
      id: 'proj_phase1',
      name: 'Phase 1 Project',
      rootPath: '/tmp/p1',
      engineType: 'unity',
      engineVersion: '2022.3',
      gitInitialized: true,
      gitBranch: 'main',
      lastAccessedAt: seedNow,
      createdAt: seedNow,
    });
    preDb.upsertManagedWorktree({
      id: 'wt_existing_01',
      teamId: null,
      projectId: 'proj_phase1',
      userId: 'lead',
      taskId: null,
      agentId: null,
      executionProvider: 'native_gemini',
      externalWorktreeId: null,
      worktreePath: '/tmp/wt1',
      gitRepositoryId: '/tmp/p1',
      branchName: 'feat/existing',
      baseCommit: 'abc1234',
      lifecycleState: 'active',
      createdAt: seedNow,
      updatedAt: seedNow,
    });
    const preHandle = preDb;
    preDb = null;
    preHandle.close();

    // Upgrade via WorkspaceDatabase (applies 006_orca_provider_sessions_and_switching.sql)
    upgraded = new WorkspaceDatabase(dbPath, realMigDir);
    const proj = upgraded.getProject('proj_phase1');
    assert.ok(proj, 'Existing project preserved');
    assert.equal(proj.name, 'Phase 1 Project');

    const wts = upgraded.listManagedWorktrees('proj_phase1');
    assert.equal(wts.length, 1);
    assert.equal(wts[0].id, 'wt_existing_01');

    // New Phase 2 tables work cleanly
    const now = new Date().toISOString();
    upgraded.upsertProviderSession({
      id: 'psess_test_01',
      launchOperationId: 'op_test_01',
      providerSessionId: 'orca_s_01',
      taskId: 'task_x',
      projectId: 'proj_phase1',
      teamId: null,
      userId: 'lead',
      agentId: 'gemini-main',
      executionProvider: 'orca_gemini',
      worktreeId: 'wt_existing_01',
      status: 'waiting',
      confirmed: true,
      attemptNumber: 1,
      lastMessage: 'Ready',
      rawState: { ok: true },
      launchedAt: now,
      updatedAt: now,
      endedAt: null,
    });
    assert.equal(upgraded.listProviderSessionsForTask('task_x').length, 1);
    assert.equal(upgraded.getProviderSessionByLaunchOpId('op_test_01')?.providerSessionId, 'orca_s_01');

    upgraded.insertProviderSwitchAudit({
      id: 'pswitch_test_01',
      taskId: 'task_x',
      projectId: 'proj_phase1',
      actorMemberId: 'lead',
      fromProvider: 'orca_gemini',
      toProvider: 'native_gemini',
      previousSessionId: 'orca_s_01',
      previousAttemptNumber: 1,
      newAttemptNumber: 2,
      reconciledFingerprintHash: 'hash123',
      externalChangesDetected: [],
      reason: 'Upgrade test',
      createdAt: now,
    });
    assert.equal(upgraded.listProviderSwitchAudits('task_x').length, 1);

    // Verify schema_migrations recorded 006_orca_provider_sessions_and_switching.sql
    rawCheck = new DatabaseSync(dbPath);
    const row = rawCheck
      .prepare("SELECT version FROM schema_migrations WHERE version = '006_orca_provider_sessions_and_switching.sql'")
      .get() as { version: string } | undefined;
    assert.equal(row?.version, '006_orca_provider_sessions_and_switching.sql');
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const closeFn of [
      () => {
        if (rawCheck) {
          const handle = rawCheck;
          rawCheck = null;
          handle.close();
        }
      },
      () => {
        if (upgraded) {
          const handle = upgraded;
          upgraded = null;
          handle.close();
        }
      },
      () => {
        if (preDb) {
          const handle = preDb;
          preDb = null;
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
