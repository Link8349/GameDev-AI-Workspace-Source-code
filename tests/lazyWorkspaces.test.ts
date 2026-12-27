import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ComponentType } from 'react';
import {
  LAZY_WORKSPACE_CONTROLLERS,
  LAZY_WORKSPACE_LABELS,
  type LazyWorkspaceId,
} from '../src/components/lazyWorkspaces.ts';

function extractLazyLoader(lazyComp: unknown): () => Promise<{ default: ComponentType<Record<string, unknown>> }> {
  const payload = (lazyComp as {
    _payload?: { _result?: () => Promise<{ default: ComponentType<Record<string, unknown>> }> };
  })._payload;
  assert.ok(payload && typeof payload._result === 'function', 'Expected React.lazy payload loader function');
  return payload._result;
}

const EXPECTED_LAZY_IDS: LazyWorkspaceId[] = [
  'animation_studio',
  'art_direction',
  'execution',
  'team',
  'token_benchmark',
  'help',
];

test('Unit 2: registers exactly the six authorized lazy workspaces with cached singleton controllers', () => {
  const actualIds = Object.keys(LAZY_WORKSPACE_CONTROLLERS).sort();
  assert.deepEqual(actualIds, [...EXPECTED_LAZY_IDS].sort());
  assert.deepEqual(Object.keys(LAZY_WORKSPACE_LABELS).sort(), [...EXPECTED_LAZY_IDS].sort());

  for (const id of EXPECTED_LAZY_IDS) {
    const ctrl = LAZY_WORKSPACE_CONTROLLERS[id];
    assert.equal(ctrl.workspaceId, id);
    const c1 = ctrl.getComponent();
    const c2 = ctrl.getComponent();
    // Repeated access without retry() reuses the same cached React.lazy component
    assert.equal(c1, c2);
  }
});

test('Unit 2: each of the six lazy workspace dynamic imports resolves to a valid component default export', async () => {
  for (const id of EXPECTED_LAZY_IDS) {
    const ctrl = LAZY_WORKSPACE_CONTROLLERS[id];
    const loader = extractLazyLoader(ctrl.getComponent());
    const mod = await loader();
    assert.equal(typeof mod.default, 'function', `Expected function component default export for ${id}`);
    assert.equal(ctrl.getState().isRejected, false);
  }
});

test('Unit 2: App.tsx keeps shell, AgentWorkspace, refreshProjectState, and SSE eager while wrapping all 6 lazy views in ErrorBoundary + Suspense', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');

  // Eager shell & AgentWorkspace preserved
  assert.match(appSrc, /import\s+\{\s*AgentWorkspace\s*\}\s+from\s+'\.\/components\/AgentWorkspace'/);
  assert.match(appSrc, /import\s+\{\s*TopBar/);
  assert.match(appSrc, /import\s+\{\s*LeftSidebar/);
  assert.match(appSrc, /import\s+\{\s*RightInspector/);
  assert.match(appSrc, /import\s+\{\s*BottomPanel/);
  assert.match(appSrc, /import\s+\{\s*CodeEditorPane/);
  assert.match(appSrc, /new EventSource\('\/api\/team\/stream'\)/);
  assert.match(appSrc, /const refreshProjectState = useCallback\(/);

  // None of the 6 heavy workspaces may be value-imported statically in App.tsx
  for (const name of [
    'AnimationStudioWorkspace',
    'ArtDirectionWorkspace',
    'ExecutionWorkspace',
    'TeamWorkspace',
    'TokenBenchmarkWorkspace',
    'HelpDocumentationWorkspace',
  ]) {
    assert.doesNotMatch(
      appSrc,
      new RegExp(`import\\s+\\{[^}]*\\b${name}\\b[^}]*\\}\\s+from`),
      `${name} must not be statically value-imported in App.tsx`,
    );
  }

  // All 6 use WorkspaceErrorBoundary + Suspense + retry handler
  const boundaryMatches = appSrc.match(/<WorkspaceErrorBoundary\b/g) ?? [];
  const suspenseMatches = appSrc.match(/<Suspense\b/g) ?? [];
  assert.equal(boundaryMatches.length, 6);
  assert.equal(suspenseMatches.length, 6);
  assert.match(appSrc, /handleRetryLazyWorkspace/);
  assert.match(appSrc, /resetKey=\{activeProjectId\}/);

  // No external CDN URLs introduced in lazyWorkspaces.ts
  const lazySrc = fs.readFileSync(path.resolve('src/components/lazyWorkspaces.ts'), 'utf8');
  assert.doesNotMatch(lazySrc, /https?:\/\//i);
  assert.doesNotMatch(lazySrc, /cdn|unpkg|jsdelivr/i);
});

test('Unit 2: retry() advances generation only on the targeted workspace without affecting sibling workspaces', () => {
  const execCtrl = LAZY_WORKSPACE_CONTROLLERS.execution;
  const teamCtrl = LAZY_WORKSPACE_CONTROLLERS.team;
  const execGenBefore = execCtrl.getGeneration();
  const teamGenBefore = teamCtrl.getGeneration();
  const execCompBefore = execCtrl.getComponent();
  const teamCompBefore = teamCtrl.getComponent();

  const nextExecGen = execCtrl.retry();
  assert.equal(nextExecGen, execGenBefore + 1);
  assert.notEqual(execCtrl.getComponent(), execCompBefore);
  // Sibling workspace stays completely untouched and cached
  assert.equal(teamCtrl.getGeneration(), teamGenBefore);
  assert.equal(teamCtrl.getComponent(), teamCompBefore);
});
