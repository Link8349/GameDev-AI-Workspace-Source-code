import crypto from 'node:crypto';
import type {
  AddTeamMemberInput,
  CreateKnowledgeInput,
  CreateTeamInput,
  RunTeamSyncInput,
  SetFileClaimInput,
  SharedKnowledgeEntry,
  SyncEventRecord,
  SyncHealthStatus,
  Team,
  TeamActivityEvent,
  TeamMember,
  TeamWorkspaceSnapshot,
  UpdateTeamHostingInput,
  UpdateTeamMemberInput,
} from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { GitService } from '../git/gitService';
import { detectCollaborationConflicts, isEngineLockSensitiveAsset } from './conflictAnalyzer';

export interface SyncExecutionContext {
  projectRoot?: string;
  pendingApprovalPaths?: string[];
}

const DEMO_SAMPLE_PROJECT_IDS = new Set(['proj_unity_chronostride', 'proj_unreal_valkyrie']);

export interface TeamInitProjectMeta {
  projectName?: string;
  engineType?: string;
  defaultBranch?: string;
}

/**
 * Multi-Agent Team Collaboration service operating directly on the existing SQLite
 * WorkspaceDatabase (Migration 002) and optional GitService.
 *
 * Manages multi-user teams, role permissions, independent per-member Gemini CLI agents,
 * centralized project hosting config, shared project intelligence, file claims,
 * synchronization events, and team-wide activity visibility.
 */
export class TeamCollaborationService {
  constructor(
    private readonly db: WorkspaceDatabase,
    private readonly gitService?: GitService,
  ) {}

  /**
   * Pure read-only lookup of the active team workspace snapshot for a project.
   * Returns null if no team has been initialized yet (never mutates SQLite).
   */
  public getWorkspace(
    projectId: string,
    options: { pendingApprovalPaths?: string[]; activeMemberId?: string | null } = {},
  ): TeamWorkspaceSnapshot | null {
    const teams = this.db.listTeamsForProject(projectId);
    if (teams.length === 0) {
      return null;
    }
    return this.buildSnapshot(teams[0], teams, options);
  }

  /**
   * Loads the active team workspace snapshot for a project, seeding an initial
   * deterministic team workspace on first access if none exists yet for that project.
   * Built-in demo sample projects receive sample teammates/knowledge; user-registered
   * projects receive a clean, isolated project-scoped team without ChronoStride data.
   */
  public getOrInitWorkspace(
    projectId: string,
    options: { pendingApprovalPaths?: string[]; activeMemberId?: string | null } & TeamInitProjectMeta = {},
  ): TeamWorkspaceSnapshot {
    let teams = this.db.listTeamsForProject(projectId);
    if (teams.length === 0) {
      this.seedInitialTeamForProject(projectId, options);
      teams = this.db.listTeamsForProject(projectId);
    }

    const activeTeam = teams[0];
    return this.buildSnapshot(activeTeam, teams, options);
  }

  public getTeamSnapshotById(
    teamId: string,
    options: { pendingApprovalPaths?: string[]; activeMemberId?: string | null } = {},
  ): TeamWorkspaceSnapshot {
    const team = this.db.getTeam(teamId);
    if (!team) {
      throw new Error(`Team not found: ${teamId}`);
    }
    const teams = this.db.listTeamsForProject(team.projectId);
    return this.buildSnapshot(team, teams, options);
  }

  public createTeam(input: CreateTeamInput): TeamWorkspaceSnapshot {
    const now = new Date().toISOString();
    const teamId = `team_${crypto.randomUUID().slice(0, 12)}`;
    const ownerId = `mem_${crypto.randomUUID().slice(0, 10)}`;

    const team: Team = {
      id: teamId,
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      projectId: input.projectId,
      hostedRepoUrl: (input.hostedRepoUrl ?? '').trim(),
      defaultBranch: input.defaultBranch?.trim() || 'main',
      syncHubUrl: (input.syncHubUrl ?? '').trim(),
      autoSyncEnabled: true,
      requireLockForSceneAssets: true,
      createdAt: now,
      updatedAt: now,
    };
    this.db.upsertTeam(team);

    const owner: TeamMember = {
      id: ownerId,
      teamId,
      displayName: input.ownerDisplayName.trim(),
      email: input.ownerEmail.trim(),
      role: 'owner',
      specialty: 'Lead Gameplay Engineer',
      agentName: `${input.ownerDisplayName.trim().split(/\s+/)[0]}-Gemini`,
      agentModel: 'gemini-3.8-flash',
      agentStatus: 'idle',
      activeBranch: team.defaultBranch,
      activeTask: 'Workspace initialized',
      claimedFiles: [],
      lastSeenAt: now,
      createdAt: now,
    };
    this.db.upsertTeamMember(owner);

    this.recordActivity({
      teamId,
      projectId: input.projectId,
      memberId: owner.id,
      memberName: owner.displayName,
      agentName: owner.agentName,
      eventType: 'team_created',
      summary: `Created team workspace "${team.name}" with centralized branch "${team.defaultBranch}"`,
      severity: 'success',
    });

    const teams = this.db.listTeamsForProject(input.projectId);
    return this.buildSnapshot(team, teams);
  }

  public async updateTeamHosting(
    input: UpdateTeamHostingInput,
    projectRoot?: string,
  ): Promise<TeamWorkspaceSnapshot> {
    const team = this.requireTeam(input.teamId);
    const actor = this.requireMember(input.teamId, input.actorMemberId);
    if (actor.role !== 'owner' && actor.role !== 'lead') {
      throw new Error('Only team Owners or Leads can update centralized hosting and sync settings.');
    }

    const updated: Team = {
      ...team,
      hostedRepoUrl: input.hostedRepoUrl.trim(),
      defaultBranch: input.defaultBranch.trim(),
      syncHubUrl: input.syncHubUrl.trim(),
      autoSyncEnabled: input.autoSyncEnabled,
      requireLockForSceneAssets: input.requireLockForSceneAssets,
      updatedAt: new Date().toISOString(),
    };
    this.db.upsertTeam(updated);

    // If running in Electron desktop with a real local Git repo & URL, sync Git remote origin cleanly
    if (projectRoot && this.gitService && updated.hostedRepoUrl) {
      try {
        if (await this.gitService.isGitRepository(projectRoot)) {
          await this.gitService.setRemoteUrl(projectRoot, 'origin', updated.hostedRepoUrl);
        }
      } catch {
        // Keep team config saved even if local git remote update is deferred
      }
    }

    this.recordActivity({
      teamId: updated.id,
      projectId: updated.projectId,
      memberId: actor.id,
      memberName: actor.displayName,
      agentName: actor.agentName,
      eventType: 'hosting_updated',
      summary: `Updated centralized hosting (${updated.hostedRepoUrl || 'local hub'}, default branch ${updated.defaultBranch})`,
      severity: 'info',
    });

    return this.getTeamSnapshotById(updated.id);
  }

  public addMember(input: AddTeamMemberInput): TeamWorkspaceSnapshot {
    const team = this.requireTeam(input.teamId);
    const actor = this.requireMember(input.teamId, input.actorMemberId);
    if (actor.role !== 'owner' && actor.role !== 'lead') {
      throw new Error('Only team Owners or Leads can add new team members.');
    }

    const existingMembers = this.db.listTeamMembers(team.id);
    if (existingMembers.some((m) => m.email.toLowerCase() === input.email.trim().toLowerCase())) {
      throw new Error(`A member with email "${input.email.trim()}" is already on this team.`);
    }

    const now = new Date().toISOString();
    const member: TeamMember = {
      id: `mem_${crypto.randomUUID().slice(0, 10)}`,
      teamId: team.id,
      displayName: input.displayName.trim(),
      email: input.email.trim(),
      role: input.role,
      specialty: input.specialty.trim(),
      agentName: input.agentName.trim(),
      agentModel: input.agentModel.trim(),
      agentStatus: 'idle',
      activeBranch: input.activeBranch?.trim() || team.defaultBranch,
      activeTask: 'Connected local Gemini CLI agent',
      claimedFiles: [],
      lastSeenAt: now,
      createdAt: now,
    };

    this.db.upsertTeamMember(member);
    this.recordActivity({
      teamId: team.id,
      projectId: team.projectId,
      memberId: actor.id,
      memberName: actor.displayName,
      agentName: member.agentName,
      eventType: 'member_joined',
      summary: `Added ${member.displayName} (${member.role}) with independent agent ${member.agentName} (${member.agentModel})`,
      severity: 'success',
    });

    return this.getTeamSnapshotById(team.id);
  }

  public updateMember(input: UpdateTeamMemberInput): TeamWorkspaceSnapshot {
    const team = this.requireTeam(input.teamId);
    const actor = this.requireMember(input.teamId, input.actorMemberId);
    const target = this.requireMember(input.teamId, input.memberId);

    if (input.role && input.role !== target.role && actor.role !== 'owner' && actor.role !== 'lead') {
      throw new Error('Only team Owners or Leads can change member roles.');
    }

    const updated: TeamMember = {
      ...target,
      role: input.role ?? target.role,
      agentStatus: input.agentStatus ?? target.agentStatus,
      agentModel: input.agentModel ?? target.agentModel,
      activeBranch: input.activeBranch ?? target.activeBranch,
      activeTask: input.activeTask !== undefined ? input.activeTask : target.activeTask,
      lastSeenAt: new Date().toISOString(),
    };
    this.db.upsertTeamMember(updated);

    const changes: string[] = [];
    if (input.role && input.role !== target.role) changes.push(`role -> ${input.role}`);
    if (input.agentStatus && input.agentStatus !== target.agentStatus) changes.push(`agent status -> ${input.agentStatus}`);
    if (input.activeBranch && input.activeBranch !== target.activeBranch) changes.push(`branch -> ${input.activeBranch}`);
    if (input.activeTask !== undefined && input.activeTask !== target.activeTask) changes.push(`task updated`);

    if (changes.length > 0) {
      this.recordActivity({
        teamId: team.id,
        projectId: team.projectId,
        memberId: actor.id,
        memberName: actor.displayName,
        agentName: updated.agentName,
        eventType: 'agent_presence_updated',
        summary: `Updated ${updated.displayName} (${updated.agentName}): ${changes.join(', ')}`,
        severity: 'info',
      });
    }

    return this.getTeamSnapshotById(team.id);
  }

  public removeMember(teamId: string, memberId: string, actorMemberId: string): TeamWorkspaceSnapshot {
    const team = this.requireTeam(teamId);
    const actor = this.requireMember(teamId, actorMemberId);
    const target = this.requireMember(teamId, memberId);

    if (actor.role !== 'owner' && actor.role !== 'lead') {
      throw new Error('Only team Owners or Leads can remove members.');
    }
    if (target.role === 'owner') {
      throw new Error('Cannot remove the workspace Owner.');
    }

    this.db.deleteTeamMember(teamId, memberId);
    this.recordActivity({
      teamId: team.id,
      projectId: team.projectId,
      memberId: actor.id,
      memberName: actor.displayName,
      agentName: target.agentName,
      eventType: 'member_removed',
      summary: `Removed ${target.displayName} (${target.agentName}) from team`,
      severity: 'warning',
    });

    return this.getTeamSnapshotById(teamId);
  }

  public setFileClaim(input: SetFileClaimInput): TeamWorkspaceSnapshot {
    const team = this.requireTeam(input.teamId);
    const member = this.requireMember(input.teamId, input.memberId);
    const normalizedPath = input.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');

    const nextClaims = new Set(member.claimedFiles);
    if (input.action === 'claim') {
      nextClaims.add(normalizedPath);
    } else {
      nextClaims.delete(normalizedPath);
    }

    const updatedMember: TeamMember = {
      ...member,
      claimedFiles: Array.from(nextClaims).sort(),
      lastSeenAt: new Date().toISOString(),
    };
    this.db.upsertTeamMember(updatedMember);

    const allMembers = this.db.listTeamMembers(team.id);
    const conflicts = detectCollaborationConflicts({ members: allMembers });
    const hasConflictOnPath = conflicts.some((c) => c.relativePath === normalizedPath);

    this.recordActivity({
      teamId: team.id,
      projectId: team.projectId,
      memberId: member.id,
      memberName: member.displayName,
      agentName: member.agentName,
      eventType: input.action === 'claim' ? 'file_claimed' : 'file_released',
      summary:
        input.action === 'claim'
          ? hasConflictOnPath
            ? `Claimed ${normalizedPath} (overlap warning: another teammate/agent is also targeting this file)`
            : `Claimed ${normalizedPath}${isEngineLockSensitiveAsset(normalizedPath) ? ' [lock-sensitive asset]' : ''}`
          : `Released file claim on ${normalizedPath}`,
      targetPath: normalizedPath,
      severity: input.action === 'claim' && hasConflictOnPath ? 'warning' : 'info',
    });

    return this.getTeamSnapshotById(team.id);
  }

  public createSharedKnowledge(input: CreateKnowledgeInput): TeamWorkspaceSnapshot {
    const team = this.requireTeam(input.teamId);
    const actor = this.requireMember(input.teamId, input.actorMemberId);
    const now = new Date().toISOString();

    const entry: SharedKnowledgeEntry = {
      id: `know_${crypto.randomUUID().slice(0, 10)}`,
      teamId: team.id,
      projectId: input.projectId,
      category: input.category,
      title: input.title.trim(),
      content: input.content.trim(),
      tags: Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean))),
      relatedFiles: Array.from(new Set(input.relatedFiles.map((f) => f.trim()).filter(Boolean))),
      authorMemberId: actor.id,
      authorName: input.sourceOrigin === 'agent' ? `${actor.agentName} (via ${actor.displayName})` : actor.displayName,
      sourceOrigin: input.sourceOrigin,
      pinned: Boolean(input.pinned),
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertSharedKnowledge(entry);
    this.recordActivity({
      teamId: team.id,
      projectId: team.projectId,
      memberId: actor.id,
      memberName: actor.displayName,
      agentName: input.sourceOrigin === 'agent' ? actor.agentName : null,
      eventType: 'knowledge_added',
      summary: `Published shared ${entry.category.replace('_', ' ')} note: "${entry.title}"`,
      targetPath: entry.relatedFiles[0],
      severity: 'success',
    });

    return this.getTeamSnapshotById(team.id);
  }

  public togglePinKnowledge(teamId: string, entryId: string, actorMemberId: string): TeamWorkspaceSnapshot {
    const team = this.requireTeam(teamId);
    const actor = this.requireMember(teamId, actorMemberId);
    const entries = this.db.listSharedKnowledge(teamId);
    const target = entries.find((e) => e.id === entryId);
    if (!target) {
      throw new Error(`Shared knowledge entry not found: ${entryId}`);
    }

    const updated: SharedKnowledgeEntry = {
      ...target,
      pinned: !target.pinned,
      updatedAt: new Date().toISOString(),
    };
    this.db.upsertSharedKnowledge(updated);

    this.recordActivity({
      teamId: team.id,
      projectId: team.projectId,
      memberId: actor.id,
      memberName: actor.displayName,
      agentName: actor.agentName,
      eventType: 'knowledge_pinned',
      summary: `${updated.pinned ? 'Pinned' : 'Unpinned'} "${updated.title}" for team Gemini CLI context`,
      severity: 'info',
    });

    return this.getTeamSnapshotById(teamId);
  }

  public deleteSharedKnowledge(teamId: string, entryId: string, actorMemberId: string): TeamWorkspaceSnapshot {
    const team = this.requireTeam(teamId);
    const actor = this.requireMember(teamId, actorMemberId);
    const entries = this.db.listSharedKnowledge(teamId);
    const target = entries.find((e) => e.id === entryId);
    if (!target) {
      throw new Error(`Shared knowledge entry not found: ${entryId}`);
    }
    if (actor.role !== 'owner' && actor.role !== 'lead' && target.authorMemberId !== actor.id) {
      throw new Error('Only the author, a Lead, or the Owner can delete a shared knowledge entry.');
    }

    this.db.deleteSharedKnowledge(teamId, entryId);
    this.recordActivity({
      teamId: team.id,
      projectId: team.projectId,
      memberId: actor.id,
      memberName: actor.displayName,
      agentName: null,
      eventType: 'knowledge_deleted',
      summary: `Removed shared knowledge entry "${target.title}"`,
      severity: 'info',
    });

    return this.getTeamSnapshotById(teamId);
  }

  public async runSync(
    input: RunTeamSyncInput,
    context: SyncExecutionContext = {},
  ): Promise<TeamWorkspaceSnapshot> {
    const team = this.requireTeam(input.teamId);
    const member = this.requireMember(input.teamId, input.memberId);
    const branchName = input.branchName?.trim() || member.activeBranch || team.defaultBranch;

    const allMembers = this.db.listTeamMembers(team.id);
    const conflicts = detectCollaborationConflicts({
      members: allMembers,
      pendingApprovalPaths: input.pendingApprovalPaths ?? context.pendingApprovalPaths,
      activeMemberId: member.id,
    });

    let commitsAhead = 0;
    let commitsBehind = 0;
    let remoteSummary = '';

    if (context.projectRoot && this.gitService) {
      const gitSync = await this.gitService.getRemoteSyncCounts(context.projectRoot, branchName);
      commitsAhead = gitSync.commitsAhead;
      commitsBehind = gitSync.commitsBehind;
      remoteSummary = gitSync.message;
    }

    let status: SyncHealthStatus = 'synced';
    if (conflicts.length > 0) {
      status = 'conflict';
    } else if (commitsAhead > 0 && commitsBehind > 0) {
      status = 'diverged';
    } else if (commitsBehind > 0) {
      status = 'behind';
    } else if (commitsAhead > 0) {
      status = 'ahead';
    }

    const knowledgeCount = this.db.listSharedKnowledge(team.id).length;
    const summaryParts: string[] = [];
    if (input.direction === 'conflict_check') {
      summaryParts.push(
        conflicts.length > 0
          ? `Detected ${conflicts.length} active file overlap warning(s) across team agents.`
          : 'No overlapping file claims or scene lock conflicts detected across team agents.',
      );
    } else if (input.direction === 'push') {
      summaryParts.push(`Published ${member.displayName}'s agent context & ${knowledgeCount} shared knowledge notes to ${team.name}.`);
    } else {
      summaryParts.push(`Synchronized ${allMembers.length} agent states and ${knowledgeCount} shared knowledge notes on branch ${branchName}.`);
    }
    if (remoteSummary) summaryParts.push(remoteSummary);
    if (input.note?.trim()) summaryParts.push(`Note: ${input.note.trim()}`);

    const now = new Date().toISOString();
    const syncEvent: SyncEventRecord = {
      id: `sync_${crypto.randomUUID().slice(0, 10)}`,
      teamId: team.id,
      projectId: input.projectId,
      memberId: member.id,
      memberName: member.displayName,
      direction: input.direction,
      status,
      branchName,
      commitsAhead,
      commitsBehind,
      conflictFiles: conflicts.map((c) => c.relativePath),
      summary: summaryParts.join(' '),
      createdAt: now,
    };
    this.db.insertSyncEvent(syncEvent);

    // Refresh member heartbeat
    this.db.upsertTeamMember({
      ...member,
      activeBranch: branchName,
      lastSeenAt: now,
    });

    this.recordActivity({
      teamId: team.id,
      projectId: team.projectId,
      memberId: member.id,
      memberName: member.displayName,
      agentName: member.agentName,
      eventType: `sync_${input.direction}`,
      summary: syncEvent.summary,
      targetPath: conflicts[0]?.relativePath,
      severity: status === 'conflict' ? 'warning' : 'success',
    });

    return this.getTeamSnapshotById(team.id, {
      pendingApprovalPaths: input.pendingApprovalPaths ?? context.pendingApprovalPaths,
      activeMemberId: member.id,
    });
  }

  /**
   * Logs an external workspace event (e.g., an approved Gemini CLI edit or Git commit)
   * into the project's active team activity feed if a team exists.
   */
  public recordExternalWorkspaceEvent(input: {
    projectId: string;
    memberName: string;
    agentName?: string | null;
    eventType: string;
    summary: string;
    targetPath?: string;
    severity?: TeamActivityEvent['severity'];
  }): void {
    const teams = this.db.listTeamsForProject(input.projectId);
    if (teams.length === 0) return;
    const team = teams[0];
    this.recordActivity({
      teamId: team.id,
      projectId: input.projectId,
      memberId: null,
      memberName: input.memberName,
      agentName: input.agentName ?? null,
      eventType: input.eventType,
      summary: input.summary,
      targetPath: input.targetPath,
      severity: input.severity ?? 'info',
    });
  }

  private recordActivity(input: Omit<TeamActivityEvent, 'id' | 'createdAt'>): void {
    this.db.insertTeamActivity({
      ...input,
      id: `tact_${crypto.randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    });
  }

  private requireTeam(teamId: string): Team {
    const team = this.db.getTeam(teamId);
    if (!team) throw new Error(`Team not found: ${teamId}`);
    return team;
  }

  private requireMember(teamId: string, memberId: string): TeamMember {
    const member = this.db.listTeamMembers(teamId).find((m) => m.id === memberId);
    if (!member) throw new Error(`Team member not found: ${memberId}`);
    return member;
  }

  private buildSnapshot(
    team: Team,
    teams: Team[],
    options: { pendingApprovalPaths?: string[]; activeMemberId?: string | null } = {},
  ): TeamWorkspaceSnapshot {
    const members = this.db.listTeamMembers(team.id);
    const knowledge = this.db.listSharedKnowledge(team.id);
    const syncEvents = this.db.listSyncEvents(team.id, 40);
    const activity = this.db.listTeamActivity(team.id, 80);
    const resolvedActiveMemberId =
      options.activeMemberId ?? members.find((m) => m.role === 'owner')?.id ?? members[0]?.id ?? null;
    const conflicts = detectCollaborationConflicts({
      members,
      pendingApprovalPaths: options.pendingApprovalPaths,
      activeMemberId: resolvedActiveMemberId,
    });

    return {
      team,
      teams,
      members,
      knowledge,
      syncEvents,
      activity,
      conflicts,
      lastSyncedAt: syncEvents[0]?.createdAt ?? null,
    };
  }

  private seedInitialTeamForProject(projectId: string, meta: TeamInitProjectMeta = {}): void {
    const now = new Date().toISOString();
    const cleanProjPrefix = projectId.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16);
    const projHash = crypto.createHash('sha256').update(projectId).digest('hex').slice(0, 8);
    const teamId = `team_${cleanProjPrefix}_${projHash}`;

    // Only built-in demo sample projects receive sample ChronoStride / Valkyrie team fixtures.
    if (!DEMO_SAMPLE_PROJECT_IDS.has(projectId)) {
      const existingProject = this.db.getProject(projectId);
      const projectName = meta.projectName?.trim() || existingProject?.name?.trim() || 'Project';
      const engineType = meta.engineType?.trim() || existingProject?.engineType || 'custom';
      const defaultBranch = meta.defaultBranch?.trim() || existingProject?.gitBranch?.trim() || 'main';
      const teamName = projectName.toLowerCase().endsWith('team') ? projectName : `${projectName} Team`;

      const team: Team = {
        id: teamId,
        name: teamName,
        description: `Project-scoped team workspace for ${projectName} (${engineType}). Configure your Git remote and invite teammates to coordinate shared knowledge and file claims.`,
        projectId,
        hostedRepoUrl: '',
        defaultBranch,
        syncHubUrl: '',
        autoSyncEnabled: true,
        requireLockForSceneAssets: true,
        createdAt: now,
        updatedAt: now,
      };
      this.db.upsertTeam(team);

      const ownerId = `mem_${teamId}_owner`;
      const owner: TeamMember = {
        id: ownerId,
        teamId,
        displayName: 'Workspace Owner',
        email: 'owner@workspace.local',
        role: 'owner',
        specialty: 'Project Owner',
        agentName: 'Owner-Gemini-CLI',
        agentModel: 'gemini-3.8-flash',
        agentStatus: 'idle',
        activeBranch: defaultBranch,
        activeTask: 'Workspace initialized',
        claimedFiles: [],
        lastSeenAt: now,
        createdAt: now,
      };
      this.db.upsertTeamMember(owner);

      this.db.insertTeamActivity({
        id: `tact_${teamId}_init`,
        teamId,
        projectId,
        memberId: ownerId,
        memberName: owner.displayName,
        agentName: owner.agentName,
        eventType: 'team_created',
        summary: `Initialized clean project-scoped team workspace "${team.name}" on branch "${defaultBranch}".`,
        severity: 'info',
        createdAt: now,
      });
      return;
    }

    const isUnreal = projectId === 'proj_unreal_valkyrie';
    const t1 = new Date(Date.now() - 1000 * 60 * 18).toISOString();
    const t2 = new Date(Date.now() - 1000 * 60 * 7).toISOString();

    const team: Team = {
      id: teamId,
      name: isUnreal ? 'Valkyrie Core Gameplay Team' : 'ChronoStride Studio Team',
      description: isUnreal
        ? 'Multi-agent Unreal 5.4 C++ and Blueprint engineering workspace with shared gameplay architecture.'
        : 'Multi-agent Unity 6 URP studio workspace coordinating movement, combat, and scene systems across independent local Gemini CLI agents.',
      projectId,
      hostedRepoUrl: isUnreal
        ? 'https://github.com/studio/valkyrie-unreal.git'
        : 'https://github.com/studio/chronostride-unity.git',
      defaultBranch: isUnreal ? 'main' : 'feat/momentum-movement',
      syncHubUrl: 'http://localhost:3000/api/team',
      autoSyncEnabled: true,
      requireLockForSceneAssets: true,
      createdAt: t1,
      updatedAt: now,
    };
    this.db.upsertTeam(team);

    const ownerId = `mem_${teamId}_owner`;
    const leadId = `mem_${teamId}_tech_art`;
    const devId = `mem_${teamId}_combat`;

    const members: TeamMember[] = [
      {
        id: ownerId,
        teamId,
        displayName: 'Alex Mercer',
        email: 'alex@chronostride.studio',
        role: 'owner',
        specialty: 'Lead Gameplay Programmer',
        agentName: 'Alex-Gemini-CLI',
        agentModel: 'gemini-3.8-flash',
        agentStatus: 'proposing',
        activeBranch: team.defaultBranch,
        activeTask: isUnreal
          ? 'Reviewing AValkyrieCharacter sprint replication'
          : 'Prototyping CharacterMotor momentum & counter-steer tuning',
        claimedFiles: isUnreal
          ? ['Source/ValkyrieProto/ValkyrieCharacter.h']
          : ['Assets/Scripts/Movement/CharacterMotor.cs'],
        lastSeenAt: now,
        createdAt: t1,
      },
      {
        id: leadId,
        teamId,
        displayName: 'Maya Lin',
        email: 'maya@chronostride.studio',
        role: 'lead',
        specialty: 'Technical Artist & Level Systems',
        agentName: 'Maya-Gemini-CLI',
        agentModel: 'gemini-3.5-flash-lite',
        agentStatus: 'analyzing',
        activeBranch: isUnreal ? 'feat/lighting-pass' : 'feat/gym-blockout',
        activeTask: isUnreal
          ? 'Auditing BP_ValkyrieCharacter lighting rig'
          : 'Validating URP lighting & PlayerRig prefab colliders',
        claimedFiles: isUnreal
          ? ['Content/Blueprints/BP_ValkyrieCharacter.uasset']
          : ['Assets/Scenes/PrototypeGym.unity', 'Assets/Prefabs/PlayerRig.prefab'],
        lastSeenAt: t2,
        createdAt: t1,
      },
      {
        id: devId,
        teamId,
        displayName: 'Devon Brooks',
        email: 'devon@chronostride.studio',
        role: 'developer',
        specialty: 'Input & Combat Systems',
        agentName: 'Devon-Gemini-CLI',
        agentModel: 'gemini-3.8-flash',
        agentStatus: 'idle',
        activeBranch: isUnreal ? 'feat/input-buffer' : 'feat/input-buffering',
        activeTask: isUnreal
          ? 'Planning Enhanced Input jump buffer'
          : 'Maintaining PlayerInputBridge jump buffer timings',
        claimedFiles: isUnreal ? [] : ['Assets/Scripts/Movement/PlayerInputBridge.cs'],
        lastSeenAt: t2,
        createdAt: t1,
      },
    ];

    for (const m of members) {
      this.db.upsertTeamMember(m);
    }

    const knowledgeEntries: SharedKnowledgeEntry[] = isUnreal
      ? [
          {
            id: `know_${teamId}_1`,
            teamId,
            projectId,
            category: 'architecture',
            title: 'Keep UPROPERTY movement defaults Blueprint-tunable',
            content:
              'Expose sprint and acceleration constants via EditDefaultsOnly UPROPERTY fields on AValkyrieCharacter so designers can tune feel in BP_ValkyrieCharacter without C++ rebuilds.',
            tags: ['unreal', 'movement', 'uproperty'],
            relatedFiles: ['Source/ValkyrieProto/ValkyrieCharacter.h'],
            authorMemberId: ownerId,
            authorName: 'Alex Mercer',
            sourceOrigin: 'human',
            pinned: true,
            createdAt: t1,
            updatedAt: t1,
          },
        ]
      : [
          {
            id: `know_${teamId}_1`,
            teamId,
            projectId,
            category: 'architecture',
            title: 'Decouple movement tuning into ScriptableObjects',
            content:
              'All character acceleration, air drag, and counter-steer values must live in MovementTuningProfile ScriptableObjects so designers can iterate in Play Mode without modifying C# scripts or triggering Unity domain reloads.',
            tags: ['unity', 'movement', 'scriptableobject'],
            relatedFiles: ['Assets/Scripts/Movement/CharacterMotor.cs'],
            authorMemberId: ownerId,
            authorName: 'Alex-Gemini-CLI (via Alex Mercer)',
            sourceOrigin: 'agent',
            pinned: true,
            createdAt: t1,
            updatedAt: t1,
          },
          {
            id: `know_${teamId}_2`,
            teamId,
            projectId,
            category: 'unity_convention',
            title: 'Soft-lock .unity scenes and .prefab files before agent edits',
            content:
              'PrototypeGym.unity and PlayerRig.prefab are serialized YAML assets prone to merge conflicts. Claim them in Team Members before approving scene/prefab changes and commit via small checkpoints.',
            tags: ['scenes', 'prefabs', 'git-safety'],
            relatedFiles: ['Assets/Scenes/PrototypeGym.unity', 'Assets/Prefabs/PlayerRig.prefab'],
            authorMemberId: leadId,
            authorName: 'Maya Lin',
            sourceOrigin: 'human',
            pinned: true,
            createdAt: t2,
            updatedAt: t2,
          },
          {
            id: `know_${teamId}_3`,
            teamId,
            projectId,
            category: 'gameplay_rule',
            title: 'Preserve PlayerInputBridge public callbacks',
            content:
              'OnMove(InputValue) and OnJump(InputValue) are bound directly to Unity InputSystem PlayerInput components. Keep method signatures stable across movement refactors.',
            tags: ['input', 'unity-input-system'],
            relatedFiles: ['Assets/Scripts/Movement/PlayerInputBridge.cs'],
            authorMemberId: devId,
            authorName: 'Devon Brooks',
            sourceOrigin: 'human',
            pinned: false,
            createdAt: t2,
            updatedAt: t2,
          },
        ];

    for (const k of knowledgeEntries) {
      this.db.upsertSharedKnowledge(k);
    }

    this.db.insertSyncEvent({
      id: `sync_${teamId}_init`,
      teamId,
      projectId,
      memberId: ownerId,
      memberName: 'Alex Mercer',
      direction: 'bidirectional',
      status: 'synced',
      branchName: team.defaultBranch,
      commitsAhead: 0,
      commitsBehind: 0,
      conflictFiles: [],
      summary: `Synchronized ${members.length} independent Gemini CLI agents and ${knowledgeEntries.length} shared knowledge entries with ${team.hostedRepoUrl}.`,
      createdAt: t2,
    });

    this.db.insertTeamActivity({
      id: `tact_${teamId}_1`,
      teamId,
      projectId,
      memberId: ownerId,
      memberName: 'Alex Mercer',
      agentName: 'Alex-Gemini-CLI',
      eventType: 'proposal_staged',
      summary: isUnreal
        ? 'Analyzed AValkyrieCharacter header for sprint component refactor'
        : 'Staged momentum movement proposal (2 C# files) awaiting local Approval Gate review',
      targetPath: isUnreal ? 'Source/ValkyrieProto/ValkyrieCharacter.h' : 'Assets/Scripts/Movement/CharacterMotor.cs',
      severity: 'info',
      createdAt: now,
    });

    this.db.insertTeamActivity({
      id: `tact_${teamId}_2`,
      teamId,
      projectId,
      memberId: leadId,
      memberName: 'Maya Lin',
      agentName: 'Maya-Gemini-CLI',
      eventType: 'file_claimed',
      summary: isUnreal
        ? 'Claimed BP_ValkyrieCharacter.uasset [lock-sensitive asset]'
        : 'Claimed PrototypeGym.unity & PlayerRig.prefab [lock-sensitive scene assets]',
      targetPath: isUnreal ? 'Content/Blueprints/BP_ValkyrieCharacter.uasset' : 'Assets/Scenes/PrototypeGym.unity',
      severity: 'info',
      createdAt: t2,
    });
  }
}
