import type {
  ExecutionTaskDetail,
  FileSnapshotRecord,
  GitCheckpointRecord,
  GitCommitInfo,
  GitRepoState,
} from '../../shared/types';

export type DestructiveActionKind =
  | 'restore_snapshot'
  | 'rollback_task'
  | 'rollback_execution_task'
  | 'safe_revert';

export interface DestructiveDetailItem {
  label: string;
  value: string;
  mono?: boolean;
}

export interface DestructiveActionRequest {
  kind: DestructiveActionKind;
  projectId: string;
  title: string;
  confirmLabel: string;
  summary: string;
  details: DestructiveDetailItem[];
  affectedFiles: string[];
  warnings: string[];
  /** Target identifiers validated again right before execution */
  targetId: string;
  actorMemberId?: string | null;
}

export function buildRestoreSnapshotRequest(input: {
  projectId: string;
  snapshot: FileSnapshotRecord;
  hasUnsavedEditorChanges: boolean;
  hasUncommittedGitChanges: boolean;
}): DestructiveActionRequest {
  const { projectId, snapshot, hasUnsavedEditorChanges, hasUncommittedGitChanges } = input;
  const warnings: string[] = [];

  if (snapshot.existedBefore) {
    warnings.push(
      'Current file contents on disk will be replaced with the captured pre-change snapshot.',
    );
  } else {
    warnings.push(
      'This file did not exist before the task ran. Restoring the snapshot will remove the file from the project workspace.',
    );
  }

  if (hasUnsavedEditorChanges) {
    warnings.push(
      'WARNING: This file currently has unsaved edits open in the editor. Unsaved changes may conflict with or be overwritten by the restored version.',
    );
  }
  if (hasUncommittedGitChanges) {
    warnings.push(
      'Current uncommitted modifications to this file in your working tree will be overwritten.',
    );
  }

  return {
    kind: 'restore_snapshot',
    projectId,
    targetId: snapshot.id,
    title: 'Confirm Restore File from Snapshot',
    confirmLabel: 'Confirm Restore File',
    summary: snapshot.existedBefore
      ? `Restore "${snapshot.relativePath}" to its pre-change snapshot state?`
      : `Remove "${snapshot.relativePath}" to match its pre-change state (did not exist before task)?`,
    details: [
      { label: 'Target File', value: snapshot.relativePath, mono: true },
      { label: 'Snapshot ID', value: snapshot.id, mono: true },
      { label: 'Captured At', value: new Date(snapshot.createdAt).toLocaleString() },
      {
        label: 'Replacement Action',
        value: snapshot.existedBefore
          ? 'Replace current file with captured pre-change content'
          : 'Delete file (did not exist prior to task)',
      },
      {
        label: 'Current Modifications',
        value:
          hasUnsavedEditorChanges || hasUncommittedGitChanges
            ? 'Present — current modifications will be overwritten'
            : 'No conflicting editor edits detected',
      },
    ],
    affectedFiles: [snapshot.relativePath],
    warnings,
  };
}

export function buildRollbackTaskRequest(input: {
  projectId: string;
  taskId: string;
  checkpoint?: GitCheckpointRecord | null;
  taskSnapshots: readonly FileSnapshotRecord[];
  dirtyOpenPaths: readonly string[];
}): DestructiveActionRequest {
  const { projectId, taskId, checkpoint, taskSnapshots, dirtyOpenPaths } = input;
  const fileSet = new Set<string>();
  for (const f of checkpoint?.affectedFiles ?? []) fileSet.add(f);
  for (const s of taskSnapshots) fileSet.add(s.relativePath);
  const affectedFiles = Array.from(fileSet);
  const dirtyMatches = affectedFiles.filter((p) => dirtyOpenPaths.includes(p));

  const warnings: string[] = [
    'Every untouched file modified by this task will be restored to its pre-task snapshot (or deleted if newly created by the task).',
    'Files externally modified after the task ran are preserved by SHA-256 verification and reported in the rollback summary.',
  ];
  if (dirtyMatches.length > 0) {
    warnings.push(
      `WARNING: ${dirtyMatches.length} affected file(s) have unsaved changes in open editor tabs (${dirtyMatches.join(', ')}).`,
    );
  }

  const operationsText = checkpoint
    ? `${checkpoint.summary} (${checkpoint.checkpointRef} on branch ${checkpoint.branchName})`
    : `${taskSnapshots.length} recorded file snapshot(s) for task ${taskId}`;

  return {
    kind: 'rollback_task',
    projectId,
    targetId: taskId,
    title: 'Confirm Task Rollback',
    confirmLabel: 'Confirm Rollback Task',
    summary: `Revert all eligible file mutations performed by task "${taskId}"?`,
    details: [
      { label: 'Task ID', value: taskId, mono: true },
      { label: 'Operations to Revert', value: operationsText },
      {
        label: 'Snapshots Matched',
        value: `${taskSnapshots.length} file snapshot(s)`,
      },
    ],
    affectedFiles,
    warnings,
  };
}

export function buildRollbackExecutionTaskRequest(input: {
  projectId: string;
  taskDetail: ExecutionTaskDetail;
  actorMemberId?: string | null;
  dirtyOpenPaths: readonly string[];
}): DestructiveActionRequest {
  const { projectId, taskDetail, actorMemberId, dirtyOpenPaths } = input;
  const fileSet = new Set<string>();
  for (const snap of taskDetail.snapshots) fileSet.add(snap.relativePath);
  for (const step of taskDetail.task.plannedSteps) {
    if (step.targetPath) fileSet.add(step.targetPath);
  }
  const affectedFiles = Array.from(fileSet);
  const dirtyMatches = affectedFiles.filter((p) => dirtyOpenPaths.includes(p));

  const warnings: string[] = [
    'Deterministic Safe Rollback will restore pre-execution snapshots for files written by this execution task and remove files newly created by it.',
    'Files edited externally after execution are protected by SHA-256 checks and will be preserved rather than silently overwritten.',
  ];
  if (dirtyMatches.length > 0) {
    warnings.push(
      `WARNING: Unsaved editor drafts exist for ${dirtyMatches.join(', ')}.`,
    );
  }

  return {
    kind: 'rollback_execution_task',
    projectId,
    targetId: taskDetail.task.id,
    actorMemberId: actorMemberId ?? null,
    title: 'Confirm Execution Task Rollback',
    confirmLabel: 'Confirm Rollback Task',
    summary: `Roll back deterministic execution task "${taskDetail.task.objective}"?`,
    details: [
      { label: 'Task ID', value: taskDetail.task.id, mono: true },
      { label: 'Task Objective', value: taskDetail.task.objective },
      {
        label: 'Operations to Revert',
        value: `${taskDetail.task.plannedSteps.length} planned step(s) · ${taskDetail.snapshots.length} pre-change snapshot(s)`,
      },
    ],
    affectedFiles,
    warnings,
  };
}

export function buildSafeRevertCommitRequest(input: {
  projectId: string;
  commit: GitCommitInfo;
  gitState: GitRepoState | null;
}): DestructiveActionRequest {
  const { projectId, commit, gitState } = input;
  const changedFiles = gitState?.changedFiles ?? [];
  const commitIndex = gitState?.commits.findIndex((c) => c.hash === commit.hash) ?? -1;
  const newerCommitCount = commitIndex > 0 ? commitIndex : 0;

  const warnings: string[] = [
    'Creates a new inverse Git commit on the current branch without rewriting history.',
  ];
  if (newerCommitCount > 0) {
    warnings.push(
      `There are ${newerCommitCount} newer commit(s) after ${commit.shortHash}. Reverting an earlier commit may conflict with subsequent changes.`,
    );
  }
  if (changedFiles.length > 0) {
    warnings.push(
      `Working tree currently has ${changedFiles.length} uncommitted file change(s). Git may reject the revert if those files overlap.`,
    );
  }

  return {
    kind: 'safe_revert',
    projectId,
    targetId: commit.hash,
    title: 'Confirm Safe Git Revert',
    confirmLabel: 'Confirm Safe Revert',
    summary: `Create a non-destructive revert commit undoing "${commit.message}"?`,
    details: [
      { label: 'Commit Hash', value: commit.hash, mono: true },
      { label: 'Commit Description', value: commit.message },
      { label: 'Author & Date', value: `${commit.author} · ${commit.date}` },
      {
        label: 'Expected Effect',
        value: `Applies inverse patch of ${commit.shortHash} and creates a new revert commit on branch ${gitState?.currentBranch ?? 'current branch'}`,
      },
    ],
    affectedFiles:
      changedFiles.length > 0
        ? [`All files modified in commit ${commit.shortHash}`, ...changedFiles.slice(0, 6).map((f) => `${f.relativePath} (currently uncommitted ${f.status})`)]
        : [`All files modified in commit ${commit.shortHash}`],
    warnings,
  };
}

/**
 * Guards against double-click / duplicate execution of confirmed destructive operations.
 */
export class DestructiveExecutionLock {
  private running = false;

  public isRunning(): boolean {
    return this.running;
  }

  public async runOnce<T>(executor: () => Promise<T>): Promise<{ executed: true; value: T } | { executed: false }> {
    if (this.running) {
      return { executed: false };
    }
    this.running = true;
    try {
      const value = await executor();
      return { executed: true, value };
    } finally {
      this.running = false;
    }
  }
}
