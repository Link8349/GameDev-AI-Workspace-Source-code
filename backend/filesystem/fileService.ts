import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ContentSearchMatch, FileDocument, FileNode } from '../../shared/types';
import {
  IGNORED_SCAN_DIRS,
  classifyUnityAsset,
  inferEditorLanguage,
  isBinaryFilePath,
  isBufferLikelyBinary,
  resolveWithinProject,
} from './pathBoundary';

export class ExternalModificationConflictError extends Error {
  constructor(
    public readonly relativePath: string,
    public readonly currentSha256: string,
  ) {
    super(`File "${relativePath}" was modified externally on disk. Reload or review diff before overwriting.`);
    this.name = 'ExternalModificationConflictError';
  }
}

export function computeSha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export class ProjectFileService {
  public scanFileTree(
    projectRoot: string,
    options: { maxDepth?: number; agentModifiedPaths?: Set<string>; gitStatusMap?: Map<string, FileNode['gitStatus']> } = {},
  ): FileNode[] {
    const maxDepth = options.maxDepth ?? 8;
    const resolvedRoot = path.resolve(projectRoot);
    if (!fs.existsSync(resolvedRoot)) {
      return [];
    }

    const walk = (dirPath: string, depth: number): FileNode[] => {
      if (depth > maxDepth) return [];
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      const nodes: FileNode[] = [];

      for (const entry of entries) {
        if (entry.name.endsWith('.meta')) continue;
        if (entry.isDirectory() && IGNORED_SCAN_DIRS.has(entry.name)) continue;

        const absPath = path.join(dirPath, entry.name);
        const relPath = path.relative(resolvedRoot, absPath).split(path.sep).join('/');

        if (entry.isDirectory()) {
          nodes.push({
            name: entry.name,
            relativePath: relPath,
            kind: 'directory',
            children: walk(absPath, depth + 1),
          });
        } else if (entry.isFile()) {
          const stat = fs.statSync(absPath);
          const ext = path.extname(entry.name).toLowerCase();
          nodes.push({
            name: entry.name,
            relativePath: relPath,
            kind: 'file',
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            extension: ext,
            isBinary: isBinaryFilePath(entry.name),
            unityAssetKind: classifyUnityAsset(relPath),
            modifiedByAgent: options.agentModifiedPaths?.has(relPath) ?? false,
            gitStatus: options.gitStatusMap?.get(relPath) ?? null,
          });
        }
      }

      return nodes.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    };

    return walk(resolvedRoot, 0);
  }

  public readFile(projectId: string, projectRoot: string, relativePath: string, agentModified = false): FileDocument {
    const { absolutePath, normalizedRelative } = resolveWithinProject(projectRoot, relativePath);
    if (!fs.existsSync(absolutePath)) {
      throw new Error(`File not found: ${normalizedRelative}`);
    }
    const stat = fs.statSync(absolutePath);
    if (!stat.isFile()) {
      throw new Error(`Path is not a file: ${normalizedRelative}`);
    }

    const raw = fs.readFileSync(absolutePath);
    const binary = isBinaryFilePath(normalizedRelative) || isBufferLikelyBinary(raw);

    if (binary) {
      return {
        projectId,
        relativePath: normalizedRelative,
        content: '',
        sha256: computeSha256(raw),
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        language: 'plaintext',
        isBinary: true,
        modifiedByAgent: agentModified,
      };
    }

    const content = raw.toString('utf8');
    return {
      projectId,
      relativePath: normalizedRelative,
      content,
      sha256: computeSha256(content),
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      language: inferEditorLanguage(normalizedRelative),
      isBinary: false,
      modifiedByAgent: agentModified,
    };
  }

  public writeFile(
    projectId: string,
    projectRoot: string,
    relativePath: string,
    content: string,
    options: { expectedSha256?: string; agentModified?: boolean } = {},
  ): FileDocument {
    const { absolutePath, normalizedRelative } = resolveWithinProject(projectRoot, relativePath);
    if (isBinaryFilePath(normalizedRelative)) {
      throw new Error(`Refusing to write text content to binary asset: ${normalizedRelative}`);
    }

    if (options.expectedSha256 && fs.existsSync(absolutePath)) {
      const currentRaw = fs.readFileSync(absolutePath, 'utf8');
      const currentHash = computeSha256(currentRaw);
      if (currentHash !== options.expectedSha256) {
        throw new ExternalModificationConflictError(normalizedRelative, currentHash);
      }
    }

    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, content, 'utf8');

    return this.readFile(projectId, projectRoot, normalizedRelative, options.agentModified ?? false);
  }

  public createEntry(projectRoot: string, relativePath: string, kind: 'file' | 'directory', initialContent = ''): string {
    const { absolutePath, normalizedRelative } = resolveWithinProject(projectRoot, relativePath);
    if (fs.existsSync(absolutePath)) {
      throw new Error(`Entry already exists: ${normalizedRelative}`);
    }
    if (kind === 'directory') {
      fs.mkdirSync(absolutePath, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      fs.writeFileSync(absolutePath, initialContent, 'utf8');
    }
    return normalizedRelative;
  }

  public deleteEntry(projectRoot: string, relativePath: string): string {
    const { absolutePath, normalizedRelative } = resolveWithinProject(projectRoot, relativePath);
    if (!fs.existsSync(absolutePath)) {
      throw new Error(`Entry does not exist: ${normalizedRelative}`);
    }
    fs.rmSync(absolutePath, { recursive: true, force: false });
    return normalizedRelative;
  }

  public renameEntry(projectRoot: string, oldPath: string, newPath: string): { from: string; to: string } {
    const src = resolveWithinProject(projectRoot, oldPath);
    const dst = resolveWithinProject(projectRoot, newPath);
    if (!fs.existsSync(src.absolutePath)) {
      throw new Error(`Source path does not exist: ${src.normalizedRelative}`);
    }
    if (fs.existsSync(dst.absolutePath)) {
      throw new Error(`Destination already exists: ${dst.normalizedRelative}`);
    }
    fs.mkdirSync(path.dirname(dst.absolutePath), { recursive: true });
    fs.renameSync(src.absolutePath, dst.absolutePath);
    return { from: src.normalizedRelative, to: dst.normalizedRelative };
  }

  public searchInProject(projectRoot: string, query: string, maxResults = 80): ContentSearchMatch[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];

    const matches: ContentSearchMatch[] = [];
    const resolvedRoot = path.resolve(projectRoot);
    if (!fs.existsSync(resolvedRoot)) return [];

    const walk = (dirPath: string): void => {
      if (matches.length >= maxResults) return;
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        if (matches.length >= maxResults) return;
        if (entry.name.endsWith('.meta')) continue;
        if (entry.isDirectory()) {
          if (!IGNORED_SCAN_DIRS.has(entry.name)) {
            walk(path.join(dirPath, entry.name));
          }
          continue;
        }
        if (!entry.isFile() || isBinaryFilePath(entry.name)) continue;

        const absPath = path.join(dirPath, entry.name);
        const stat = fs.statSync(absPath);
        if (stat.size > 512_000) continue; // Skip very large text/YAML scene dumps

        const raw = fs.readFileSync(absPath);
        if (isBufferLikelyBinary(raw)) continue;

        const relPath = path.relative(resolvedRoot, absPath).split(path.sep).join('/');
        const lines = raw.toString('utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const idx = lines[i].toLowerCase().indexOf(needle);
          if (idx !== -1) {
            matches.push({
              relativePath: relPath,
              lineNumber: i + 1,
              linePreview: lines[i].trim().slice(0, 140),
              column: idx + 1,
            });
            if (matches.length >= maxResults) return;
          }
        }
      }
    };

    walk(resolvedRoot);
    return matches;
  }
}
