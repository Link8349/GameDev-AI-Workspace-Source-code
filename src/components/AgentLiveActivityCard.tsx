import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import {
  formatElapsedDuration,
  isTerminalAgentPhase,
  type AgentActivityStep,
  type AgentLiveRunState,
  type CompletedAgentRunSummary,
} from '../utils/agentLiveActivity';

interface AgentLiveActivityCardProps {
  run: AgentLiveRunState;
  onCancel?: () => void;
  onInspectApprovalBatch?: (batchId: string) => void;
  onDismissTerminal?: () => void;
}

function phaseBadgeText(phase: AgentLiveRunState['phase']): { label: string; tone: string } {
  switch (phase) {
    case 'preparing':
      return { label: 'Preparing', tone: 'text-slate-300' };
    case 'running':
      return { label: 'Thinking', tone: 'text-blue-400' };
    case 'using_tool':
      return { label: 'Using Tool', tone: 'text-blue-300' };
    case 'streaming':
      return { label: 'Responding', tone: 'text-emerald-400' };
    case 'awaiting_approval':
      return { label: 'Awaiting Approval', tone: 'text-amber-400' };
    case 'cancelled':
      return { label: 'Stopped', tone: 'text-amber-300' };
    case 'error':
      return { label: 'Failed', tone: 'text-red-400' };
    case 'completed':
      return { label: 'Completed', tone: 'text-emerald-400' };
  }
}

function StepRow({ step }: { step: AgentActivityStep }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1 text-[11px]">
      <div className="flex items-start gap-2 min-w-0">
        {step.status === 'running' ? (
          <Loader2 className="w-3 h-3 text-blue-400 animate-spin shrink-0 mt-0.5" aria-hidden="true" />
        ) : step.status === 'error' ? (
          <AlertTriangle className="w-3 h-3 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
        ) : step.status === 'awaiting_approval' ? (
          <ShieldAlert className="w-3 h-3 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
        ) : step.kind === 'tool' ? (
          <Wrench className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
        ) : (
          <Check className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
        )}
        <div className="min-w-0">
          <span
            dir="auto"
            className={
              step.kind === 'tool'
                ? 'font-mono text-slate-200'
                : step.status === 'error'
                  ? 'text-red-200'
                  : 'text-slate-300'
            }
          >
            {step.label}
          </span>
          {step.detail && (
            <span
              dir="ltr"
              className="ml-1.5 font-mono text-[10.5px] text-slate-400 break-all [unicode-bidi:isolate]"
            >
              {step.detail}
            </span>
          )}
        </div>
      </div>
      <time className="font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
        {new Date(step.timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })}
      </time>
    </div>
  );
}

/**
 * Live AI Studio-style Agent Activity card rendered at the bottom of the Agent timeline
 * while a turn is executing. Automatically replaced by the final assistant message on completion.
 */
export function AgentLiveActivityCard({
  run,
  onCancel,
  onInspectApprovalBatch,
  onDismissTerminal,
}: AgentLiveActivityCardProps) {
  const [expanded, setExpanded] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isTerminal = isTerminalAgentPhase(run.phase);

  useEffect(() => {
    if (isTerminal) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 100);
    return () => window.clearInterval(id);
  }, [isTerminal, run.runId]);

  const elapsedMs = Math.max(0, (run.finishedAtMs ?? nowMs) - run.startedAtMs);
  const phaseMeta = phaseBadgeText(run.phase);

  return (
    <section
      aria-label="Live agent activity"
      aria-live="polite"
      data-testid="agent-live-activity-card"
      data-phase={run.phase}
      className={`max-w-4xl mr-4 border rounded-md p-3.5 transition-opacity duration-150 ${
        run.phase === 'error'
          ? 'bg-[#1a1317] border-red-900/70'
          : run.phase === 'awaiting_approval'
            ? 'bg-[#17171f] border-amber-800/60'
            : 'bg-[#12161f] border-[#2b374d]'
      }`}
    >
      {/* Header Row */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {!isTerminal && run.phase !== 'awaiting_approval' ? (
            <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin shrink-0" aria-hidden="true" />
          ) : run.phase === 'awaiting_approval' ? (
            <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
          ) : run.phase === 'error' ? (
            <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" aria-hidden="true" />
          ) : (
            <Terminal className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
          )}

          <span className={`text-xs font-semibold shrink-0 ${phaseMeta.tone}`}>
            {phaseMeta.label}
          </span>
          <span aria-hidden="true" className="text-slate-600 shrink-0">
            ·
          </span>
          <span dir="auto" className="text-xs text-slate-200 truncate">
            {run.headline}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[11px] text-slate-400 tabular-nums">
            {formatElapsedDuration(elapsedMs)}
          </span>

          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-slate-100 rounded transition-colors"
          >
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span className="tabular-nums">
              {run.steps.length} {run.steps.length === 1 ? 'step' : 'steps'}
            </span>
          </button>

          {!isTerminal && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-red-300 border border-red-900/70 hover:bg-red-950/50 rounded transition-colors"
            >
              <Square className="w-2.5 h-2.5" aria-hidden="true" />
              Stop
            </button>
          )}

          {isTerminal && onDismissTerminal && (
            <button
              type="button"
              onClick={onDismissTerminal}
              className="text-[11px] text-slate-400 hover:text-slate-200"
            >
              Dismiss
            </button>
          )}
        </div>
      </div>

      {/* Expandable Steps Timeline */}
      {expanded && run.steps.length > 0 && (
        <div className="mt-2.5 pt-2 border-t border-[#1e2636] divide-y divide-[#1a2130]">
          {run.steps.map((step) => (
            <StepRow key={step.id} step={step} />
          ))}
        </div>
      )}

      {/* Live Streaming Text Preview */}
      {run.streamedText && (
        <div
          dir="auto"
          className="mt-2.5 pt-2.5 border-t border-[#1e2636] text-[13px] leading-relaxed text-slate-200 whitespace-pre-wrap break-words [unicode-bidi:plaintext]"
        >
          {run.streamedText}
        </div>
      )}

      {/* Error Detail */}
      {run.phase === 'error' && run.errorMessage && (
        <p role="alert" className="mt-2 text-xs text-red-200 leading-relaxed">
          {run.errorMessage}
        </p>
      )}

      {/* Direct Approval Action */}
      {run.approvalBatchId && onInspectApprovalBatch && (
        <div className="mt-2.5 pt-2.5 border-t border-[#1e2636]">
          <button
            type="button"
            onClick={() => onInspectApprovalBatch(run.approvalBatchId!)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Inspect Proposed Diff &amp; Approve
          </button>
        </div>
      )}
    </section>
  );
}

interface CompletedRunSummaryBarProps {
  summary: CompletedAgentRunSummary;
}

/**
 * Quiet collapsible step summary attached to a completed turn after the live activity
 * card has transitioned into the final assistant response.
 */
export function CompletedRunSummaryBar({ summary }: CompletedRunSummaryBarProps) {
  const [open, setOpen] = useState(false);

  if (summary.steps.length === 0) return null;

  return (
    <div data-testid="agent-completed-run-summary" className="mb-2.5 pb-2 border-b border-[#1e2533]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-slate-200 transition-colors"
      >
        {open ? (
          <ChevronDown className="w-3 h-3 text-slate-500" aria-hidden="true" />
        ) : (
          <ChevronRight className="w-3 h-3 text-slate-500" aria-hidden="true" />
        )}
        <span className="font-mono tabular-nums">
          {summary.finalPhase === 'cancelled'
            ? 'Stopped'
            : summary.finalPhase === 'error'
              ? 'Failed'
              : 'Completed'}{' '}
          in {formatElapsedDuration(summary.durationMs)}
        </span>
        <span aria-hidden="true" className="text-slate-600">
          ·
        </span>
        <span className="tabular-nums">
          {summary.stepCount} {summary.stepCount === 1 ? 'step' : 'steps'}
          {summary.toolCount > 0 ? ` (${summary.toolCount} tool${summary.toolCount === 1 ? '' : 's'})` : ''}
        </span>
      </button>

      {open && (
        <div className="mt-1.5 pl-2 border-t border-[#1a2130] divide-y divide-[#1a2130]">
          {summary.steps.map((step) => (
            <StepRow key={step.id} step={step} />
          ))}
        </div>
      )}
    </div>
  );
}
