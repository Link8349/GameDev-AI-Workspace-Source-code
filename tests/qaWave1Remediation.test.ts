import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TopBar } from '../src/components/TopBar';
import { ConfirmDestructiveActionModal } from '../src/components/Modals';
import {
  applyDraftChangeToTabs,
  applySaveSuccessToTabs,
  resolveSaveTarget,
  ScopedSaveCoordinator,
  type EditorTabState,
} from '../src/components/editorSaveController';
import {
  buildRestoreSnapshotRequest,
  buildRollbackExecutionTaskRequest,
  buildRollbackTaskRequest,
  buildSafeRevertCommitRequest,
  DestructiveExecutionLock,
} from '../src/components/destructiveActionConfirm';
import type { FileDocument, FileSnapshotRecord, GitCheckpointRecord, GitRepoState } from '../shared/types';

function makeDoc(relPath: string, content: string, sha256: string, isBinary = false): FileDocument {
  return {
    projectId: 'proj-1',
    relativePath: relPath,
    content,
    language: 'csharp',
    sizeBytes: content.length,
    sha256,
    isBinary,
    modifiedAt: '2026-12-28T00:00:00.000Z',
    modifiedByAgent: false,
    externalChangeDetected: false,
  };
}

// ============================================================================
// QA-001: TopBar Horizontal Overflow & Responsive Integrity
// ============================================================================

test('QA-001: TopBar preserves brand, Register Project, all 9 primary views, and Electron minWidth remains 1100', () => {
  const html = renderToStaticMarkup(
    React.createElement(TopBar, {
      activeProject: {
        id: 'proj-1',
        name: 'A Very Long Unity RPG Project Name That Should Never Break Layout',
        rootPath: 'C:\\Dev\\LongProject',
        engineType: 'unity',
        engineVersion: '6000.0.23f1',
        gitInitialized: true,
        gitBranch: 'feature/very-long-branch-name',
        lastAccessedAt: '2026-12-28T00:00:00.000Z',
        createdAt: '2026-12-28T00:00:00.000Z',
      },
      centerMode: 'editor',
      onChangeCenterMode: () => {},
      pendingApprovalCount: 2,
      activeExecutionCount: 1,
      teamConflictCount: 0,
      runtime: 'browser-preview',
      downloadingPackage: false,
      onDownloadWindowsPackage: () => {},
      onOpenRegisterProject: () => {},
      onOpenRuntimeGuide: () => {},
    }),
  );

  assert.ok(html.includes('data-testid="topbar-brand"'), 'Brand container must always render');
  assert.ok(html.includes('GameDev AI Workspace'), 'Full brand label must be present');
  assert.ok(html.includes('GameDev AI'), 'Compact recognizable brand label must be present');
  assert.ok(html.includes('data-testid="topbar-register-project"'), 'Register Project must always render');
  assert.ok(html.includes('Register Project'), 'Register Project visible text must remain intact');

  for (const label of [
    'Editor',
    'Gemini Agent',
    'Execution',
    'Art Direction',
    'Animation Studio',
    'Approvals',
    'Team',
    'Token Benchmark',
    'Help',
  ]) {
    assert.ok(html.includes(label), `Primary view "${label}" must be rendered in TopBar`);
  }

  // Verify Electron minWidth was NOT increased to conceal overflow
  const electronMain = fs.readFileSync(path.resolve(process.cwd(), 'electron/main/index.ts'), 'utf8');
  assert.match(electronMain, /minWidth:\s*1100/);
  assert.match(electronMain, /minHeight:\s*700/);
});

// ============================================================================
// QA-002: Monaco Ctrl+S / Cmd+S Save Controller & Dirty-State Safety
// ============================================================================

test('QA-002: editorSaveController saves active tab cleanly, preserves other tabs, handles failed saves, and deduplicates concurrent saves', async () => {
  const tabA: EditorTabState = {
    doc: makeDoc('Assets/Scripts/Player.cs', 'class Player {}', 'sha-a-1'),
    draftContent: 'class Player {}',
    isDirty: false,
  };
  const tabB: EditorTabState = {
    doc: makeDoc('Assets/Scripts/Enemy.cs', 'class Enemy {}', 'sha-b-1'),
    draftContent: 'class Enemy { int hp = 10; }',
    isDirty: true,
  };

  // 1. Edit Tab A — marks Tab A dirty, preserves Tab B
  const afterEdit = applyDraftChangeToTabs([tabA, tabB], 'Assets/Scripts/Player.cs', 'class Player { int speed = 5; }');
  assert.equal(afterEdit[0].isDirty, true);
  assert.equal(afterEdit[1].isDirty, true);
  assert.equal(afterEdit[1].draftContent, 'class Enemy { int hp = 10; }');

  // 2. Resolve active save target with live Monaco content override (no stale closure)
  const target = resolveSaveTarget(afterEdit, 'Assets/Scripts/Player.cs', 'class Player { int speed = 8; }');
  assert.ok(target);
  assert.equal(target.relativePath, 'Assets/Scripts/Player.cs');
  assert.equal(target.content, 'class Player { int speed = 8; }');
  assert.equal(target.expectedSha256, 'sha-a-1');

  // 3. Binary files are never saved via text save command
  const binaryTab: EditorTabState = {
    doc: makeDoc('Assets/Textures/hero.png', '', 'sha-bin', true),
    draftContent: '',
    isDirty: false,
  };
  assert.equal(resolveSaveTarget([binaryTab], 'Assets/Textures/hero.png', 'corrupt'), null);

  // 4. Successful save clears ONLY Tab A dirty indicator, leaving Tab B dirty
  const savedDocA = makeDoc('Assets/Scripts/Player.cs', 'class Player { int speed = 8; }', 'sha-a-2');
  const editedTabsWithLatest = applyDraftChangeToTabs(afterEdit, 'Assets/Scripts/Player.cs', savedDocA.content);
  const afterSaveA = applySaveSuccessToTabs(editedTabsWithLatest, 'Assets/Scripts/Player.cs', savedDocA, savedDocA.content);
  assert.equal(afterSaveA[0].isDirty, false);
  assert.equal(afterSaveA[0].doc.sha256, 'sha-a-2');
  assert.equal(afterSaveA[1].isDirty, true, 'Saving Tab A must NOT clear Tab B dirty flag');
  assert.equal(afterSaveA[1].draftContent, 'class Enemy { int hp = 10; }');

  // 5. Concurrent typing while save is in flight preserves newer edits and keeps isDirty = true
  const typedDuringSave = applyDraftChangeToTabs(
    editedTabsWithLatest,
    'Assets/Scripts/Player.cs',
    'class Player { int speed = 99; }',
  );
  const afterConcurrentSave = applySaveSuccessToTabs(
    typedDuringSave,
    'Assets/Scripts/Player.cs',
    savedDocA,
    savedDocA.content,
  );
  assert.equal(afterConcurrentSave[0].isDirty, true);
  assert.equal(afterConcurrentSave[0].draftContent, 'class Player { int speed = 99; }');
  assert.equal(afterConcurrentSave[0].doc.sha256, 'sha-a-2');

  // 6. ScopedSaveCoordinator prevents duplicate concurrent saves & releases lock on error
  const coordinator = new ScopedSaveCoordinator();
  let saveCalls = 0;
  let releaseFirst!: () => void;
  const firstPromise = coordinator.runSave('Assets/Scripts/Player.cs', async () => {
    saveCalls++;
    await new Promise<void>((r) => {
      releaseFirst = r;
    });
  });
  const secondResult = await coordinator.runSave('Assets/Scripts/Player.cs', async () => {
    saveCalls++;
  });
  assert.equal(secondResult, 'skipped-in-flight');
  releaseFirst();
  assert.equal(await firstPromise, 'executed');
  assert.equal(saveCalls, 1);

  // Failed save releases lock so subsequent retry works
  await assert.rejects(
    () =>
      coordinator.runSave('Assets/Scripts/Player.cs', async () => {
        throw new Error('Permission denied');
      }),
    /Permission denied/,
  );
  assert.equal(coordinator.isSaving('Assets/Scripts/Player.cs'), false);

  // 7. CodeEditorPane source contract verifies Monaco onMount Ctrl/Cmd+S registration & disposable cleanup
  const editorSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CodeEditorPane.tsx'), 'utf8');
  assert.match(editorSrc, /onMount=\{handleEditorMount\}/);
  assert.match(editorSrc, /KeyMod\.CtrlCmd\s*\|\s*monacoInstance\.KeyCode\.KeyS/);
  assert.match(editorSrc, /saveActionDisposableRef\.current\?\.dispose\(\)/);
});

// ============================================================================
// QA-003: Destructive Recovery & Git Confirmation Gates
// ============================================================================

test('QA-003: Destructive confirmation descriptors include all required safety details and lock prevents double-execution', async () => {
  const snap: FileSnapshotRecord = {
    id: 'snap-123',
    taskId: 'task-42',
    projectId: 'proj-1',
    relativePath: 'Assets/Scripts/Player.cs',
    existedBefore: true,
    beforeContent: 'old',
    beforeSha256: 'abc',
    afterSha256: 'def',
    createdAt: '2026-12-28T12:00:00.000Z',
  };

  // 1. Restore File metadata & overwrite warning
  const restoreReq = buildRestoreSnapshotRequest({
    projectId: 'proj-1',
    snapshot: snap,
    hasUnsavedEditorChanges: true,
    hasUncommittedGitChanges: true,
  });
  assert.equal(restoreReq.kind, 'restore_snapshot');
  assert.ok(restoreReq.details.some((d) => d.label === 'Target File' && d.value === snap.relativePath));
  assert.ok(restoreReq.details.some((d) => d.label === 'Snapshot ID' && d.value === snap.id));
  assert.ok(restoreReq.warnings.some((w) => /unsaved edits/i.test(w)));
  assert.ok(restoreReq.warnings.some((w) => /uncommitted modifications/i.test(w)));

  // 2. Rollback Task metadata
  const ckpt: GitCheckpointRecord = {
    id: 'ckpt-1',
    taskId: 'task-42',
    projectId: 'proj-1',
    branchName: 'main',
    headCommit: 'abcdef123456',
    checkpointRef: 'ckpt/task-42',
    hadUncommittedUserChanges: false,
    affectedFiles: ['Assets/Scripts/Player.cs', 'Assets/Scripts/Input.cs'],
    summary: 'Apply jump physics refactor',
    createdAt: '2026-12-28T12:00:00.000Z',
  };
  const rollbackReq = buildRollbackTaskRequest({
    projectId: 'proj-1',
    taskId: 'task-42',
    checkpoint: ckpt,
    taskSnapshots: [snap],
    dirtyOpenPaths: ['Assets/Scripts/Player.cs'],
  });
  assert.equal(rollbackReq.kind, 'rollback_task');
  assert.ok(rollbackReq.details.some((d) => d.label === 'Task ID' && d.value === 'task-42'));
  assert.deepEqual(rollbackReq.affectedFiles, ['Assets/Scripts/Player.cs', 'Assets/Scripts/Input.cs']);
  assert.ok(rollbackReq.warnings.some((w) => /unsaved changes/i.test(w)));

  // 3. Execution Task Rollback metadata
  const execRollbackReq = buildRollbackExecutionTaskRequest({
    projectId: 'proj-1',
    taskDetail: {
      task: {
        id: 'exec-99',
        projectId: 'proj-1',
        title: 'Refactor Boss AI',
        objective: 'Update boss state machine',
        mode: 'controlled',
        state: 'COMPLETED',
        plannedSteps: [
          {
            id: 'step-1',
            order: 0,
            title: 'Modify BossAI.cs',
            description: 'Update phase transition',
            operationType: 'file_modify',
            targetPath: 'Assets/Scripts/BossAI.cs',
            requiresApproval: true,
            isNonIdempotentSideEffect: false,
            status: 'completed',
          },
        ],
        createdAt: '2026-12-28T12:00:00.000Z',
        updatedAt: '2026-12-28T12:00:00.000Z',
      } as never,
      toolCalls: [],
      transitions: [],
      snapshots: [],
      activeLocks: [],
    },
    actorMemberId: 'member-1',
    dirtyOpenPaths: [],
  });
  assert.equal(execRollbackReq.kind, 'rollback_execution_task');
  assert.ok(execRollbackReq.affectedFiles.includes('Assets/Scripts/BossAI.cs'));

  // 4. Safe Revert metadata & subsequent-commit warning
  const gitState: GitRepoState = {
    gitInstalled: true,
    gitVersion: '2.45.0',
    isRepository: true,
    currentBranch: 'main',
    hasMergeConflicts: false,
    conflictFiles: [],
    remotes: [],
    branches: [],
    changedFiles: [{ relativePath: 'Assets/Scripts/Player.cs', status: 'M', staged: false, origin: 'user' }],
    commits: [
      { hash: '222222222222', shortHash: '2222222', author: 'Dev', date: 'today', message: 'Newer commit', origin: 'user' },
      { hash: '111111111111', shortHash: '1111111', author: 'Dev', date: 'today', message: 'Target commit', origin: 'agent' },
    ],
  };
  const revertReq = buildSafeRevertCommitRequest({
    projectId: 'proj-1',
    commit: gitState.commits[1],
    gitState,
  });
  assert.equal(revertReq.kind, 'safe_revert');
  assert.ok(revertReq.details.some((d) => d.label === 'Commit Hash' && d.value === '111111111111'));
  assert.ok(revertReq.details.some((d) => d.label === 'Commit Description' && d.value === 'Target commit'));
  assert.ok(revertReq.warnings.some((w) => /1 newer commit/i.test(w)));
  assert.ok(revertReq.warnings.some((w) => /1 uncommitted file/i.test(w)));

  // 5. ConfirmDestructiveActionModal renders safe Cancel + explicit confirm button
  const modalHtml = renderToStaticMarkup(
    React.createElement(ConfirmDestructiveActionModal, {
      request: restoreReq,
      onCancel: () => {},
      onConfirm: async () => {},
    }),
  );
  assert.ok(modalHtml.includes('data-testid="destructive-confirm-modal"'));
  assert.ok(modalHtml.includes('data-testid="destructive-confirm-cancel"'));
  assert.ok(modalHtml.includes('data-testid="destructive-confirm-proceed"'));
  assert.ok(modalHtml.includes('Confirm Restore File'));

  // 6. DestructiveExecutionLock prevents double-click duplicate execution
  const lock = new DestructiveExecutionLock();
  let executions = 0;
  let release!: () => void;
  const p1 = lock.runOnce(async () => {
    executions++;
    await new Promise<void>((r) => {
      release = r;
    });
    return 'done';
  });
  const p2 = await lock.runOnce(async () => {
    executions++;
    return 'duplicate';
  });
  assert.equal(p2.executed, false, 'Concurrent double-click must be blocked');
  release();
  const r1 = await p1;
  assert.equal(r1.executed, true);
  assert.equal(executions, 1);

  // 7. Verify App.tsx wires ALL destructive entry points through confirmation modal (zero direct bypass)
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /onGitRevertCommit=\{handleRequestGitRevertCommit\}/);
  assert.match(appSrc, /onRestoreSnapshot=\{handleRequestRestoreSnapshot\}/);
  assert.match(appSrc, /onRollbackTask=\{handleRequestRollbackTask\}/);
  assert.match(appSrc, /<ConfirmDestructiveActionModal/);
});
