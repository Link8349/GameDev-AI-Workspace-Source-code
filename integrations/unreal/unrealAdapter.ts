import fs from 'node:fs';
import path from 'node:path';
import type { UnrealProjectSummary } from '../../shared/types';
import type { EngineInspectionResult, GameEngineAdapter } from '../engineAdapter';

/**
 * Future Unreal Engine Blueprint & Content Browser bridge interfaces (Phase 6).
 * Strictly isolated from Unity adapter to keep engine integrations decoupled.
 */
export interface UnrealContentBrowserBridge {
  listBlueprintAssets(projectRoot: string): Promise<string[]>;
  inspectBlueprintGraphSummary(projectRoot: string, assetPath: string): Promise<{ parentClass: string; nodes: number }>;
}

export class UnrealProjectAdapter implements GameEngineAdapter {
  public readonly engineType = 'unreal' as const;

  public detect(projectRoot: string): boolean {
    return this.findUprojectFile(projectRoot) !== null;
  }

  public inspect(projectRoot: string): EngineInspectionResult {
    const uprojectName = this.findUprojectFile(projectRoot);
    let engineAssociation = 'Unknown';
    const moduleNames: string[] = [];

    if (uprojectName) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(projectRoot, uprojectName), 'utf8')) as {
          EngineAssociation?: string;
          Modules?: Array<{ Name?: string }>;
        };
        if (parsed.EngineAssociation) {
          engineAssociation = String(parsed.EngineAssociation);
        }
        if (Array.isArray(parsed.Modules)) {
          for (const mod of parsed.Modules) {
            if (mod.Name) moduleNames.push(mod.Name);
          }
        }
      } catch {
        // Ignore malformed .uproject file
      }
    }

    const cppSourceCount = this.countFilesWithExtensions(path.join(projectRoot, 'Source'), ['.cpp', '.h']);
    const contentAssetCount = this.countFilesWithExtensions(path.join(projectRoot, 'Content'), ['.uasset', '.umap']);

    const unrealSummary: UnrealProjectSummary = {
      uprojectFile: uprojectName ?? '',
      engineAssociation,
      cppSourceCount,
      moduleNames,
      contentAssetCount,
    };

    return {
      engineType: 'unreal',
      engineVersion: engineAssociation,
      unrealSummary,
    };
  }

  private findUprojectFile(projectRoot: string): string | null {
    if (!fs.existsSync(projectRoot)) return null;
    const entries = fs.readdirSync(projectRoot, { withFileTypes: true });
    const match = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith('.uproject'));
    return match ? match.name : null;
  }

  private countFilesWithExtensions(dirPath: string, exts: string[]): number {
    if (!fs.existsSync(dirPath)) return 0;
    let total = 0;
    const stack = [dirPath];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile() && exts.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
          total++;
        }
      }
    }
    return total;
  }
}
