import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import {
  detectCollaborationConflicts,
  isEngineLockSensitiveAsset,
  selectSharedKnowledgeForPrompt,
} from '../backend/team/conflictAnalyzer';
import { TeamCollaborationService } from '../backend/team/teamService';
import { buildProjectContextPreamble } from '../backend/agent/contextSelector';
import type { Project, SharedKnowledgeEntry, TeamMember } from '../shared/types';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'backend/database/migrations');

test('Migration 002 upgrades an existing v1.0.0 SQLite DB without losing any existing rows', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdai-upgrade-'));
  const dbPath = path.join(tmpDir, 'workspace.sqlite');
  const v1MigrationsDir = path.join(tmpDir, 'v1-migrations');
  let v1Db: WorkspaceDatabase | null = null;
  let v11Db: WorkspaceDatabase | null = null;
  let testError: unknown = null;

  try {
    fs.mkdirSync(v1MigrationsDir, { recursive: true });
    fs.copyFileSync(
      path.join(MIGRATIONS_DIR, '001_initial_schema.sql'),
      path.join(v1MigrationsDir, '001_initial_schema.sql'),
    );

    // Step 1: Simulate a v1.0.0 installation with real user project, conversation, message, and settings
    v1Db = new WorkspaceDatabase(dbPath, v1MigrationsDir);
    const now = new Date().toISOString();
    const project: Project = {
      id: 'proj_v1_user',
      name: 'ChronoStride Legacy',
      rootPath: 'C:\\Dev\\ChronoStride',
      engineType: 'unity',
      engineVersion: '6000.0.28f1',
      gitInitialized: true,
      gitBranch: 'main',
      lastAccessedAt: now,
      createdAt: now,
    };
    v1Db.upsertProject(project);
    v1Db.createConversation({
      id: 'conv_v1',
      projectId: project.id,
      title: 'Original v1 Session',
      cliSessionId: 'cli-sess-1',
      model: 'gemini-2.5-pro',
      createdAt: now,
      updatedAt: now,
    });
    v1Db.insertMessage({
      id: 'msg_v1',
      conversationId: 'conv_v1',
      role: 'user',
      category: 'discussion',
      content: 'Analyze CharacterMotor.cs',
      referencedFiles: ['Assets/Scripts/CharacterMotor.cs'],
      toolEvents: [],
      createdAt: now,
    });
    v1Db.setSetting('active_gemini_model', 'gemini-2.5-pro');
    const v1Handle = v1Db;
    v1Db = null;
    v1Handle.close();

    // Step 2: Re-open the same DB file with v1.1.0 migrations (001 + 002)
    v11Db = new WorkspaceDatabase(dbPath, MIGRATIONS_DIR);

    // Verify 100% of v1.0.0 data survived intact
    assert.equal(v11Db.listProjects().length, 1);
    assert.equal(v11Db.getProject('proj_v1_user')?.name, 'ChronoStride Legacy');
    assert.equal(v11Db.listConversations('proj_v1_user').length, 1);
    assert.equal(v11Db.listMessages('conv_v1')[0]?.content, 'Analyze CharacterMotor.cs');
    assert.equal(v11Db.getSetting('active_gemini_model'), 'gemini-2.5-pro');

    // Verify new Migration 002 team tables work on the upgraded database with clean project-scoped seeding
    const teamService = new TeamCollaborationService(v11Db);
    const snap = teamService.getOrInitWorkspace('proj_v1_user');
    assert.equal(snap.team.projectId, 'proj_v1_user');
    assert.equal(snap.team.name, 'ChronoStride Legacy Team');
    assert.equal(snap.team.hostedRepoUrl, '');
    assert.equal(snap.team.defaultBranch, 'main');
    assert.equal(snap.members.length, 1);
    assert.equal(snap.members[0].role, 'owner');
    assert.equal(snap.knowledge.length, 0);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const closeFn of [
      () => {
        if (v11Db) {
          const handle = v11Db;
          v11Db = null;
          handle.close();
        }
      },
      () => {
        if (v1Db) {
          const handle = v1Db;
          v1Db = null;
          handle.close();
        }
      },
    ]) {
      try {
        closeFn();
      } catch (err) {
        cleanupErrors.push(err);
      }
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (err) {
      cleanupErrors.push(err);
    }
    if (cleanupErrors.length > 0) {
      if (testError) {
        throw new AggregateError(
          [testError, ...cleanupErrors],
          `Test failed and cleanup failed: ${testError instanceof Error ? testError.message : String(testError)} | ${cleanupErrors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ')}`,
        );
      }
      throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Cleanup failed');
    }
  }
});

test('detectCollaborationConflicts flags medium source overlap, high scene/prefab overlap, and ignores offline or self', () => {
  assert.equal(isEngineLockSensitiveAsset('Assets/Scenes/PrototypeGym.unity'), true);
  assert.equal(isEngineLockSensitiveAsset('Assets/Prefabs/PlayerRig.prefab'), true);
  assert.equal(isEngineLockSensitiveAsset('Assets/Scripts/CharacterMotor.cs'), false);

  const now = new Date().toISOString();
  const baseMember = (overrides: Partial<TeamMember>): TeamMember => ({
    id: 'm1',
    teamId: 't1',
    displayName: 'Alex',
    email: 'alex@studio.dev',
    role: 'owner',
    specialty: 'Gameplay',
    agentName: 'Alex-CLI',
    agentModel: 'gemini-2.5-pro',
    agentStatus: 'proposing',
    activeBranch: 'main',
    activeTask: '',
    claimedFiles: [],
    lastSeenAt: now,
    createdAt: now,
    ...overrides,
  });

  const members: TeamMember[] = [
    baseMember({ id: 'm1', displayName: 'Alex', agentName: 'Alex-CLI', claimedFiles: ['Assets/Scripts/Motor.cs', 'Assets/Scenes/Level1.unity'] }),
    baseMember({ id: 'm2', displayName: 'Maya', agentName: 'Maya-CLI', claimedFiles: ['Assets/Scripts/Motor.cs', 'Assets/Scenes/Level1.unity'] }),
    baseMember({ id: 'm3', displayName: 'OfflineDev', agentName: 'Off-CLI', agentStatus: 'offline', claimedFiles: ['Assets/Scripts/OnlyOffline.cs'] }),
  ];

  // Self pending proposal on m1's own claimed file should NOT add duplicate false alarm; Maya's overlap still triggers
  const warnings = detectCollaborationConflicts({
    members,
    pendingApprovalPaths: ['Assets/Scripts/OnlyOffline.cs'],
    activeMemberId: 'm1',
  });

  assert.equal(warnings.length, 2);
  // High-risk scene asset must sort first
  assert.equal(warnings[0].relativePath, 'Assets/Scenes/Level1.unity');
  assert.equal(warnings[0].riskLevel, 'high');
  assert.equal(warnings[0].isEngineBinaryOrScene, true);
  assert.equal(warnings[1].relativePath, 'Assets/Scripts/Motor.cs');
  assert.equal(warnings[1].riskLevel, 'medium');

  // Self-only claim + self pending proposal must yield zero conflicts
  const soloWarnings = detectCollaborationConflicts({
    members: [members[0]],
    pendingApprovalPaths: ['Assets/Scripts/Motor.cs'],
    activeMemberId: 'm1',
  });
  assert.equal(soloWarnings.length, 0);
});

test('selectSharedKnowledgeForPrompt and buildProjectContextPreamble stay backward-compatible and inject pinned team context', () => {
  const now = new Date().toISOString();
  const project: Project = {
    id: 'proj_1',
    name: 'ChronoStride',
    rootPath: 'C:\\Dev\\ChronoStride',
    engineType: 'unity',
    engineVersion: '6000.0.28f1',
    gitInitialized: true,
    gitBranch: 'main',
    lastAccessedAt: now,
    createdAt: now,
  };

  // Backward-compatible call without team args
  const legacyCtx = buildProjectContextPreamble({
    project,
    userPrompt: 'Refactor jump height',
    explicitFiles: [{ relativePath: 'Assets/Scripts/Motor.cs', content: 'public class Motor {}' }],
    candidateFiles: [],
    recentTaskSummaries: [],
  });
  assert.ok(legacyCtx.preamble.includes('ChronoStride'));
  assert.ok(!legacyCtx.preamble.includes('Team Shared Project Intelligence:'));

  const entries: SharedKnowledgeEntry[] = [
    {
      id: 'k1',
      teamId: 't1',
      projectId: 'proj_1',
      category: 'architecture',
      title: 'Use ScriptableObject tuning',
      content: 'Never hardcode acceleration curves.',
      tags: ['movement'],
      relatedFiles: ['Assets/Scripts/Motor.cs'],
      authorMemberId: 'm1',
      authorName: 'Alex',
      sourceOrigin: 'human',
      pinned: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'k2',
      teamId: 't1',
      projectId: 'proj_1',
      category: 'known_issue',
      title: 'Unrelated shader cache note',
      content: 'Clear shader cache on DX12.',
      tags: ['dx12'],
      relatedFiles: [],
      authorMemberId: 'm1',
      authorName: 'Alex',
      sourceOrigin: 'human',
      pinned: false,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const selected = selectSharedKnowledgeForPrompt(entries, 'Tune motor speed', ['Assets/Scripts/Motor.cs'], 5);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].id, 'k1');

  const teamCtx = buildProjectContextPreamble({
    project,
    userPrompt: 'Tune motor speed',
    explicitFiles: [{ relativePath: 'Assets/Scripts/Motor.cs', content: 'public class Motor {}' }],
    candidateFiles: [],
    recentTaskSummaries: [],
    sharedKnowledge: selected,
    teamFileClaims: [{ relativePath: 'Assets/Scenes/Gym.unity', memberName: 'Maya', agentName: 'Maya-CLI' }],
  });
  assert.ok(teamCtx.preamble.includes('Team Shared Project Intelligence:'));
  assert.ok(teamCtx.preamble.includes('Use ScriptableObject tuning'));
  assert.ok(teamCtx.preamble.includes('Active Teammate File Claims'));
  assert.ok(teamCtx.preamble.includes('Assets/Scenes/Gym.unity'));
});

test('TeamCollaborationService enforces RBAC roles, claims, knowledge pinning, hosting updates, and sync conflict recording', async () => {
  let db: WorkspaceDatabase | null = null;
  let testError: unknown = null;
  try {
    db = new WorkspaceDatabase(':memory:', MIGRATIONS_DIR);
    const svc = new TeamCollaborationService(db);
    const initial = svc.getOrInitWorkspace('proj_test_team', {
      projectName: 'Test Studio Project',
      engineType: 'unity',
      defaultBranch: 'main',
    });
    const owner = initial.members.find((m) => m.role === 'owner')!;
    assert.ok(owner);
    assert.equal(initial.team.hostedRepoUrl, '');
    assert.equal(initial.members.length, 1);

    // Owner invites a developer and claims CharacterMotor.cs for conflict testing
    const withDev = svc.addMember({
      teamId: initial.team.id,
      actorMemberId: owner.id,
      displayName: 'Devon Brooks',
      email: 'devon@teststudio.local',
      role: 'developer',
      specialty: 'Gameplay',
      agentName: 'Devon-CLI',
      agentModel: 'gemini-3.8-flash',
    });
    const dev = withDev.members.find((m) => m.role === 'developer')!;
    assert.ok(dev);
    svc.setFileClaim({
      teamId: initial.team.id,
      memberId: owner.id,
      relativePath: 'Assets/Scripts/Movement/CharacterMotor.cs',
      action: 'claim',
    });

    // Developer cannot add a member or change hosting config
    assert.throws(() => {
      svc.addMember({
        teamId: initial.team.id,
        actorMemberId: dev.id,
        displayName: 'Unauthorized Invite',
        email: 'blocked@studio.dev',
        role: 'developer',
        specialty: 'Audio',
        agentName: 'Blocked-CLI',
        agentModel: 'gemini-2.5-flash',
      });
    }, /Only team Owners or Leads/);

    await assert.rejects(
      () =>
        svc.updateTeamHosting({
          teamId: initial.team.id,
          actorMemberId: dev.id,
          hostedRepoUrl: 'https://github.com/studio/hacked.git',
          defaultBranch: 'main',
          syncHubUrl: '',
          autoSyncEnabled: true,
          requireLockForSceneAssets: true,
        }),
      /Only team Owners or Leads/,
    );

    // Owner adds a new developer + independent Gemini CLI agent
    const afterAdd = svc.addMember({
      teamId: initial.team.id,
      actorMemberId: owner.id,
      displayName: 'Jordan Vance',
      email: 'jordan@chronostride.studio',
      role: 'developer',
      specialty: 'Combat AI',
      agentName: 'Jordan-Gemini-CLI',
      agentModel: 'gemini-2.5-pro',
      activeBranch: 'feat/combat-ai',
    });
    const jordan = afterAdd.members.find((m) => m.email === 'jordan@chronostride.studio')!;
    assert.ok(jordan);

    // Jordan claims CharacterMotor.cs (already claimed by owner) -> triggers overlap warning
    const afterOverlap = svc.setFileClaim({
      teamId: initial.team.id,
      memberId: jordan.id,
      relativePath: 'Assets/Scripts/Movement/CharacterMotor.cs',
      action: 'claim',
    });
    assert.ok(
      afterOverlap.conflicts.some((c) => c.relativePath === 'Assets/Scripts/Movement/CharacterMotor.cs'),
      'Expected conflict warning on shared CharacterMotor.cs claim',
    );

    // Sync records conflict status
    const afterSync = await svc.runSync({
      teamId: initial.team.id,
      projectId: 'proj_test_team',
      memberId: owner.id,
      direction: 'conflict_check',
      note: 'Pre-merge overlap scan',
    });
    assert.equal(afterSync.syncEvents[0].status, 'conflict');
    assert.ok(afterSync.syncEvents[0].conflictFiles.includes('Assets/Scripts/Movement/CharacterMotor.cs'));

    // Release claim resolves conflict
    const afterRelease = svc.setFileClaim({
      teamId: initial.team.id,
      memberId: jordan.id,
      relativePath: 'Assets/Scripts/Movement/CharacterMotor.cs',
      action: 'release',
    });
    assert.equal(afterRelease.conflicts.length, 0);

    // Publish, pin/unpin, and delete shared knowledge
    const afterKnow = svc.createSharedKnowledge({
      teamId: initial.team.id,
      projectId: 'proj_test_team',
      actorMemberId: jordan.id,
      category: 'agent_decision',
      title: 'Use Unity Job System for enemy pathing',
      content: 'Avoid main-thread spikes by scheduling A* queries as IJobParallelFor batches.',
      tags: ['ai', 'jobs'],
      relatedFiles: ['Assets/Scripts/Movement/CharacterMotor.cs'],
      sourceOrigin: 'agent',
      pinned: false,
    });
    const createdEntry = afterKnow.knowledge.find((k) => k.title.includes('Job System'))!;
    assert.ok(createdEntry);
    assert.equal(createdEntry.pinned, false);

    const afterPin = svc.togglePinKnowledge(initial.team.id, createdEntry.id, owner.id);
    assert.equal(afterPin.knowledge.find((k) => k.id === createdEntry.id)?.pinned, true);

    const afterDel = svc.deleteSharedKnowledge(initial.team.id, createdEntry.id, jordan.id);
    assert.equal(afterDel.knowledge.some((k) => k.id === createdEntry.id), false);

    // Owner cannot be removed, non-owner can be removed
    assert.throws(() => svc.removeMember(initial.team.id, owner.id, owner.id), /Cannot remove the workspace Owner/);
    const afterRemove = svc.removeMember(initial.team.id, jordan.id, owner.id);
    assert.equal(afterRemove.members.some((m) => m.id === jordan.id), false);
  } catch (err) {
    testError = err;
    throw err;
  } finally {
    if (db) {
      const handle = db;
      db = null;
      try {
        handle.close();
      } catch (closeErr) {
        if (testError) {
          throw new AggregateError(
            [testError, closeErr],
            `Test failed and cleanup failed: ${testError instanceof Error ? testError.message : String(testError)} | ${closeErr instanceof Error ? closeErr.message : String(closeErr)}`,
          );
        }
        throw closeErr;
      }
    }
  }
});
