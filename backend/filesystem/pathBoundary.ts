import fs from 'node:fs';
import path from 'node:path';
import type { FileNode } from '../../shared/types';

export class PathBoundaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathBoundaryError';
  }
}

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.bmp',
  '.tga',
  '.psd',
  '.exr',
  '.hdr',
  '.fbx',
  '.obj',
  '.blend',
  '.dae',
  '.glb',
  '.gltf',
  '.wav',
  '.mp3',
  '.ogg',
  '.aiff',
  '.mp4',
  '.mov',
  '.dll',
  '.so',
  '.dylib',
  '.exe',
  '.pdb',
  '.uasset',
  '.umap',
  '.unitypackage',
  '.ttf',
  '.otf',
  '.woff2',
  '.zip',
  '.7z',
  '.gz',
  '.bin',
  '.cubemap',
]);

// Directories excluded from normal file explorer traversal & agent write access
export const IGNORED_SCAN_DIRS = new Set([
  '.git',
  'Library',
  'Temp',
  'Obj',
  'Logs',
  'UserSettings',
  'Intermediate',
  'Saved',
  'Binaries',
  'DerivedDataCache',
  'node_modules',
]);

export const PROTECTED_WRITE_PREFIXES = ['.git/', '.git\\', 'Library/', 'Library\\'];

const PROTECTED_ROOT_SEGMENTS = ['.git', 'Library'] as const;

/**
 * Normalizes a resolved path for security containment comparisons ONLY.
 * Never pass the returned comparison key to filesystem mutation APIs.
 */
function toComparisonPath(resolvedPath: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
}

/**
 * Segment-aware containment check verifying that `targetPath` is equal to or strictly
 * inside `rootPath`, using platform-appropriate path semantics and case folding on Windows.
 */
export function isPathWithinRoot(
  rootPath: string,
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const resolvedRoot = pathApi.resolve(rootPath);
  const resolvedTarget = pathApi.resolve(targetPath);
  const cmpRoot = toComparisonPath(resolvedRoot, platform);
  const cmpTarget = toComparisonPath(resolvedTarget, platform);
  const rel = pathApi.relative(cmpRoot, cmpTarget);

  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(rel)) {
    return false;
  }
  return true;
}

/**
 * Segment-aware protected directory check.
 * - Blocks `.git` and `Library` directory segments (exact segment match, so `.gitignore`
 *   and `LibraryBackup/` are NOT falsely blocked).
 * - Case-insensitive on Windows (`win32`) so `.GIT/config`, `.Git/config`, `LIBRARY/`,
 *   and `library/` cannot bypass protection on NTFS.
 * - Preserves case-sensitive matching on non-Windows platforms.
 */
export function isProtectedRelativePath(
  normalizedRelative: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const trimmed = normalizedRelative.replace(/^\/+/, '');
  if (!trimmed) return null;
  const firstSegment = trimmed.split('/')[0];
  if (!firstSegment) return null;

  for (const protectedSeg of PROTECTED_ROOT_SEGMENTS) {
    const matched =
      platform === 'win32'
        ? firstSegment.toLowerCase() === protectedSeg.toLowerCase()
        : firstSegment === protectedSeg;
    if (matched) {
      return `${protectedSeg}/`;
    }
  }
  return null;
}

export interface ResolveWithinProjectOptions {
  allowWriteToProtected?: boolean;
  checkSymlinks?: boolean;
  platform?: NodeJS.Platform;
  existsSync?: (filePath: string) => boolean;
  realpathSync?: (filePath: string) => string;
}

/**
 * Resolves a project-relative path safely within the authorized project root.
 * Blocks null bytes, absolute path escapes, UNC/drive-relative escapes, `..` traversal,
 * symlink escapes, and protected internal directories (.git internals, Unity Library cache).
 *
 * Separates the original filesystem path returned to callers from the canonical
 * platform-aware comparison key used for containment and protected-directory checks.
 */
export function resolveWithinProject(
  projectRoot: string,
  relativePath: string,
  options: ResolveWithinProjectOptions = {},
): { absolutePath: string; normalizedRelative: string } {
  if (!projectRoot || typeof projectRoot !== 'string') {
    throw new PathBoundaryError('Project root is not configured.');
  }
  if (!relativePath || typeof relativePath !== 'string') {
    throw new PathBoundaryError('Target path is required.');
  }
  if (relativePath.includes('\0') || projectRoot.includes('\0')) {
    throw new PathBoundaryError('Null byte detected in path.');
  }

  const platform = options.platform ?? process.platform;
  const pathApi = platform === 'win32' ? path.win32 : path.posix;

  if (
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    /^[a-zA-Z]:/.test(relativePath) ||
    relativePath.startsWith('\\\\') ||
    relativePath.startsWith('//')
  ) {
    throw new PathBoundaryError(`Absolute paths are forbidden; use paths relative to project root: "${relativePath}"`);
  }

  const resolvedRoot = pathApi.resolve(projectRoot);
  const resolvedTarget = pathApi.resolve(resolvedRoot, relativePath);

  if (!isPathWithinRoot(resolvedRoot, resolvedTarget, platform)) {
    throw new PathBoundaryError(`Path traversal blocked: "${relativePath}" escapes project root.`);
  }

  const normalizedRelative = pathApi.relative(resolvedRoot, resolvedTarget).split(pathApi.sep).join('/');

  if (!options.allowWriteToProtected) {
    const protectedHit = isProtectedRelativePath(normalizedRelative, platform);
    if (protectedHit) {
      throw new PathBoundaryError(`Access to protected directory "${protectedHit}" is blocked.`);
    }
  }

  const exists = options.existsSync ?? fs.existsSync;
  const realpath = options.realpathSync ?? fs.realpathSync;
  const shouldCheckRealpaths =
    options.checkSymlinks !== false &&
    (platform === process.platform || Boolean(options.existsSync && options.realpathSync));

  // Symlink / realpath escape verification when target or nearest existing parent exists on disk
  if (shouldCheckRealpaths && exists(resolvedRoot)) {
    const realRoot = realpath(resolvedRoot);

    let probe = resolvedTarget;
    while (!exists(probe) && !isSameResolvedPath(probe, resolvedRoot, platform)) {
      const parent = pathApi.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (exists(probe)) {
      const realProbe = realpath(probe);
      if (!isPathWithinRoot(realRoot, realProbe, platform)) {
        throw new PathBoundaryError(`Symlink escape blocked: "${relativePath}" resolves outside project root.`);
      }
    }
  }

  return { absolutePath: resolvedTarget, normalizedRelative };
}

function isSameResolvedPath(a: string, b: string, platform: NodeJS.Platform): boolean {
  return toComparisonPath(a, platform) === toComparisonPath(b, platform);
}

export function isBinaryFilePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

export function isBufferLikelyBinary(buf: Buffer): boolean {
  const sampleLength = Math.min(buf.length, 4096);
  let nonPrintable = 0;
  for (let i = 0; i < sampleLength; i++) {
    const byte = buf[i];
    if (byte === 0) return true;
    if (byte < 7 || (byte > 14 && byte < 32)) {
      nonPrintable++;
    }
  }
  return sampleLength > 0 && nonPrintable / sampleLength > 0.2;
}

export function inferEditorLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.cs':
      return 'csharp';
    case '.cpp':
    case '.cc':
    case '.cxx':
    case '.h':
    case '.hpp':
      return 'cpp';
    case '.ts':
    case '.tsx':
      return 'typescript';
    case '.js':
    case '.jsx':
      return 'javascript';
    case '.json':
    case '.asmdef':
    case '.asmref':
    case '.uproject':
      return 'json';
    case '.shader':
    case '.hlsl':
    case '.cginc':
    case '.compute':
      return 'cpp';
    case '.yaml':
    case '.yml':
    case '.unity':
    case '.prefab':
    case '.mat':
    case '.asset':
    case '.meta':
      return 'yaml';
    case '.xml':
    case '.csproj':
    case '.uxml':
      return 'xml';
    case '.uss':
    case '.css':
      return 'css';
    case '.md':
      return 'markdown';
    default:
      return 'plaintext';
  }
}

export function classifyUnityAsset(relativePath: string): FileNode['unityAssetKind'] {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.cs')) return 'script';
  if (lower.endsWith('.unity')) return 'scene';
  if (lower.endsWith('.prefab')) return 'prefab';
  if (lower.endsWith('.mat')) return 'material';
  if (lower.endsWith('.asmdef') || lower.endsWith('.asmref')) return 'asmdef';
  if (lower.endsWith('.asset')) return 'scriptableobject';
  if (lower === 'packages/manifest.json') return 'package';
  return 'other';
}
