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

/**
 * Resolves a project-relative path safely within the authorized project root.
 * Blocks null bytes, absolute path escapes, `..` traversal, symlink escapes,
 * and protected internal directories (.git internals, Unity Library cache).
 */
export function resolveWithinProject(
  projectRoot: string,
  relativePath: string,
  options: { allowWriteToProtected?: boolean; checkSymlinks?: boolean } = {},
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
  if (path.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath) || relativePath.startsWith('\\\\')) {
    throw new PathBoundaryError(`Absolute paths are forbidden; use paths relative to project root: "${relativePath}"`);
  }

  const resolvedRoot = path.resolve(projectRoot);
  const resolvedTarget = path.resolve(resolvedRoot, relativePath);
  const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;

  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(rootPrefix)) {
    throw new PathBoundaryError(`Path traversal blocked: "${relativePath}" escapes project root.`);
  }

  const normalizedRelative = path.relative(resolvedRoot, resolvedTarget).split(path.sep).join('/');

  if (!options.allowWriteToProtected) {
    for (const prefix of PROTECTED_WRITE_PREFIXES) {
      const cleanPrefix = prefix.replace(/\\/g, '/');
      if (normalizedRelative === cleanPrefix.slice(0, -1) || normalizedRelative.startsWith(cleanPrefix)) {
        throw new PathBoundaryError(`Access to protected directory "${cleanPrefix}" is blocked.`);
      }
    }
  }

  // Symlink escape verification when target or nearest existing parent exists on disk
  if (options.checkSymlinks !== false && fs.existsSync(resolvedRoot)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;

    let probe = resolvedTarget;
    while (!fs.existsSync(probe) && probe !== resolvedRoot) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (realProbe !== realRoot && !realProbe.startsWith(realRootPrefix)) {
        throw new PathBoundaryError(`Symlink escape blocked: "${relativePath}" resolves outside project root.`);
      }
    }
  }

  return { absolutePath: resolvedTarget, normalizedRelative };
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
