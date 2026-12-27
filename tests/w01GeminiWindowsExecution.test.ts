import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import {
  assertSafeGeminiArgs,
  LocalGeminiCliAdapter,
} from '../backend/agent/geminiAdapter';
import {
  buildWindowsSpawnSpec,
  classifyWindowsExecutable,
  quoteCmdArgForWindows,
  resolveWindowsCmdEntrypoint,
  selectPreferredWindowsExecutable,
  WindowsCommandShimError,
} from '../backend/utils/windowsCommandShim';

interface CapturedSpawnCall {
  command: string;
  args: string[];
  options: SpawnOptions;
}

function createFakeChildProcess(behavior: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  error?: Error;
}): ChildProcess {
  const child = new EventEmitter() as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;

  queueMicrotask(() => {
    if (behavior.error) {
      child.emit('error', behavior.error);
      return;
    }
    if (behavior.stdout) {
      child.stdout.write(behavior.stdout);
    }
    if (behavior.stderr) {
      child.stderr.write(behavior.stderr);
    }
    child.stdout.end();
    child.stderr.end();
    child.emit('close', behavior.exitCode ?? 0);
  });

  return child;
}

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ============================================================================
// W-01 [Windows Simulation]: Executable Discovery & Classification
// ============================================================================

test('W-01 [Windows Simulation]: prefers gemini.exe over gemini.cmd and rejects extensionless POSIX shims', async () => {
  const existing = new Set([
    'C:\\Users\\Dev\\AppData\\Roaming\\npm\\gemini',
    'C:\\Users\\Dev\\AppData\\Roaming\\npm\\gemini.cmd',
    'C:\\Program Files\\Gemini\\gemini.exe',
  ]);
  const calls: CapturedSpawnCall[] = [];

  const adapter = new LocalGeminiCliAdapter({
    platform: 'win32',
    env: { APPDATA: 'C:\\Users\\Dev\\AppData\\Roaming', PATH: 'C:\\Windows\\System32' },
    execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    existsSync: (p) => existing.has(p),
    spawnFn: ((command: string, args: readonly string[], options: SpawnOptions) => {
      calls.push({ command, args: [...args], options });
      if (command === 'where') {
        return createFakeChildProcess({
          stdout: [
            'C:\\Users\\Dev\\AppData\\Roaming\\npm\\gemini',
            'C:\\Users\\Dev\\AppData\\Roaming\\npm\\gemini.cmd',
            'C:\\Program Files\\Gemini\\gemini.exe',
          ].join('\r\n'),
          exitCode: 0,
        });
      }
      return createFakeChildProcess({ stdout: '1.2.3\r\n', exitCode: 0 });
    }) as typeof import('node:child_process').spawn,
  });

  const status = await adapter.detectInstallation();
  assert.equal(status.installed, true);
  assert.equal(status.executablePath, 'C:\\Program Files\\Gemini\\gemini.exe');
  assert.equal(status.version, '1.2.3');

  const versionCall = calls.find((c) => c.args.includes('--version'));
  assert.ok(versionCall, 'Expected --version check invocation');
  assert.equal(versionCall.command, 'C:\\Program Files\\Gemini\\gemini.exe');
  assert.equal(versionCall.options.shell, false);
  assert.equal(versionCall.options.env?.ELECTRON_RUN_AS_NODE, undefined);
});

test('W-01 [Windows Simulation]: discovers gemini.cmd when .exe absent and skips extensionless POSIX shim listed first by where', async () => {
  const cmdPath = 'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\gemini.cmd';
  const jsEntrypoint = 'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.js';
  const existing = new Set([
    'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\gemini',
    cmdPath,
    jsEntrypoint,
  ]);
  const calls: CapturedSpawnCall[] = [];

  const npmShimContent = [
    '@ECHO off',
    'GOTO start',
    ':start',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    ')',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.js" %*',
  ].join('\r\n');

  const adapter = new LocalGeminiCliAdapter({
    platform: 'win32',
    env: {
      APPDATA: 'C:\\Users\\Dev Name\\AppData\\Roaming',
      CUSTOM_TEAM_VAR: 'preserved-value',
    },
    execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    existsSync: (p) => existing.has(p),
    readFileSync: (p) => {
      if (p === cmdPath) return npmShimContent;
      throw new Error(`Unexpected read: ${p}`);
    },
    spawnFn: ((command: string, args: readonly string[], options: SpawnOptions) => {
      calls.push({ command, args: [...args], options });
      if (command === 'where') {
        return createFakeChildProcess({
          stdout: [
            'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\gemini',
            cmdPath,
          ].join('\r\n'),
          exitCode: 0,
        });
      }
      return createFakeChildProcess({ stdout: '0.19.4\r\n', exitCode: 0 });
    }) as typeof import('node:child_process').spawn,
  });

  const status = await adapter.detectInstallation();
  assert.equal(status.installed, true);
  assert.equal(status.executablePath, cmdPath);
  assert.equal(status.version, '0.19.4');

  // Version detection through .cmd shim must resolve JS entrypoint and run via execPath with ELECTRON_RUN_AS_NODE=1
  const versionCall = calls.find((c) => c.args.includes('--version'));
  assert.ok(versionCall, 'Expected --version call');
  assert.equal(versionCall.command, 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe');
  assert.deepEqual(versionCall.args, [jsEntrypoint, '--version']);
  assert.equal(versionCall.options.shell, false);
  assert.equal(versionCall.options.env?.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(versionCall.options.env?.CUSTOM_TEAM_VAR, 'preserved-value');
  assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined, 'Parent process.env must NOT be mutated');
});

test('W-01 [Windows Simulation]: rejects extensionless POSIX shim if no Windows sibling exists', () => {
  const onlyPosix = ['C:\\Users\\Dev\\AppData\\Roaming\\npm\\gemini'];
  const selected = selectPreferredWindowsExecutable(onlyPosix, {
    platform: 'win32',
    existsSync: (p) => p === onlyPosix[0],
    requireExists: true,
    rejectExtensionlessOnWindows: true,
  });
  assert.equal(selected, null);
  assert.equal(classifyWindowsExecutable(onlyPosix[0]), 'posix-extensionless');
});

test('W-01 [Windows Simulation]: ELECTRON_RUN_AS_NODE=1 is scoped ONLY to node-script child processes and preserves existing env', () => {
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: 'C:\\Windows\\System32',
    EXISTING_FLAG: 'keep-me',
  };
  delete baseEnv.ELECTRON_RUN_AS_NODE;

  const nativeSpec = buildWindowsSpawnSpec('C:\\Tools\\gemini.exe', ['--version'], {
    platform: 'win32',
    execPath: 'C:\\App\\electron.exe',
    env: baseEnv,
  });
  assert.equal(nativeSpec.mode, 'native-exe');
  assert.equal(nativeSpec.shell, false);
  assert.equal(nativeSpec.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(nativeSpec.env.EXISTING_FLAG, 'keep-me');

  const jsSpec = buildWindowsSpawnSpec('C:\\Tools\\gemini\\index.js', ['--version'], {
    platform: 'win32',
    execPath: 'C:\\App\\electron.exe',
    env: baseEnv,
  });
  assert.equal(jsSpec.mode, 'node-script');
  assert.equal(jsSpec.command, 'C:\\App\\electron.exe');
  assert.deepEqual(jsSpec.args, ['C:\\Tools\\gemini\\index.js', '--version']);
  assert.equal(jsSpec.shell, false);
  assert.equal(jsSpec.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(jsSpec.env.EXISTING_FLAG, 'keep-me');
  assert.equal(baseEnv.ELECTRON_RUN_AS_NODE, undefined, 'Source env object must not be mutated');

  const fallbackCmdSpec = buildWindowsSpawnSpec('C:\\Tools\\custom gemini.cmd', ['--version'], {
    platform: 'win32',
    execPath: 'C:\\App\\electron.exe',
    env: { ...baseEnv, ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    resolveScript: () => null,
  });
  assert.equal(fallbackCmdSpec.mode, 'cmd-shim');
  assert.equal(fallbackCmdSpec.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(fallbackCmdSpec.shell, false);
  assert.equal(fallbackCmdSpec.windowsVerbatimArguments, true);
  assert.equal(fallbackCmdSpec.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(fallbackCmdSpec.env.EXISTING_FLAG, 'keep-me');

  const linuxSpec = buildWindowsSpawnSpec('/usr/local/bin/gemini', ['--version'], {
    platform: 'linux',
    env: baseEnv,
  });
  assert.equal(linuxSpec.mode, 'direct');
  assert.equal(linuxSpec.env.ELECTRON_RUN_AS_NODE, undefined);
});

test('W-01 [Windows Simulation]: handles spaces, Unicode paths, quotes, &, |, %PATH%, and rejects control chars in cmd fallback', () => {
  const unicodeCmd = 'C:\\Users\\開発者 Dev\\AppData\\Roaming\\npm\\gemini.cmd';
  const unicodeJs = 'C:\\Users\\開発者 Dev\\AppData\\Roaming\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.mjs';
  const resolved = resolveWindowsCmdEntrypoint(unicodeCmd, {
    readFileSync: () => '"%~dp0node_modules\\@google\\gemini-cli\\dist\\index.mjs" %*',
    existsSync: (p) => p === unicodeJs,
  });
  assert.equal(resolved, unicodeJs);

  // Direct JS execution preserves tricky characters literally in argv without shell parsing
  const trickyPrompt = 'Fix "Player & Boss" | check %PATH% and !VAR! in プロジェクト\\Assets';
  const jsSpec = buildWindowsSpawnSpec(unicodeCmd, ['-p', trickyPrompt], {
    platform: 'win32',
    execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    resolveScript: () => unicodeJs,
  });
  assert.equal(jsSpec.mode, 'node-script');
  assert.equal(jsSpec.args[2], trickyPrompt);

  // cmd.exe fallback properly quotes & neutralizes % and ! and rejects newlines / NUL
  const quoted = quoteCmdArgForWindows('say "hi" & echo %PATH% | !BOOM! \\');
  assert.ok(quoted.startsWith('"') && quoted.endsWith('"'));
  assert.ok(quoted.includes('""hi""'), 'Embedded quotes should be doubled');
  assert.ok(quoted.includes('"^%"PATH"^%"'), '% must be escaped against cmd env expansion');
  assert.ok(quoted.includes('"^!"BOOM"^!"'), '! must be escaped against delayed expansion');

  assert.throws(() => quoteCmdArgForWindows('line1\nwhoami'), WindowsCommandShimError);
  assert.throws(() => quoteCmdArgForWindows('line1\rwhoami'), WindowsCommandShimError);
  assert.throws(() => quoteCmdArgForWindows('arg\0inject'), WindowsCommandShimError);
});

test('W-01 [Windows Simulation]: --yolo and permission-bypass flags remain strictly rejected', () => {
  assert.doesNotThrow(() =>
    assertSafeGeminiArgs(['--output-format', 'stream-json', '--model', 'gemini-2.5-pro', '--resume', 'sess-1', '-p', 'Hello']),
  );

  const forbiddenCases = [
    ['--yolo'],
    ['--YOLO'],
    ['-y'],
    ['--approval-mode=yolo'],
    ['--auto-approve'],
    ['--dangerously-skip-permissions'],
    ['--skip-permissions'],
    ['--bypass-permissions'],
  ];

  for (const args of forbiddenCases) {
    assert.throws(
      () => assertSafeGeminiArgs(args),
      /Security violation blocked/i,
      `Expected bypass flag ${args.join(' ')} to be rejected`,
    );
  }
});

// ============================================================================
// W-01 [Linux Real Child Process Fixture]: Real process.execPath execution
// ============================================================================

test('W-01 [Linux Real Child Process]: real JS CLI fixture runs via process.execPath with spaces, Unicode, special args, stdout/stderr, --resume, exit code, and cancellation', async () => {
  const root = createTempDir('qpo-w01-gemini-');
  const unicodeProjectDir = path.join(root, 'My Game プロジェクト');
  fs.mkdirSync(unicodeProjectDir, { recursive: true });

  // Fixture 1: working CLI stub (executable via node on Linux; also tested via .js script mode on win32)
  const fixtureScript = path.join(root, 'fake gemini cli.js');
  fs.writeFileSync(
    fixtureScript,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('2.4.1-fixture\\n');
  process.exit(0);
}
if (args.includes('--fail-exit')) {
  process.stderr.write('Simulated CLI failure on stderr\\n');
  process.exit(42);
}
if (args.includes('--hang-for-cancel')) {
  process.stdout.write(JSON.stringify({ session_id: 'sess-cancel', type: 'message', role: 'assistant', content: 'working...' }) + '\\n');
  setTimeout(() => process.exit(0), 15000);
  return;
}
const resumeIdx = args.indexOf('--resume');
const resumeId = resumeIdx >= 0 ? args[resumeIdx + 1] : 'sess-new-001';
const promptIdx = args.indexOf('-p');
const promptVal = promptIdx >= 0 ? args[promptIdx + 1] : '';
process.stdout.write(JSON.stringify({ session_id: resumeId, type: 'message', role: 'assistant', content: 'ECHO:' + promptVal }) + '\\n');
process.stdout.write(JSON.stringify({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }) + '\\n');
process.exit(0);
`,
    { mode: 0o755 },
  );

  // Use a real .cmd shim pointing to the JS fixture to prove win32 spawn-spec runs the real JS entrypoint via real process.execPath!
  const fakeCmdPath = path.join(root, 'gemini.cmd');
  fs.writeFileSync(fakeCmdPath, `@ECHO off\r\n"%dp0%\\fake gemini cli.js" %*\r\n`, 'utf8');

  try {
    // 1. Test real execution of resolved JS script through real process.execPath (same mechanism Windows node-script mode uses)
    const adapter = new LocalGeminiCliAdapter({
      explicitExecutablePath: fixtureScript,
      platform: 'win32', // triggers node-script mode -> runs real process.execPath [fixtureScript, ...args] with ELECTRON_RUN_AS_NODE=1
      execPath: process.execPath,
      env: { ...process.env, W01_TEST_ENV: 'ok-123' },
      existsSync: fs.existsSync,
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
    });

    const detected = await adapter.detectInstallation();
    assert.equal(detected.installed, true);
    assert.equal(detected.version, '2.4.1-fixture');
    assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);

    // 2. Send turn with spaces, Unicode path, special characters, and --resume
    const specialPrompt = 'Inspect "Enemy & Boss" | %PATH% in プロジェクト';
    const turn = await adapter.sendTurn({
      projectId: 'proj-w01',
      projectRoot: unicodeProjectDir,
      conversationId: 'conv-1',
      prompt: specialPrompt,
      contextPreamble: 'Context header',
      model: 'gemini-2.5-pro',
      resumeSessionId: 'sess-resumed-77',
    });

    assert.equal(turn.sessionId, 'sess-resumed-77');
    assert.ok(turn.fullText.includes(specialPrompt), 'Prompt with quotes, &, |, %PATH%, Unicode must arrive intact');
    assert.equal(turn.usageMetadata?.totalTokens, 15);
    assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);

    // 3. Test non-zero exit code & stderr propagation
    const failingAdapter = new LocalGeminiCliAdapter({
      explicitExecutablePath: fixtureScript,
      platform: 'win32',
      execPath: process.execPath,
      env: process.env,
    });
    await assert.rejects(
      () =>
        failingAdapter.sendTurn({
          projectId: 'proj-fail',
          projectRoot: unicodeProjectDir,
          conversationId: 'conv-fail',
          prompt: 'fail test',
          contextPreamble: '',
          model: '--fail-exit',
        }),
      /Simulated CLI failure on stderr/,
    );

    // 4. Test active cancellation kills real child process
    const cancelAdapter = new LocalGeminiCliAdapter({
      explicitExecutablePath: fixtureScript,
      platform: 'win32',
      execPath: process.execPath,
      env: process.env,
    });
    const turnPromise = cancelAdapter.sendTurn({
      projectId: 'proj-cancel',
      projectRoot: unicodeProjectDir,
      conversationId: 'conv-cancel',
      prompt: 'hang',
      contextPreamble: '',
      model: '--hang-for-cancel',
    });

    await new Promise<void>((resolve) => {
      cancelAdapter.on('stream', (ev) => {
        if (ev.type === 'delta') resolve();
      });
    });

    assert.equal(cancelAdapter.cancel('proj-cancel'), true);
    assert.equal(cancelAdapter.cancel('proj-cancel'), false);
    await assert.rejects(turnPromise);

    // 5. Missing executable returns installed: false and rejects sendTurn cleanly
    const missingAdapter = new LocalGeminiCliAdapter({
      explicitExecutablePath: path.join(root, 'does-not-exist.exe'),
      platform: 'win32',
      existsSync: fs.existsSync,
    });
    const missingStatus = await missingAdapter.detectInstallation();
    assert.equal(missingStatus.installed, false);
    assert.equal(missingStatus.executablePath, null);
    await assert.rejects(
      () =>
        missingAdapter.sendTurn({
          projectId: 'proj-missing',
          projectRoot: unicodeProjectDir,
          conversationId: 'conv-missing',
          prompt: 'hello',
          contextPreamble: '',
          model: 'gemini-2.5-pro',
        }),
      /Local Gemini CLI was not found/i,
    );

    // 6. Real .cmd file on disk parsed by resolveWindowsCmdEntrypoint + executed via process.execPath
    const cmdAdapter = new LocalGeminiCliAdapter({
      explicitExecutablePath: fakeCmdPath,
      platform: 'win32',
      execPath: process.execPath,
      env: process.env,
      existsSync: fs.existsSync,
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
    });
    const cmdStatus = await cmdAdapter.detectInstallation();
    assert.equal(cmdStatus.installed, true);
    assert.equal(cmdStatus.version, '2.4.1-fixture');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
