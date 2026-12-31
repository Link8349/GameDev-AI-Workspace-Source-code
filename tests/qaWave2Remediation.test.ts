import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceDatabase } from '../backend/database/sqliteDatabase';
import { RecoveryService } from '../backend/history/recoveryService';
import {
  APP_VERSION,
  APP_VERSION_TAG,
  buildArtDirectionStatusSummary,
} from '../shared/workspaceCapabilities';
import {
  computeApprovalBatchStatus,
  deriveApprovalBatchesWithRecoveryState,
} from '../shared/approvalStateSync';
import { getExecutionModeBanner } from '../src/components/ExecutionWorkspace';
import {
  detectParagraphDirection,
  tokenizeProseWithTechnicalIsolates,
} from '../src/utils/bidiText';
import { GUIDE_SECTIONS, GUIDE_VERSION } from '../src/components/HelpDocumentationWorkspace';
import { BrowserPreviewWorkspaceAdapter } from '../src/services/browserPreviewAdapter';
import type { ApprovalBatch } from '../shared/types';

test('QA-004: Art Direction status summary accurately reflects active Animation Studio modules and cloud key gating', () => {
  const summary = buildArtDirectionStatusSummary();
  assert.doesNotMatch(summary.badgeText, /Phase 4\+/i);
  assert.match(summary.badgeText, /2D Frame/i);
  assert.match(summary.badgeText, /2D Skeletal/i);
  assert.match(summary.badgeText, /3D Character/i);
  assert.match(summary.badgeText, /VFX & Environment Planned/i);
  assert.match(summary.badgeText, /Cloud Needs Key/i);
  assert.match(summary.tooltip, /requires_credentials/i);
});

test('QA-005: Execution mode banner displays mode-accurate description separate from framework determinism notice', () => {
  const notice =
    'Strict Deterministic Mode improves reproducibility, but cannot guarantee identical LLM outputs.';

  const controlled = getExecutionModeBanner('controlled', notice);
  assert.equal(controlled.modeLabel, 'Controlled Mode');
  assert.match(controlled.modeSummary, /validated structured plan/i);
  assert.doesNotMatch(controlled.modeSummary, /Strict Deterministic/i);
  assert.equal(controlled.frameworkNotice, notice);

  const flexible = getExecutionModeBanner('flexible', notice);
  assert.equal(flexible.modeLabel, 'Flexible Mode');
  assert.match(flexible.modeSummary, /non-destructive steps/i);
  assert.doesNotMatch(flexible.modeSummary, /Strict Deterministic/i);

  const strict = getExecutionModeBanner('strict_deterministic', notice);
  assert.equal(strict.modeLabel, 'Strict Deterministic');
  assert.match(strict.modeSummary, /fingerprint/i);
});

test('QA-006: SQLite + RecoveryService synchronize Approval Queue after snapshot restore, rollback, and partial rollback', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gamedev-qa006-'));
  const dbPath = path.join(tempRoot, 'workspace.sqlite');
  const projectRoot = path.join(tempRoot, 'unity-demo');
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Scripts'), { recursive: true });

  const fileA = path.join(projectRoot, 'Assets', 'Scripts', 'Player.cs');
  const fileB = path.join(projectRoot, 'Assets', 'Scripts', 'Weapon.cs');
  fs.writeFileSync(fileA, 'class Player { int v = 1; }\n', 'utf-8');
  fs.writeFileSync(fileB, 'class Weapon { int v = 1; }\n', 'utf-8');

  const db = new WorkspaceDatabase(
    dbPath,
    path.resolve(process.cwd(), 'backend/database/migrations'),
  );
  try {
    const now = new Date().toISOString();
    const project = {
      id: 'proj_qa006',
      name: 'QA006 Unity Demo',
      rootPath: projectRoot,
      engineType: 'unity' as const,
      engineVersion: '2022.3.20f1',
      gitInitialized: false,
      gitBranch: null,
      createdAt: now,
      lastAccessedAt: now,
    };
    db.upsertProject(project);

    const taskId = 'task_qa006';
    const batchId = 'batch_qa006';
    db.createTask({
      id: taskId,
      projectId: project.id,
      conversationId: null,
      title: 'Tune player & weapon',
      status: 'completed',
      createdAt: now,
    });

    const recovery = new RecoveryService(db);
    const snapA = recovery.capturePreChangeSnapshot(
      project.id,
      project.rootPath,
      taskId,
      'Assets/Scripts/Player.cs',
      'class Player { int v = 2; }\n',
    );
    recovery.capturePreChangeSnapshot(
      project.id,
      project.rootPath,
      taskId,
      'Assets/Scripts/Weapon.cs',
      'class Weapon { int v = 2; }\n',
    );

    // Apply approved edits to disk
    fs.writeFileSync(fileA, 'class Player { int v = 2; }\n', 'utf-8');
    fs.writeFileSync(fileB, 'class Weapon { int v = 2; }\n', 'utf-8');

    const decidedAt = new Date(Date.now() - 2000).toISOString();
    db.insertApprovalOperation({
      id: 'op_a',
      batchId,
      taskId,
      projectId: project.id,
      batchTitle: 'Tune player & weapon',
      batchSummary: 'Two script edits',
      operationType: 'file_modify',
      targetPath: 'Assets/Scripts/Player.cs',
      description: 'Update Player',
      consequences: 'Updates Player.cs',
      beforeContent: 'class Player { int v = 1; }\n',
      afterContent: 'class Player { int v = 2; }\n',
      unifiedDiff: '',
      payloadHash: 'hash_a',
      status: 'applied',
      createdAt: decidedAt,
      decidedAt,
    });
    db.insertApprovalOperation({
      id: 'op_b',
      batchId,
      taskId,
      projectId: project.id,
      batchTitle: 'Tune player & weapon',
      batchSummary: 'Two script edits',
      operationType: 'file_modify',
      targetPath: 'Assets/Scripts/Weapon.cs',
      description: 'Update Weapon',
      consequences: 'Updates Weapon.cs',
      beforeContent: 'class Weapon { int v = 1; }\n',
      afterContent: 'class Weapon { int v = 2; }\n',
      unifiedDiff: '',
      payloadHash: 'hash_b',
      status: 'applied',
      createdAt: decidedAt,
      decidedAt,
    });

    // Before restore: both applied
    let batches = db.listApprovalBatches(project.id);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].status, 'applied');

    // Single-file snapshot restore on Player.cs
    recovery.restoreFileSnapshot(project.rootPath, snapA.id);
    assert.equal(fs.readFileSync(fileA, 'utf-8'), 'class Player { int v = 1; }\n');

    batches = db.listApprovalBatches(project.id);
    const opA = batches[0].operations.find((o) => o.id === 'op_a');
    const opB = batches[0].operations.find((o) => o.id === 'op_b');
    assert.equal(opA?.status, 'restored');
    assert.equal(opA?.decidedAt, decidedAt, 'original approval timestamp preserved');
    assert.equal(opB?.status, 'applied', 'unrestored sibling stays applied');
    assert.notEqual(opA?.status, 'rejected', 'restored must never be marked rejected');

    // Task rollback restores remaining Weapon.cs
    const rollbackRes = recovery.rollbackTask(project.id, project.rootPath, taskId);
    assert.equal(rollbackRes.restoredCount, 2);
    assert.equal(fs.readFileSync(fileB, 'utf-8'), 'class Weapon { int v = 1; }\n');

    batches = db.listApprovalBatches(project.id);
    assert.equal(batches[0].status, 'reverted');
    assert.equal(batches[0].operations.find((o) => o.id === 'op_b')?.status, 'reverted');

    // Partial rollback: only the path present in audited details transitions
    const partialBatch: ApprovalBatch = {
      id: 'batch_partial',
      taskId: 'task_partial',
      projectId: project.id,
      title: 'Partial test',
      summary: 'Partial test',
      status: 'applied',
      createdAt: decidedAt,
      operations: [
        { ...batches[0].operations[0], id: 'p_a', taskId: 'task_partial', status: 'applied', targetPath: 'A.cs' },
        { ...batches[0].operations[1], id: 'p_b', taskId: 'task_partial', status: 'applied', targetPath: 'B.cs' },
      ],
    };
    const partialSynced = deriveApprovalBatchesWithRecoveryState(
      [partialBatch],
      [
        {
          id: 'ev_partial',
          taskId: 'task_partial',
          targetPath: null,
          details: 'A.cs',
          result: 'success',
          timestamp: new Date().toISOString(),
        },
      ],
    );
    assert.equal(partialSynced[0].operations.find((o) => o.id === 'p_a')?.status, 'reverted');
    assert.equal(partialSynced[0].operations.find((o) => o.id === 'p_b')?.status, 'applied');
    assert.equal(computeApprovalBatchStatus(partialSynced[0].operations), 'applied');
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('QA-006: BrowserPreviewWorkspaceAdapter syncs Approval Queue to restored/reverted after recovery', async () => {
  const adapter = new BrowserPreviewWorkspaceAdapter();
  const projects = await adapter.listProjects();
  const projectId = projects[0].id;

  const initialBatches = await adapter.listApprovalBatches(projectId);
  assert.ok(initialBatches.length > 0);
  const targetBatch = initialBatches[0];
  await adapter.decideApprovalBatch(targetBatch.id, 'approve');

  const afterApprove = await adapter.listApprovalBatches(projectId);
  assert.equal(afterApprove[0].status, 'applied');

  const snapshots = await adapter.listSnapshots(projectId);
  assert.ok(snapshots.length > 0);
  await adapter.restoreFileSnapshot(snapshots[0].id);

  const afterRestore = await adapter.listApprovalBatches(projectId);
  const restoredOp = afterRestore[0].operations.find((o) => o.targetPath === snapshots[0].relativePath);
  assert.equal(restoredOp?.status, 'restored');

  await adapter.restoreTaskRollback(targetBatch.taskId);
  const afterRollback = await adapter.listApprovalBatches(projectId);
  assert.equal(afterRollback[0].status, 'reverted');
});

test('QA-007 & QA-008: Secondary workspace tab bars and BottomPanel use ScrollableTabBar with Output tab', () => {
  const filesToCheck = [
    'src/components/ExecutionWorkspace.tsx',
    'src/components/ArtDirectionWorkspace.tsx',
    'src/components/AnimationStudioWorkspace.tsx',
    'src/components/BottomPanel.tsx',
  ];
  for (const relPath of filesToCheck) {
    const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');
    assert.match(src, /<ScrollableTabBar/, `${relPath} must render ScrollableTabBar`);
  }
  const bottomSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/BottomPanel.tsx'), 'utf-8');
  assert.match(bottomSrc, /id:\s*'output',\s*label:\s*'Output'/);
});

test('QA-009: Persian/RTL detection and LTR technical token isolation preserve file paths and inline code', () => {
  assert.equal(detectParagraphDirection('سلام! لطفا فایل Assets/Scripts/Player.cs را بررسی کن.'), 'rtl');
  assert.equal(detectParagraphDirection('Please inspect Assets/Scripts/Player.cs for physics issues.'), 'ltr');

  const mixed = 'فایل `PlayerMovement.cs` در مسیر Assets/Scripts/Player.cs خطای فیزیک دارد.';
  const tokens = tokenizeProseWithTechnicalIsolates(mixed);
  assert.ok(tokens.some((t) => t.kind === 'inline_code' && t.value === 'PlayerMovement.cs'));
  assert.ok(tokens.some((t) => t.kind === 'file_path' && t.value === 'Assets/Scripts/Player.cs'));
  assert.ok(tokens.some((t) => t.kind === 'text' && t.value.includes('فایل')));
});

test('QA-010: Help & Documentation version, chapter ordering (A..O), tutorial ordering (1..15), and Token Benchmark coverage match docs/USER_GUIDE.md', () => {
  assert.equal(GUIDE_VERSION, APP_VERSION_TAG);
  assert.equal(GUIDE_VERSION, `v${APP_VERSION}`);
  assert.doesNotMatch(GUIDE_VERSION, /1\.8\.0/);

  const chapters = GUIDE_SECTIONS.filter((s) => s.category === 'chapters').map((s) => s.id);
  assert.deepEqual(chapters, [
    'chapter-a',
    'chapter-b',
    'chapter-c',
    'chapter-d',
    'chapter-e',
    'chapter-f',
    'chapter-g',
    'chapter-h',
    'chapter-i',
    'chapter-j',
    'chapter-k',
    'chapter-l',
    'chapter-m',
    'chapter-n',
    'chapter-o',
  ]);

  const tutorials = GUIDE_SECTIONS.filter((s) => s.category === 'tutorials').map((s) => s.id);
  assert.deepEqual(tutorials, [
    'tutorial-1',
    'tutorial-2',
    'tutorial-3',
    'tutorial-4',
    'tutorial-5',
    'tutorial-6',
    'tutorial-7',
    'tutorial-8',
    'tutorial-9',
    'tutorial-10',
    'tutorial-11',
    'tutorial-12',
    'tutorial-13',
    'tutorial-14',
    'tutorial-15',
  ]);

  const chapterM = GUIDE_SECTIONS.find((s) => s.id === 'chapter-m');
  assert.ok(chapterM, 'Chapter M must document Token Benchmark');
  const chapterMText = JSON.stringify(chapterM);
  assert.match(chapterMText, /Benchmark Suite/);
  assert.match(chapterMText, /Context Engineering Lab/);
  assert.match(chapterMText, /Governance & Budgets/);
  assert.match(chapterMText, /Provider-Reported/);
  assert.match(chapterMText, /Locally Estimated/);
  assert.match(chapterMText, /Workflow Proxy/);

  // Verify docs/USER_GUIDE.md parity
  const md = fs.readFileSync(path.resolve(process.cwd(), 'docs/USER_GUIDE.md'), 'utf-8');
  assert.match(md, new RegExp(`\\*\\*Documentation Version:\\*\\* \`${APP_VERSION_TAG}\``));
  assert.ok(
    md.indexOf('## Chapter G —') < md.indexOf('## Chapter H —'),
    'Chapter G must appear before Chapter H in docs/USER_GUIDE.md',
  );
  assert.ok(
    md.indexOf('## Chapter M — Token Benchmark') > md.indexOf('## Chapter L —'),
    'Chapter M must appear after Chapter L in docs/USER_GUIDE.md',
  );
  assert.ok(
    md.indexOf('## Chapter N — Native Unity CLI') > md.indexOf('## Chapter M — Token Benchmark') &&
      md.indexOf('## Chapter O — Help, Settings, Modals') > md.indexOf('## Chapter N — Native Unity CLI'),
    'Chapters N and O must appear in alphabetical order after Chapter M in docs/USER_GUIDE.md',
  );
  assert.ok(
    md.indexOf('### Tutorial 10:') < md.indexOf('### Tutorial 11:') &&
      md.indexOf('### Tutorial 11:') < md.indexOf('### Tutorial 12:') &&
      md.indexOf('### Tutorial 12:') < md.indexOf('### Tutorial 13:') &&
      md.indexOf('### Tutorial 13:') < md.indexOf('### Tutorial 14:'),
    'Tutorials 10..14 must appear in numerical order in docs/USER_GUIDE.md',
  );
});
