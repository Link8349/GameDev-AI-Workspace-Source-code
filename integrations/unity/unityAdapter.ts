import fs from 'node:fs';
import path from 'node:path';
import type { UnityPackageRef, UnityProjectSummary } from '../../shared/types';
import { IGNORED_SCAN_DIRS } from '../../backend/filesystem/pathBoundary';
import type { EngineInspectionResult, GameEngineAdapter } from '../engineAdapter';

/**
 * Future Unity Editor IPC bridge interface (Phase 5).
 * Designed cleanly so filesystem inspection works immediately and live Editor
 * automation (scene inspection, compilation diagnostics, domain reload) plugs in later.
 */
export interface UnityEditorBridge {
  isEditorRunning(projectRoot: string): Promise<boolean>;
  requestCompilationStatus(projectRoot: string): Promise<{ compiling: boolean; errors: string[]; warnings: string[] }>;
  listLoadedScenes(projectRoot: string): Promise<string[]>;
}

export class UnityProjectAdapter implements GameEngineAdapter {
  public readonly engineType = 'unity' as const;

  public detect(projectRoot: string): boolean {
    const resolved = path.resolve(projectRoot);
    if (!fs.existsSync(resolved)) return false;
    const hasAssets = fs.existsSync(path.join(resolved, 'Assets'));
    const hasProjectSettings = fs.existsSync(path.join(resolved, 'ProjectSettings'));
    const hasVersionFile = fs.existsSync(path.join(resolved, 'ProjectSettings', 'ProjectVersion.txt'));
    return hasVersionFile || (hasAssets && hasProjectSettings);
  }

  public inspect(projectRoot: string): EngineInspectionResult {
    const resolved = path.resolve(projectRoot);
    const hasAssetsDir = fs.existsSync(path.join(resolved, 'Assets'));
    const hasPackagesDir = fs.existsSync(path.join(resolved, 'Packages'));
    const hasProjectSettingsDir = fs.existsSync(path.join(resolved, 'ProjectSettings'));
    const hasLibraryDir = fs.existsSync(path.join(resolved, 'Library'));

    const engineVersion = this.parseUnityVersion(path.join(resolved, 'ProjectSettings', 'ProjectVersion.txt'));
    const packages = this.parsePackagesManifest(path.join(resolved, 'Packages', 'manifest.json'));
    const renderPipeline = this.detectRenderPipeline(packages);

    const counts = {
      scriptCount: 0,
      sceneCount: 0,
      prefabCount: 0,
      materialCount: 0,
      scriptableObjectCount: 0,
      asmdefFiles: [] as string[],
    };

    const assetsDir = path.join(resolved, 'Assets');
    if (hasAssetsDir) {
      this.scanAssetsDir(resolved, assetsDir, counts);
    }

    const unitySummary: UnityProjectSummary = {
      engineVersion,
      renderPipeline,
      scriptCount: counts.scriptCount,
      sceneCount: counts.sceneCount,
      prefabCount: counts.prefabCount,
      materialCount: counts.materialCount,
      scriptableObjectCount: counts.scriptableObjectCount,
      asmdefFiles: counts.asmdefFiles.sort(),
      packages,
      hasAssetsDir,
      hasPackagesDir,
      hasProjectSettingsDir,
      hasLibraryDir,
    };

    return {
      engineType: 'unity',
      engineVersion,
      unitySummary,
    };
  }

  private parseUnityVersion(versionFilePath: string): string {
    if (!fs.existsSync(versionFilePath)) return 'Unknown';
    try {
      const content = fs.readFileSync(versionFilePath, 'utf8');
      const match = content.match(/m_EditorVersion:\s*([^\r\n]+)/);
      return match ? match[1].trim() : 'Unknown';
    } catch {
      return 'Unknown';
    }
  }

  private parsePackagesManifest(manifestPath: string): UnityPackageRef[] {
    if (!fs.existsSync(manifestPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      if (!parsed.dependencies) return [];
      return Object.entries(parsed.dependencies)
        .map(([name, version]) => ({ name, version: String(version) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }

  private detectRenderPipeline(packages: UnityPackageRef[]): UnityProjectSummary['renderPipeline'] {
    const names = new Set(packages.map((p) => p.name));
    if (names.has('com.unity.render-pipelines.universal')) return 'URP';
    if (names.has('com.unity.render-pipelines.high-definition')) return 'HDRP';
    return packages.length > 0 ? 'Built-in' : 'Unknown';
  }

  private scanAssetsDir(
    projectRoot: string,
    currentDir: string,
    counts: {
      scriptCount: number;
      sceneCount: number;
      prefabCount: number;
      materialCount: number;
      scriptableObjectCount: number;
      asmdefFiles: string[];
    },
  ): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.endsWith('.meta')) continue;
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_SCAN_DIRS.has(entry.name)) {
          this.scanAssetsDir(projectRoot, absPath, counts);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (lower.endsWith('.cs')) counts.scriptCount++;
      else if (lower.endsWith('.unity')) counts.sceneCount++;
      else if (lower.endsWith('.prefab')) counts.prefabCount++;
      else if (lower.endsWith('.mat')) counts.materialCount++;
      else if (lower.endsWith('.asset')) counts.scriptableObjectCount++;
      else if (lower.endsWith('.asmdef')) {
        counts.asmdefFiles.push(path.relative(projectRoot, absPath).split(path.sep).join('/'));
      }
    }
  }
}
