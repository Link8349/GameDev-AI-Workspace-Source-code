import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LOCAL_ACTOR_ID, resolveActiveActorMemberId } from '../src/utils/actorIdentity';
import { BrowserPreviewWorkspaceAdapter } from '../src/services/browserPreviewAdapter';
import { SQLITE_MIGRATION_COUNT, SQLITE_MIGRATION_RANGE_LABEL } from '../shared/migrationRegistry';

test('BUG-12: resolveActiveActorMemberId returns active member, falls back to first member, then unified DEFAULT_LOCAL_ACTOR_ID', () => {
  assert.equal(resolveActiveActorMemberId('mem_custom', [{ id: 'mem_first' }]), 'mem_custom');
  assert.equal(resolveActiveActorMemberId('   ', [{ id: 'mem_first' }]), 'mem_first');
  assert.equal(resolveActiveActorMemberId(null, [{ id: 'mem_first' }]), 'mem_first');
  assert.equal(resolveActiveActorMemberId(null, []), DEFAULT_LOCAL_ACTOR_ID);
  assert.equal(resolveActiveActorMemberId(undefined, null), 'local_developer');

  // Verify workspaces no longer hardcode inconsistent legacy fallbacks
  const animSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AnimationStudioWorkspace.tsx'), 'utf-8');
  const execSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/ExecutionWorkspace.tsx'), 'utf-8');
  const artSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/ArtDirectionWorkspace.tsx'), 'utf-8');
  assert.doesNotMatch(animSrc, /'member_owner'/);
  assert.doesNotMatch(execSrc, /'local_operator'/);
  assert.match(animSrc, /resolveActiveActorMemberId/);
  assert.match(execSrc, /resolveActiveActorMemberId/);
  assert.match(artSrc, /resolveActiveActorMemberId/);
});

test('BUG-08: BrowserPreviewWorkspaceAdapter seeded conversations and TeamService defaults align with Gemini 3.8+ models', async () => {
  const adapter = new BrowserPreviewWorkspaceAdapter(null);
  const projects = await adapter.listProjects();
  for (const project of projects) {
    const convs = await adapter.listConversations(project.id);
    for (const conv of convs) {
      assert.doesNotMatch(
        conv.model,
        /^gemini-2\.5-/,
        `Seeded conversation "${conv.title}" should not default to legacy model ${conv.model}`,
      );
    }
  }

  const teamSrc = fs.readFileSync(path.join(process.cwd(), 'backend/team/teamService.ts'), 'utf-8');
  assert.doesNotMatch(teamSrc, /agentModel:\s*'gemini-2\.5-/);
});

test('BUG-13: TokenBenchmarkWorkspace wraps Refresh in guarded handleRefresh with alert/status feedback', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/TokenBenchmarkWorkspace.tsx'), 'utf-8');
  assert.match(src, /const handleRefresh = async/);
  assert.match(src, /onClick=\{\(\) => void handleRefresh\(\)\}/);
  assert.match(src, /role=\{statusIsError \? 'alert' : 'status'\}/);
});

test('BUG-14: UnityCliPanel surfaces selectedProfileInfo missing-module warning with Prepare Module Install action', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/UnityCliPanel.tsx'), 'utf-8');
  assert.match(src, /selectedProfileInfo\?\.moduleInstalled === false/);
  assert.match(src, /Prepare Module Install/);
});

test('BUG-10: HelpDocumentationWorkspace and docs/USER_GUIDE.md stay synchronized with SQLite migration count and current behavior', () => {
  const helpSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/HelpDocumentationWorkspace.tsx'), 'utf-8');
  const guideMd = fs.readFileSync(path.join(process.cwd(), 'docs/USER_GUIDE.md'), 'utf-8');

  assert.doesNotMatch(helpSrc, /Migrations 001–012, 12 migrations/);
  assert.match(helpSrc, /SQLITE_MIGRATION_RANGE_LABEL/);
  assert.match(helpSrc, /SQLITE_MIGRATION_COUNT/);

  assert.doesNotMatch(guideMd, /Migrations 001–012, 12 migrations/);
  assert.ok(
    guideMd.includes(`${SQLITE_MIGRATION_RANGE_LABEL}, ${SQLITE_MIGRATION_COUNT} migrations`),
    `Expected docs/USER_GUIDE.md to reference "${SQLITE_MIGRATION_RANGE_LABEL}, ${SQLITE_MIGRATION_COUNT} migrations"`,
  );
  assert.match(guideMd, /localStorage/);
});
