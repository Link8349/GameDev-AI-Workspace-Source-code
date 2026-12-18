import crypto from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import type { ApprovalBatch, ApprovalOperation, OperationType, PermissionMode } from '../../shared/types';
import type { StoredApprovalRow, WorkspaceDatabase } from '../database/sqliteDatabase';
import { resolveWithinProject } from '../filesystem/pathBoundary';

export class PermissionDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermissionDeniedError';
  }
}

export interface ProposeOperationInput {
  operationType: OperationType;
  targetPath: string;
  secondaryPath?: string;
  description: string;
  consequences: string;
  beforeContent: string | null;
  afterContent: string | null;
}

export interface ProposeBatchInput {
  projectId: string;
  projectRoot: string;
  taskId: string;
  title: string;
  summary: string;
  operations: ProposeOperationInput[];
}

const MUTATING_OPERATIONS = new Set<OperationType>([
  'file_create',
  'file_modify',
  'file_delete',
  'file_rename',
  'shell_command',
  'git_commit',
  'git_branch',
  'git_revert',
  'unity_automation',
  'config_change',
]);

export function computeOperationPayloadHash(input: {
  projectId: string;
  operationType: OperationType;
  targetPath: string;
  secondaryPath?: string;
  afterContent: string | null;
}): string {
  const canonical = JSON.stringify({
    projectId: input.projectId,
    operationType: input.operationType,
    targetPath: input.targetPath,
    secondaryPath: input.secondaryPath ?? null,
    afterContent: input.afterContent,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export class PermissionManager {
  constructor(private readonly db: WorkspaceDatabase) {}

  public requiresApproval(operationType: OperationType): boolean {
    return MUTATING_OPERATIONS.has(operationType);
  }

  public assertCanRead(projectRoot: string, relativePath: string): { absolutePath: string; normalizedRelative: string } {
    return resolveWithinProject(projectRoot, relativePath, { allowWriteToProtected: false });
  }

  public assertModeAllows(currentMode: PermissionMode, requiredMode: PermissionMode): void {
    const rank: Record<PermissionMode, number> = { READ: 0, PROPOSE: 1, EXECUTE: 2 };
    if (rank[currentMode] < rank[requiredMode]) {
      throw new PermissionDeniedError(
        `Permission boundary blocked action: current mode is ${currentMode}, but ${requiredMode} is required.`,
      );
    }
  }

  /**
   * Creates a persisted approval batch in PROPOSE mode.
   * Every target path is validated against project confinement before entering the queue.
   */
  public proposeBatch(input: ProposeBatchInput): ApprovalBatch {
    if (input.operations.length === 0) {
      throw new Error('Cannot create an empty approval batch.');
    }

    const batchId = `batch_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const ops: ApprovalOperation[] = [];

    for (const op of input.operations) {
      const normalizedTarget =
        op.operationType === 'file_create' ||
        op.operationType === 'file_modify' ||
        op.operationType === 'file_delete' ||
        op.operationType === 'file_rename' ||
        op.operationType === 'config_change'
          ? resolveWithinProject(input.projectRoot, op.targetPath, { allowWriteToProtected: false }).normalizedRelative
          : op.targetPath;

      const normalizedSecondary =
        op.secondaryPath && op.operationType === 'file_rename'
          ? resolveWithinProject(input.projectRoot, op.secondaryPath, { allowWriteToProtected: false }).normalizedRelative
          : op.secondaryPath;

      const unifiedDiff = createTwoFilesPatch(
        `a/${normalizedTarget}`,
        `b/${normalizedSecondary ?? normalizedTarget}`,
        op.beforeContent ?? '',
        op.afterContent ?? '',
        'Before',
        'Proposed',
        { context: 3 },
      );

      const payloadHash = computeOperationPayloadHash({
        projectId: input.projectId,
        operationType: op.operationType,
        targetPath: normalizedTarget,
        secondaryPath: normalizedSecondary,
        afterContent: op.afterContent,
      });

      const stored: StoredApprovalRow = {
        id: `op_${crypto.randomUUID()}`,
        batchId,
        taskId: input.taskId,
        projectId: input.projectId,
        batchTitle: input.title,
        batchSummary: input.summary,
        operationType: op.operationType,
        targetPath: normalizedTarget,
        secondaryPath: normalizedSecondary,
        description: op.description,
        consequences: op.consequences,
        beforeContent: op.beforeContent,
        afterContent: op.afterContent,
        unifiedDiff,
        payloadHash,
        status: 'pending',
        createdAt: now,
      };

      this.db.insertApprovalOperation(stored);
      ops.push({
        id: stored.id,
        batchId: stored.batchId,
        taskId: stored.taskId,
        projectId: stored.projectId,
        operationType: stored.operationType,
        targetPath: stored.targetPath,
        secondaryPath: stored.secondaryPath,
        description: stored.description,
        consequences: stored.consequences,
        beforeContent: stored.beforeContent,
        afterContent: stored.afterContent,
        unifiedDiff: stored.unifiedDiff,
        status: stored.status,
        createdAt: stored.createdAt,
      });
    }

    return {
      id: batchId,
      taskId: input.taskId,
      projectId: input.projectId,
      title: input.title,
      summary: input.summary,
      status: 'pending',
      operations: ops,
      createdAt: now,
    };
  }

  public recordDecision(operationId: string, decision: 'approve' | 'reject'): StoredApprovalRow {
    const existing = this.db.getApprovalOperation(operationId);
    if (!existing) {
      throw new PermissionDeniedError(`Approval request not found: ${operationId}`);
    }
    if (existing.status !== 'pending') {
      throw new PermissionDeniedError(`Approval request ${operationId} is already in terminal state "${existing.status}".`);
    }

    const decidedAt = new Date().toISOString();
    const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
    this.db.updateApprovalStatus(operationId, nextStatus, decidedAt);
    return { ...existing, status: nextStatus, decidedAt };
  }

  /**
   * Verifies that an operation has explicit user approval AND its execution payload
   * matches the exact SHA-256 hash reviewed by the user (blocks tampered tool args).
   */
  public verifyAuthorizedExecution(
    operationId: string,
    payloadToExecute: {
      projectId: string;
      operationType: OperationType;
      targetPath: string;
      secondaryPath?: string;
      afterContent: string | null;
    },
  ): StoredApprovalRow {
    const record = this.db.getApprovalOperation(operationId);
    if (!record) {
      throw new PermissionDeniedError(`Cannot execute unapproved operation: unknown id "${operationId}".`);
    }
    if (record.status !== 'approved') {
      throw new PermissionDeniedError(
        `Execution blocked: operation "${operationId}" has status "${record.status}" (explicit user approval required).`,
      );
    }

    const actualHash = computeOperationPayloadHash(payloadToExecute);
    if (actualHash !== record.payloadHash) {
      throw new PermissionDeniedError(
        `Integrity violation: execution payload for "${operationId}" does not match the approved proposal hash.`,
      );
    }

    return record;
  }

  public markApplied(operationId: string): void {
    this.db.updateApprovalStatus(operationId, 'applied', new Date().toISOString());
  }

  public markFailed(operationId: string): void {
    this.db.updateApprovalStatus(operationId, 'failed', new Date().toISOString());
  }
}
