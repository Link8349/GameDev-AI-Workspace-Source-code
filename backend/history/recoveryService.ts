import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ActivityLogEntry, ChangeOrigin, FileSnapshotRecord } from '../../shared/types';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import { computeSha256 } from '../filesystem/fileService';
import { isBinaryFilePath, resolveWithinProject } from '../filesystem/pathBoundary';

const BINARY_SNAPSHOT_PREFIX = '__BASE64_BINARY__:';

export class RecoveryService {
  constructor(private readonly db: WorkspaceDatabase) {}

  public logActivity(input: {
    projectId: string;
    taskId?: string | null;
    eventType: ActivityLogEntry['eventType'];
    actor: ChangeOrigin | 'system';
    summary: string;
    targetPath?: string;
    result: ActivityLogEntry['result'];
    details?: string;
  }): ActivityLogEntry {
    const entry: ActivityLogEntry = {
      id: `act_${crypto.randomUUID()}`,
      taskId: input.taskId ?? null,
      projectId: input.projectId,
      eventType: input.eventType,
      actor: input.actor,
      summary: input.summary,
      targetPath: input.targetPath,
      result: input.result,
      details: input.details,
      timestamp: new Date().toISOString(),
    };
    this.db.insertActivityLog(entry);
    return entry;
  }

  /**
   * Captures a standalone file snapshot in SQLite before any approved mutation.
   * Independent of Git so recovery always works even without a Git repository.
   */
  public capturePreChangeSnapshot(
    projectId: string,
    projectRoot: string,
    taskId: string,
    relativePath: string,
    afterContent: string | null,
  ): FileSnapshotRecord {
    const { absolutePath, normalizedRelative } = resolveWithinProject(projectRoot, relativePath);
    const existedBefore = fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
    let beforeContent: string | null = null;
    let beforeSha256: string | null = null;
    if (existedBefore) {
      if (isBinaryFilePath(normalizedRelative)) {
        const rawBuf = fs.readFileSync(absolutePath);
        beforeContent = `${BINARY_SNAPSHOT_PREFIX}${rawBuf.toString('base64')}`;
        beforeSha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
      } else {
        beforeContent = fs.readFileSync(absolutePath, 'utf8');
        beforeSha256 = computeSha256(beforeContent);
      }
    }
    const afterSha256 = afterContent !== null ? computeSha256(afterContent) : null;

    const record: FileSnapshotRecord = {
      id: `snap_${crypto.randomUUID()}`,
      taskId,
      projectId,
      relativePath: normalizedRelative,
      existedBefore,
      beforeContent,
      beforeSha256,
      afterSha256,
      createdAt: new Date().toISOString(),
    };

    this.db.insertFileSnapshot(record);
    this.logActivity({
      projectId,
      taskId,
      eventType: 'snapshot_created',
      actor: 'snapshot',
      summary: `Captured pre-change snapshot for ${normalizedRelative}`,
      targetPath: normalizedRelative,
      result: 'success',
    });

    return record;
  }

  /**
   * Restores a single file to its exact pre-change snapshot state.
   * Restoration itself is logged as an audited operation.
   */
  public restoreFileSnapshot(projectRoot: string, snapshotId: string): { restoredPath: string; logEntry: ActivityLogEntry } {
    const snap = this.db.getFileSnapshot(snapshotId);
    if (!snap) {
      throw new Error(`Snapshot not found: ${snapshotId}`);
    }

    const { absolutePath, normalizedRelative } = resolveWithinProject(projectRoot, snap.relativePath);
    if (!snap.existedBefore) {
      if (fs.existsSync(absolutePath)) {
        fs.rmSync(absolutePath, { force: true });
      }
    } else {
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      const content = snap.beforeContent ?? '';
      if (content.startsWith(BINARY_SNAPSHOT_PREFIX)) {
        fs.writeFileSync(absolutePath, Buffer.from(content.slice(BINARY_SNAPSHOT_PREFIX.length), 'base64'));
      } else {
        fs.writeFileSync(absolutePath, content, 'utf8');
      }
    }

    const logEntry = this.logActivity({
      projectId: snap.projectId,
      taskId: snap.taskId,
      eventType: 'restore_executed',
      actor: 'user',
      summary: snap.existedBefore
        ? `Restored ${normalizedRelative} from snapshot ${snap.id.slice(0, 12)}`
        : `Removed agent-created file ${normalizedRelative} via snapshot ${snap.id.slice(0, 12)}`,
      targetPath: normalizedRelative,
      result: 'success',
    });

    return { restoredPath: normalizedRelative, logEntry };
  }

  /**
   * Rolls back every file affected by a task using its recorded pre-change snapshots,
   * leaving unrelated user modifications in other files untouched.
   */
  public rollbackTask(projectId: string, projectRoot: string, taskId: string): { restoredCount: number; logEntry: ActivityLogEntry } {
    const snapshots = this.db.listSnapshotsForTask(taskId);
    if (snapshots.length === 0) {
      throw new Error(`No snapshots recorded for task ${taskId}.`);
    }

    let restoredCount = 0;
    const restoredPaths: string[] = [];
    const failedPaths: Array<{ relativePath: string; error: string }> = [];

    for (const snap of snapshots) {
      try {
        const { absolutePath, normalizedRelative } = resolveWithinProject(projectRoot, snap.relativePath);
        if (!snap.existedBefore) {
          if (fs.existsSync(absolutePath)) {
            fs.rmSync(absolutePath, { force: true });
          }
        } else {
          fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
          const content = snap.beforeContent ?? '';
          if (content.startsWith(BINARY_SNAPSHOT_PREFIX)) {
            fs.writeFileSync(absolutePath, Buffer.from(content.slice(BINARY_SNAPSHOT_PREFIX.length), 'base64'));
          } else {
            fs.writeFileSync(absolutePath, content, 'utf8');
          }
        }
        restoredCount++;
        restoredPaths.push(normalizedRelative);
      } catch (err) {
        failedPaths.push({
          relativePath: snap.relativePath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const now = new Date().toISOString();
    if (failedPaths.length === 0) {
      this.db.updateTaskStatus(taskId, 'rolled_back', now);
      this.db.markGitCheckpointRestored(taskId, now);
    }

    const logEntry = this.logActivity({
      projectId,
      taskId,
      eventType: 'restore_executed',
      actor: 'user',
      summary:
        failedPaths.length === 0
          ? `Rolled back task ${taskId} (${restoredCount} file${restoredCount === 1 ? '' : 's'} restored)`
          : `Partially rolled back task ${taskId} (${restoredCount} restored, ${failedPaths.length} failed)`,
      result: restoredCount > 0 ? 'success' : 'error',
      details: restoredPaths.join(', '),
    });

    if (failedPaths.length > 0) {
      const failedSummary = failedPaths.map((f) => `${f.relativePath}: ${f.error}`).join('; ');
      throw new Error(
        `Partial rollback for task ${taskId}: ${restoredCount} restored (${restoredPaths.join(', ') || 'none'}), ${failedPaths.length} failed (${failedSummary}).`,
      );
    }

    return { restoredCount, logEntry };
  }

  /**
   * Detects tasks left in `in_progress` after an unexpected process termination
   * and marks them as `crashed_recovered` with an audit entry so the user can review or rollback.
   */
  public recoverInterruptedTasks(): Array<{ taskId: string; projectId: string; title: string }> {
    const interrupted = this.db.listInProgressTasks();
    const recovered: Array<{ taskId: string; projectId: string; title: string }> = [];

    for (const task of interrupted) {
      this.db.updateTaskStatus(task.id, 'crashed_recovered', new Date().toISOString());
      this.logActivity({
        projectId: task.projectId,
        taskId: task.id,
        eventType: 'error',
        actor: 'system',
        summary: `Recovered interrupted task "${task.title}" after unexpected shutdown. Pre-change snapshots remain available for rollback.`,
        result: 'info',
      });
      recovered.push({ taskId: task.id, projectId: task.projectId, title: task.title });
    }

    return recovered;
  }
}
