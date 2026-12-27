import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const NSIS_PRODUCT_DIR_NAME = 'GameDev AI Workspace';
export const DEV_DATA_DIR_NAME = 'gamedev-ai-workspace-dev';
export const PORTABLE_DATA_SUBDIR = 'data';

export const SQLITE_DB_FILENAME = 'gamedev-ai-workspace.sqlite';
export const ANIMATION_ARTIFACTS_SUBDIR = 'animation-artifacts';
export const VIRTUAL_UNITY_PROJECTS_SUBDIR = 'virtual-unity-projects';
export const BACKUPS_SUBDIR = 'backups';
export const LOGS_SUBDIR = 'logs';
export const SESSION_DATA_SUBDIR = 'session-data';

export type AppDistributionMode = 'development' | 'portable' | 'nsis-installed';

export type AppDistributionSignal =
  | 'unpackaged-dev'
  | 'portable-env-both'
  | 'portable-env-dir'
  | 'portable-env-file'
  | 'packaged-nsis';

export type AppDataPathErrorCode =
  | 'INVALID_PORTABLE_EXECUTABLE_DIR'
  | 'INVALID_PORTABLE_EXECUTABLE_FILE'
  | 'CONFLICTING_PORTABLE_ENV'
  | 'AMBIGUOUS_TEMP_EXTRACTION'
  | 'PORTABLE_NETWORK_SHARE_UNSUPPORTED'
  | 'PORTABLE_DATA_ROOT_INVALID'
  | 'PORTABLE_DATA_ROOT_UNWRITABLE'
  | 'APPDATA_UNAVAILABLE';

export interface AppDistributionInput {
  isPackaged: boolean;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  execPath?: string;
  tempDir?: string;
  appDataDir?: string;
  /** Optional explicit override for testing; defaults to "GameDev AI Workspace". */
  productName?: string;
  /** Optional explicit override for testing; defaults to "gamedev-ai-workspace-dev". */
  devDirName?: string;
}

export type AppDistributionResult =
  | {
      ok: true;
      mode: AppDistributionMode;
      dataRoot: string;
      executableDir: string | null;
      signal: AppDistributionSignal;
    }
  | {
      ok: false;
      mode: 'error';
      code: AppDataPathErrorCode;
      message: string;
    };

export interface ResolvedAppDataPaths {
  mode: AppDistributionMode;
  signal: AppDistributionSignal;
  executableDir: string | null;
  dataRoot: string;
  databasePath: string;
  animationArtifactsDir: string;
  virtualUnityProjectsDir: string;
  backupsDir: string;
  logsDir: string;
  sessionDataDir: string;
}

export type AppDataPathsResult =
  | ({ ok: true } & ResolvedAppDataPaths)
  | {
      ok: false;
      mode: 'error';
      code: AppDataPathErrorCode;
      message: string;
    };

export interface PortableDataRootFsOps {
  statSync: (p: string) => { isDirectory(): boolean };
  mkdirSync: (p: string, options: { recursive: boolean }) => void;
  openSync: (p: string, flags: number, mode?: number) => number;
  writeSync: (fd: number, buffer: Buffer) => number;
  fsyncSync: (fd: number) => void;
  closeSync: (fd: number) => void;
  unlinkSync: (p: string) => void;
}

export interface ValidatePortableDataRootInput {
  dataRoot: string;
  platform?: NodeJS.Platform;
  createIfMissing?: boolean;
  fsOps?: PortableDataRootFsOps;
  randomId?: () => string;
  pid?: number;
}

export type PortableDataRootValidationResult =
  | {
      ok: true;
      dataRoot: string;
      createdDirectory: boolean;
      verifiedWritable: true;
      probeFileName: string;
    }
  | {
      ok: false;
      code:
        | 'PORTABLE_DATA_ROOT_INVALID'
        | 'PORTABLE_NETWORK_SHARE_UNSUPPORTED'
        | 'PORTABLE_DATA_ROOT_UNWRITABLE';
      message: string;
      osCode?: string;
      cleanupFailed?: boolean;
    };

const DEFAULT_FS_OPS: PortableDataRootFsOps = {
  statSync: (p) => fs.statSync(p),
  mkdirSync: (p, options) => {
    fs.mkdirSync(p, options);
  },
  openSync: (p, flags, mode) => fs.openSync(p, flags, mode),
  writeSync: (fd, buffer) => fs.writeSync(fd, buffer),
  fsyncSync: (fd) => fs.fsyncSync(fd),
  closeSync: (fd) => fs.closeSync(fd),
  unlinkSync: (p) => fs.unlinkSync(p),
};

/**
 * Returns true if the supplied path represents a Windows UNC network share
 * (e.g. `\\server\share\...`, `//server/share/...`, `\\?\UNC\server\share`, `\\.\UNC\server\share`).
 *
 * Note: Mapped network drives (e.g. `Z:\App`) cannot be reliably distinguished from
 * local drive letters by path syntax alone and require native Windows verification.
 */
export function isUncNetworkPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  if (/^\\\\[?.]\\UNC\\/i.test(trimmed)) return true;
  if (/^\/\/[?.]\/UNC\//i.test(trimmed)) return true;
  if (/^\\\\[?.]\\[a-zA-Z]:[\\/]/.test(trimmed)) return false;
  if (/^\\\\[^\\?.][^\\]*\\[^\\]+/.test(trimmed)) return true;
  if (/^\/\/[^/?.][^/]*\/[^/]+/.test(trimmed)) return true;
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    // Reject bare UNC-like prefixes such as `\\server` or `\\` as network share paths too
    return true;
  }
  return false;
}

function hasControlChars(rawPath: string): boolean {
  for (let i = 0; i < rawPath.length; i++) {
    if (rawPath.charCodeAt(i) < 0x20) return true;
  }
  return false;
}

/**
 * Checks for control characters and invalid Windows filename/path characters.
 */
function hasInvalidWindowsPathChars(rawPath: string): boolean {
  if (hasControlChars(rawPath)) return true;
  // Allow colon only at drive-letter position (index 1 in `C:\...`)
  const bodyAfterDrive = /^[a-zA-Z]:[\\/]/.test(rawPath) ? rawPath.slice(2) : rawPath;
  if (/[*?"<>|:]/.test(bodyAfterDrive)) {
    return true;
  }
  return false;
}

/**
 * Validates that a path is an absolute Windows drive path (`C:\...` or `C:/...`)
 * without invalid characters and without being a UNC network share.
 */
function isAbsoluteWindowsDrivePath(rawPath: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(rawPath);
}

/**
 * Produces a canonical case-insensitive comparison key for Windows paths.
 * Preserves root trailing backslash (`c:\`) while stripping redundant trailing slashes.
 */
function toWindowsComparisonKey(rawPath: string): string {
  const resolved = path.win32.resolve(rawPath);
  const normalized =
    resolved.length > 3 ? resolved.replace(/[\\]+$/, '') : resolved;
  return normalized.toLowerCase();
}

/**
 * Segment-aware Windows containment check (case-insensitive).
 * Ensures `C:\Temp2\app.exe` is NOT falsely treated as inside `C:\Temp`.
 */
function isWindowsPathInsideDir(parentDir: string, candidatePath: string): boolean {
  const parentKey = toWindowsComparisonKey(parentDir);
  const candidateKey = toWindowsComparisonKey(candidatePath);
  const rel = path.win32.relative(parentKey, candidateKey);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith('..\\') || path.win32.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function isPosixPathInsideDir(parentDir: string, candidatePath: string): boolean {
  const parentResolved = path.posix.resolve(parentDir);
  const candidateResolved = path.posix.resolve(candidatePath);
  const rel = path.posix.relative(parentResolved, candidateResolved);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) {
    return false;
  }
  return true;
}

function validateWindowsPortableDir(
  rawValue: string,
): { ok: true; resolvedDir: string } | { ok: false; code: AppDataPathErrorCode; message: string } {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_DIR',
      message: 'Portable executable directory signal is blank or malformed. Cannot determine Portable data root.',
    };
  }
  if (hasControlChars(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_DIR',
      message: 'Portable executable directory contains invalid control characters.',
    };
  }
  if (isUncNetworkPath(trimmed)) {
    return {
      ok: false,
      code: 'PORTABLE_NETWORK_SHARE_UNSUPPORTED',
      message:
        'Running the Portable edition from a UNC network share is not supported because SQLite WAL storage requires a local or removable drive. Copy the Portable executable to a local folder or USB drive.',
    };
  }
  if (hasInvalidWindowsPathChars(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_DIR',
      message: 'Portable executable directory contains invalid path characters.',
    };
  }
  if (!isAbsoluteWindowsDrivePath(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_DIR',
      message: 'Portable executable directory must be an absolute Windows drive path.',
    };
  }
  return { ok: true, resolvedDir: path.win32.resolve(trimmed) };
}

function validateWindowsPortableFile(
  rawValue: string,
): { ok: true; resolvedFile: string; parentDir: string } | { ok: false; code: AppDataPathErrorCode; message: string } {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_FILE',
      message: 'Portable executable file signal is blank or malformed. Cannot determine Portable data root.',
    };
  }
  if (hasControlChars(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_FILE',
      message: 'Portable executable file path contains invalid control characters.',
    };
  }
  if (isUncNetworkPath(trimmed)) {
    return {
      ok: false,
      code: 'PORTABLE_NETWORK_SHARE_UNSUPPORTED',
      message:
        'Running the Portable edition from a UNC network share is not supported because SQLite WAL storage requires a local or removable drive. Copy the Portable executable to a local folder or USB drive.',
    };
  }
  if (hasInvalidWindowsPathChars(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_FILE',
      message: 'Portable executable file path contains invalid path characters.',
    };
  }
  if (!isAbsoluteWindowsDrivePath(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_FILE',
      message: 'Portable executable file path must be an absolute Windows file path.',
    };
  }
  // A file path must not end with a directory separator or refer to a drive root
  if (/[\\/]+$/.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_FILE',
      message: 'Portable executable file path must identify a file rather than a directory.',
    };
  }
  const resolvedFile = path.win32.resolve(trimmed);
  const baseName = path.win32.basename(resolvedFile);
  const parentDir = path.win32.dirname(resolvedFile);
  if (!baseName || baseName === '.' || baseName === '..' || toWindowsComparisonKey(parentDir) === toWindowsComparisonKey(resolvedFile)) {
    return {
      ok: false,
      code: 'INVALID_PORTABLE_EXECUTABLE_FILE',
      message: 'Portable executable file path does not identify a valid executable file.',
    };
  }
  return { ok: true, resolvedFile, parentDir };
}

function resolveAppDataBaseDir(
  input: AppDistributionInput,
  platform: NodeJS.Platform,
): { ok: true; appDataRoot: string } | { ok: false; code: 'APPDATA_UNAVAILABLE'; message: string } {
  const raw = input.appDataDir ?? input.env?.APPDATA ?? '';
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'APPDATA_UNAVAILABLE',
      message: 'Application data directory (APPDATA) is unavailable or empty.',
    };
  }

  if (platform === 'win32') {
    if (hasInvalidWindowsPathChars(trimmed) || isUncNetworkPath(trimmed) || !isAbsoluteWindowsDrivePath(trimmed)) {
      return {
        ok: false,
        code: 'APPDATA_UNAVAILABLE',
        message: 'Application data directory (APPDATA) is not a valid absolute Windows path.',
      };
    }
    return { ok: true, appDataRoot: path.win32.resolve(trimmed) };
  }

  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) < 0x20) {
      return {
        ok: false,
        code: 'APPDATA_UNAVAILABLE',
        message: 'Application data directory contains invalid control characters.',
      };
    }
  }
  if (!path.posix.isAbsolute(trimmed)) {
    return {
      ok: false,
      code: 'APPDATA_UNAVAILABLE',
      message: 'Application data directory must be an absolute path.',
    };
  }
  return { ok: true, appDataRoot: path.posix.resolve(trimmed) };
}

function isExecPathInTempExtraction(
  execPath: string | undefined,
  tempDir: string | undefined,
  platform: NodeJS.Platform,
): boolean {
  const trimmedExec = execPath?.trim();
  if (!trimmedExec) return false;

  if (platform === 'win32') {
    if (!isAbsoluteWindowsDrivePath(trimmedExec)) return false;
    const trimmedTemp = tempDir?.trim();
    if (trimmedTemp && isAbsoluteWindowsDrivePath(trimmedTemp)) {
      if (isWindowsPathInsideDir(trimmedTemp, trimmedExec)) {
        return true;
      }
    }
    // Also detect standard Windows Local Temp extraction directories if tempDir was not provided
    const lowerExec = path.win32.resolve(trimmedExec).toLowerCase();
    if (lowerExec.includes('\\appdata\\local\\temp\\')) {
      return true;
    }
    return false;
  }

  const trimmedTemp = tempDir?.trim();
  if (trimmedTemp && path.posix.isAbsolute(trimmedTemp) && path.posix.isAbsolute(trimmedExec)) {
    return isPosixPathInsideDir(trimmedTemp, trimmedExec);
  }
  return false;
}

/**
 * Pure, side-effect-free distribution detection and data-root resolver.
 *
 * Rules:
 * - Unpackaged (`isPackaged === false`): always `development` -> `<APPDATA>\gamedev-ai-workspace-dev`,
 *   ignoring any stray Portable environment variables.
 * - Packaged (`isPackaged === true`):
 *   - Validates `PORTABLE_EXECUTABLE_DIR` and `PORTABLE_EXECUTABLE_FILE` using Windows `path.win32` rules.
 *   - Rejects malformed, conflicting, relative, or UNC network-share Portable paths (fail closed; never falls back to AppData).
 *   - Rejects packaged execution from a temporary extraction directory without Portable env signals (`AMBIGUOUS_TEMP_EXTRACTION`).
 *   - Otherwise classifies as `nsis-installed` -> `<APPDATA>\GameDev AI Workspace`.
 */
export function resolveAppDistribution(input: AppDistributionInput): AppDistributionResult {
  const platform = input.platform ?? 'win32';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const env = input.env ?? {};
  const productName = input.productName ?? NSIS_PRODUCT_DIR_NAME;
  const devDirName = input.devDirName ?? DEV_DATA_DIR_NAME;

  // 1. Unpackaged Development: always isolated from NSIS & Portable; ignores stray Portable env vars
  if (!input.isPackaged) {
    const appData = resolveAppDataBaseDir(input, platform);
    if (!appData.ok) {
      return {
        ok: false,
        mode: 'error',
        code: appData.code,
        message: appData.message,
      };
    }
    return {
      ok: true,
      mode: 'development',
      dataRoot: pathApi.join(appData.appDataRoot, devDirName),
      executableDir: null,
      signal: 'unpackaged-dev',
    };
  }

  // 2. Packaged Portable signal inspection
  const rawPortableDir = env.PORTABLE_EXECUTABLE_DIR;
  const rawPortableFile = env.PORTABLE_EXECUTABLE_FILE;
  const rawPortableAppFilename = env.PORTABLE_EXECUTABLE_APP_FILENAME;

  // Distinguish absent/empty ("") from whitespace-only ("   ") so whitespace-only signals fail closed
  const dirWhitespaceOnly = typeof rawPortableDir === 'string' && rawPortableDir.length > 0 && rawPortableDir.trim().length === 0;
  const fileWhitespaceOnly = typeof rawPortableFile === 'string' && rawPortableFile.length > 0 && rawPortableFile.trim().length === 0;

  if (dirWhitespaceOnly) {
    return {
      ok: false,
      mode: 'error',
      code: 'INVALID_PORTABLE_EXECUTABLE_DIR',
      message: 'PORTABLE_EXECUTABLE_DIR is set to whitespace only. Refusing to fall back to AppData.',
    };
  }
  if (fileWhitespaceOnly) {
    return {
      ok: false,
      mode: 'error',
      code: 'INVALID_PORTABLE_EXECUTABLE_FILE',
      message: 'PORTABLE_EXECUTABLE_FILE is set to whitespace only. Refusing to fall back to AppData.',
    };
  }

  const hasPortableDir = typeof rawPortableDir === 'string' && rawPortableDir.trim().length > 0;
  const hasPortableFile = typeof rawPortableFile === 'string' && rawPortableFile.trim().length > 0;
  const hasPortableAppFilename = typeof rawPortableAppFilename === 'string' && rawPortableAppFilename.trim().length > 0;

  if (hasPortableDir && hasPortableFile) {
    const dirCheck = validateWindowsPortableDir(rawPortableDir);
    if (!dirCheck.ok) {
      return { ok: false, mode: 'error', code: dirCheck.code, message: dirCheck.message };
    }
    const fileCheck = validateWindowsPortableFile(rawPortableFile);
    if (!fileCheck.ok) {
      return { ok: false, mode: 'error', code: fileCheck.code, message: fileCheck.message };
    }

    if (toWindowsComparisonKey(dirCheck.resolvedDir) !== toWindowsComparisonKey(fileCheck.parentDir)) {
      return {
        ok: false,
        mode: 'error',
        code: 'CONFLICTING_PORTABLE_ENV',
        message:
          'Conflicting Portable environment signals: PORTABLE_EXECUTABLE_DIR does not match the parent directory of PORTABLE_EXECUTABLE_FILE.',
      };
    }

    return {
      ok: true,
      mode: 'portable',
      dataRoot: path.win32.join(dirCheck.resolvedDir, PORTABLE_DATA_SUBDIR),
      executableDir: dirCheck.resolvedDir,
      signal: 'portable-env-both',
    };
  }

  if (hasPortableDir) {
    const dirCheck = validateWindowsPortableDir(rawPortableDir);
    if (!dirCheck.ok) {
      return { ok: false, mode: 'error', code: dirCheck.code, message: dirCheck.message };
    }
    return {
      ok: true,
      mode: 'portable',
      dataRoot: path.win32.join(dirCheck.resolvedDir, PORTABLE_DATA_SUBDIR),
      executableDir: dirCheck.resolvedDir,
      signal: 'portable-env-dir',
    };
  }

  if (hasPortableFile) {
    const fileCheck = validateWindowsPortableFile(rawPortableFile);
    if (!fileCheck.ok) {
      return { ok: false, mode: 'error', code: fileCheck.code, message: fileCheck.message };
    }
    return {
      ok: true,
      mode: 'portable',
      dataRoot: path.win32.join(fileCheck.parentDir, PORTABLE_DATA_SUBDIR),
      executableDir: fileCheck.parentDir,
      signal: 'portable-env-file',
    };
  }

  // Incomplete Portable signal: APP_FILENAME present without DIR or FILE
  if (hasPortableAppFilename) {
    return {
      ok: false,
      mode: 'error',
      code: 'INVALID_PORTABLE_EXECUTABLE_DIR',
      message:
        'Incomplete Portable environment: PORTABLE_EXECUTABLE_APP_FILENAME is set without PORTABLE_EXECUTABLE_DIR or PORTABLE_EXECUTABLE_FILE.',
    };
  }

  // 3. Guard against Portable launched from temp extraction without Portable env signals
  if (isExecPathInTempExtraction(input.execPath, input.tempDir, platform)) {
    return {
      ok: false,
      mode: 'error',
      code: 'AMBIGUOUS_TEMP_EXTRACTION',
      message:
        'Packaged executable was launched from a temporary extraction directory without Portable environment variables. Refusing to store data in a temporary folder or fall back to AppData.',
    };
  }

  // 4. Standard Packaged NSIS Installation
  const appData = resolveAppDataBaseDir(input, platform);
  if (!appData.ok) {
    return {
      ok: false,
      mode: 'error',
      code: appData.code,
      message: appData.message,
    };
  }

  return {
    ok: true,
    mode: 'nsis-installed',
    dataRoot: pathApi.join(appData.appDataRoot, productName),
    executableDir: null,
    signal: 'packaged-nsis',
  };
}

/**
 * Pure helper resolving all structured persistent data subpaths under the resolved dataRoot.
 * Performs no filesystem I/O.
 */
export function resolveAppDataPaths(input: AppDistributionInput): AppDataPathsResult {
  const dist = resolveAppDistribution(input);
  if (!dist.ok) {
    return dist;
  }

  const useWin32 = dist.mode === 'portable' || (input.platform ?? 'win32') === 'win32';
  const pathApi = useWin32 ? path.win32 : path.posix;

  return {
    ok: true,
    mode: dist.mode,
    signal: dist.signal,
    executableDir: dist.executableDir,
    dataRoot: dist.dataRoot,
    databasePath: pathApi.join(dist.dataRoot, SQLITE_DB_FILENAME),
    animationArtifactsDir: pathApi.join(dist.dataRoot, ANIMATION_ARTIFACTS_SUBDIR),
    virtualUnityProjectsDir: pathApi.join(dist.dataRoot, VIRTUAL_UNITY_PROJECTS_SUBDIR),
    backupsDir: pathApi.join(dist.dataRoot, BACKUPS_SUBDIR),
    logsDir: pathApi.join(dist.dataRoot, LOGS_SUBDIR),
    sessionDataDir: pathApi.join(dist.dataRoot, SESSION_DATA_SUBDIR),
  };
}

/**
 * Computes a deterministic single-instance lock identifier scoped strictly
 * to the resolved storage dataRoot (case-insensitive canonical key on Windows).
 * Ensures distinct Portable directories, NSIS, and Development installations
 * always derive independent lock identities.
 */
export function computeDataRootLockId(
  dataRoot: string,
  platform: NodeJS.Platform = 'win32',
): string {
  const canonical =
    platform === 'win32'
      ? toWindowsComparisonKey(dataRoot)
      : path.posix.resolve(dataRoot);
  return crypto.createHash('sha256').update(`${platform}:${canonical}`, 'utf8').digest('hex').slice(0, 32);
}

function extractOsErrorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return undefined;
}

function formatFsFailureMessage(dataRoot: string, osCode: string | undefined, phase: string): string {
  switch (osCode) {
    case 'EACCES':
    case 'EPERM':
      return `Portable data directory is not writable (permission denied during ${phase}): "${dataRoot}". Move the Portable executable to a user-writable folder or USB drive.`;
    case 'EROFS':
      return `Portable data directory is on a read-only filesystem (${phase}): "${dataRoot}". Move the Portable executable to a writable drive.`;
    case 'ENOSPC':
      return `Insufficient disk space in Portable data directory (${phase}): "${dataRoot}". Free disk space and try again.`;
    case 'ENOTDIR':
      return `Portable data path cannot be created because a path component is a regular file: "${dataRoot}".`;
    case 'EIO':
      return `Input/output error while verifying Portable data directory (${phase}): "${dataRoot}". Check drive health or USB connection.`;
    default:
      return `Portable data directory validation failed during ${phase}${osCode ? ` (${osCode})` : ''}: "${dataRoot}".`;
  }
}

/**
 * Explicitly invoked validation helper for a Portable data root.
 *
 * Verifies:
 * 1. Path is absolute and non-UNC.
 * 2. Directory exists or is created (when `createIfMissing !== false`).
 * 3. Target is a directory (not a regular file).
 * 4. An exclusively created, uniquely named temporary write-probe file can be written,
 *    flushed (`fsync`), closed, and removed without leaving stray probe files.
 *
 * Never throws for expected path or filesystem errors; returns a structured result instead.
 */
export function validatePortableDataRoot(
  input: ValidatePortableDataRootInput,
): PortableDataRootValidationResult {
  const platform = input.platform ?? process.platform;
  const fsOps = input.fsOps ?? DEFAULT_FS_OPS;
  const createIfMissing = input.createIfMissing ?? true;
  const trimmed = typeof input.dataRoot === 'string' ? input.dataRoot.trim() : '';

  if (!trimmed) {
    return {
      ok: false,
      code: 'PORTABLE_DATA_ROOT_INVALID',
      message: 'Portable data root path is empty.',
    };
  }

  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) < 0x20) {
      return {
        ok: false,
        code: 'PORTABLE_DATA_ROOT_INVALID',
        message: 'Portable data root path contains invalid control characters.',
      };
    }
  }

  if (isUncNetworkPath(trimmed)) {
    return {
      ok: false,
      code: 'PORTABLE_NETWORK_SHARE_UNSUPPORTED',
      message:
        'Portable data root cannot reside on a UNC network share. Move the Portable executable to a local or removable drive.',
    };
  }

  const isAbsolute =
    platform === 'win32'
      ? isAbsoluteWindowsDrivePath(trimmed) && !hasInvalidWindowsPathChars(trimmed)
      : path.posix.isAbsolute(trimmed);

  if (!isAbsolute) {
    return {
      ok: false,
      code: 'PORTABLE_DATA_ROOT_INVALID',
      message: 'Portable data root must be an absolute local filesystem path.',
    };
  }

  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const resolvedRoot = pathApi.resolve(trimmed);

  // Check existing target or create directory
  let createdDirectory = false;
  let exists = false;
  try {
    const st = fsOps.statSync(resolvedRoot);
    exists = true;
    if (!st.isDirectory()) {
      return {
        ok: false,
        code: 'PORTABLE_DATA_ROOT_INVALID',
        osCode: 'ENOTDIR',
        message: formatFsFailureMessage(resolvedRoot, 'ENOTDIR', 'directory check'),
      };
    }
  } catch (err) {
    const osCode = extractOsErrorCode(err);
    if (osCode === 'ENOTDIR') {
      return {
        ok: false,
        code: 'PORTABLE_DATA_ROOT_INVALID',
        osCode,
        message: formatFsFailureMessage(resolvedRoot, osCode, 'directory check'),
      };
    }
    if (osCode !== 'ENOENT') {
      return {
        ok: false,
        code: 'PORTABLE_DATA_ROOT_UNWRITABLE',
        osCode,
        message: formatFsFailureMessage(resolvedRoot, osCode, 'directory access'),
      };
    }
  }

  if (!exists) {
    if (!createIfMissing) {
      return {
        ok: false,
        code: 'PORTABLE_DATA_ROOT_UNWRITABLE',
        osCode: 'ENOENT',
        message: `Portable data directory does not exist and automatic creation was disabled: "${resolvedRoot}".`,
      };
    }
    try {
      fsOps.mkdirSync(resolvedRoot, { recursive: true });
      createdDirectory = true;
    } catch (err) {
      const osCode = extractOsErrorCode(err);
      const code =
        osCode === 'ENOTDIR' || osCode === 'EEXIST'
          ? 'PORTABLE_DATA_ROOT_INVALID'
          : 'PORTABLE_DATA_ROOT_UNWRITABLE';
      return {
        ok: false,
        code,
        osCode,
        message: formatFsFailureMessage(resolvedRoot, osCode, 'directory creation'),
      };
    }

    try {
      const st = fsOps.statSync(resolvedRoot);
      if (!st.isDirectory()) {
        return {
          ok: false,
          code: 'PORTABLE_DATA_ROOT_INVALID',
          osCode: 'ENOTDIR',
          message: formatFsFailureMessage(resolvedRoot, 'ENOTDIR', 'post-create verification'),
        };
      }
    } catch (err) {
      const osCode = extractOsErrorCode(err);
      return {
        ok: false,
        code: 'PORTABLE_DATA_ROOT_UNWRITABLE',
        osCode,
        message: formatFsFailureMessage(resolvedRoot, osCode, 'post-create verification'),
      };
    }
  }

  // Unique, exclusively created write-probe file
  const uniqueToken = input.randomId ? input.randomId() : crypto.randomBytes(8).toString('hex');
  const pid = input.pid ?? process.pid;
  const probeFileName = `.gamedev-write-probe-${pid}-${Date.now()}-${uniqueToken}.tmp`;
  const probePath = pathApi.join(resolvedRoot, probeFileName);

  const openFlags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY;
  let fd: number | null = null;
  let fileCreated = false;

  try {
    fd = fsOps.openSync(probePath, openFlags, 0o600);
    fileCreated = true;
    const payload = Buffer.from(`gamedev-portable-probe:${uniqueToken}\n`, 'utf8');
    fsOps.writeSync(fd, payload);
    try {
      fsOps.fsyncSync(fd);
    } catch (syncErr) {
      const syncCode = extractOsErrorCode(syncErr);
      // Tolerate filesystems that do not implement fsync (EINVAL/ENOSYS), but fail on real I/O or space errors
      if (syncCode !== 'EINVAL' && syncCode !== 'ENOSYS' && syncCode !== 'EOPNOTSUPP') {
        throw syncErr;
      }
    }
  } catch (err) {
    const osCode = extractOsErrorCode(err);
    // Close handle if open, then best-effort cleanup of partial probe file
    if (fd !== null) {
      try {
        fsOps.closeSync(fd);
      } catch {
        // Preserve original write/open error
      }
      fd = null;
    }
    let cleanupFailed = false;
    if (fileCreated) {
      try {
        fsOps.unlinkSync(probePath);
      } catch (unlinkErr) {
        if (extractOsErrorCode(unlinkErr) !== 'ENOENT') {
          cleanupFailed = true;
        }
      }
    }
    return {
      ok: false,
      code: 'PORTABLE_DATA_ROOT_UNWRITABLE',
      osCode,
      cleanupFailed: cleanupFailed || undefined,
      message: formatFsFailureMessage(resolvedRoot, osCode, 'write probe'),
    };
  }

  // Close file descriptor explicitly before unlinking (required on Windows)
  try {
    fsOps.closeSync(fd);
    fd = null;
  } catch (err) {
    const osCode = extractOsErrorCode(err);
    let cleanupFailed = false;
    try {
      fsOps.unlinkSync(probePath);
    } catch (unlinkErr) {
      if (extractOsErrorCode(unlinkErr) !== 'ENOENT') {
        cleanupFailed = true;
      }
    }
    return {
      ok: false,
      code: 'PORTABLE_DATA_ROOT_UNWRITABLE',
      osCode,
      cleanupFailed: cleanupFailed || undefined,
      message: formatFsFailureMessage(resolvedRoot, osCode, 'probe close'),
    };
  }

  // Remove probe file; do NOT return ok:true if cleanup fails and leaves an untracked probe file
  try {
    fsOps.unlinkSync(probePath);
  } catch (err) {
    const osCode = extractOsErrorCode(err);
    return {
      ok: false,
      code: 'PORTABLE_DATA_ROOT_UNWRITABLE',
      osCode,
      cleanupFailed: true,
      message: `Portable data directory write probe succeeded, but cleanup of temporary probe file failed${osCode ? ` (${osCode})` : ''}: "${resolvedRoot}".`,
    };
  }

  return {
    ok: true,
    dataRoot: resolvedRoot,
    createdDirectory,
    verifiedWritable: true,
    probeFileName,
  };
}
