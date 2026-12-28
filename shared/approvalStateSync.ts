import type { ApprovalBatch, ApprovalOperation, ApprovalStatus } from './types';

export interface RecoveryAuditEvent {
  id: string;
  taskId: string | null;
  targetPath?: string | null;
  details?: string | null;
  result: 'success' | 'rejected' | 'error' | 'info';
  timestamp: string;
}

/**
 * Computes aggregate batch status from its operations without ever confusing
 * restored/reverted operations with rejected ones.
 */
export function computeApprovalBatchStatus(ops: readonly ApprovalOperation[]): ApprovalStatus {
  if (ops.length === 0) return 'pending';
  if (ops.some((o) => o.status === 'pending')) return 'pending';
  if (ops.some((o) => o.status === 'failed')) return 'failed';
  if (ops.every((o) => o.status === 'rejected')) return 'rejected';
  if (ops.some((o) => o.status === 'applied')) return 'applied';
  if (ops.some((o) => o.status === 'reverted')) return 'reverted';
  if (ops.some((o) => o.status === 'restored')) return 'restored';
  return 'approved';
}

function parseRestoredPathsFromDetails(details?: string | null): Set<string> {
  if (!details) return new Set();
  return new Set(
    details
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

/**
 * Synchronizes Approval Queue statuses with audited snapshot restore & task rollback events.
 *
 * Guarantees:
 * - Preserves original approval IDs, task IDs, and decidedAt timestamps (audit trail intact).
 * - Never labels a restored/reverted operation as "rejected".
 * - Handles partial rollback failures accurately by checking which exact paths succeeded.
 * - Only transitions operations whose persisted status is 'applied' and whose restore event
 *   occurred at or after the operation's approval timestamp.
 */
export function deriveApprovalBatchesWithRecoveryState(
  batches: readonly ApprovalBatch[],
  restoreEvents: readonly RecoveryAuditEvent[],
  rolledBackTaskIds: ReadonlySet<string> = new Set(),
): ApprovalBatch[] {
  const successfulRestores = restoreEvents
    .filter((ev) => ev.result === 'success' && ev.taskId)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  if (successfulRestores.length === 0 && rolledBackTaskIds.size === 0) {
    return batches.map((b) => ({
      ...b,
      status: computeApprovalBatchStatus(b.operations),
    }));
  }

  return batches.map((batch) => {
    const syncedOps: ApprovalOperation[] = batch.operations.map((op) => {
      if (op.status !== 'applied') {
        return op;
      }

      const appliedAt = op.decidedAt ?? op.createdAt;

      // Find the most recent successful restore/rollback event for this task & path
      // that occurred at or after this operation was applied.
      for (const ev of successfulRestores) {
        if (ev.taskId !== op.taskId) continue;
        if (appliedAt && ev.timestamp < appliedAt) continue;

        // 1. Single-file snapshot restore matching this exact targetPath
        if (ev.targetPath && ev.targetPath === op.targetPath) {
          return {
            ...op,
            status: 'restored',
            restoredAt: ev.timestamp,
            restoredByEventId: ev.id,
          };
        }

        // 2. Task-level rollback whose audited restored path list explicitly includes this targetPath
        if (!ev.targetPath) {
          const restoredPaths = parseRestoredPathsFromDetails(ev.details);
          if (restoredPaths.size > 0) {
            if (restoredPaths.has(op.targetPath)) {
              return {
                ...op,
                status: 'reverted',
                restoredAt: ev.timestamp,
                restoredByEventId: ev.id,
              };
            }
            // Partial rollback: this path was NOT in the succeeded restoredPaths list, keep checking older events
            continue;
          }
          // Legacy task rollback audit log without details path list
          return {
            ...op,
            status: 'reverted',
            restoredAt: ev.timestamp,
            restoredByEventId: ev.id,
          };
        }
      }

      // Fallback only if task is marked rolled_back in DB and no granular restore_executed audit rows exist
      if (rolledBackTaskIds.has(op.taskId) && !successfulRestores.some((ev) => ev.taskId === op.taskId)) {
        return {
          ...op,
          status: 'reverted',
        };
      }

      return op;
    });

    return {
      ...batch,
      status: computeApprovalBatchStatus(syncedOps),
      operations: syncedOps,
    };
  });
}
