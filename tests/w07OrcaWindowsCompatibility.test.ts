import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ExecFileOptions } from 'node:child_process';
import {
  assertSafeOrcaLaunchArgs,
  createDefaultOrcaCommandRunner,
  OrcaGeminiExecutionProvider,
  type OrcaCommandResult,
} from '../backend/execution/orcaCliProvider';
import { ProviderSelectionError } from '../backend/execution/providerInterface';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ============================================================================
// W-07 [Windows Simulation]: Orca Discovery (.exe / .cmd / .bat) & Shim Routing
// ============================================================================

test('W-07 [Windows Simulation]: prefers orca.exe over orca.cmd and skips extensionless POSIX shim in where output', async () => {
  const existing = new Set([
    'C:\\Users\\Dev\\AppData\\Roaming\\npm\\orca',
    'C:\\Users\\Dev\\AppData\\Roaming\\npm\\orca.cmd',
    'C:\\Users\\Dev\\AppData\\Local\\Programs\\Orca\\orca.exe',
  ]);

  const provider = new OrcaGeminiExecutionProvider({
    platform: 'win32',
    existsSync: (p) => existing.has(p),
    commandRunner: async (executable, args): Promise<OrcaCommandResult> => {
      if (executable === 'where' && args[0] === 'orca') {
        return {
          exitCode: 0,
          stdout: [
            'C:\\Users\\Dev\\AppData\\Roaming\\npm\\orca',
            'C:\\Users\\Dev\\AppData\\Roaming\\npm\\orca.cmd',
            'C:\\Users\\Dev\\AppData\\Local\\Programs\\Orca\\orca.exe',
          ].join('\r\n'),
          stderr: '',
        };
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' };
    },
  });

  const resolved = await provider.resolveExecutablePath();
  assert.equal(resolved, 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Orca\\orca.exe');
});

test('W-07 [Windows Simulation]: discovers orca.cmd and orca.bat when .exe is absent', async () => {
  // Case 1: .cmd present alongside extensionless POSIX shim
  const cmdPath = 'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\orca.cmd';
  const cmdProvider = new OrcaGeminiExecutionProvider({
    platform: 'win32',
    existsSync: (p) => p === cmdPath || p === 'C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\orca',
    commandRunner: async (executable): Promise<OrcaCommandResult> => {
      if (executable === 'where') {
        return {
          exitCode: 0,
          stdout: `C:\\Users\\Dev Name\\AppData\\Roaming\\npm\\orca\r\n${cmdPath}\r\n`,
          stderr: '',
        };
      }
      return { exitCode: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(await cmdProvider.resolveExecutablePath(), cmdPath);

  // Case 2: .bat present
  const batPath = 'C:\\Tools\\Orca CLI\\orca.bat';
  const batProvider = new OrcaGeminiExecutionProvider({
    platform: 'win32',
    existsSync: (p) => p === batPath,
    commandRunner: async (executable): Promise<OrcaCommandResult> => {
      if (executable === 'where') {
        return { exitCode: 0, stdout: `${batPath}\r\n`, stderr: '' };
      }
      return { exitCode: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(await batProvider.resolveExecutablePath(), batPath);

  // Case 3: Fallback %APPDATA%\npm\orca.cmd when `where orca` fails
  const fallbackCmd = 'C:\\Users\\Dev\\AppData\\Roaming\\npm\\orca.cmd';
  const fallbackProvider = new OrcaGeminiExecutionProvider({
    platform: 'win32',
    env: { APPDATA: 'C:\\Users\\Dev\\AppData\\Roaming' },
    existsSync: (p) => p === fallbackCmd,
    commandRunner: async (): Promise<OrcaCommandResult> => ({ exitCode: 1, stdout: '', stderr: 'INFO: Could not find files' }),
  });
  assert.equal(await fallbackProvider.resolveExecutablePath(), fallbackCmd);
});

test('W-07 [Windows Simulation]: createDefaultOrcaCommandRunner routes .exe, JS-backed .cmd, and .bat shims safely with spaces & Unicode', async () => {
  const captured: Array<{ file: string; args: readonly string[]; options: ExecFileOptions & { windowsVerbatimArguments?: boolean } }> = [];

  const mockExecFile = ((
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    captured.push({ file, args, options });
    callback(null, '{"ok":true}', '');
  }) as unknown as typeof import('node:child_process').execFile;

  const unicodeCmd = 'C:\\Users\\開発者 Dev\\AppData\\Roaming\\npm\\orca.cmd';
  const unicodeJs = 'C:\\Users\\開発者 Dev\\AppData\\Roaming\\npm\\node_modules\\orca-cli\\bin\\orca.js';

  const runner = createDefaultOrcaCommandRunner({
    platform: 'win32',
    execPath: 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe',
    env: { PATH: 'C:\\Windows\\System32', ComSpec: 'C:\\Windows\\System32\\cmd.exe', ORCA_ENV: 'kept' },
    execFileFn: mockExecFile,
    existsSync: (p) => p === unicodeJs,
    readFileSync: (p) => {
      if (p === unicodeCmd) return '@ECHO off\r\n"%dp0%\\node_modules\\orca-cli\\bin\\orca.js" %*\r\n';
      throw new Error('not found');
    },
  });

  // 1. Native .exe -> direct execFile, NO ELECTRON_RUN_AS_NODE
  const exeRes = await runner('C:\\Program Files\\Orca\\orca.exe', ['status', '--json'], {
    cwd: 'C:\\Users\\開発者 Dev\\My Game',
  });
  assert.equal(exeRes.exitCode, 0);
  assert.equal(captured[0].file, 'C:\\Program Files\\Orca\\orca.exe');
  assert.deepEqual(captured[0].args, ['status', '--json']);
  assert.equal(captured[0].options.env?.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(captured[0].options.env?.ORCA_ENV, 'kept');

  // 2. JS-backed .cmd -> execPath + resolved JS script + child-only ELECTRON_RUN_AS_NODE=1
  const cmdRes = await runner(unicodeCmd, ['agent', 'send', 'sess-1', 'Say "hello" & %PATH%', '--json']);
  assert.equal(cmdRes.exitCode, 0);
  assert.equal(captured[1].file, 'C:\\Program Files\\GameDev AI Workspace\\GameDev AI Workspace.exe');
  assert.deepEqual(captured[1].args, [unicodeJs, 'agent', 'send', 'sess-1', 'Say "hello" & %PATH%', '--json']);
  assert.equal(captured[1].options.env?.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(captured[1].options.env?.ORCA_ENV, 'kept');
  assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);

  // 3. Pure .bat without JS entrypoint -> cmd.exe /d /s /c with verbatim quoting, NO ELECTRON_RUN_AS_NODE
  const batRes = await runner('C:\\Tools\\Orca CLI\\orca.bat', ['status', '--json']);
  assert.equal(batRes.exitCode, 0);
  assert.equal(captured[2].file, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(captured[2].args[0], '/d');
  assert.equal(captured[2].args[1], '/s');
  assert.equal(captured[2].args[2], '/c');
  assert.ok(captured[2].args[3].includes('"C:\\Tools\\Orca CLI\\orca.bat"'));
  assert.equal(captured[2].options.windowsVerbatimArguments, true);
  assert.equal(captured[2].options.env?.ELECTRON_RUN_AS_NODE, undefined);

  // 4. Rejects control characters (newline / NUL) on cmd.exe fallback safely without invoking execFile
  const countBefore = captured.length;
  const badRes = await runner('C:\\Tools\\Orca CLI\\orca.bat', ['agent', 'send', 's1', 'bad\nwhoami']);
  assert.equal(badRes.exitCode, 1);
  assert.match(badRes.stderr, /Refusing to pass NUL or newline/i);
  assert.equal(captured.length, countBefore, 'execFile must not be called when cmd arg validation fails');
});

test('W-07 [Security & Lifecycle]: rejects permission-bypass flags and preserves disconnect/stop behavior', async () => {
  // Permission-bypass flag rejection
  const forbidden = [
    ['agent', 'launch', '--agent', 'gemini', '--yolo'],
    ['agent', 'launch', '--agent', 'gemini', '-y'],
    ['agent', 'launch', '--agent', 'gemini', '--approval-mode=auto'],
    ['agent', 'launch', '--agent', 'gemini', '--permissions=yolo'],
    ['agent', 'launch', '--agent', 'gemini', '--dangerously-skip-permissions'],
  ];

  for (const args of forbidden) {
    assert.throws(
      () => assertSafeOrcaLaunchArgs(args),
      (err: unknown) => err instanceof ProviderSelectionError && err.code === 'PROVIDER_ENFORCEMENT_INSUFFICIENT',
      `Expected Orca bypass args ${args.join(' ')} to be rejected`,
    );
  }

  // Manual permissions remain allowed
  assert.doesNotThrow(() =>
    assertSafeOrcaLaunchArgs(['agent', 'launch', '--agent', 'gemini', '--permissions=manual', '--json']),
  );

  // Existing stop() and disconnect() lifecycle behavior
  const stopCalls: Array<{ executable: string; args: string[] }> = [];
  const provider = new OrcaGeminiExecutionProvider({
    explicitExecutablePath: 'C:\\Tools\\orca.cmd',
    platform: 'win32',
    commandRunner: async (executable, args): Promise<OrcaCommandResult> => {
      stopCalls.push({ executable, args });
      return { exitCode: 0, stdout: '{"stopped":true}', stderr: '' };
    },
  });

  await provider.stop('orca-sess-99');
  assert.equal(stopCalls.length, 1);
  assert.equal(stopCalls[0].executable, 'C:\\Tools\\orca.cmd');
  assert.deepEqual(stopCalls[0].args, ['agent', 'stop', 'orca-sess-99', '--json']);

  await assert.doesNotReject(() => provider.disconnect());
});

// ============================================================================
// W-07 [Linux Real Child Process Fixture]: Real execFile execution & exit codes
// ============================================================================

test('W-07 [Linux Real Child Process]: real createDefaultOrcaCommandRunner handles .cmd->JS fixture, spaces/Unicode cwd, stdout/stderr, exit codes, and missing binaries', async () => {
  const root = createTempDir('qpo-w07-orca-');
  const unicodeCwd = path.join(root, 'Worktree プロジェクト');
  fs.mkdirSync(unicodeCwd, { recursive: true });

  const orcaJs = path.join(root, 'fake orca cli.js');
  fs.writeFileSync(
    orcaJs,
    `const args = process.argv.slice(2);
if (args[0] === 'fail') {
  process.stderr.write('orca simulated failure\\n');
  process.exit(7);
}
process.stdout.write(JSON.stringify({ ok: true, cwd: process.cwd(), args, runAsNode: process.env.ELECTRON_RUN_AS_NODE }) + '\\n');
process.exit(0);
`,
    'utf8',
  );

  const orcaCmd = path.join(root, 'orca.cmd');
  fs.writeFileSync(orcaCmd, `@ECHO off\r\n"%dp0%\\fake orca cli.js" %*\r\n`, 'utf8');

  try {
    const runner = createDefaultOrcaCommandRunner({
      platform: 'win32', // resolves orca.cmd -> orcaJs -> executes real process.execPath via real execFile
      execPath: process.execPath,
      env: process.env,
      existsSync: fs.existsSync,
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
    });

    // 1. Success exit code 0 + args + Unicode cwd + child-only ELECTRON_RUN_AS_NODE
    const okRes = await runner(orcaCmd, ['status', '--json', 'msg "with" & %PATH%'], { cwd: unicodeCwd });
    assert.equal(okRes.exitCode, 0);
    const parsed = JSON.parse(okRes.stdout) as { ok: boolean; cwd: string; args: string[]; runAsNode: string };
    assert.equal(parsed.ok, true);
    const canonicalParsedCwd = fs.realpathSync.native(parsed.cwd);
    const canonicalExpectedCwd = fs.realpathSync.native(unicodeCwd);
    if (process.platform === 'win32') {
      assert.equal(canonicalParsedCwd.toLowerCase(), canonicalExpectedCwd.toLowerCase());
    } else {
      assert.equal(canonicalParsedCwd, canonicalExpectedCwd);
    }
    assert.deepEqual(parsed.args, ['status', '--json', 'msg "with" & %PATH%']);
    assert.equal(parsed.runAsNode, '1');
    assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);

    // 2. Non-zero exit code & stderr propagation
    const failRes = await runner(orcaCmd, ['fail']);
    assert.equal(failRes.exitCode, 7);
    assert.match(failRes.stderr, /orca simulated failure/);

    // 3. Missing executable error propagation
    const missingRes = await runner(path.join(root, 'nonexistent-orca.exe'), ['status', '--json']);
    assert.notEqual(missingRes.exitCode, 0);
    assert.ok(missingRes.stderr.length > 0, 'Missing binary should report error in stderr');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
