import fs from 'node:fs';
import path from 'node:path';

export type WindowsExecutableKind =
  | 'native-exe'
  | 'cmd-shim'
  | 'js-script'
  | 'posix-extensionless'
  | 'other';

export type WindowsSpawnMode = 'direct' | 'native-exe' | 'node-script' | 'cmd-shim';

export interface WindowsSpawnSpec {
  command: string;
  args: string[];
  shell: false;
  env: NodeJS.ProcessEnv;
  windowsHide: true;
  windowsVerbatimArguments?: boolean;
  mode: WindowsSpawnMode;
  resolvedScript?: string;
}

export class WindowsCommandShimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WindowsCommandShimError';
  }
}

const WIN_NATIVE_EXTENSIONS = new Set(['.exe', '.com']);
const WIN_CMD_SHIM_EXTENSIONS = new Set(['.cmd', '.bat']);
const JS_SCRIPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);

/**
 * Classifies an executable path by its filename extension without executing it.
 */
export function classifyWindowsExecutable(executablePath: string): WindowsExecutableKind {
  const trimmed = executablePath.trim();
  const base = path.win32.basename(trimmed);
  const ext = path.win32.extname(base).toLowerCase();
  if (!ext) return 'posix-extensionless';
  if (WIN_NATIVE_EXTENSIONS.has(ext)) return 'native-exe';
  if (WIN_CMD_SHIM_EXTENSIONS.has(ext)) return 'cmd-shim';
  if (JS_SCRIPT_EXTENSIONS.has(ext)) return 'js-script';
  return 'other';
}

function getWindowsCandidatePriority(candidate: string): number {
  const ext = path.win32.extname(path.win32.basename(candidate)).toLowerCase();
  if (ext === '.exe') return 1;
  if (ext === '.com') return 2;
  if (ext === '.cmd') return 3;
  if (ext === '.bat') return 4;
  if (JS_SCRIPT_EXTENSIONS.has(ext)) return 5;
  if (ext) return 6;
  return 99;
}

export interface SelectExecutableOptions {
  platform?: NodeJS.Platform;
  existsSync?: (filePath: string) => boolean;
  requireExists?: boolean;
  rejectExtensionlessOnWindows?: boolean;
}

/**
 * Deterministically selects the best executable candidate from discovery output
 * (e.g. `where` on Windows or `which` on POSIX).
 *
 * On Windows:
 * - Prefers native `.exe` > `.com` > `.cmd` > `.bat` > `.js`/`.mjs`/`.cjs` over
 *   extensionless POSIX shims (which `where` frequently lists first for npm packages).
 * - If an extensionless candidate has a sibling `.exe` or `.cmd` on disk, promotes it.
 * - Rejects extensionless POSIX shell shims when `rejectExtensionlessOnWindows` is true.
 */
export function selectPreferredWindowsExecutable(
  candidates: readonly string[],
  options: SelectExecutableOptions = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync;
  const requireExists = options.requireExists ?? Boolean(existsSync);
  const rejectExtensionless = options.rejectExtensionlessOnWindows ?? true;

  const cleaned: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    cleaned.push(trimmed);
  };

  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (platform === 'win32' && classifyWindowsExecutable(trimmed) === 'posix-extensionless' && existsSync) {
      // Check sibling Windows executable/shim next to an extensionless POSIX shim
      for (const ext of ['.exe', '.cmd', '.bat']) {
        const sibling = `${trimmed}${ext}`;
        if (existsSync(sibling)) {
          pushUnique(sibling);
        }
      }
    }
    pushUnique(trimmed);
  }

  const accessible = cleaned.filter((candidate) => {
    if (!requireExists || !existsSync) return true;
    try {
      return existsSync(candidate);
    } catch {
      return false;
    }
  });

  if (accessible.length === 0) return null;

  if (platform !== 'win32') {
    return accessible[0];
  }

  const ranked = accessible
    .map((candidate, index) => ({
      candidate,
      index,
      priority: getWindowsCandidatePriority(candidate),
      kind: classifyWindowsExecutable(candidate),
    }))
    .filter((entry) => !(rejectExtensionless && entry.kind === 'posix-extensionless'))
    .sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.index - b.index));

  return ranked[0]?.candidate ?? null;
}

export interface ResolveCmdEntrypointOptions {
  readFileSync?: (filePath: string, encoding: BufferEncoding) => string;
  existsSync?: (filePath: string) => boolean;
  pathApi?: typeof path.win32 | typeof path.posix;
}

/**
 * Safely parses standard npm/yarn/pnpm/volta Windows `.cmd`/`.bat` shims to locate
 * their underlying `.js`/`.mjs`/`.cjs` entrypoint without executing the batch file.
 */
export function resolveWindowsCmdEntrypoint(
  cmdPath: string,
  options: ResolveCmdEntrypointOptions = {},
): string | null {
  const readFile = options.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
  const exists = options.existsSync ?? fs.existsSync;
  const pathApi = options.pathApi ?? (cmdPath.includes('\\') || /^[a-zA-Z]:/.test(cmdPath) ? path.win32 : path);

  try {
    const content = readFile(cmdPath, 'utf8');
    // Match quoted or unquoted relative script targets referencing %dp0% or %~dp0
    const patterns: RegExp[] = [
      /"%(?:~)?dp0%[\\/]?([^"\r\n]+\.(?:m?js|cjs))"/i,
      /"%~dp0([^"\r\n]+\.(?:m?js|cjs))"/i,
      /%(?:~)?dp0%[\\/]([^\s"\r\n]+\.(?:m?js|cjs))/i,
      /%~dp0([^\s"\r\n]+\.(?:m?js|cjs))/i,
    ];
    for (const pattern of patterns) {
      const match = content.match(pattern);
      if (match?.[1]) {
        const relScript = match[1].replace(/^[\\/]+/, '');
        const candidate = pathApi.resolve(pathApi.dirname(cmdPath), relScript);
        if (exists(candidate)) {
          return candidate;
        }
      }
    }
  } catch {
    // Unreadable or non-standard shim: return null so caller uses safe fallback
  }
  return null;
}

/**
 * Escapes a single argument for `cmd.exe /d /s /c "..."` invoked with
 * `windowsVerbatimArguments: true`. Rejects NUL and CR/LF control characters
 * that cmd.exe treats as command separators.
 */
export function quoteCmdArgForWindows(arg: string): string {
  if (arg.includes('\0') || arg.includes('\r') || arg.includes('\n')) {
    throw new WindowsCommandShimError(
      'Refusing to pass NUL or newline characters through Windows cmd.exe shim fallback.',
    );
  }
  // Double trailing backslashes preceding a quote, double embedded quotes so quote
  // parity never exposes shell operators (& | < >), and escape % outside quotes as ^%
  // to block %ENV% expansion.
  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i];
    if (ch === '\\') {
      backslashes += 1;
      continue;
    }
    if (ch === '"') {
      out += '\\'.repeat(backslashes * 2);
      backslashes = 0;
      out += '""';
      continue;
    }
    if (backslashes > 0) {
      out += '\\'.repeat(backslashes);
      backslashes = 0;
    }
    if (ch === '%') {
      out += '"^%"';
    } else if (ch === '!') {
      out += '"^!"';
    } else {
      out += ch;
    }
  }
  if (backslashes > 0) {
    out += '\\'.repeat(backslashes * 2);
  }
  out += '"';
  return out;
}

export interface BuildWindowsSpawnSpecOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  comspec?: string;
  resolveScript?: (cmdPath: string) => string | null;
}

/**
 * Builds a platform-safe spawn specification for CLI executables without shell injection.
 *
 * - Non-Windows: direct spawn (`shell: false`), existing env preserved, no ELECTRON_RUN_AS_NODE.
 * - Windows `.exe` / `.com`: direct spawn (`shell: false`), existing env preserved, no ELECTRON_RUN_AS_NODE.
 * - Windows `.js`/`.mjs`/`.cjs` OR `.cmd`/`.bat` with resolved JS entrypoint:
 *   executes via `execPath` with `ELECTRON_RUN_AS_NODE=1` scoped ONLY to this child's env
 *   (so packaged Electron runs as Node.js instead of launching a second Electron GUI window).
 * - Windows `.cmd`/`.bat` without a resolvable JS entrypoint:
 *   invokes `cmd.exe /d /s /c "..."` with strict argument escaping and `windowsVerbatimArguments: true`
 *   (failing closed if any argument contains NUL/CR/LF).
 */
export function buildWindowsSpawnSpec(
  executable: string,
  args: readonly string[],
  options: BuildWindowsSpawnSpecOptions = {},
): WindowsSpawnSpec {
  const platform = options.platform ?? process.platform;
  const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };

  if (platform !== 'win32') {
    return {
      command: executable,
      args: [...args],
      shell: false,
      env: baseEnv,
      windowsHide: true,
      mode: 'direct',
    };
  }

  const kind = classifyWindowsExecutable(executable);

  if (kind === 'native-exe') {
    return {
      command: executable,
      args: [...args],
      shell: false,
      env: baseEnv,
      windowsHide: true,
      mode: 'native-exe',
    };
  }

  if (kind === 'js-script') {
    const execPath = options.execPath ?? process.execPath;
    return {
      command: execPath,
      args: [executable, ...args],
      shell: false,
      env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      mode: 'node-script',
      resolvedScript: executable,
    };
  }

  if (kind === 'cmd-shim') {
    const resolvedScript = options.resolveScript
      ? options.resolveScript(executable)
      : resolveWindowsCmdEntrypoint(executable);

    if (resolvedScript) {
      const execPath = options.execPath ?? process.execPath;
      return {
        command: execPath,
        args: [resolvedScript, ...args],
        shell: false,
        env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        mode: 'node-script',
        resolvedScript,
      };
    }

    const comspec = options.comspec ?? baseEnv.ComSpec ?? baseEnv.COMSPEC ?? 'cmd.exe';
    const commandLine = [executable, ...args].map(quoteCmdArgForWindows).join(' ');
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `"${commandLine}"`],
      shell: false,
      env: baseEnv,
      windowsHide: true,
      windowsVerbatimArguments: true,
      mode: 'cmd-shim',
    };
  }

  return {
    command: executable,
    args: [...args],
    shell: false,
    env: baseEnv,
    windowsHide: true,
    mode: 'direct',
  };
}
