import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildWindowsSpawnSpec,
  resolveWindowsCmdEntrypoint,
  selectPreferredWindowsExecutable,
} from '../utils/windowsCommandShim';
import { redactUnitySecrets, validateUnityCliArgs } from './unityCommandRegistry';

export interface UnityCommandExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  cancelled: boolean;
  timedOut: boolean;
  durationMs: number;
}

export interface UnityCommandRunOptions {
  cwd?: string;
  timeoutMs?: number;
  jobId?: string;
  signal?: AbortSignal;
}

export type UnityCommandRunner = (
  executable: string,
  args: string[],
  options?: UnityCommandRunOptions,
) => Promise<UnityCommandExecutionResult>;

export interface UnityCliDetectionResult {
  detected: boolean;
  executablePath: string | null;
  installationSource: 'hub_managed' | 'standalone' | 'path' | 'explicit' | 'none';
  unityHubDetected: boolean;
  unityHubPath: string | null;
  checkedCandidates: string[];
}

export interface UnityCliAdapterOptions {
  commandRunner?: UnityCommandRunner;
  explicitExecutablePath?: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  existsSync?: (filePath: string) => boolean;
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
}

export class UnityCliSecurityError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'UnityCliSecurityError';
    this.code = code;
  }
}

/**
 * Discovers candidate locations for the official standalone Unity CLI (`unity`)
 * and Unity Hub on Windows 11 x64 or POSIX systems without hardcoding a single path.
 *
 * IMPORTANT: Only searches for the official standalone `unity` binary (`unity.exe` / `unity`),
 * NEVER the deprecated legacy Unity Hub CLI (`Unity Hub.exe -- --headless`).
 */
export function buildUnityCliCandidatePaths(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  explicitPath?: string | null,
): Array<{ candidate: string; source: 'explicit' | 'path' | 'hub_managed' | 'standalone' }> {
  const results: Array<{ candidate: string; source: 'explicit' | 'path' | 'hub_managed' | 'standalone' }> = [];
  const seen = new Set<string>();

  const push = (candidate: string | undefined | null, source: 'explicit' | 'path' | 'hub_managed' | 'standalone') => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ candidate: trimmed, source });
  };

  if (explicitPath?.trim()) {
    push(explicitPath.trim(), 'explicit');
  }
  if (env.GAMEDEV_UNITY_CLI_BIN?.trim()) {
    push(env.GAMEDEV_UNITY_CLI_BIN.trim(), 'explicit');
  }
  if (env.UNITY_CLI_PATH?.trim()) {
    push(env.UNITY_CLI_PATH.trim(), 'explicit');
  }

  const rawPath = env.PATH ?? env.Path ?? '';
  const sep = platform === 'win32' ? ';' : ':';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const binaryNames = platform === 'win32' ? ['unity.exe', 'unity.cmd', 'unity.bat'] : ['unity'];

  if (rawPath) {
    for (const rawDir of rawPath.split(sep)) {
      const cleaned = rawDir.trim().replace(/^"+|"+$/g, '');
      if (!cleaned) continue;
      for (const bin of binaryNames) {
        push(pathApi.join(cleaned, bin), 'path');
      }
    }
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA;
    const userProfile = env.USERPROFILE;
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';

    if (localAppData) {
      push(path.win32.join(localAppData, 'Unity', 'cli', 'unity.exe'), 'standalone');
      push(path.win32.join(localAppData, 'Programs', 'Unity CLI', 'unity.exe'), 'standalone');
      push(path.win32.join(localAppData, 'UnityHub', 'cli', 'unity.exe'), 'hub_managed');
    }
    if (userProfile) {
      push(path.win32.join(userProfile, '.unity', 'bin', 'unity.exe'), 'standalone');
      push(path.win32.join(userProfile, '.local', 'bin', 'unity.exe'), 'standalone');
    }
    push(path.win32.join(programFiles, 'Unity Hub', 'cli', 'unity.exe'), 'hub_managed');
    push(path.win32.join(programFiles, 'Unity', 'CLI', 'unity.exe'), 'standalone');
  } else {
    const home = env.HOME;
    if (home) {
      push(path.posix.join(home, '.unity', 'bin', 'unity'), 'standalone');
      push(path.posix.join(home, '.local', 'bin', 'unity'), 'standalone');
    }
    push('/usr/local/bin/unity', 'standalone');
    push('/opt/unity-cli/unity', 'standalone');
  }

  return results;
}

export function detectUnityHubInstallation(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  existsSyncFn: (p: string) => boolean,
): { detected: boolean; hubPath: string | null } {
  const candidates: string[] = [];
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    candidates.push(path.win32.join(programFiles, 'Unity Hub', 'Unity Hub.exe'));
    if (env.LOCALAPPDATA) {
      candidates.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'Unity Hub', 'Unity Hub.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Unity Hub.app/Contents/MacOS/Unity Hub');
  } else {
    candidates.push('/usr/bin/unityhub', '/opt/unityhub/unityhub');
  }

  for (const candidate of candidates) {
    try {
      if (existsSyncFn(candidate)) {
        return { detected: true, hubPath: candidate };
      }
    } catch {
      // Ignore inaccessible path
    }
  }
  return { detected: false, hubPath: null };
}

/**
 * Native Unity CLI process adapter.
 *
 * Security guarantees:
 * - Always executes with `shell: false` (via `buildWindowsSpawnSpec`).
 * - Validates every argument array through `validateUnityCliArgs`.
 * - Tracks active child processes by jobId for clean cancellation and shutdown cleanup.
 * - Redacts tokens, license serials, and credentials from stdout/stderr before returning.
 */
export class UnityCliAdapter {
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly execPath: string;
  private readonly existsSyncFn: (filePath: string) => boolean;
  private readonly readFileSyncFn: (filePath: string, encoding: BufferEncoding) => string;
  private readonly explicitExecutablePath: string | null;
  private readonly customRunner?: UnityCommandRunner;
  private readonly activeProcesses = new Map<string, ChildProcess>();

  constructor(options: UnityCliAdapterOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.execPath = options.execPath ?? process.execPath;
    this.existsSyncFn = options.existsSync ?? fs.existsSync;
    this.readFileSyncFn = options.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
    this.explicitExecutablePath = options.explicitExecutablePath ?? null;
    this.customRunner = options.commandRunner;
  }

  public detectInstallation(): UnityCliDetectionResult {
    const hub = detectUnityHubInstallation(this.platform, this.env, this.existsSyncFn);
    const candidateEntries = buildUnityCliCandidatePaths(
      this.platform,
      this.env,
      this.explicitExecutablePath,
    );
    const allPaths = candidateEntries.map((c) => c.candidate);

    const selected = selectPreferredWindowsExecutable(allPaths, {
      platform: this.platform,
      existsSync: this.existsSyncFn,
      requireExists: true,
      rejectExtensionlessOnWindows: true,
    });

    if (!selected) {
      return {
        detected: false,
        executablePath: null,
        installationSource: 'none',
        unityHubDetected: hub.detected,
        unityHubPath: hub.hubPath,
        checkedCandidates: allPaths.slice(0, 20),
      };
    }

    const matchedEntry = candidateEntries.find((entry) =>
      this.platform === 'win32'
        ? entry.candidate.toLowerCase() === selected.toLowerCase()
        : entry.candidate === selected,
    );

    return {
      detected: true,
      executablePath: selected,
      installationSource: matchedEntry?.source ?? 'path',
      unityHubDetected: hub.detected,
      unityHubPath: hub.hubPath,
      checkedCandidates: allPaths.slice(0, 20),
    };
  }

  public async runCommand(
    executable: string,
    args: string[],
    options: UnityCommandRunOptions = {},
  ): Promise<UnityCommandExecutionResult> {
    if (!executable || !executable.trim()) {
      throw new UnityCliSecurityError('UNITY_CLI_NOT_FOUND', 'Unity CLI executable path is empty.');
    }

    const validation = validateUnityCliArgs(args);
    if (!validation.ok) {
      throw new UnityCliSecurityError('UNITY_CLI_ARGS_REJECTED', validation.reason);
    }

    if (this.customRunner) {
      const result = await this.customRunner(executable, args, options);
      return {
        ...result,
        stdout: redactUnitySecrets(result.stdout),
        stderr: redactUnitySecrets(result.stderr),
      };
    }

    return this.spawnSafely(executable, args, options);
  }

  public cancelJob(jobId: string): boolean {
    const child = this.activeProcesses.get(jobId);
    if (!child) return false;
    try {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already exited
          }
        }
      }, 2500).unref();
    } catch {
      return false;
    }
    return true;
  }

  public cancelAllJobs(): void {
    for (const jobId of Array.from(this.activeProcesses.keys())) {
      this.cancelJob(jobId);
    }
  }

  private spawnSafely(
    executable: string,
    args: string[],
    options: UnityCommandRunOptions,
  ): Promise<UnityCommandExecutionResult> {
    const started = Date.now();
    const timeoutMs = options.timeoutMs ?? 60_000;

    const spawnSpec = buildWindowsSpawnSpec(executable, args, {
      platform: this.platform,
      execPath: this.execPath,
      env: this.env,
      existsSync: this.existsSyncFn,
      resolveScript: (cmdPath) =>
        resolveWindowsCmdEntrypoint(cmdPath, {
          readFileSync: this.readFileSyncFn,
          existsSync: this.existsSyncFn,
        }),
    });

    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let cancelled = false;
      let timedOut = false;

      const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
      const appendCapped = (current: string, chunk: Buffer | string): string => {
        if (current.length >= MAX_OUTPUT_BYTES) return current;
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        return (current + text).slice(0, MAX_OUTPUT_BYTES);
      };

      const child = spawn(spawnSpec.command, spawnSpec.args, {
        cwd: options.cwd,
        env: spawnSpec.env,
        shell: false,
        windowsHide: true,
        ...(spawnSpec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });

      const trackId = options.jobId ?? `unity_proc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      this.activeProcesses.set(trackId, child);

      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeProcesses.delete(trackId);
        if (options.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
        resolve({
          exitCode,
          stdout: redactUnitySecrets(stdout),
          stderr: redactUnitySecrets(stderr),
          cancelled,
          timedOut,
          durationMs: Date.now() - started,
        });
      };

      const onAbort = () => {
        cancelled = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      };

      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
        } else {
          options.signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        stderr = appendCapped(stderr, `\nProcess timed out after ${timeoutMs}ms.`);
        finish(124);
      }, timeoutMs);
      timer.unref();

      child.stdout?.on('data', (chunk) => {
        stdout = appendCapped(stdout, chunk);
      });
      child.stderr?.on('data', (chunk) => {
        stderr = appendCapped(stderr, chunk);
      });
      child.on('error', (err) => {
        stderr = appendCapped(stderr, err.message);
        finish(1);
      });
      child.on('close', (code) => {
        finish(cancelled ? 130 : typeof code === 'number' ? code : 1);
      });
    });
  }
}
