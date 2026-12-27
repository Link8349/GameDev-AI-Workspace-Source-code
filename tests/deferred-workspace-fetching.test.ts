import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DeferredWorkspaceCacheController,
  ProjectTransitionGuard,
  SelfMutationEchoTracker,
  planReconnectReconciliation,
  planScopedRefresh,
  planTeamUpdateAction,
} from '../src/hooks/useDeferredWorkspaceCache';
import type {
  AnimationStudioWorkspaceSnapshot,
  ArtDirectionWorkspaceSnapshot,
  OrcaDiagnosticsReport,
} from '../shared/types';
import type { TokenEfficiencyWorkspaceSnapshot } from '../shared/tokenTypes';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeArtSnap(projectId: string, version = 1): ArtDirectionWorkspaceSnapshot {
  return {
    projectId,
    artBible: { id: `bible_${projectId}_v${version}`, title: `Art Bible ${projectId} v${version}` },
    contracts: [{ id: `contract_${projectId}_v${version}`, status: 'approved' }],
  } as unknown as ArtDirectionWorkspaceSnapshot;
}

function makeAnimSnap(projectId: string, version = 1): AnimationStudioWorkspaceSnapshot {
  return {
    projectId,
    assets: [{ id: `anim_${projectId}_v${version}` }],
  } as unknown as AnimationStudioWorkspaceSnapshot;
}

function makeTokenSnap(projectId: string, version = 1): TokenEfficiencyWorkspaceSnapshot {
  return {
    projectId,
    summary: { totalRequests: version },
  } as unknown as TokenEfficiencyWorkspaceSnapshot;
}

function makeOrcaDiag(version = '1.0.0'): OrcaDiagnosticsReport {
  return {
    installed: true,
    version,
    status: 'available',
  } as unknown as OrcaDiagnosticsReport;
}

// 1. Per-project cache isolation
test('1. per-project cache isolation prevents Project A data leaking into Project B', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const snapA = makeArtSnap('proj_A', 1);
  const snapB = makeArtSnap('proj_B', 2);

  await cache.ensureSlice('proj_A', 'art_direction', async () => snapA);
  await cache.ensureSlice('proj_B', 'art_direction', async () => snapB);

  assert.equal(cache.getEntry('proj_A', 'art_direction').data, snapA);
  assert.equal(cache.getEntry('proj_B', 'art_direction').data, snapB);
  assert.equal(cache.getEntry('proj_C', 'art_direction').data, null);
  assert.equal(cache.getEntry('proj_C', 'art_direction').status, 'idle');
});

// 2. Cache hit and miss behavior
test('2. cache hit and miss behavior avoids redundant fetches on repeated access', async () => {
  const cache = new DeferredWorkspaceCacheController();
  let calls = 0;
  const fetcher = async (pid: string) => {
    calls += 1;
    return makeTokenSnap(pid, calls);
  };

  const first = await cache.ensureSlice('proj_A', 'token_benchmark', fetcher);
  const second = await cache.ensureSlice('proj_A', 'token_benchmark', fetcher);

  assert.equal(calls, 1);
  assert.equal(first, second);
  const metrics = cache.getMetrics();
  assert.equal(metrics.misses, 1);
  assert.equal(metrics.hits, 1);
});

// 3. In-flight request deduplication
test('3. in-flight request deduplication shares one network request across concurrent callers', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const deferred = createDeferred<ArtDirectionWorkspaceSnapshot>();
  let calls = 0;

  const p1 = cache.ensureSlice('proj_A', 'art_direction', () => {
    calls += 1;
    return deferred.promise;
  });
  const p2 = cache.ensureSlice('proj_A', 'art_direction', () => {
    calls += 1;
    return deferred.promise;
  });

  assert.equal(calls, 1);
  assert.equal(cache.getEntry('proj_A', 'art_direction').status, 'loading');
  assert.equal(cache.getMetrics().deduped, 1);

  const snap = makeArtSnap('proj_A');
  deferred.resolve(snap);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, snap);
  assert.equal(r2, snap);
  assert.equal(cache.getEntry('proj_A', 'art_direction').status, 'loaded');
});

// 4. Animation Studio and Art Direction co-loading
test('4. Animation Studio co-loads both animation_studio and art_direction concurrently without duplicate art fetches', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const artDeferred = createDeferred<ArtDirectionWorkspaceSnapshot>();
  const animDeferred = createDeferred<AnimationStudioWorkspaceSnapshot>();
  let artCalls = 0;
  let animCalls = 0;

  const fetchers = {
    art_direction: async () => {
      artCalls += 1;
      return artDeferred.promise;
    },
    animation_studio: async () => {
      animCalls += 1;
      return animDeferred.promise;
    },
    token_benchmark: async (pid: string) => makeTokenSnap(pid),
  };

  // Start co-loading Animation Studio while also requesting Art Direction concurrently
  const coLoad = cache.ensureSlicesForWorkspace('proj_A', 'animation_studio', fetchers);
  const concurrentArt = cache.ensureSlice('proj_A', 'art_direction', fetchers.art_direction);

  assert.equal(artCalls, 1);
  assert.equal(animCalls, 1);

  // While art contracts are still loading even if animation resolves first, Animation Studio must NOT report loaded!
  animDeferred.resolve(makeAnimSnap('proj_A'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cache.getAnimationStudioUiState('proj_A').status, 'loading');

  artDeferred.resolve(makeArtSnap('proj_A'));
  await Promise.all([coLoad, concurrentArt]);

  assert.equal(cache.getAnimationStudioUiState('proj_A').status, 'loaded');
  assert.equal(artCalls, 1);
  assert.equal(animCalls, 1);
});

// 5. Failed request state
test('5. failed request transitions entry to error state and clears in-flight lock', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const res = await cache.ensureSlice('proj_A', 'art_direction', async () => {
    throw new Error('503 service unavailable');
  });

  assert.equal(res, null);
  const entry = cache.getEntry('proj_A', 'art_direction');
  assert.equal(entry.status, 'error');
  assert.match(entry.error ?? '', /503 service unavailable/);
  assert.equal(cache.isInFlight('proj_A', 'art_direction'), false);
});

// 6. User-triggered retry
test('6. user-triggered retry after failure recovers cleanly to loaded state', async () => {
  const cache = new DeferredWorkspaceCacheController();
  let attempt = 0;

  await cache.ensureSlice('proj_A', 'animation_studio', async () => {
    attempt += 1;
    throw new Error('transient network drop');
  });
  assert.equal(cache.getEntry('proj_A', 'animation_studio').status, 'error');

  const recovered = makeAnimSnap('proj_A', 2);
  const res = await cache.ensureSlice(
    'proj_A',
    'animation_studio',
    async () => {
      attempt += 1;
      return recovered;
    },
    { force: true },
  );

  assert.equal(attempt, 2);
  assert.equal(res, recovered);
  assert.equal(cache.getEntry('proj_A', 'animation_studio').status, 'loaded');
  assert.equal(cache.getEntry('proj_A', 'animation_studio').error, null);
});

// 7. Invalidation after a mutation
test('7. authoritative mutation updates slice directly and invalidation triggers fresh fetch on next access', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const v1 = makeAnimSnap('proj_A', 1);
  const v2 = makeAnimSnap('proj_A', 2);
  const v3 = makeAnimSnap('proj_A', 3);

  await cache.ensureSlice('proj_A', 'animation_studio', async () => v1);
  cache.setAuthoritativeData('proj_A', 'animation_studio', v2);
  assert.equal(cache.getEntry('proj_A', 'animation_studio').data, v2);
  assert.equal(cache.getEntry('proj_A', 'animation_studio').status, 'loaded');

  // Partial mutation -> invalidate -> next ensureSlice refetches v3
  cache.invalidate('proj_A', 'animation_studio');
  assert.equal(cache.getEntry('proj_A', 'animation_studio').status, 'stale');

  let fetchCount = 0;
  const res = await cache.ensureSlice('proj_A', 'animation_studio', async () => {
    fetchCount += 1;
    return v3;
  });
  assert.equal(fetchCount, 1);
  assert.equal(res, v3);
});

// 8. Scoped invalidation
test('8. scoped invalidation affects only targeted slice and leaves unrelated slices loaded', async () => {
  const cache = new DeferredWorkspaceCacheController();
  await cache.ensureSlice('proj_A', 'art_direction', async () => makeArtSnap('proj_A'));
  await cache.ensureSlice('proj_A', 'animation_studio', async () => makeAnimSnap('proj_A'));
  await cache.ensureSlice('proj_A', 'token_benchmark', async () => makeTokenSnap('proj_A'));

  cache.invalidate('proj_A', 'art_direction');

  assert.equal(cache.getEntry('proj_A', 'art_direction').status, 'stale');
  assert.equal(cache.getEntry('proj_A', 'animation_studio').status, 'loaded');
  assert.equal(cache.getEntry('proj_A', 'token_benchmark').status, 'loaded');
});

// 9. Project cache eviction
test('9. bounded LRU eviction drops least-recently-used idle projects and explicit project removal evicts all slices', async () => {
  const cache = new DeferredWorkspaceCacheController({ maxProjects: 2 });

  cache.setActiveProject('proj_1');
  await cache.ensureSlice('proj_1', 'art_direction', async () => makeArtSnap('proj_1'));

  cache.setActiveProject('proj_2');
  await cache.ensureSlice('proj_2', 'art_direction', async () => makeArtSnap('proj_2'));

  cache.setActiveProject('proj_3');
  await cache.ensureSlice('proj_3', 'art_direction', async () => makeArtSnap('proj_3'));

  // proj_1 should have been evicted (LRU, not active, not in-flight)
  assert.equal(cache.getEntry('proj_1', 'art_direction').status, 'idle');
  assert.equal(cache.getEntry('proj_2', 'art_direction').status, 'loaded');
  assert.equal(cache.getEntry('proj_3', 'art_direction').status, 'loaded');
  assert.equal(cache.getMetrics().evictions, 1);

  // Explicit eviction on project deletion removes all slices for proj_2
  await cache.ensureSlice('proj_2', 'token_benchmark', async () => makeTokenSnap('proj_2'));
  cache.evictProject('proj_2');
  assert.equal(cache.getEntry('proj_2', 'art_direction').status, 'idle');
  assert.equal(cache.getEntry('proj_2', 'token_benchmark').status, 'idle');
});

// 10. No eviction of active in-flight operations without safe handling
test('10. LRU eviction never evicts a project with an active in-flight request', async () => {
  const cache = new DeferredWorkspaceCacheController({ maxProjects: 2 });
  const slowP1 = createDeferred<ArtDirectionWorkspaceSnapshot>();

  cache.setActiveProject('proj_1');
  const p1Promise = cache.ensureSlice('proj_1', 'art_direction', () => slowP1.promise);

  // Switch to proj_2 and proj_3 while proj_1 is still in-flight
  cache.setActiveProject('proj_2');
  await cache.ensureSlice('proj_2', 'art_direction', async () => makeArtSnap('proj_2'));

  cache.setActiveProject('proj_3');
  await cache.ensureSlice('proj_3', 'art_direction', async () => makeArtSnap('proj_3'));

  // proj_1 must remain protected while in-flight; proj_2 (idle, non-active) is evicted instead
  assert.equal(cache.isInFlight('proj_1', 'art_direction'), true);
  assert.equal(cache.getEntry('proj_2', 'art_direction').status, 'idle');
  assert.equal(cache.getEntry('proj_3', 'art_direction').status, 'loaded');

  const snap1 = makeArtSnap('proj_1');
  slowP1.resolve(snap1);
  const res1 = await p1Promise;
  assert.equal(res1, snap1);
  assert.equal(cache.getEntry('proj_1', 'art_direction').status, 'loaded');
});

// 11. Project A -> Project B response race
test('11. Project A -> Project B response race prevents slow Project A load from overwriting Project B state', async () => {
  const guard = new ProjectTransitionGuard();
  const slowA = createDeferred<string>();
  const fastB = createDeferred<string>();
  let uiProjectData = '';

  const tokenA = guard.begin('proj_A');
  const loadA = slowA.promise.then((val) => {
    if (guard.isCurrent(tokenA)) uiProjectData = val;
  });

  const tokenB = guard.begin('proj_B');
  const loadB = fastB.promise.then((val) => {
    if (guard.isCurrent(tokenB)) uiProjectData = val;
  });

  fastB.resolve('DATA_B');
  await loadB;
  assert.equal(uiProjectData, 'DATA_B');

  slowA.resolve('STALE_DATA_A');
  await loadA;
  assert.equal(uiProjectData, 'DATA_B');
});

// 12. Project B -> Project A response race
test('12. Project B -> Project A rapid round-trip race discards stale Project B and earlier Project A responses', async () => {
  const guard = new ProjectTransitionGuard();
  const a1 = createDeferred<string>();
  const b1 = createDeferred<string>();
  const a2 = createDeferred<string>();
  let uiProjectData = '';

  const tA1 = guard.begin('proj_A');
  const pA1 = a1.promise.then((v) => {
    if (guard.isCurrent(tA1)) uiProjectData = v;
  });

  const tB1 = guard.begin('proj_B');
  const pB1 = b1.promise.then((v) => {
    if (guard.isCurrent(tB1)) uiProjectData = v;
  });

  const tA2 = guard.begin('proj_A');
  const pA2 = a2.promise.then((v) => {
    if (guard.isCurrent(tA2)) uiProjectData = v;
  });

  a2.resolve('FRESH_A2');
  await pA2;
  assert.equal(uiProjectData, 'FRESH_A2');

  b1.resolve('STALE_B1');
  a1.resolve('STALE_A1');
  await Promise.all([pB1, pA1]);
  assert.equal(uiProjectData, 'FRESH_A2');
});

// 13. Superseded per-slice response rejection
test('13. superseded per-slice response does not overwrite newer authoritative or refetched cache data', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const slowOld = createDeferred<ArtDirectionWorkspaceSnapshot>();
  const fastNew = createDeferred<ArtDirectionWorkspaceSnapshot>();

  const pOld = cache.ensureSlice('proj_A', 'art_direction', () => slowOld.promise);

  // Mid-flight invalidation + newer request
  cache.markStale('proj_A', 'art_direction');
  const pNew = cache.ensureSlice('proj_A', 'art_direction', () => fastNew.promise, { force: true });

  const newerSnap = makeArtSnap('proj_A', 2);
  fastNew.resolve(newerSnap);
  await pNew;
  assert.equal(cache.getEntry('proj_A', 'art_direction').data, newerSnap);

  // Now the superseded old request resolves later -> must be rejected!
  slowOld.resolve(makeArtSnap('proj_A', 1));
  await pOld;

  assert.equal(cache.getEntry('proj_A', 'art_direction').data, newerSnap);
  assert.equal(cache.getMetrics().supersededResponses, 1);
});

// 14. Valid unrelated concurrent requests
test('14. refreshing one slice does not cancel or discard an unrelated valid concurrent slice request', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const artDeferred = createDeferred<ArtDirectionWorkspaceSnapshot>();
  const tokenDeferred = createDeferred<TokenEfficiencyWorkspaceSnapshot>();

  const pArt = cache.ensureSlice('proj_A', 'art_direction', () => artDeferred.promise);
  const pToken = cache.ensureSlice('proj_A', 'token_benchmark', () => tokenDeferred.promise);

  // Invalidate token_benchmark ONLY; art_direction must remain unaffected!
  cache.invalidate('proj_A', 'token_benchmark');
  const artSnap = makeArtSnap('proj_A', 7);
  artDeferred.resolve(artSnap);
  await pArt;

  assert.equal(cache.getEntry('proj_A', 'art_direction').status, 'loaded');
  assert.equal(cache.getEntry('proj_A', 'art_direction').data, artSnap);

  // Superseded token response is cleanly ignored
  tokenDeferred.resolve(makeTokenSnap('proj_A', 1));
  await pToken;
  assert.equal(cache.getEntry('proj_A', 'token_benchmark').status, 'stale');
});

// 15. Stale SSE event behavior
test('15. stale SSE event marks cached slice stale and triggers refresh on next entry', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const v1 = makeTokenSnap('proj_A', 1);
  const v2 = makeTokenSnap('proj_A', 2);

  await cache.ensureSlice('proj_A', 'token_benchmark', async () => v1);

  const plan = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'token-benchmark',
    activeProjectId: 'proj_A',
    activeCenterMode: 'editor',
  });
  assert.deepEqual(plan.markStaleDeferredSlices, ['token_benchmark']);
  assert.deepEqual(plan.refreshDeferredSlices, []);

  for (const slice of plan.markStaleDeferredSlices) {
    cache.markStale('proj_A', slice);
  }
  assert.equal(cache.getEntry('proj_A', 'token_benchmark').status, 'stale');
  // Last known data remains intact until next fetch
  assert.equal(cache.getEntry('proj_A', 'token_benchmark').data, v1);

  let fetches = 0;
  const refreshed = await cache.ensureSlice('proj_A', 'token_benchmark', async () => {
    fetches += 1;
    return v2;
  });
  assert.equal(fetches, 1);
  assert.equal(refreshed, v2);
  assert.equal(cache.getEntry('proj_A', 'token_benchmark').status, 'loaded');
});

// 16. Active workspace SSE refresh
test('16. active workspace SSE event refreshes only the active deferred slice immediately', () => {
  const artPlan = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'art-direction',
    activeProjectId: 'proj_A',
    activeCenterMode: 'art_direction',
  });
  assert.deepEqual(artPlan.refreshDeferredSlices, ['art_direction']);
  assert.deepEqual(artPlan.markStaleDeferredSlices, []);
  assert.equal(artPlan.refreshTeam, false);
  assert.equal(artPlan.refreshExecution, false);

  // Also refreshes art_direction when Animation Studio is open (contract dependency!)
  const animContractPlan = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'art-direction',
    activeProjectId: 'proj_A',
    activeCenterMode: 'animation_studio',
  });
  assert.deepEqual(animContractPlan.refreshDeferredSlices, ['art_direction']);
});

// 17. Unopened workspace SSE stale marking
test('17. unopened workspace SSE event marks slice stale with zero background refreshes (including non-active projects)', () => {
  const sameProjUnopened = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'animation-studio',
    activeProjectId: 'proj_A',
    activeCenterMode: 'editor',
  });
  assert.deepEqual(sameProjUnopened.refreshDeferredSlices, []);
  assert.deepEqual(sameProjUnopened.markStaleDeferredSlices, ['animation_studio']);

  const otherProjUpdate = planTeamUpdateAction({
    eventProjectId: 'proj_B',
    eventTeamId: 'art-direction',
    activeProjectId: 'proj_A',
    activeCenterMode: 'art_direction',
  });
  assert.equal(otherProjUpdate.targetProjectId, 'proj_B');
  assert.deepEqual(otherProjUpdate.refreshDeferredSlices, []);
  assert.deepEqual(otherProjUpdate.markStaleDeferredSlices, ['art_direction']);
});

// 18. SSE reconnect reconciliation
test('18. SSE reconnect marks all deferred slices stale and reconciles only global + currently active deferred workspace', async () => {
  const cache = new DeferredWorkspaceCacheController();
  await cache.ensureSlice('proj_A', 'art_direction', async () => makeArtSnap('proj_A'));
  await cache.ensureSlice('proj_A', 'animation_studio', async () => makeAnimSnap('proj_A'));
  await cache.ensureSlice('proj_A', 'token_benchmark', async () => makeTokenSnap('proj_A'));
  await cache.ensureSlice('proj_B', 'token_benchmark', async () => makeTokenSnap('proj_B'));

  const reconnectEditor = planReconnectReconciliation('proj_A', 'editor');
  assert.equal(reconnectEditor.markAllDeferredStale, true);
  assert.equal(reconnectEditor.refreshTeam, true);
  assert.equal(reconnectEditor.refreshExecution, true);
  assert.deepEqual(reconnectEditor.refreshActiveDeferredSlices, []);

  cache.markAllProjectSlicesStale();
  assert.equal(cache.getEntry('proj_A', 'art_direction').status, 'stale');
  assert.equal(cache.getEntry('proj_A', 'animation_studio').status, 'stale');
  assert.equal(cache.getEntry('proj_A', 'token_benchmark').status, 'stale');
  assert.equal(cache.getEntry('proj_B', 'token_benchmark').status, 'stale');

  // If user is currently on Animation Studio during reconnect, refresh animation_studio + art_direction only
  const reconnectAnim = planReconnectReconciliation('proj_A', 'animation_studio');
  assert.deepEqual(reconnectAnim.refreshActiveDeferredSlices, ['animation_studio', 'art_direction']);
});

// 19. Team and execution scope separation
test('19. SSE team and execution scopes are strictly separated with no fall-through double-fetch', () => {
  const execPlan = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'execution',
    activeProjectId: 'proj_A',
    activeCenterMode: 'editor',
  });
  assert.equal(execPlan.refreshExecution, true);
  assert.equal(execPlan.refreshTeam, false);

  const teamPlan = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'team_chronostride',
    activeProjectId: 'proj_A',
    activeCenterMode: 'editor',
  });
  assert.equal(teamPlan.refreshTeam, true);
  assert.equal(teamPlan.refreshExecution, false);
});

// 20. No duplicate project-list refresh
test('20. project load and routine mutations omit duplicate listProjects() unless explicitly requested', () => {
  const bootProjectLoad = planScopedRefresh('full_project_load', { includeProjects: false });
  assert.equal(bootProjectLoad.listProjects, false);

  const explicitProjectLoad = planScopedRefresh('full_project_load', { includeProjects: true });
  assert.equal(explicitProjectLoad.listProjects, true);

  assert.equal(planScopedRefresh('file_save').listProjects, false);
  assert.equal(planScopedRefresh('structural_file_mutation').listProjects, false);
  assert.equal(planScopedRefresh('approval_applied').listProjects, false);
  assert.equal(planScopedRefresh('execution_metadata_mutation').listProjects, false);
  assert.equal(planScopedRefresh('git_commit_or_branch', { includeProjects: false }).listProjects, false);
  assert.equal(planScopedRefresh('git_commit_or_branch', { includeProjects: true }).listProjects, true);
});

// 21. Non-structural save avoiding unnecessary tree refresh
test('21. non-structural file save skips fileTree scan, open-tab readFile, and unrelated workspaces while preserving git/snapshots/activity', () => {
  const savePlan = planScopedRefresh('file_save');
  assert.equal(savePlan.fileTree, false);
  assert.equal(savePlan.openTabs, false);
  assert.equal(savePlan.listProjects, false);
  assert.equal(savePlan.conversations, false);
  assert.equal(savePlan.teamWorkspace, false);
  assert.equal(savePlan.executionWorkspace, false);
  // Preserves required safety & audit data
  assert.equal(savePlan.gitState, true);
  assert.equal(savePlan.snapshots, true);
  assert.equal(savePlan.activityLogs, true);
});

// 22. Structural file mutation refreshing the tree
test('22. structural file mutations (create/rename/delete) refresh fileTree, openTabs, git, snapshots, activity, and team claims', () => {
  const structPlan = planScopedRefresh('structural_file_mutation');
  assert.equal(structPlan.fileTree, true);
  assert.equal(structPlan.openTabs, true);
  assert.equal(structPlan.gitState, true);
  assert.equal(structPlan.snapshots, true);
  assert.equal(structPlan.activityLogs, true);
  assert.equal(structPlan.teamWorkspace, true);
  assert.equal(structPlan.listProjects, false);
});

// 23. Approval mutation preserving required Category B freshness
test('23. approval and rollback mutations preserve complete Category B freshness for safety', () => {
  const applied = planScopedRefresh('approval_applied');
  assert.equal(applied.approvalBatches, true);
  assert.equal(applied.executionWorkspace, true);
  assert.equal(applied.teamWorkspace, true);
  assert.equal(applied.fileTree, true);
  assert.equal(applied.openTabs, true);
  assert.equal(applied.gitState, true);
  assert.equal(applied.snapshots, true);
  assert.equal(applied.gitCheckpoints, true);
  assert.equal(applied.activityLogs, true);

  const rejected = planScopedRefresh('approval_rejected');
  assert.equal(rejected.approvalBatches, true);
  assert.equal(rejected.executionWorkspace, true);
  assert.equal(rejected.activityLogs, true);
  assert.equal(rejected.fileTree, false);

  const rollback = planScopedRefresh('rollback_mutation');
  assert.equal(rollback.fileTree, true);
  assert.equal(rollback.openTabs, true);
  assert.equal(rollback.snapshots, true);
  assert.equal(rollback.gitCheckpoints, true);
  assert.equal(rollback.executionWorkspace, true);
  assert.equal(rollback.approvalBatches, true);
});

// 24. Correct error/loading/loaded state transitions
test('24. idle -> loading -> error -> loading -> loaded -> stale -> loading -> loaded transitions are exact', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const seen: string[] = [];
  cache.subscribe(() => {
    seen.push(cache.getEntry('proj_A', 'art_direction').status);
  });

  assert.equal(cache.getEntry('proj_A', 'art_direction').status, 'idle');

  const d1 = createDeferred<ArtDirectionWorkspaceSnapshot>();
  const p1 = cache.ensureSlice('proj_A', 'art_direction', () => d1.promise);
  d1.reject(new Error('boom'));
  await p1;

  const d2 = createDeferred<ArtDirectionWorkspaceSnapshot>();
  const p2 = cache.ensureSlice('proj_A', 'art_direction', () => d2.promise, { force: true });
  d2.resolve(makeArtSnap('proj_A', 1));
  await p2;

  cache.markStale('proj_A', 'art_direction');

  const d3 = createDeferred<ArtDirectionWorkspaceSnapshot>();
  const p3 = cache.ensureSlice('proj_A', 'art_direction', () => d3.promise);
  d3.resolve(makeArtSnap('proj_A', 2));
  await p3;

  assert.deepEqual(seen, ['loading', 'error', 'loading', 'loaded', 'stale', 'loading', 'loaded']);
});

// 25. No stale project data displayed during switching
test('25. switching projects immediately reads target project cache entry and never leaks prior project payload', async () => {
  const cache = new DeferredWorkspaceCacheController();
  const artA = makeArtSnap('proj_A', 1);
  const animA = makeAnimSnap('proj_A', 1);

  cache.setActiveProject('proj_A');
  await cache.ensureSlice('proj_A', 'art_direction', async () => artA);
  await cache.ensureSlice('proj_A', 'animation_studio', async () => animA);

  // Switch to uncached proj_B: entry must be idle/null, NOT proj_A's data!
  cache.setActiveProject('proj_B');
  assert.equal(cache.getEntry('proj_B', 'art_direction').data, null);
  assert.equal(cache.getEntry('proj_B', 'art_direction').status, 'idle');
  assert.equal(cache.getAnimationStudioUiState('proj_B').status, 'idle');

  // Switch back to proj_A: proj_A's valid cache is preserved immediately
  cache.setActiveProject('proj_A');
  assert.equal(cache.getEntry('proj_A', 'art_direction').data, artA);
  assert.equal(cache.getEntry('proj_A', 'animation_studio').data, animA);
  assert.equal(cache.getAnimationStudioUiState('proj_A').status, 'loaded');
});

// 26. Self-mutation SSE echo suppression without losing teammate updates
test('26. self-mutation echo tracker suppresses single authoritative echo but delivers subsequent teammate events', () => {
  let fakeNow = 1000;
  const tracker = new SelfMutationEchoTracker({ ttlMs: 2000, now: () => fakeNow });

  tracker.recordAuthoritativeMutation('proj_A', 'animation-studio');

  // First immediate SSE echo -> suppressed
  const echo1 = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'animation-studio',
    activeProjectId: 'proj_A',
    activeCenterMode: 'animation_studio',
    echoTracker: tracker,
  });
  assert.equal(echo1.suppressedEcho, true);
  assert.deepEqual(echo1.refreshDeferredSlices, []);

  // Second event (e.g., teammate edit) -> NOT suppressed!
  const teammateEvent = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'animation-studio',
    activeProjectId: 'proj_A',
    activeCenterMode: 'animation_studio',
    echoTracker: tracker,
  });
  assert.equal(teammateEvent.suppressedEcho, false);
  assert.deepEqual(teammateEvent.refreshDeferredSlices, ['animation_studio']);

  // Expired echo token -> NOT suppressed!
  tracker.recordAuthoritativeMutation('proj_A', 'art-direction');
  fakeNow += 2500;
  const afterTtl = planTeamUpdateAction({
    eventProjectId: 'proj_A',
    eventTeamId: 'art-direction',
    activeProjectId: 'proj_A',
    activeCenterMode: 'art_direction',
    echoTracker: tracker,
  });
  assert.equal(afterTtl.suppressedEcho, false);
  assert.deepEqual(afterTtl.refreshDeferredSlices, ['art_direction']);
});

// 27. App-scoped Orca diagnostics lazy loading, deduplication, and manual refresh
test('27. app-scoped Orca diagnostics loads lazily, deduplicates, survives project eviction, and supports manual re-check', async () => {
  const cache = new DeferredWorkspaceCacheController({ maxProjects: 1 });
  let calls = 0;
  const d1 = createDeferred<OrcaDiagnosticsReport>();

  assert.equal(cache.getOrcaEntry().status, 'idle');

  const p1 = cache.ensureOrcaDiagnostics(() => {
    calls += 1;
    return d1.promise;
  });
  const p2 = cache.ensureOrcaDiagnostics(() => {
    calls += 1;
    return d1.promise;
  });
  assert.equal(calls, 1);

  d1.resolve(makeOrcaDiag('1.2.3'));
  await Promise.all([p1, p2]);
  assert.equal(cache.getOrcaEntry().status, 'loaded');

  // Project cache churn/eviction must NOT evict app-scoped Orca diagnostics
  await cache.ensureSlice('proj_A', 'art_direction', async () => makeArtSnap('proj_A'));
  cache.evictProject('proj_A');
  assert.equal(cache.getOrcaEntry().status, 'loaded');

  // Second visit without force -> 0 calls
  await cache.ensureOrcaDiagnostics(async () => {
    calls += 1;
    return makeOrcaDiag('9.9.9');
  });
  assert.equal(calls, 1);

  // Manual re-check with force -> calls once
  await cache.ensureOrcaDiagnostics(
    async () => {
      calls += 1;
      return makeOrcaDiag('1.3.0');
    },
    { force: true },
  );
  assert.equal(calls, 2);
  assert.equal(cache.getOrcaEntry().data?.version, '1.3.0');
});
