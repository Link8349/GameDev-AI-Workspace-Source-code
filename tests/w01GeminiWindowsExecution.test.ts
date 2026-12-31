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
  buildGeminiTurnInvocation,
  DEFAULT_GEMINI_CLI_MODEL,
  DEFAULT_GEMINI_CLI_MODELS,
  GEMINI_STDIN_PROMPT_DIRECTIVE,
  LocalGeminiCliAdapter,
  normalizeGeminiCliModel,
} from '../backend/agent/geminiAdapter';
import {
  buildWindowsSpawnSpec,
  classifyWindowsExecutable,
  ELECTRON_RUN_AS_NODE_YARGS_GUARD_BOOTSTRAP,
  isStandaloneNodeExecutable,
  quoteCmdArgForWindows,
  resolveWindowsCmdEntrypoint,
  resolveWindowsNodeExecutable,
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

  // When standalone node.exe is absent, fallback uses execPath with ELECTRON_RUN_AS_NODE=1
  // AND the yargs defaultApp guard bootstrap so jsEntrypoint never leaks into positional args.
  const versionCall = calls.find((c) => c.args.includes('--version'));
  assert.ok(versionCall, 'Expected --version call');
  assert.equal(versionCall.command, 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe');
  assert.deepEqual(versionCall.args, [
    '-e',
    ELECTRON_RUN_AS_NODE_YARGS_GUARD_BOOTSTRAP,
    '--',
    jsEntrypoint,
    '--version',
  ]);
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
const promptEqArg = args.find((a) => a.startsWith('--prompt='));
const promptIdx = args.indexOf('-p');
const promptVal = promptEqArg !== undefined ? promptEqArg.slice('--prompt='.length) : (promptIdx >= 0 ? args[promptIdx + 1] : '');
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
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

// ============================================================================
// Phase 1 Remediation: Standalone node.exe Resolution, Guarded Electron Fallback,
// Packaged Electron / yargs hideBin() Reproduction, Resumed Sessions & Prompt Safety
// ============================================================================

test('Phase 1 [Windows Simulation]: prefers standalone node.exe over packaged Electron binary and strips ELECTRON_RUN_AS_NODE', async () => {
  const cmdPath = 'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\gemini.cmd';
  const jsEntrypoint = 'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.js';
  const programFilesNode = 'C:\\Program Files\\nodejs\\node.exe';
  const siblingNode = 'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\node.exe';

  // 1. Sibling node.exe next to gemini.cmd takes highest precedence over PATH / Program Files
  const siblingResolved = resolveWindowsNodeExecutable({
    shimPath: cmdPath,
    execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    env: { PATH: 'C:\\Program Files\\nodejs;C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' },
    existsSync: (p) => p === siblingNode || p === programFilesNode,
  });
  assert.equal(siblingResolved, siblingNode);

  // 2. PATH / Program Files node.exe resolved when sibling absent; never returns Electron binary
  const pathResolved = resolveWindowsNodeExecutable({
    shimPath: cmdPath,
    execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    env: { PATH: '"C:\\Program Files\\nodejs";C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' },
    existsSync: (p) => p === programFilesNode,
  });
  assert.equal(pathResolved, programFilesNode);
  assert.equal(isStandaloneNodeExecutable(programFilesNode, 'win32'), true);
  assert.equal(
    isStandaloneNodeExecutable('C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe', 'win32'),
    false,
  );

  // 3. Adapter uses standalone node.exe directly without ELECTRON_RUN_AS_NODE
  const calls: CapturedSpawnCall[] = [];
  const existing = new Set([cmdPath, jsEntrypoint, programFilesNode]);
  const npmShimContent = '@ECHO off\r\n"%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.js" %*\r\n';

  const adapter = new LocalGeminiCliAdapter({
    explicitExecutablePath: cmdPath,
    platform: 'win32',
    execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    env: {
      PATH: 'C:\\Program Files\\nodejs;C:\\Windows\\System32',
      ProgramFiles: 'C:\\Program Files',
      ELECTRON_RUN_AS_NODE: '1', // inherited noise must be stripped for standalone node.exe
      USER_CUSTOM_VAR: 'keep-me',
    },
    existsSync: (p) => existing.has(p),
    readFileSync: (p) => {
      if (p === cmdPath) return npmShimContent;
      throw new Error(`Unexpected read: ${p}`);
    },
    spawnFn: ((command: string, args: readonly string[], options: SpawnOptions) => {
      calls.push({ command, args: [...args], options });
      return createFakeChildProcess({
        stdout: JSON.stringify({ session_id: 'sess-win-1', type: 'message', role: 'assistant', content: 'OK' }) + '\n',
        exitCode: 0,
      });
    }) as typeof import('node:child_process').spawn,
  });

  const result = await adapter.sendTurn({
    projectId: 'proj-win-node',
    projectRoot: 'C:\\Projects\\My Unity Game',
    conversationId: 'conv-win-1',
    prompt: 'Analyze PlayerController.cs',
    contextPreamble: 'Unity 6 project',
    model: 'gemini-2.5-pro',
  });

  assert.equal(result.sessionId, 'sess-win-1');
  assert.equal(result.fullText, 'OK');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, programFilesNode);
  assert.equal(calls[0].args[0], jsEntrypoint);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.env?.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(calls[0].options.env?.USER_CUSTOM_VAR, 'keep-me');
});

test('Phase 1 [Arg & Prompt Security]: rejects positional+prompt combinations, preserves --yolo ban, and protects leading-dash & long prompts', () => {
  // Reject combining positional prompt with --prompt / -p
  assert.throws(
    () => assertSafeGeminiArgs(['--output-format', 'stream-json', '-p', 'Hello', 'extra positional']),
    /cannot combine a positional prompt/i,
  );
  assert.throws(
    () => assertSafeGeminiArgs(['C:\\path\\index.js', '--output-format', 'stream-json', '--prompt=Hello']),
    /cannot combine a positional prompt/i,
  );
  assert.throws(
    () => assertSafeGeminiArgs(['--prompt=Hello', '--', 'extra positional']),
    /cannot combine a positional prompt/i,
  );

  // Reject NUL bytes
  assert.throws(
    () => assertSafeGeminiArgs(['--prompt=hello\0world']),
    /NUL byte/i,
  );

  // Normal prompt text mentioning --yolo inside --prompt=<text> is NOT a bypass flag
  assert.doesNotThrow(() =>
    assertSafeGeminiArgs(['--output-format', 'stream-json', '--model', 'gemini-2.5-pro', '--prompt=Verify that --yolo is blocked']),
  );

  // Actual bypass flags remain strictly blocked
  assert.throws(
    () => assertSafeGeminiArgs(['--output-format', 'stream-json', '--approval-mode=yolo', '--prompt=hi']),
    /Security violation blocked/i,
  );

  // Leading-dash prompt uses --prompt=<value> safely and normalizes retired gemini-2.5-pro
  const leadingDash = buildGeminiTurnInvocation({
    model: 'gemini-2.5-pro',
    composedPrompt: '--help -p fake --yolo\nLine 2 "quoted" プロジェクト',
    platform: 'win32',
  });
  assert.equal(leadingDash.promptTransport, 'prompt-flag');
  assert.equal(leadingDash.stdinPayload, null);
  assert.deepEqual(leadingDash.args, [
    '--output-format',
    'stream-json',
    '--model',
    DEFAULT_GEMINI_CLI_MODEL,
    '--prompt=--help -p fake --yolo\nLine 2 "quoted" プロジェクト',
  ]);

  // Empty/whitespace resumeSessionId omits --resume cleanly
  const blankResume = buildGeminiTurnInvocation({
    model: DEFAULT_GEMINI_CLI_MODEL,
    resumeSessionId: '   ',
    composedPrompt: 'Hello',
    platform: 'win32',
  });
  assert.equal(blankResume.args.includes('--resume'), false);

  // Long prompt exceeding threshold switches to stdin transport while keeping --resume
  const hugePrompt = 'A'.repeat(20_000);
  const longInv = buildGeminiTurnInvocation({
    model: DEFAULT_GEMINI_CLI_MODEL,
    resumeSessionId: 'sess-long-42',
    composedPrompt: hugePrompt,
    platform: 'win32',
  });
  assert.equal(longInv.promptTransport, 'stdin-with-directive');
  assert.equal(longInv.stdinPayload, hugePrompt);
  assert.deepEqual(longInv.args, [
    '--output-format',
    'stream-json',
    '--model',
    DEFAULT_GEMINI_CLI_MODEL,
    '--resume',
    'sess-long-42',
    `--prompt=${GEMINI_STDIN_PROMPT_DIRECTIVE}`,
  ]);
});

test('Phase 1 [Real Packaged Electron / yargs hideBin() Reproduction]: reproduces exact positional+--prompt bug unguarded and verifies guarded Electron fallback + standalone Node across new, resumed, leading-dash, long stdin, and timeout turns', async () => {
  const { pathToFileURL } = await import('node:url');
  const { spawn, spawnSync } = await import('node:child_process');
  const root = createTempDir('qpo-p1-electron-yargs-');
  const projectDir = path.join(root, 'Game プロジェクト');
  fs.mkdirSync(projectDir, { recursive: true });

  // Fixture 1: Real yargs + yargs/helpers hideBin() Gemini CLI emulator replicating
  // @google/gemini-cli's exact validation in packages/cli/src/config/config.ts
  const yargsCliPath = path.join(root, 'gemini-yargs-cli.mjs');
  const yargsPkgDir = path.resolve(process.cwd(), 'node_modules', 'yargs');
  const yargsIndexUrl = pathToFileURL(path.join(yargsPkgDir, 'index.mjs')).href;
  const yargsHelpersUrl = pathToFileURL(path.join(yargsPkgDir, 'helpers', 'helpers.mjs')).href;

  fs.writeFileSync(
    yargsCliPath,
    `import yargs from ${JSON.stringify(yargsIndexUrl)};
import { hideBin } from ${JSON.stringify(yargsHelpersUrl)};

const rawArgv = hideBin(process.argv);
const argv = yargs(rawArgv)
  .help(false)
  .version(false)
  .option('output-format', { alias: 'o', type: 'string' })
  .option('model', { alias: 'm', type: 'string' })
  .option('resume', { alias: 'r', type: 'string' })
  .option('prompt', { alias: 'p', type: 'string' })
  .parseSync();

if (rawArgv.includes('--version')) {
  process.stdout.write('0.34.2-yargs-fixture\\n');
  process.exit(0);
}

// Exact @google/gemini-cli config.ts mutual-exclusion check:
const positional = argv._.map(String).filter((s) => s.length > 0);
if (argv.prompt !== undefined && positional.length > 0) {
  process.stderr.write('Cannot use both a positional prompt and the --prompt (-p) flag together.\\n');
  process.exit(1);
}

let stdinData = '';
if (!process.stdin.isTTY) {
  for await (const chunk of process.stdin) {
    stdinData += String(chunk);
  }
}

if (argv.model === 'hang-timeout-model') {
  setTimeout(() => process.exit(0), 15000);
} else {
  const sessionId = argv.resume || 'sess-yargs-new-001';
  const combined = stdinData ? argv.prompt + '\\n[STDIN]:' + stdinData : argv.prompt;
  process.stdout.write(JSON.stringify({ session_id: sessionId, type: 'init', model: argv.model }) + '\\n');
  process.stdout.write(JSON.stringify({ session_id: sessionId, type: 'tool_use', tool_name: 'read_file', path: 'Player.cs' }) + '\\n');
  process.stdout.write(JSON.stringify({ session_id: sessionId, type: 'message', role: 'assistant', content: combined }) + '\\n');
  process.stdout.write(JSON.stringify({ usageMetadata: { promptTokenCount: 42, candidatesTokenCount: 18, totalTokenCount: 60 } }) + '\\n');
  process.exit(0);
}
`,
    'utf8',
  );

  // Fixture 2: Real child-process packaged Electron simulator!
  // Behaves identically to packaged GameDev AI Workspace.exe under ELECTRON_RUN_AS_NODE=1:
  // process.versions.electron IS defined, process.defaultApp IS undefined!
  const fakePackagedElectronBin = path.join(root, 'GameDev-AI-Workspace-fake-electron.cjs');
  fs.writeFileSync(
    fakePackagedElectronBin,
    `#!${process.execPath}
const { pathToFileURL } = require('node:url');

// Simulate packaged Electron with ELECTRON_RUN_AS_NODE=1:
// process.versions.electron is defined, process.defaultApp is undefined!
Object.defineProperty(process.versions, 'electron', {
  value: '45.8.2',
  configurable: true,
  enumerable: true,
});
delete process.defaultApp;

const args = process.argv.slice(2);
if (args[0] === '-e') {
  const code = args[1];
  let rest = args.slice(2);
  if (rest[0] === '--') rest = rest.slice(1);
  // Mirror real Node.js -e argv layout: [execPath, ...rest]
  process.argv = [process.execPath, ...rest];
  const fn = new Function('require', 'process', 'console', code);
  fn(require, process, console);
} else {
  // Direct unguarded execution: [execPath, scriptPath, ...scriptArgs]
  const scriptPath = args[0];
  process.argv = [process.execPath, scriptPath, ...args.slice(1)];
  import(pathToFileURL(scriptPath).href).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
`,
    { mode: 0o755 },
  );

  // Cross-platform real-process launcher for fakePackagedElectronBin (Windows cannot execute #! directly)
  const crossPlatformSpawn = ((command: string, args: readonly string[], options: SpawnOptions) => {
    if (process.platform === 'win32' && command === fakePackagedElectronBin) {
      return spawn(process.execPath, [fakePackagedElectronBin, ...args], options);
    }
    return spawn(command, args, options);
  }) as typeof spawn;

  const fakeCmdPath = path.join(root, 'gemini.cmd');
  fs.writeFileSync(fakeCmdPath, '@ECHO off\r\n"%dp0%\\gemini-yargs-cli.mjs" %*\r\n', 'utf8');

  try {
    // 1. NEGATIVE PROOF: Without the guard (legacy unguarded buildWindowsSpawnSpec on packaged Electron),
    // yargs hideBin() slices argv.slice(1), leaking gemini-yargs-cli.mjs as a positional argument
    // and reproducing the EXACT Windows desktop error!
    const unguardedSpec = buildWindowsSpawnSpec(fakeCmdPath, ['--output-format', 'stream-json', '--model', 'gemini-2.5-pro', '-p', 'Hello'], {
      platform: 'win32',
      execPath: fakePackagedElectronBin,
      env: process.env,
      resolveScript: () => yargsCliPath,
      preferStandaloneNode: false,
      guardElectronRunAsNodeArgv: false,
    });
    const unguardedRun =
      process.platform === 'win32'
        ? spawnSync(process.execPath, [unguardedSpec.command, ...unguardedSpec.args], {
            encoding: 'utf8',
            input: '',
            env: unguardedSpec.env,
          })
        : spawnSync(unguardedSpec.command, unguardedSpec.args, {
            encoding: 'utf8',
            input: '',
            env: unguardedSpec.env,
          });
    assert.equal(unguardedRun.status, 1, 'Unguarded packaged Electron launch must reproduce the failure');
    assert.match(
      unguardedRun.stderr,
      /Cannot use both a positional prompt and the --prompt \(-p\) flag together/i,
      'Must reproduce the exact Gemini CLI mutual-exclusion error when unguarded',
    );

    // 2. POSITIVE PROOF A: Guarded Electron fallback (no standalone node.exe available)
    // Succeeds for new session, resumed session, leading-dash prompt, Unicode/quotes/newlines, and stream-json events!
    const guardedAdapter = new LocalGeminiCliAdapter({
      explicitExecutablePath: fakeCmdPath,
      platform: 'win32',
      execPath: fakePackagedElectronBin,
      env: { PATH: '' }, // Force no standalone node.exe so guarded Electron fallback runs end-to-end!
      existsSync: (p) => p === fakeCmdPath || p === yargsCliPath,
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      spawnFn: crossPlatformSpawn,
      maxInlinePromptChars: 200, // Low threshold to test stdin transport deterministically
    });

    const detected = await guardedAdapter.detectInstallation();
    assert.equal(detected.installed, true);
    assert.equal(detected.version, '0.34.2-yargs-fixture');
    assert.equal(guardedAdapter.getDetectedVersion(), '0.34.2-yargs-fixture');

    const streamEvents: string[] = [];
    guardedAdapter.on('stream', (ev) => streamEvents.push(ev.type));

    // 2a. New session with leading dash, quotes, newlines, and Unicode
    const trickyLeadingDashPrompt = '--leading-dash -p fake\nFix "Enemy & Boss" in プロジェクト\\Player.cs';
    const newTurn = await guardedAdapter.sendTurn({
      projectId: 'proj-p1',
      projectRoot: projectDir,
      conversationId: 'conv-p1',
      prompt: trickyLeadingDashPrompt,
      contextPreamble: '',
      model: 'gemini-2.5-pro',
    });
    assert.equal(newTurn.sessionId, 'sess-yargs-new-001');
    assert.equal(newTurn.fullText, trickyLeadingDashPrompt);
    assert.equal(newTurn.toolCallsCount, 1);
    assert.equal(newTurn.usageMetadata?.totalTokens, 60);
    assert.ok(streamEvents.includes('session'));
    assert.ok(streamEvents.includes('tool_event'));
    assert.ok(streamEvents.includes('delta'));
    assert.ok(streamEvents.includes('usage'));
    assert.ok(streamEvents.includes('done'));

    // 2b. Resumed session (--resume) with delta context preamble
    const resumedTurn = await guardedAdapter.sendTurn({
      projectId: 'proj-p1',
      projectRoot: projectDir,
      conversationId: 'conv-p1',
      prompt: 'Continue refactoring jump physics',
      contextPreamble: 'Full preamble should be skipped when deltaContextPreamble is provided',
      deltaContextPreamble: 'Delta context: Player.cs modified',
      model: 'gemini-2.5-pro',
      resumeSessionId: 'sess-resumed-999',
    });
    assert.equal(resumedTurn.sessionId, 'sess-resumed-999');
    assert.equal(resumedTurn.usedDeltaContext, true);
    assert.ok(resumedTurn.fullText.includes('Delta context: Player.cs modified'));
    assert.ok(resumedTurn.fullText.includes('Continue refactoring jump physics'));

    // 2c. Long prompt (> maxInlinePromptChars) over stdin + resumed session
    const longUnicodePrompt = 'Long prompt 日本語 "quotes" & | %PATH% \n' + 'X'.repeat(500);
    const longTurn = await guardedAdapter.sendTurn({
      projectId: 'proj-p1',
      projectRoot: projectDir,
      conversationId: 'conv-p1',
      prompt: longUnicodePrompt,
      contextPreamble: 'Context header',
      model: 'gemini-2.5-pro',
      resumeSessionId: 'sess-resumed-long',
    });
    assert.equal(longTurn.sessionId, 'sess-resumed-long');
    assert.ok(longTurn.fullText.includes('[STDIN]:Context header\n\nUser request:\n' + longUnicodePrompt));

    // 2d. Timeout handling cleans up child process and rejects cleanly
    await assert.rejects(
      () =>
        guardedAdapter.sendTurn({
          projectId: 'proj-timeout',
          projectRoot: projectDir,
          conversationId: 'conv-timeout',
          prompt: 'wait forever',
          contextPreamble: '',
          model: 'hang-timeout-model',
          timeoutMs: 120,
        }),
      /timed out after 120ms/i,
    );
    assert.equal(guardedAdapter.cancel('proj-timeout'), false, 'Timed-out process must be removed from activeProcesses');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Model Migration [404 ModelNotFoundError Regression]: remaps retired models to gemini-3.8-flash, supports auto mode, and enriches 404 stderr hints', async () => {
  // 1. Retired aliases (with or without models/ prefix) and blanks normalize to DEFAULT_GEMINI_CLI_MODEL
  const retiredInputs = [
    'gemini-2.5-pro',
    'models/gemini-2.5-pro',
    'GEMINI-2.5-PRO',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-3-pro-preview',
    'gemini-2.0-flash',
    'gemini-1.5-pro',
    'gemini-pro',
    '',
    '   ',
    null,
    undefined,
  ];
  for (const input of retiredInputs) {
    assert.equal(
      normalizeGeminiCliModel(input),
      DEFAULT_GEMINI_CLI_MODEL,
      `Expected ${String(input)} to normalize to ${DEFAULT_GEMINI_CLI_MODEL}`,
    );
  }

  // 2. Active models & 'auto' are preserved (stripping leading models/ prefix)
  assert.equal(normalizeGeminiCliModel('auto'), 'auto');
  assert.equal(normalizeGeminiCliModel('AUTO'), 'auto');
  assert.equal(normalizeGeminiCliModel('models/gemini-3.8-flash'), 'gemini-3.8-flash');
  assert.equal(normalizeGeminiCliModel('gemini-helium'), 'gemini-helium');
  assert.equal(normalizeGeminiCliModel('gemini-4-neon'), 'gemini-4-neon');
  assert.equal(normalizeGeminiCliModel('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');

  // 3. 'auto' omits --model so Gemini CLI uses its built-in default routing
  const autoInvocation = buildGeminiTurnInvocation({
    model: 'auto',
    composedPrompt: 'Inspect scene lighting',
    platform: 'win32',
  });
  assert.equal(autoInvocation.args.includes('--model'), false);
  assert.deepEqual(autoInvocation.args, [
    '--output-format',
    'stream-json',
    '--prompt=Inspect scene lighting',
  ]);

  // 4. Adapter defaults, setActiveModel normalization, detectInstallation model list, and ModelNotFoundError hint
  const calls: CapturedSpawnCall[] = [];
  const fakeExe = 'C:\\Tools\\gemini.exe';
  const adapter = new LocalGeminiCliAdapter({
    explicitExecutablePath: fakeExe,
    platform: 'win32',
    existsSync: (p) => p === fakeExe,
    spawnFn: ((command: string, args: readonly string[], options: SpawnOptions) => {
      calls.push({ command, args: [...args], options });
      if (args.includes('--version')) {
        return createFakeChildProcess({ stdout: '0.35.0\r\n', exitCode: 0 });
      }
      if (args.includes('gemini-unavailable-custom')) {
        return createFakeChildProcess({
          stderr: 'ModelNotFoundError: This model models/gemini-unavailable-custom is no longer available to new users.',
          exitCode: 1,
        });
      }
      return createFakeChildProcess({
        stdout: JSON.stringify({ session_id: 'sess-mig-1', type: 'message', role: 'assistant', content: 'Ready' }) + '\n',
        exitCode: 0,
      });
    }) as typeof import('node:child_process').spawn,
  });

  const initialStatus = await adapter.detectInstallation();
  assert.equal(initialStatus.installed, true);
  assert.equal(initialStatus.activeModel, DEFAULT_GEMINI_CLI_MODEL);
  assert.deepEqual(initialStatus.availableModels, [...DEFAULT_GEMINI_CLI_MODELS]);

  adapter.setActiveModel('models/gemini-2.5-pro');
  assert.equal((await adapter.detectInstallation()).activeModel, DEFAULT_GEMINI_CLI_MODEL);

  adapter.setActiveModel('auto');
  assert.equal((await adapter.detectInstallation()).activeModel, 'auto');

  // Sending a turn with retired gemini-2.5-pro spawns with gemini-3.8-flash instead
  await adapter.sendTurn({
    projectId: 'proj-mig',
    projectRoot: 'C:\\Projects\\Demo',
    conversationId: 'conv-mig',
    prompt: 'Hello',
    contextPreamble: '',
    model: 'gemini-2.5-pro',
  });
  const migratedCall = calls.find((c) => c.args.includes('--prompt=Hello'));
  assert.ok(migratedCall, 'Expected migrated sendTurn spawn call');
  assert.ok(migratedCall.args.includes(DEFAULT_GEMINI_CLI_MODEL));
  assert.equal(migratedCall.args.includes('gemini-2.5-pro'), false);

  // ModelNotFoundError stderr surfaces actionable guidance to switch the model dropdown
  await assert.rejects(
    () =>
      adapter.sendTurn({
        projectId: 'proj-mig-404',
        projectRoot: 'C:\\Projects\\Demo',
        conversationId: 'conv-mig-404',
        prompt: 'Trigger 404',
        contextPreamble: '',
        model: 'gemini-unavailable-custom',
      }),
    /ModelNotFoundError.*Select "gemini-3\.8-flash" or "auto"/is,
  );
});

