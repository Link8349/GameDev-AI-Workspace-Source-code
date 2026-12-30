import type { AgentStreamEventPayload } from '../../shared/types';

export type AgentLivePhase =
  | 'preparing'
  | 'running'
  | 'using_tool'
  | 'streaming'
  | 'awaiting_approval'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface AgentActivityStep {
  id: string;
  kind: 'status' | 'tool' | 'proposal' | 'session' | 'error';
  label: string;
  detail?: string;
  status: 'running' | 'completed' | 'awaiting_approval' | 'error';
  timestamp: string;
}

export interface AgentLiveRunState {
  runId: string;
  projectId: string;
  conversationId: string;
  phase: AgentLivePhase;
  headline: string;
  activeToolName: string | null;
  streamedText: string;
  sessionId: string | null;
  approvalBatchId: string | null;
  errorMessage: string | null;
  startedAtMs: number;
  finishedAtMs: number | null;
  steps: AgentActivityStep[];
}

export interface CompletedAgentRunSummary {
  runId: string;
  durationMs: number;
  toolCount: number;
  stepCount: number;
  steps: AgentActivityStep[];
  finalPhase: 'completed' | 'awaiting_approval' | 'cancelled' | 'error';
}

export function isTerminalAgentPhase(phase: AgentLivePhase): boolean {
  return phase === 'completed' || phase === 'cancelled' || phase === 'error';
}

export function createAgentLiveRun(input: {
  runId: string;
  projectId: string;
  conversationId: string;
  referencedFilesCount?: number;
  nowMs?: number;
}): AgentLiveRunState {
  const nowMs = input.nowMs ?? Date.now();
  const timestamp = new Date(nowMs).toISOString();
  const refCount = input.referencedFilesCount ?? 0;
  const headline =
    refCount > 0
      ? `Preparing request with ${refCount} attached file${refCount === 1 ? '' : 's'}...`
      : 'Preparing request and project context...';

  return {
    runId: input.runId,
    projectId: input.projectId,
    conversationId: input.conversationId,
    phase: 'preparing',
    headline,
    activeToolName: null,
    streamedText: '',
    sessionId: null,
    approvalBatchId: null,
    errorMessage: null,
    startedAtMs: nowMs,
    finishedAtMs: null,
    steps: [
      {
        id: `${input.runId}_step_0`,
        kind: 'status',
        label: headline,
        status: 'running',
        timestamp,
      },
    ],
  };
}

function settleRunningSteps(
  steps: AgentActivityStep[],
  nextStatus: 'completed' | 'error' = 'completed',
): AgentActivityStep[] {
  return steps.map((step) =>
    step.status === 'running' ? { ...step, status: nextStatus } : step,
  );
}

export function reduceAgentStreamEvent(
  run: AgentLiveRunState | null,
  event: AgentStreamEventPayload,
  nowMs = Date.now(),
): AgentLiveRunState | null {
  if (!run) return null;
  if (run.projectId !== event.projectId || run.conversationId !== event.conversationId) {
    return run;
  }
  if (isTerminalAgentPhase(run.phase)) {
    return run;
  }

  const timestamp = event.timestamp ?? new Date(nowMs).toISOString();
  const nextStepId = `${run.runId}_step_${run.steps.length}`;

  switch (event.type) {
    case 'status': {
      const label = (event.text ?? '').trim() || 'Running agent session...';
      const settled = settleRunningSteps(run.steps, 'completed');
      const last = settled[settled.length - 1];
      const steps =
        last && last.kind === 'status' && last.label === label
          ? settled.map((s, idx) => (idx === settled.length - 1 ? { ...s, status: 'running' as const } : s))
          : [
              ...settled,
              {
                id: nextStepId,
                kind: 'status' as const,
                label,
                status: 'running' as const,
                timestamp,
              },
            ];
      return {
        ...run,
        phase: 'running',
        headline: label,
        activeToolName: null,
        steps,
      };
    }

    case 'session': {
      const sessionId = event.sessionId ?? run.sessionId;
      if (!sessionId || sessionId === run.sessionId) {
        return { ...run, sessionId };
      }
      return {
        ...run,
        sessionId,
        steps: [
          ...run.steps,
          {
            id: nextStepId,
            kind: 'session',
            label: `Session connected (${sessionId.slice(0, 12)})`,
            status: 'completed',
            timestamp,
          },
        ],
      };
    }

    case 'tool_event': {
      const toolName = (event.toolName ?? '').trim() || 'tool';
      const detail = event.targetPath?.trim() || (event.text ?? '').trim() || undefined;
      const headline = detail ? `Running ${toolName} · ${detail}` : `Running ${toolName}...`;
      const settled = settleRunningSteps(run.steps, 'completed');
      return {
        ...run,
        phase: 'using_tool',
        headline,
        activeToolName: toolName,
        steps: [
          ...settled,
          {
            id: nextStepId,
            kind: 'tool',
            label: toolName,
            detail,
            status: 'running',
            timestamp,
          },
        ],
      };
    }

    case 'delta': {
      const chunk = event.text ?? '';
      if (!chunk) return run;
      const settled = run.phase === 'streaming' ? run.steps : settleRunningSteps(run.steps, 'completed');
      return {
        ...run,
        phase: 'streaming',
        headline: 'Generating response...',
        activeToolName: null,
        streamedText: run.streamedText + chunk,
        steps: settled,
      };
    }

    case 'proposal': {
      const label = (event.text ?? '').trim() || 'Proposed changes staged for approval';
      const settled = settleRunningSteps(run.steps, 'completed');
      return {
        ...run,
        phase: 'awaiting_approval',
        headline: 'Awaiting human approval for proposed changes',
        activeToolName: null,
        steps: [
          ...settled,
          {
            id: nextStepId,
            kind: 'proposal',
            label,
            detail: event.targetPath,
            status: 'awaiting_approval',
            timestamp,
          },
        ],
      };
    }

    case 'done': {
      const settled = settleRunningSteps(run.steps, 'completed');
      return {
        ...run,
        phase: 'completed',
        headline: (event.text ?? '').trim() || 'Completed',
        activeToolName: null,
        finishedAtMs: nowMs,
        steps: settled,
      };
    }

    case 'error': {
      const errMsg = (event.error ?? event.text ?? '').trim() || 'Agent task failed.';
      const settled = settleRunningSteps(run.steps, 'error');
      return {
        ...run,
        phase: 'error',
        headline: 'Task failed',
        activeToolName: null,
        errorMessage: errMsg,
        finishedAtMs: nowMs,
        steps: [
          ...settled,
          {
            id: nextStepId,
            kind: 'error',
            label: errMsg,
            status: 'error',
            timestamp,
          },
        ],
      };
    }

    case 'usage':
    default:
      return run;
  }
}

export function finalizeAgentRun(
  run: AgentLiveRunState | null,
  outcome: {
    status: 'completed' | 'cancelled' | 'error';
    approvalBatchId?: string | null;
    errorMessage?: string | null;
    nowMs?: number;
  },
): { finalRun: AgentLiveRunState; summary: CompletedAgentRunSummary } | null {
  if (!run) return null;
  const nowMs = outcome.nowMs ?? Date.now();
  const finishedAtMs = run.finishedAtMs ?? nowMs;
  const settled = settleRunningSteps(run.steps, outcome.status === 'error' ? 'error' : 'completed');
  const nextSteps =
    outcome.status === 'error' && outcome.errorMessage && !settled.some((s) => s.kind === 'error')
      ? [
          ...settled,
          {
            id: `${run.runId}_step_${settled.length}`,
            kind: 'error' as const,
            label: outcome.errorMessage,
            status: 'error' as const,
            timestamp: new Date(nowMs).toISOString(),
          },
        ]
      : settled;

  const finalPhase: AgentLivePhase =
    outcome.status === 'completed'
      ? 'completed'
      : outcome.status === 'cancelled'
        ? 'cancelled'
        : 'error';

  const finalRun: AgentLiveRunState = {
    ...run,
    phase: finalPhase,
    activeToolName: null,
    approvalBatchId: outcome.approvalBatchId ?? run.approvalBatchId,
    errorMessage: outcome.errorMessage ?? run.errorMessage,
    finishedAtMs,
    steps: nextSteps,
  };

  const toolCount = nextSteps.filter((s) => s.kind === 'tool').length;
  const summary: CompletedAgentRunSummary = {
    runId: finalRun.runId,
    durationMs: Math.max(0, finishedAtMs - finalRun.startedAtMs),
    toolCount,
    stepCount: nextSteps.length,
    steps: nextSteps,
    finalPhase: outcome.approvalBatchId ? 'awaiting_approval' : finalPhase,
  };

  return { finalRun, summary };
}

export function formatElapsedDuration(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  if (safe < 10_000) {
    return `${(safe / 1000).toFixed(1)}s`;
  }
  const totalSec = Math.round(safe / 1000);
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}
