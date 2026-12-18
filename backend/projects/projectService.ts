import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Project, RegisterProjectInput } from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { GitService } from '../git/gitService';
import { UnityProjectAdapter } from '../../integrations/unity/unityAdapter';
import { UnrealProjectAdapter } from '../../integrations/unreal/unrealAdapter';
import type { GameEngineAdapter } from '../../integrations/engineAdapter';

export class ProjectService {
  private readonly adapters: GameEngineAdapter[] = [new UnityProjectAdapter(), new UnrealProjectAdapter()];

  constructor(
    private readonly db: WorkspaceDatabase,
    private readonly gitService: GitService,
  ) {}

  public listProjects(): Project[] {
    return this.db.listProjects();
  }

  public getProject(projectId: string): Project {
    const project = this.db.getProject(projectId);
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }
    return project;
  }

  public async registerProject(input: RegisterProjectInput): Promise<Project> {
    const resolvedPath = path.resolve(input.rootPath);
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
      throw new Error(`Directory does not exist on local filesystem: ${resolvedPath}`);
    }

    const inspection = this.inspectEngine(resolvedPath, input.engineType);
    const gitState = await this.gitService.getRepoState(resolvedPath);
    const now = new Date().toISOString();

    const project: Project = {
      id: `proj_${crypto.randomUUID()}`,
      name: input.name.trim() || path.basename(resolvedPath),
      rootPath: resolvedPath,
      engineType: inspection.engineType,
      engineVersion: inspection.engineVersion,
      gitInitialized: gitState.isRepository,
      gitBranch: gitState.currentBranch,
      lastAccessedAt: now,
      createdAt: now,
      unitySummary: inspection.unitySummary,
      unrealSummary: inspection.unrealSummary,
    };

    this.db.upsertProject(project);
    return project;
  }

  public async refreshProject(projectId: string): Promise<Project> {
    const existing = this.getProject(projectId);
    const inspection = this.inspectEngine(existing.rootPath, existing.engineType);
    const gitState = await this.gitService.getRepoState(existing.rootPath);
    const updated: Project = {
      ...existing,
      engineType: inspection.engineType,
      engineVersion: inspection.engineVersion,
      gitInitialized: gitState.isRepository,
      gitBranch: gitState.currentBranch,
      lastAccessedAt: new Date().toISOString(),
      unitySummary: inspection.unitySummary,
      unrealSummary: inspection.unrealSummary,
    };
    this.db.upsertProject(updated);
    return updated;
  }

  /**
   * Removes project from workspace SQLite registry WITHOUT deleting any files on disk.
   */
  public removeProject(projectId: string): void {
    this.db.removeProject(projectId);
  }

  private inspectEngine(rootPath: string, requestedType?: Project['engineType']) {
    for (const adapter of this.adapters) {
      if (adapter.detect(rootPath)) {
        return adapter.inspect(rootPath);
      }
    }
    return {
      engineType: requestedType ?? ('custom' as const),
      engineVersion: 'Unknown',
      unitySummary: undefined,
      unrealSummary: undefined,
    };
  }
}
