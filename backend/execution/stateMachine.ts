import type { ExecutionState } from '../../shared/types';

export class InvalidExecutionStateTransitionError extends Error {
  public readonly fromState: ExecutionState;
  public readonly toState: ExecutionState;

  constructor(fromState: ExecutionState, toState: ExecutionState, detail?: string) {
    super(
      `Invalid execution state transition: ${fromState} -> ${toState}${detail ? ` (${detail})` : ''}`,
    );
    this.name = 'InvalidExecutionStateTransitionError';
    this.fromState = fromState;
    this.toState = toState;
  }
}

/**
 * Explicit Deterministic Execution State Machine transition table.
 * Only transitions listed here are permitted; every transition is persisted in SQLite.
 */
export const VALID_EXECUTION_TRANSITIONS: Record<ExecutionState, ReadonlyArray<ExecutionState>> = {
  IDLE: ['PLANNING', 'CANCELLED'],
  PLANNING: ['VALIDATION', 'FAILED', 'CANCELLED'],
  VALIDATION: ['AWAITING_APPROVAL', 'EXECUTING', 'BLOCKED', 'REJECTED', 'FAILED', 'CANCELLED'],
  AWAITING_APPROVAL: ['EXECUTING', 'REJECTED', 'BLOCKED', 'CANCELLED'],
  EXECUTING: ['VERIFYING', 'AWAITING_APPROVAL', 'BLOCKED', 'FAILED', 'ROLLBACK_REQUIRED', 'CANCELLED'],
  VERIFYING: ['COMPLETED', 'VERIFICATION_FAILED', 'FAILED', 'ROLLBACK_REQUIRED', 'BLOCKED'],
  VERIFICATION_FAILED: ['ROLLBACK_REQUIRED', 'CANCELLED', 'FAILED'],
  BLOCKED: ['VALIDATION', 'AWAITING_APPROVAL', 'ROLLBACK_REQUIRED', 'CANCELLED'],
  ROLLBACK_REQUIRED: ['CANCELLED', 'FAILED'],
  COMPLETED: [],
  REJECTED: [],
  FAILED: ['ROLLBACK_REQUIRED'],
  CANCELLED: [],
};

export const TERMINAL_EXECUTION_STATES: ReadonlySet<ExecutionState> = new Set([
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
]);

export function canTransitionExecutionState(from: ExecutionState, to: ExecutionState): boolean {
  return VALID_EXECUTION_TRANSITIONS[from].includes(to);
}

export function assertValidExecutionTransition(from: ExecutionState, to: ExecutionState, detail?: string): void {
  if (!canTransitionExecutionState(from, to)) {
    throw new InvalidExecutionStateTransitionError(from, to, detail);
  }
}
