import fs from 'node:fs';
import path from 'node:path';
import type { UnityInstalledEditor, UnityProjectInspection } from '../../shared/unityTypes';
import { isUnity6OrLater } from './unityCommandRegistry';

export const UNITY_PIPELINE_PACKAGE_NAME = 'com.unity.pipeline';

/**
 * Parses Unity `ProjectSettings/ProjectVersion.txt` into version and revision hash.
 */
export function parseProjectVersionTxt(content: string): {
  version: string | null;
  revisionHash: string | null;
} {
  const versionMatch = content.match(/m_EditorVersion:\s*([^\r\n]+)/);
  const revMatch = content.match(/m_EditorVersionWithRevision:\s*[^\r\n(]+\(([^)]+)\)/);
  return {
    version: versionMatch ? versionMatch[1].trim() : null,
    revisionHash: revMatch ? revMatch[1].trim() : null,
  };
}

/**
 * Parses `Packages/manifest.json` to inspect installed Unity packages (such as `com.unity.pipeline`).
 */
export function parsePackagesManifest(content: string): {
  valid: boolean;
  dependencies: Record<string, string>;
  pipelinePackageVersion: string | null;
} {
  try {
    const parsed = JSON.parse(content) as { dependencies?: Record<string, unknown> };
    const deps: Record<string, string> = {};
    if (parsed && typeof parsed === 'object' && parsed.dependencies && typeof parsed.dependencies === 'object') {
      for (const [k, v] of Object.entries(parsed.dependencies)) {
        if (typeof v === 'string') {
          deps[k] = v;
        }
      }
    }
    return {
      valid: true,
      dependencies: deps,
      pipelinePackageVersion: deps[UNITY_PIPELINE_PACKAGE_NAME] ?? null,
    };
  } catch {
    return {
      valid: false,
      dependencies: {},
      pipelinePackageVersion: null,
    };
  }
}

/**
 * Resolves a candidate path strictly inside a project root directory, blocking path traversal.
 */
export function resolvePathInsideProject(projectRoot: string, candidatePath: string): string {
  if (!candidatePath || candidatePath.includes('\0') || candidatePath.includes('\r') || candidatePath.includes('\n')) {
    throw new Error('Invalid path: contains empty value or forbidden control characters.');
  }
  const normalizedRoot = path.resolve(projectRoot);
  const resolved = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(normalizedRoot, candidatePath);

  const rootWithSep = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`;
  const isSame =
    process.platform === 'win32'
      ? resolved.toLowerCase() === normalizedRoot.toLowerCase()
      : resolved === normalizedRoot;
  const isInside =
    process.platform === 'win32'
      ? resolved.toLowerCase().startsWith(rootWithSep.toLowerCase())
      : resolved.startsWith(rootWithSep);

  if (!isSame && !isInside) {
    throw new Error(`Path "${candidatePath}" escapes the active Unity project boundary.`);
  }
  return resolved;
}

const POSIX_FORBIDDEN_PROJECT_ROOTS = [
  '/',
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib64',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/sys',
  '/usr',
  '/var',
  '/System',
  '/Library',
  '/Applications',
];

const WINDOWS_FORBIDDEN_PROJECT_ROOT_PREFIXES = [
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  '$recycle.bin',
];

export interface UnityProjectTargetPathValidationResult {
  ok: true;
  resolvedPath: string;
  existed: boolean;
  wasNonEmpty: boolean;
}

/**
 * Hardens `unity projects create <targetPath>` against OS/system directories, application
 * installation directories, symlinks/reparse points, existing Unity/Git repositories, and
 * non-empty directories without explicit user confirmation.
 */
export function validateSafeUnityProjectCreationTargetPath(
  targetPath: string,
  options?: {
    confirmNonEmptyDirectory?: boolean;
    blockedRoots?: string[];
  },
): UnityProjectTargetPathValidationResult {
  if (!targetPath || !targetPath.trim()) {
    throw new Error('INVALID_TARGET_PATH: Target directory path must not be empty.');
  }
  if (/[\0\r\n]/.test(targetPath)) {
    throw new Error('INVALID_TARGET_PATH: Target path contains NUL or newline control characters.');
  }
  const trimmed = targetPath.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new Error('INVALID_TARGET_PATH: Project creation targetPath must be an absolute local filesystem path.');
  }
  const rawSegments = trimmed.split(/[\\/]+/);
  if (rawSegments.includes('..')) {
    throw new Error('INVALID_TARGET_PATH: Parent directory traversal (`..`) is not permitted in project creation targetPath.');
  }

  const resolved = path.resolve(trimmed);
  const parsedRoot = path.parse(resolved).root;
  if (
    (process.platform === 'win32' && resolved.toLowerCase() === parsedRoot.toLowerCase()) ||
    resolved === parsedRoot
  ) {
    throw new Error(`UNSAFE_TARGET_PATH: Refusing to create a Unity project at filesystem root "${resolved}".`);
  }

  // Block OS / system directories on both POSIX and Windows
  const lowerResolved = resolved.toLowerCase();
  if (process.platform === 'win32' || /^[a-z]:\\/i.test(resolved)) {
    const withoutDrive = resolved.replace(/^[a-z]:\\?/i, '').toLowerCase();
    const firstSegment = withoutDrive.split(/[\\/]/)[0] ?? '';
    if (WINDOWS_FORBIDDEN_PROJECT_ROOT_PREFIXES.includes(firstSegment)) {
      throw new Error(`UNSAFE_TARGET_PATH: Refusing to create a Unity project inside Windows system directory "${resolved}".`);
    }
    if (withoutDrive === 'users' || withoutDrive === 'users\\public') {
      throw new Error(`UNSAFE_TARGET_PATH: Refusing to create a Unity project directly in "${resolved}".`);
    }
  } else {
    for (const forbidden of POSIX_FORBIDDEN_PROJECT_ROOTS) {
      if (forbidden === '/') continue;
      if (resolved === forbidden || resolved.startsWith(`${forbidden}/`)) {
        throw new Error(`UNSAFE_TARGET_PATH: Refusing to create a Unity project inside OS/system directory "${resolved}".`);
      }
    }
  }

  // Block Workspace app installation / source / data directories
  const appRoots = [process.cwd(), ...(options?.blockedRoots ?? [])].map((r) => path.resolve(r));
  for (const appRoot of appRoots) {
    const appWithSep = appRoot.endsWith(path.sep) ? appRoot : `${appRoot}${path.sep}`;
    const isInsideApp =
      process.platform === 'win32'
        ? lowerResolved === appRoot.toLowerCase() || lowerResolved.startsWith(appWithSep.toLowerCase())
        : resolved === appRoot || resolved.startsWith(appWithSep);
    if (isInsideApp) {
      throw new Error(
        `UNSAFE_TARGET_PATH: Refusing to create a Unity project inside the GameDev AI Workspace installation directory ("${appRoot}").`,
      );
    }
  }

  // Symlink / reparse point check on target and nearest existing parent directory
  const checkSymlink = (p: string): void => {
    try {
      const stat = fs.lstatSync(p);
      if (stat.isSymbolicLink()) {
        throw new Error(
          `UNSAFE_SYMLINK_TARGET: Refusing to create a Unity project through symbolic link or reparse point "${p}".`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('UNSAFE_SYMLINK_TARGET:')) {
        throw err;
      }
      // ENOENT means path does not exist yet
    }
  };

  checkSymlink(resolved);
  let cursor = path.dirname(resolved);
  // Check nearest existing ancestor (avoiding OS-level /tmp -> /private/tmp symlink on macOS)
  const safeTmpRoots = new Set([path.resolve('/tmp'), path.resolve('/var'), path.resolve('/private/tmp')]);
  while (cursor && cursor !== path.dirname(cursor)) {
    if (fs.existsSync(cursor)) {
      if (!safeTmpRoots.has(cursor)) {
        checkSymlink(cursor);
      }
      break;
    }
    cursor = path.dirname(cursor);
  }

  let existed = false;
  let wasNonEmpty = false;
  if (fs.existsSync(resolved)) {
    const stat = fs.lstatSync(resolved);
    if (!stat.isDirectory()) {
      throw new Error(`TARGET_PATH_NOT_DIRECTORY: Target path "${resolved}" already exists and is not a directory.`);
    }
    existed = true;
    const entries = fs.readdirSync(resolved);
    if (entries.includes('.git') || (entries.includes('Assets') && entries.includes('ProjectSettings'))) {
      throw new Error(
        `EXISTING_PROJECT_PROTECTED: Target path "${resolved}" already contains an existing Unity project or Git repository and cannot be overwritten.`,
      );
    }
    if (entries.length > 0) {
      wasNonEmpty = true;
      if (!options?.confirmNonEmptyDirectory) {
        throw new Error(
          `TARGET_DIRECTORY_NON_EMPTY: Target directory "${resolved}" is not empty. Choose an empty directory or explicitly confirm non-empty directory creation.`,
        );
      }
    }
  }

  return {
    ok: true,
    resolvedPath: resolved,
    existed,
    wasNonEmpty,
  };
}

/**
 * Matches a project's required Unity version against locally installed Editors.
 * Prefers exact match, then falls back only as an explicit mismatch report (never silently switches).
 */
export function findExactCompatibleEditor(
  requiredVersion: string | null,
  installedEditors: readonly UnityInstalledEditor[],
): UnityInstalledEditor | null {
  if (!requiredVersion || installedEditors.length === 0) return null;
  const normalized = requiredVersion.trim().toLowerCase();
  return installedEditors.find((ed) => ed.version.trim().toLowerCase() === normalized) ?? null;
}

/**
 * Inspects a local filesystem directory to verify Unity project structure,
 * required Editor version (`ProjectSettings/ProjectVersion.txt`), Pipeline package presence,
 * and compatibility with installed Unity Editors.
 */
export function inspectUnityProjectOnDisk(
  projectRoot: string,
  installedEditors: readonly UnityInstalledEditor[] = [],
): UnityProjectInspection {
  const issues: string[] = [];
  const missingDependencies: string[] = [];

  if (!projectRoot || !projectRoot.trim()) {
    return {
      isUnityProject: false,
      projectRoot: '',
      accessible: false,
      hasAssetsDir: false,
      hasProjectSettingsDir: false,
      hasProjectVersionFile: false,
      requiredUnityVersion: null,
      revisionHash: null,
      hasPackagesManifest: false,
      pipelinePackageInstalled: false,
      pipelinePackageVersion: null,
      supportsPipelineByEditorVersion: false,
      matchingInstalledEditor: null,
      compatibilityStatus: 'inaccessible',
      compatibilitySummary: 'Project path is empty.',
      missingDependencies: [],
      issues: ['Project path is empty.'],
    };
  }

  let resolvedRoot: string;
  try {
    resolvedRoot = path.resolve(projectRoot);
    fs.accessSync(resolvedRoot, fs.constants.R_OK);
  } catch {
    return {
      isUnityProject: false,
      projectRoot,
      accessible: false,
      hasAssetsDir: false,
      hasProjectSettingsDir: false,
      hasProjectVersionFile: false,
      requiredUnityVersion: null,
      revisionHash: null,
      hasPackagesManifest: false,
      pipelinePackageInstalled: false,
      pipelinePackageVersion: null,
      supportsPipelineByEditorVersion: false,
      matchingInstalledEditor: null,
      compatibilityStatus: 'inaccessible',
      compatibilitySummary: `Project path "${projectRoot}" does not exist or is not readable.`,
      missingDependencies: [],
      issues: [`Project directory is inaccessible: ${projectRoot}`],
    };
  }

  const hasAssetsDir = fs.existsSync(path.join(resolvedRoot, 'Assets'));
  const hasProjectSettingsDir = fs.existsSync(path.join(resolvedRoot, 'ProjectSettings'));
  const projectVersionPath = path.join(resolvedRoot, 'ProjectSettings', 'ProjectVersion.txt');
  const hasProjectVersionFile = fs.existsSync(projectVersionPath);

  let requiredUnityVersion: string | null = null;
  let revisionHash: string | null = null;
  if (hasProjectVersionFile) {
    try {
      const content = fs.readFileSync(projectVersionPath, 'utf8');
      const parsed = parseProjectVersionTxt(content);
      requiredUnityVersion = parsed.version;
      revisionHash = parsed.revisionHash;
      if (!requiredUnityVersion) {
        issues.push('ProjectSettings/ProjectVersion.txt exists but does not contain m_EditorVersion.');
      }
    } catch {
      issues.push('Unable to read ProjectSettings/ProjectVersion.txt.');
    }
  } else if (hasAssetsDir || hasProjectSettingsDir) {
    issues.push('ProjectSettings/ProjectVersion.txt is missing; required Unity Editor version could not be determined.');
  }

  const manifestPath = path.join(resolvedRoot, 'Packages', 'manifest.json');
  const hasPackagesManifest = fs.existsSync(manifestPath);
  let pipelinePackageInstalled = false;
  let pipelinePackageVersion: string | null = null;
  if (hasPackagesManifest) {
    try {
      const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
      const parsedManifest = parsePackagesManifest(manifestRaw);
      if (!parsedManifest.valid) {
        issues.push('Packages/manifest.json could not be parsed as valid JSON.');
      } else if (parsedManifest.pipelinePackageVersion) {
        pipelinePackageInstalled = true;
        pipelinePackageVersion = parsedManifest.pipelinePackageVersion;
      }
    } catch {
      issues.push('Unable to read Packages/manifest.json.');
    }
  }

  const isUnityProject = hasAssetsDir && hasProjectSettingsDir;
  const supportsPipelineByEditorVersion = isUnity6OrLater(requiredUnityVersion);
  const matchingInstalledEditor = findExactCompatibleEditor(requiredUnityVersion, installedEditors);

  let compatibilityStatus: UnityProjectInspection['compatibilityStatus'] = 'not_a_unity_project';
  let compatibilitySummary = 'Directory is not a Unity project (missing Assets/ or ProjectSettings/).';

  if (isUnityProject) {
    if (installedEditors.length === 0) {
      compatibilityStatus = 'no_editors_installed';
      compatibilitySummary = requiredUnityVersion
        ? `Project requires Unity ${requiredUnityVersion}, but no local Unity Editors were detected.`
        : 'Unity project detected, but no local Unity Editors were detected.';
      if (requiredUnityVersion) {
        missingDependencies.push(`Unity Editor ${requiredUnityVersion}`);
      }
    } else if (matchingInstalledEditor) {
      compatibilityStatus = 'compatible';
      compatibilitySummary = `Compatible Unity Editor ${matchingInstalledEditor.version} is installed locally.`;
    } else if (requiredUnityVersion) {
      compatibilityStatus = 'editor_version_mismatch';
      const installedList = installedEditors.map((e) => e.version).join(', ');
      compatibilitySummary = `Project requires Unity ${requiredUnityVersion}, while installed Editors are: ${installedList}. Do not silently upgrade without explicit approval.`;
      missingDependencies.push(`Unity Editor ${requiredUnityVersion}`);
    } else {
      compatibilityStatus = 'editor_version_mismatch';
      compatibilitySummary = 'Unity project detected, but ProjectVersion.txt is missing so exact Editor compatibility cannot be confirmed.';
    }
  }

  return {
    isUnityProject,
    projectRoot: resolvedRoot,
    accessible: true,
    hasAssetsDir,
    hasProjectSettingsDir,
    hasProjectVersionFile,
    requiredUnityVersion,
    revisionHash,
    hasPackagesManifest,
    pipelinePackageInstalled,
    pipelinePackageVersion,
    supportsPipelineByEditorVersion,
    matchingInstalledEditor,
    compatibilityStatus,
    compatibilitySummary,
    missingDependencies,
    issues,
  };
}
