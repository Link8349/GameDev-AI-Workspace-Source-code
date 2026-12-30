import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Box,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileDiff,
  GitBranch,
  History,
  Info,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Server,
  ShieldAlert,
  ShieldCheck,
  StepForward,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  ApproveExecutionPlanInput,
  CancelExecutionTaskInput,
  CreateExecutionStepInput,
  CreateExecutionTaskInput,
  CreateWorktreeInput,
  ExecuteExecutionTaskInput,
  ExecutionMode,
  ExecutionOperationKind,
  ExecutionProviderId,
  ExecutionReplayResult,
  ExecutionRollbackResult,
  ExecutionState,
  ExecutionTaskDetail,
  ExecutionWorkspaceSnapshot,
  ExternalChangeDetectionResult,
  OrcaDiagnosticsReport,
  Project,
  ProviderCapabilityStatus,
  RemoveWorktreeInput,
  ReplayExecutionTaskInput,
  RevalidateExecutionTaskInput,
  RollbackExecutionTaskInput,
  RuntimeEnvironment,
  SwitchTaskProviderInput,
  SwitchTaskProviderResult,
  TeamWorkspaceSnapshot,
  UnityApprovalRequestRecord,
  UnityBuildInput,
  UnityCreateProjectInput,
  UnityDecideApprovalInput,
  UnityInstallEditorInput,
  UnityInstallPipelineInput,
  UnityInvokePipelineInput,
  UnityJobRecord,
  UnityOpenProjectInput,
  UnityRecompileInput,
  UnityRequestApprovalInput,
  UnityRevokeApprovalInput,
  UnityTestRunInput,
  UnityWorkspaceSnapshot,
} from '../../shared/types';
import { ContextualHelp } from './ContextualHelp';
import { ScrollableTabBar } from './ScrollableTabBar';
import { UnityCliPanel } from './UnityCliPanel';
import { resolveActiveActorMemberId } from '../utils/actorIdentity';

type ExecutionViewTab = 'active' | 'providers' | 'unity' | 'verification' | 'history' | 'environment';

interface ExecutionWorkspaceProps {
  project: Project | null;
  runtime: RuntimeEnvironment;
  workspace: ExecutionWorkspaceSnapshot | null;
  orcaDiagnostics: OrcaDiagnosticsReport | null;
  unityWorkspace?: UnityWorkspaceSnapshot | null;
  unityLoading?: boolean;
  teamSnapshot: TeamWorkspaceSnapshot | null;
  activeMemberId: string | null;
  availableFilePaths: string[];
  activeModel: string;
  onChangeMode: (mode: ExecutionMode) => Promise<void>;
  onRefreshProviders: () => Promise<void>;
  onSetDefaultProvider: (providerId: ExecutionProviderId) => Promise<void>;
  onRefreshOrcaDiagnostics: () => Promise<void>;
  onTestOrcaConnection: () => Promise<void>;
  onOpenOrcaApp: () => Promise<void>;
  onSwitchTaskProvider: (input: SwitchTaskProviderInput) => Promise<SwitchTaskProviderResult>;
  onDetectExternalChanges: (taskId: string) => Promise<ExternalChangeDetectionResult>;
  onRefreshWorktrees: () => Promise<void>;
  onCreateWorktree: (input: CreateWorktreeInput) => Promise<void>;
  onRemoveWorktree: (input: RemoveWorktreeInput) => Promise<void>;
  onCreateTask: (input: CreateExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  onApprovePlan: (input: ApproveExecutionPlanInput) => Promise<ExecutionTaskDetail>;
  onExecuteTask: (input: ExecuteExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  onRevalidateTask: (input: RevalidateExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  onRollbackTask: (input: RollbackExecutionTaskInput) => Promise<ExecutionRollbackResult>;
  onReplayTask: (input: ReplayExecutionTaskInput) => Promise<ExecutionReplayResult>;
  onCancelTask: (input: CancelExecutionTaskInput) => Promise<ExecutionTaskDetail>;
  onRefreshUnity?: () => Promise<void>;
  onRequestUnityApproval?: (input: UnityRequestApprovalInput) => Promise<UnityApprovalRequestRecord>;
  onDecideUnityApproval?: (input: UnityDecideApprovalInput) => Promise<UnityApprovalRequestRecord>;
  onRevokeUnityApproval?: (input: UnityRevokeApprovalInput) => Promise<{ revoked: boolean }>;
  onOpenUnityProject?: (input: UnityOpenProjectInput) => Promise<UnityJobRecord>;
  onCreateLocalUnityProject?: (input: UnityCreateProjectInput) => Promise<UnityJobRecord>;
  onInstallUnityEditor?: (input: UnityInstallEditorInput) => Promise<UnityJobRecord>;
  onRunUnityBuild?: (input: UnityBuildInput) => Promise<UnityJobRecord>;
  onRunUnityTests?: (input: UnityTestRunInput) => Promise<UnityJobRecord>;
  onRecompileUnityScripts?: (input: UnityRecompileInput) => Promise<UnityJobRecord>;
  onCancelUnityJob?: (projectId: string, jobId: string) => Promise<void>;
  onInstallUnityPipeline?: (input: UnityInstallPipelineInput) => Promise<UnityJobRecord>;
  onInvokeUnityPipeline?: (input: UnityInvokePipelineInput) => Promise<UnityJobRecord>;
  onOpenFile: (relativePath: string) => void;
  onOpenHelpTopic: (topicId: string) => void;
}

const LIFECYCLE_STAGES: ExecutionState[] = [
  'IDLE',
  'PLANNING',
  'VALIDATION',
  'AWAITING_APPROVAL',
  'EXECUTING',
  'VERIFYING',
  'COMPLETED',
];

export const MODE_OPTIONS: Array<{ id: ExecutionMode; label: string; summary: string }> = [
  {
    id: 'flexible',
    label: 'Flexible Mode',
    summary: 'Routine non-destructive steps allowed within granted permissions; sensitive ops require explicit approval.',
  },
  {
    id: 'controlled',
    label: 'Controlled Mode',
    summary: 'Requires a validated structured plan and explicit human approval before executing steps in sequence.',
  },
  {
    id: 'strict_deterministic',
    label: 'Strict Deterministic',
    summary: 'Pins Git + file fingerprint, fixed seed, strict scope lock, zero silent retries, full post-task verification.',
  },
];

export function getExecutionModeBanner(
  mode: ExecutionMode,
  determinismNotice?: string | null,
): { modeLabel: string; modeSummary: string; frameworkNotice: string } {
  const selected = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[1];
  const fallbackNotice =
    'Deterministic execution safeguards improve reproducibility and auditability, but cannot guarantee identical outputs from probabilistic LLMs or nondeterministic external tools.';
  return {
    modeLabel: selected.label,
    modeSummary: selected.summary,
    frameworkNotice: determinismNotice?.trim() || fallbackNotice,
  };
}

function stateTone(state: ExecutionState): string {
  switch (state) {
    case 'COMPLETED':
      return 'text-emerald-300 bg-emerald-950/60 border-emerald-800/70';
    case 'EXECUTING':
    case 'VERIFYING':
      return 'text-blue-300 bg-blue-950/60 border-blue-800/70';
    case 'AWAITING_APPROVAL':
      return 'text-amber-300 bg-amber-950/60 border-amber-800/70';
    case 'BLOCKED':
    case 'VERIFICATION_FAILED':
    case 'ROLLBACK_REQUIRED':
    case 'FAILED':
    case 'REJECTED':
      return 'text-red-300 bg-red-950/60 border-red-800/70';
    default:
      return 'text-slate-300 bg-[#19202e] border-[#252d3d]';
  }
}

function capabilityTone(status: ProviderCapabilityStatus): string {
  switch (status) {
    case 'VERIFIED':
      return 'text-emerald-300 bg-emerald-950/60 border-emerald-800/70';
    case 'LIMITED':
      return 'text-amber-300 bg-amber-950/60 border-amber-800/70';
    case 'UNSUPPORTED':
      return 'text-slate-400 bg-[#121620] border-[#252d3d]';
    default:
      return 'text-red-300 bg-red-950/50 border-red-900/60';
  }
}

export function ExecutionWorkspace({
  project,
  runtime,
  workspace,
  orcaDiagnostics,
  unityWorkspace = null,
  unityLoading = false,
  teamSnapshot,
  activeMemberId,
  availableFilePaths,
  activeModel,
  onChangeMode,
  onRefreshProviders,
  onSetDefaultProvider,
  onRefreshOrcaDiagnostics,
  onTestOrcaConnection,
  onOpenOrcaApp,
  onSwitchTaskProvider,
  onDetectExternalChanges,
  onRefreshWorktrees,
  onCreateWorktree,
  onRemoveWorktree,
  onCreateTask,
  onApprovePlan,
  onExecuteTask,
  onRevalidateTask,
  onRollbackTask,
  onReplayTask,
  onCancelTask,
  onRefreshUnity,
  onRequestUnityApproval,
  onDecideUnityApproval,
  onRevokeUnityApproval,
  onOpenUnityProject,
  onCreateLocalUnityProject,
  onInstallUnityEditor,
  onRunUnityBuild,
  onRunUnityTests,
  onRecompileUnityScripts,
  onCancelUnityJob,
  onInstallUnityPipeline,
  onInvokeUnityPipeline,
  onOpenFile,
  onOpenHelpTopic,
}: ExecutionWorkspaceProps) {
  const [subTab, setSubTab] = useState<ExecutionViewTab>('active');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [showPlannerForm, setShowPlannerForm] = useState(false);
  const [switchReason, setSwitchReason] = useState('');
  const [externalCheckResult, setExternalCheckResult] = useState<ExternalChangeDetectionResult | null>(null);

  // Task planner form state
  const [objective, setObjective] = useState('Add deterministic dash cooldown tuning script');
  const [selectedProvider, setSelectedProvider] = useState<ExecutionProviderId>('native_gemini');
  const [selectedWorktreeId, setSelectedWorktreeId] = useState<string>('');
  const [seedInput, setSeedInput] = useState('1337');
  const [promptVersion, setPromptVersion] = useState('v1.2.0-det');
  const [stepOp, setStepOp] = useState<ExecutionOperationKind>('file_create');
  const [targetFile, setTargetFile] = useState('Assets/Scripts/Movement/DashTuningConfig.cs');
  const [proposedContent, setProposedContent] = useState(
    `using UnityEngine;\n\nnamespace ChronoStride.Movement\n{\n    [CreateAssetMenu(fileName = "DashTuningConfig", menuName = "ChronoStride/Dash Tuning Config")]\n    public class DashTuningConfig : ScriptableObject\n    {\n        public float dashImpulse = 14.5f;\n        public float dashCooldownSeconds = 1.25f;\n        public int deterministicSeed = 1337;\n    }\n}\n`,
  );
  const [includeSensitiveStep, setIncludeSensitiveStep] = useState(false);

  // Managed Worktree creation form state
  const [wtBranchName, setWtBranchName] = useState('feat/isolated-agent-task');
  const [wtName, setWtName] = useState('');

  // Approval & Replay checkboxes
  const [sensitiveApprovals, setSensitiveApprovals] = useState<Record<string, boolean>>({});
  const [replayReauthSteps, setReplayReauthSteps] = useState<Record<string, boolean>>({});

  const activeMode: ExecutionMode = workspace?.activeMode ?? 'controlled';
  const defaultProvider: ExecutionProviderId = workspace?.defaultProvider ?? 'native_gemini';
  const providers = workspace?.providers ?? [];
  const worktrees = workspace?.worktrees ?? [];
  const worktreeConflicts = workspace?.worktreeConflicts ?? [];
  const tasks = workspace?.tasks ?? [];

  const selectedDetail: ExecutionTaskDetail | null = useMemo(() => {
    if (tasks.length === 0) return null;
    if (selectedTaskId) {
      const match = tasks.find((t) => t.task.id === selectedTaskId);
      if (match) return match;
    }
    return tasks[0];
  }, [tasks, selectedTaskId]);

  const activeMember = useMemo(
    () => teamSnapshot?.members.find((m) => m.id === activeMemberId) ?? teamSnapshot?.members[0] ?? null,
    [teamSnapshot, activeMemberId],
  );

  const actorId = resolveActiveActorMemberId(activeMember?.id ?? activeMemberId, teamSnapshot?.members);
  const activeAgentId = activeMember?.agentName ?? 'Local Gemini CLI Agent';

  const runAction = async (fn: () => Promise<void>) => {
    setErrorBanner(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Execution operation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTaskSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project) return;

    const cleanTarget = targetFile.trim();
    const steps: CreateExecutionStepInput[] = [
      {
        title: `${stepOp.replace('_', ' ')} ${cleanTarget.split('/').pop() || cleanTarget}`,
        description: objective.trim(),
        operationType: stepOp,
        targetPath: cleanTarget,
        proposedContent:
          stepOp === 'file_create' || stepOp === 'file_modify' || stepOp === 'config_change'
            ? proposedContent
            : undefined,
      },
    ];

    const targetFiles = [cleanTarget];
    const allowedOperations: ExecutionOperationKind[] = [
      'file_read',
      'file_create',
      'file_modify',
      'file_rename',
      'config_change',
    ];
    if (stepOp === 'file_delete') {
      allowedOperations.push('file_delete');
    }

    if (includeSensitiveStep) {
      const manifestTarget = availableFilePaths.includes('Packages/manifest.json')
        ? 'Packages/manifest.json'
        : cleanTarget;
      if (!targetFiles.includes(manifestTarget)) targetFiles.push(manifestTarget);
      steps.push({
        title: 'Update workspace config metadata (sensitive)',
        description: 'Audited configuration step requiring explicit sensitive-operation confirmation.',
        operationType: 'config_change',
        targetPath: manifestTarget,
        proposedContent:
          manifestTarget === 'Packages/manifest.json'
            ? `{\n  "dependencies": {\n    "com.unity.cinemachine": "3.1.2",\n    "com.unity.inputsystem": "1.11.2",\n    "com.unity.render-pipelines.universal": "17.0.3",\n    "com.unity.test-framework": "1.4.5",\n    "com.unity.textmeshpro": "3.0.9"\n  }\n}\n`
            : proposedContent,
      });
    }

    await runAction(async () => {
      const created = await onCreateTask({
        projectId: project.id,
        agentId: activeAgentId,
        userId: activeMember?.displayName ?? 'Local Developer',
        memberId: activeMember?.id,
        objective: objective.trim(),
        executionMode: activeMode,
        executionProvider: selectedProvider,
        providerWorktreeId: selectedWorktreeId || undefined,
        model: activeModel,
        seed: Number.parseInt(seedInput, 10) || 1337,
        promptVersion: promptVersion.trim() || 'v1.2.0-det',
        allowedOperations,
        targetFiles,
        steps,
      });
      setSelectedTaskId(created.task.id);
      setShowPlannerForm(false);
      setSubTab('active');
    });
  };

  const handleLoadExistingFileIntoForm = (path: string) => {
    setTargetFile(path);
    setStepOp('file_modify');
    setObjective(`Deterministic update to ${path.split('/').pop()}`);
  };

  if (!project) {
    return (
      <div className="flex-1 flex items-center justify-center bg-[#0e1116] text-xs text-slate-400">
        Select or register a game project to use the Deterministic Agent Execution Framework.
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0e1116] overflow-hidden">
      {/* Header Bar */}
      <div className="px-4 py-2.5 bg-[#141821] border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            <h2 className="text-xs font-semibold text-slate-100">Deterministic Agent Execution Framework</h2>
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#0e1116] border border-[#252d3d] text-slate-400">
              {tasks.length} task{tasks.length === 1 ? '' : 's'}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5">
            <span>
              Assigned Agent: <span className="font-mono text-slate-200">{activeAgentId}</span>
            </span>
            <span aria-hidden="true" className="text-slate-600">
              {' · '}
            </span>
            <span>
              Default Provider: <span className="font-mono text-emerald-300">{defaultProvider}</span>
            </span>
            <span aria-hidden="true" className="text-slate-600">
              {' · '}
            </span>
            <span>
              Active Locks: <span className="font-mono text-slate-200">{workspace?.activeLocks.length ?? 0}</span>
            </span>
          </p>
        </div>

        {/* Execution Mode Selector + Contextual Help + New Structured Task */}
        <div className="flex items-center gap-2 flex-wrap">
          <ContextualHelp
            title="Execution Modes"
            explanation="Flexible allows routine non-destructive edits while gating sensitive actions. Controlled requires approving a structured plan first. Strict Deterministic pins Git commit, file hashes, seed, and rejects any unplanned tool call."
            warning="Strict Deterministic Mode cannot force a probabilistic LLM to emit identical text, but guarantees verified, plan-bound local file mutations."
            helpTopicId="chapter-c"
            onOpenHelpTopic={onOpenHelpTopic}
            align="right"
          />
          <div
            role="group"
            aria-label="Execution Mode"
            className="flex items-center gap-1 p-0.5 bg-[#0e1116] border border-[#252d3d] rounded"
          >
            {MODE_OPTIONS.map((m) => {
              const selected = activeMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={busy}
                  onClick={() => runAction(() => onChangeMode(m.id))}
                  title={m.summary}
                  aria-pressed={selected}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors ${
                    selected
                      ? m.id === 'strict_deterministic'
                        ? 'bg-blue-600 text-white'
                        : 'bg-[#1f293d] text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowPlannerForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded transition-colors"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            {showPlannerForm ? 'Close Planner' : 'New Structured Task'}
          </button>
        </div>
      </div>

      {/* Active Execution Mode & Honest Determinism Disclosure Banner */}
      {(() => {
        const banner = getExecutionModeBanner(activeMode, workspace?.determinismNotice);
        return (
          <div className="px-4 py-2 bg-[#141925] border-b border-[#252d3d] flex items-start gap-2 text-[11px] text-slate-300 shrink-0">
            <Info className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5 leading-relaxed">
              <p>
                <span className="font-semibold text-slate-100">{banner.modeLabel}:</span>{' '}
                {banner.modeSummary}
              </p>
              <p className="text-[10.5px] text-slate-400">
                <span className="font-medium text-slate-300">Deterministic Framework Notice:</span>{' '}
                {banner.frameworkNotice}
              </p>
            </div>
          </div>
        );
      })()}

      {errorBanner && (
        <div
          role="alert"
          className="px-4 py-2 bg-red-950/60 border-b border-red-900/70 flex items-center justify-between gap-2 text-xs text-red-200 shrink-0"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            {errorBanner}
          </span>
          <button type="button" onClick={() => setErrorBanner(null)} className="text-[11px] underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <ScrollableTabBar
        ariaLabel="Execution workspace sections"
        activeTab={subTab}
        onSelectTab={setSubTab}
        className="px-4 py-1.5 bg-[#11151e] border-b border-[#252d3d]"
        tabs={[
          { id: 'active', label: 'Plan & Live Execution', icon: Terminal },
          { id: 'providers', label: 'Providers & Worktrees', icon: Server, count: worktrees.length },
          { id: 'unity', label: 'Unity CLI', icon: Box, count: unityWorkspace?.recentJobs.length },
          { id: 'verification', label: 'Verification & Diffs', icon: FileDiff },
          { id: 'history', label: 'Execution History', icon: History, count: tasks.length },
          { id: 'environment', label: 'Locks & Environment', icon: Lock },
        ]}
      />

      {/* Main Content Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Structured Task Creation Drawer */}
        {showPlannerForm && (
          <form
            onSubmit={handleCreateTaskSubmit}
            className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-slate-100">
                  Create Structured Execution Specification ({activeMode.replace('_', ' ')})
                </h3>
                <ContextualHelp
                  title="Execution Provider Selection"
                  explanation="Each new task binds permanently to its chosen Execution Provider for that attempt. Unavailable or unverified providers are disabled explicitly — the workspace never silently falls back to another provider."
                  warning="Orca-managed Agent inspects the local Orca CLI via official JSON commands and remains fail-closed (INSUFFICIENT/UNVERIFIED) unless verified mutation interception hooks are reported."
                  helpTopicId="chapter-c"
                  onOpenHelpTopic={onOpenHelpTopic}
                />
              </div>
              <span className="font-mono text-[11px] text-slate-400">Validated on backend before execution</span>
            </div>

            {/* Execution Provider Selector (Fail-Closed: disables unavailable providers, never silently falls back) */}
            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">Execution Provider (Authoritative Control Plane)</label>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {(providers.length > 0
                  ? providers
                  : [
                      {
                        id: 'native_gemini' as const,
                        displayName: 'Native Agent Bridge (Local Gemini CLI)',
                        available: true,
                        connected: true,
                        version: 'bridge-v1.2.0',
                        approvalEnforcementLevel: 'FULL' as const,
                        executionTrustLevel: 'VERIFIED' as const,
                        unavailableReason: null,
                        warnings: [],
                      },
                      {
                        id: 'orca_gemini' as const,
                        displayName: 'Orca-managed Agent (Orca CLI)',
                        available: false,
                        connected: false,
                        version: null,
                        approvalEnforcementLevel: 'INSUFFICIENT' as const,
                        executionTrustLevel: 'UNVERIFIED' as const,
                        unavailableReason:
                          'Orca CLI binary was not detected on this host. Install Orca Desktop & CLI or configure GAMEDEV_ORCA_BIN.',
                        warnings: [],
                      },
                    ]
                ).map((p) => {
                  const strictBlocked =
                    activeMode === 'strict_deterministic' &&
                    (p.approvalEnforcementLevel !== 'FULL' || p.executionTrustLevel !== 'VERIFIED');
                  const disabled = !p.available || strictBlocked;
                  const isSelected = selectedProvider === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => setSelectedProvider(p.id)}
                      className={`p-2.5 text-left rounded border transition-colors ${
                        disabled
                          ? 'bg-[#0c0f15] border-[#222938] opacity-60 cursor-not-allowed'
                          : isSelected
                            ? 'bg-[#172133] border-blue-500 text-slate-100'
                            : 'bg-[#0e1116] border-[#252d3d] hover:border-slate-500 text-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-100">{p.displayName}</span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono border rounded ${
                            p.available
                              ? 'text-emerald-300 bg-emerald-950/60 border-emerald-800/70'
                              : 'text-red-300 bg-red-950/60 border-red-900/70'
                          }`}
                        >
                          {p.available ? 'AVAILABLE' : 'DISABLED'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-slate-400">
                        <span>Enforcement: {p.approvalEnforcementLevel}</span>
                        <span>·</span>
                        <span>Trust: {p.executionTrustLevel}</span>
                        {p.version && (
                          <>
                            <span>·</span>
                            <span>{p.version}</span>
                          </>
                        )}
                      </div>
                      {disabled && (
                        <p className="mt-1 text-[10px] text-amber-300 leading-snug">
                          {p.unavailableReason ||
                            'Blocked in Strict Deterministic Mode because approval enforcement is not FULL/VERIFIED.'}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {worktrees.length > 0 && (
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Associated Git Worktree (Optional)
                </label>
                <select
                  value={selectedWorktreeId}
                  onChange={(e) => setSelectedWorktreeId(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                >
                  <option value="">Main project working tree</option>
                  {worktrees
                    .filter((w) => !w.isMain && w.lifecycleState !== 'removed')
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.branchName} ({w.lifecycleState}) — {w.worktreePath}
                      </option>
                    ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">Task Objective</label>
                <input
                  type="text"
                  required
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Fixed Seed</label>
                  <input
                    type="number"
                    value={seedInput}
                    onChange={(e) => setSeedInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Prompt Version</label>
                  <input
                    type="text"
                    value={promptVersion}
                    onChange={(e) => setPromptVersion(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Operation Type</label>
                <select
                  value={stepOp}
                  onChange={(e) => setStepOp(e.target.value as ExecutionOperationKind)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100"
                >
                  <option value="file_create">file_create</option>
                  <option value="file_modify">file_modify</option>
                  <option value="config_change">config_change (sensitive)</option>
                  <option value="file_delete">file_delete (sensitive)</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">Target File Path (Project-Relative)</label>
                <input
                  type="text"
                  required
                  value={targetFile}
                  onChange={(e) => setTargetFile(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 focus:border-blue-500 focus:outline-none"
                />
                {availableFilePaths.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {availableFilePaths.slice(0, 4).map((fp) => (
                      <button
                        key={fp}
                        type="button"
                        onClick={() => handleLoadExistingFileIntoForm(fp)}
                        className="text-[10px] font-mono text-blue-400 hover:text-blue-300"
                      >
                        {fp}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {stepOp !== 'file_delete' && (
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Proposed File Content</label>
                <textarea
                  rows={5}
                  value={proposedContent}
                  onChange={(e) => setProposedContent(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0e1116] border border-[#252d3d] rounded text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeSensitiveStep}
                  onChange={(e) => setIncludeSensitiveStep(e.target.checked)}
                  className="rounded border-[#252d3d] bg-[#0e1116]"
                />
                Include audited sensitive config step (tests double-approval gate)
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowPlannerForm(false)}
                  className="px-3 py-1.5 text-xs text-slate-300 border border-[#252d3d] rounded hover:bg-[#191f2b]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded"
                >
                  Validate &amp; Stage Plan
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Sub-tab 1: Active Task Plan, State Machine & Live Execution */}
        {subTab === 'active' && (
          <>
            {!selectedDetail ? (
              <div className="p-8 bg-[#141821] border border-[#252d3d] rounded-md text-center space-y-3">
                <Cpu className="w-8 h-8 text-slate-500 mx-auto" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-slate-200">No Deterministic Tasks Staged Yet</h3>
                <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
                  Stage a structured execution task to pin the project state fingerprint, validate permissions and multi-agent file locks on the backend, approve steps explicitly, and verify every outcome with safe rollback &amp; replay.
                </p>
                <button
                  type="button"
                  onClick={() => setShowPlannerForm(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Create First Structured Task
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Task Header & Explicit State Machine Bar */}
                <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-2 py-0.5 text-[11px] font-mono font-semibold border rounded ${stateTone(selectedDetail.task.state)}`}
                        >
                          {selectedDetail.task.state}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">{selectedDetail.task.id}</span>
                        <span className="font-mono text-[11px] text-blue-400">
                          mode:{selectedDetail.task.executionMode}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          seed:{selectedDetail.task.seed}
                        </span>
                        {selectedDetail.task.replayedFromTaskId && (
                          <span className="font-mono text-[10px] text-purple-300">
                            replayed-from:{selectedDetail.task.replayedFromTaskId}
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-semibold text-slate-100">{selectedDetail.task.objective}</h3>
                      <p className="text-[11px] text-slate-400 font-mono">
                        Base Commit: {selectedDetail.task.baseGitCommit.slice(0, 12)} · Fingerprint:{' '}
                        {selectedDetail.task.projectStateFingerprint.fingerprintHash.slice(0, 14)} · Step{' '}
                        {Math.min(selectedDetail.task.currentStepIndex, selectedDetail.task.plannedSteps.length)}/
                        {selectedDetail.task.plannedSteps.length}
                      </p>
                    </div>

                    {/* Primary Action Controls */}
                    <div className="flex items-center gap-2 flex-wrap">
                      {selectedDetail.task.state === 'AWAITING_APPROVAL' && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(async () => {
                                const approvedStepIds = selectedDetail.task.plannedSteps.map((s) => s.id);
                                const sensitiveIds = selectedDetail.task.plannedSteps
                                  .filter((s) => s.requiresSensitiveApproval && sensitiveApprovals[s.id])
                                  .map((s) => s.id);
                                await onApprovePlan({
                                  taskId: selectedDetail.task.id,
                                  actorMemberId: actorId,
                                  decision: 'approve',
                                  approvedStepIds,
                                  sensitiveApprovalStepIds: sensitiveIds,
                                });
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            Approve Plan
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(async () => {
                                await onApprovePlan({
                                  taskId: selectedDetail.task.id,
                                  actorMemberId: actorId,
                                  decision: 'reject',
                                  reason: 'Plan rejected during review',
                                });
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-200 border border-red-900/70 hover:bg-red-950/50 rounded"
                          >
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            Reject
                          </button>
                        </>
                      )}

                      {selectedDetail.task.state === 'EXECUTING' && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(async () => {
                                await onExecuteTask({
                                  taskId: selectedDetail.task.id,
                                  actorMemberId: actorId,
                                });
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded"
                          >
                            <Play className="w-3.5 h-3.5" aria-hidden="true" />
                            Execute Approved Steps
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(async () => {
                                await onExecuteTask({
                                  taskId: selectedDetail.task.id,
                                  actorMemberId: actorId,
                                  stopAfterOneStep: true,
                                });
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-200 border border-[#252d3d] hover:bg-[#19202e] rounded"
                          >
                            <StepForward className="w-3.5 h-3.5" aria-hidden="true" />
                            Step Once
                          </button>
                        </>
                      )}

                      {selectedDetail.task.state === 'BLOCKED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await onRevalidateTask({
                                taskId: selectedDetail.task.id,
                                actorMemberId: actorId,
                                resolution: 'rebaseline',
                              });
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-amber-600 hover:bg-amber-500 rounded"
                        >
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                          Revalidate &amp; Rebaseline
                        </button>
                      )}

                      {(selectedDetail.task.state === 'COMPLETED' ||
                        selectedDetail.task.state === 'VERIFICATION_FAILED' ||
                        selectedDetail.task.state === 'ROLLBACK_REQUIRED' ||
                        selectedDetail.snapshots.length > 0) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await onRollbackTask({
                                taskId: selectedDetail.task.id,
                                actorMemberId: actorId,
                              });
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-amber-200 border border-amber-800/70 hover:bg-amber-950/50 rounded"
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                          Safe Rollback
                        </button>
                      )}

                      {selectedDetail.task.state === 'COMPLETED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              const reauthIds = selectedDetail.task.plannedSteps
                                .filter((s) => s.isNonIdempotentSideEffect && replayReauthSteps[s.id])
                                .map((s) => s.id);
                              const res = await onReplayTask({
                                sourceTaskId: selectedDetail.task.id,
                                actorMemberId: actorId,
                                reauthorizedStepIds: reauthIds,
                              });
                              setSelectedTaskId(res.replayedTask.task.id);
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-blue-200 border border-blue-800/70 hover:bg-blue-950/50 rounded"
                        >
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                          Replay Task
                        </button>
                      )}

                      {!['COMPLETED', 'REJECTED', 'CANCELLED'].includes(selectedDetail.task.state) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await onCancelTask({
                                taskId: selectedDetail.task.id,
                                actorMemberId: actorId,
                              });
                            })
                          }
                          className="px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200 border border-[#252d3d] rounded"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Lifecycle State Machine Pipeline */}
                  <div className="flex items-center gap-1 overflow-x-auto pt-1">
                    {LIFECYCLE_STAGES.map((stage, idx) => {
                      const reached =
                        selectedDetail.task.state === stage ||
                        selectedDetail.transitions.some((t) => t.toState === stage);
                      const isCurrent = selectedDetail.task.state === stage;
                      return (
                        <div key={stage} className="flex items-center gap-1 shrink-0">
                          <span
                            className={`px-2 py-0.5 text-[10px] font-mono rounded border ${
                              isCurrent
                                ? 'bg-blue-600/30 border-blue-500 text-blue-200 font-semibold'
                                : reached
                                  ? 'bg-[#192233] border-[#2c3a54] text-slate-200'
                                  : 'bg-[#0e1116] border-[#1f2633] text-slate-500'
                            }`}
                          >
                            {stage}
                          </span>
                          {idx < LIFECYCLE_STAGES.length - 1 && <span className="text-slate-600 text-[10px]">→</span>}
                        </div>
                      );
                    })}
                  </div>

                  {(selectedDetail.task.blockReason || selectedDetail.task.errorMessage) && (
                    <div className="p-2.5 bg-red-950/40 border border-red-900/60 rounded text-xs text-red-200 flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-400" aria-hidden="true" />
                      <span>{selectedDetail.task.blockReason ?? selectedDetail.task.errorMessage}</span>
                    </div>
                  )}

                  {/* Unified Agent Activity Monitor + External Change Detection + Safe Provider Switching */}
                  <div className="pt-2 border-t border-[#222938] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                        <Activity className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                        <span>Unified Agent Activity &amp; Control Plane</span>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              const res = await onDetectExternalChanges(selectedDetail.task.id);
                              setExternalCheckResult(res);
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded"
                        >
                          <ScanSearch className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                          Check External Changes
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-[11px] font-mono">
                      <div className="p-2 bg-[#0e1116] border border-[#222938] rounded">
                        <span className="block text-[10px] text-slate-500">Provider</span>
                        <span className="text-emerald-300">
                          {selectedDetail.task.executionProvider ?? 'native_gemini'}
                        </span>
                      </div>
                      <div className="p-2 bg-[#0e1116] border border-[#222938] rounded">
                        <span className="block text-[10px] text-slate-500">Session / Attempt</span>
                        <span className="text-slate-200 truncate block">
                          {selectedDetail.task.providerSessionId
                            ? selectedDetail.task.providerSessionId.slice(0, 14)
                            : 'none'}{' '}
                          (#{selectedDetail.task.attemptNumber ?? 1})
                        </span>
                      </div>
                      <div className="p-2 bg-[#0e1116] border border-[#222938] rounded">
                        <span className="block text-[10px] text-slate-500">Worktree</span>
                        <span className="text-slate-200 truncate block">
                          {selectedDetail.task.providerWorktreeId ?? 'main-tree'}
                        </span>
                      </div>
                      <div className="p-2 bg-[#0e1116] border border-[#222938] rounded">
                        <span className="block text-[10px] text-slate-500">Approval Status</span>
                        <span className="text-slate-200">
                          {selectedDetail.task.approvedPlanHash ? 'Approved' : 'Unapproved'} (
                          {selectedDetail.task.approvalEnforcementLevel ?? 'FULL'})
                        </span>
                      </div>
                      <div className="p-2 bg-[#0e1116] border border-[#222938] rounded">
                        <span className="block text-[10px] text-slate-500">Verification</span>
                        <span
                          className={
                            selectedDetail.task.verificationReport?.passed
                              ? 'text-emerald-300'
                              : selectedDetail.task.verificationReport
                                ? 'text-red-300'
                                : 'text-slate-400'
                          }
                        >
                          {selectedDetail.task.verificationReport
                            ? selectedDetail.task.verificationReport.passed
                              ? 'PASSED'
                              : 'FAILED'
                            : 'PENDING'}
                        </span>
                      </div>
                    </div>

                    {externalCheckResult && externalCheckResult.taskId === selectedDetail.task.id && (
                      <div
                        className={`p-2.5 rounded border text-xs ${
                          externalCheckResult.hasExternalChanges
                            ? 'bg-amber-950/45 border-amber-800/70 text-amber-200'
                            : 'bg-emerald-950/35 border-emerald-800/60 text-emerald-200'
                        }`}
                      >
                        <div className="font-medium">{externalCheckResult.summary}</div>
                        {externalCheckResult.hasExternalChanges && (
                          <div className="mt-1 font-mono text-[11px] text-amber-100">
                            Files: {[...externalCheckResult.modifiedFiles, ...externalCheckResult.untrackedFiles].join(', ') || 'Git drift detected'}
                            {' · '}External changes NEVER inherit prior approvals.
                          </div>
                        )}
                      </div>
                    )}

                    {/* Safe Reconciled Provider Switching Control */}
                    {!['COMPLETED', 'REJECTED', 'CANCELLED'].includes(selectedDetail.task.state) && (
                      <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
                            <ArrowLeftRight className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                            <span>Safe Provider Switching (One Task, One Active Execution Owner)</span>
                            <ContextualHelp
                              title="Safe Provider Switching"
                              explanation="Switching providers pauses and inspects any active session, stops the previous agent, reconciles filesystem and Git state, increments the execution attempt number, and invalidates prior approvals so you must explicitly re-approve before execution."
                              warning="Provider switching is blocked automatically if the previous provider's session state is UNKNOWN or unconfirmed, or if the target provider is unavailable/unverified."
                              helpTopicId="chapter-c"
                              onOpenHelpTopic={onOpenHelpTopic}
                            />
                          </div>
                          <span className="font-mono text-[10px] text-amber-300">
                            Invalidates existing approval · Requires new approval
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={switchReason}
                            onChange={(e) => setSwitchReason(e.target.value)}
                            placeholder="Optional switch reason (recorded in audit log)"
                            className="flex-1 min-w-[200px] px-2.5 py-1 text-xs bg-[#141821] border border-[#252d3d] rounded text-slate-100"
                          />
                          {(['native_gemini', 'orca_gemini'] as ExecutionProviderId[]).map((targetId) => {
                            const currentId = selectedDetail.task.executionProvider ?? 'native_gemini';
                            const targetReport = providers.find((p) => p.id === targetId);
                            const isCurrent = currentId === targetId;
                            const isUnavailable = targetReport ? !targetReport.available : targetId === 'orca_gemini';
                            const strictBlocked =
                              selectedDetail.task.executionMode === 'strict_deterministic' &&
                              targetReport &&
                              (targetReport.approvalEnforcementLevel !== 'FULL' ||
                                targetReport.executionTrustLevel !== 'VERIFIED');
                            const disabled = busy || isCurrent || isUnavailable || Boolean(strictBlocked);
                            return (
                              <button
                                key={targetId}
                                type="button"
                                disabled={disabled}
                                title={
                                  isCurrent
                                    ? 'Already active provider for this task'
                                    : isUnavailable
                                      ? targetReport?.unavailableReason ?? 'Target provider is unavailable (fail-closed)'
                                      : strictBlocked
                                        ? 'Blocked in Strict Deterministic Mode (enforcement must be FULL/VERIFIED)'
                                        : `Safely switch task to ${targetId} (invalidates existing approval)`
                                }
                                onClick={() =>
                                  runAction(async () => {
                                    await onSwitchTaskProvider({
                                      taskId: selectedDetail.task.id,
                                      targetProvider: targetId,
                                      actorMemberId: actorId,
                                      reason: switchReason.trim() || undefined,
                                    });
                                    setSwitchReason('');
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono rounded border border-[#252d3d] bg-[#19202e] text-slate-200 hover:bg-[#232d40] disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <ArrowLeftRight className="w-3 h-3" aria-hidden="true" />
                                {isCurrent ? `Current: ${targetId}` : `Switch → ${targetId}`}
                              </button>
                            );
                          })}
                        </div>

                        {selectedDetail.providerSwitches && selectedDetail.providerSwitches.length > 0 && (
                          <div className="pt-1 space-y-1">
                            <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                              Recorded Provider Switches ({selectedDetail.providerSwitches.length})
                            </div>
                            {selectedDetail.providerSwitches.map((sw) => (
                              <div
                                key={sw.id}
                                className="px-2 py-1 bg-[#141821] border border-[#222938] rounded text-[10px] font-mono text-slate-300 flex flex-wrap justify-between gap-2"
                              >
                                <span>
                                  {sw.fromProvider} → {sw.toProvider} (Attempt #{sw.previousAttemptNumber} → #
                                  {sw.newAttemptNumber})
                                </span>
                                <span className="text-slate-500">
                                  fingerprint:{sw.reconciledFingerprintHash.slice(0, 10)} · extChanges:
                                  {sw.externalChangesDetected.length}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </section>

                {/* Planned Steps & Approval Gate */}
                <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-100">
                      Execution Plan Steps ({selectedDetail.task.plannedSteps.length})
                    </h4>
                    <span className="text-[11px] text-slate-400">
                      Target Scope: {selectedDetail.task.targetFiles.join(', ')}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {selectedDetail.task.plannedSteps.map((step) => {
                      const isCurrentStep =
                        selectedDetail.task.state === 'EXECUTING' &&
                        selectedDetail.task.currentStepIndex === step.index;
                      const sensitiveApproved =
                        selectedDetail.task.sensitiveApprovals.includes(step.id) || Boolean(sensitiveApprovals[step.id]);

                      return (
                        <div
                          key={step.id}
                          className={`p-3 rounded border ${
                            isCurrentStep
                              ? 'bg-[#172133] border-blue-500/70'
                              : 'bg-[#0e1116] border-[#252d3d]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono text-[11px] text-slate-500">#{step.index + 1}</span>
                              <span className="text-xs font-medium text-slate-100">{step.title}</span>
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#141821] border border-[#252d3d] text-blue-300">
                                {step.operationType}
                              </span>
                              {step.requiresSensitiveApproval && (
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-800/70 text-amber-300">
                                  SENSITIVE OP
                                </span>
                              )}
                              {step.isNonIdempotentSideEffect && (
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-purple-950/60 border border-purple-800/70 text-purple-300">
                                  NON-IDEMPOTENT
                                </span>
                              )}
                            </div>

                            <span
                              className={`font-mono text-[10px] uppercase ${
                                step.status === 'executed'
                                  ? 'text-emerald-400'
                                  : step.status === 'failed' || step.status === 'blocked'
                                    ? 'text-red-400'
                                    : step.status === 'approved'
                                      ? 'text-blue-400'
                                      : 'text-slate-400'
                              }`}
                            >
                              {isCurrentStep ? 'NEXT STEP' : step.status}
                            </span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                            <button
                              type="button"
                              onClick={() => onOpenFile(step.targetPath)}
                              className="font-mono text-blue-400 hover:text-blue-300"
                            >
                              {step.targetPath}
                            </button>
                            <span className="font-mono text-[10px] text-slate-500">
                              idempotency:{step.idempotencyKey.slice(0, 36)}
                            </span>
                          </div>

                          {/* Explicit Sensitive Op Approval Checkbox */}
                          {step.requiresSensitiveApproval && selectedDetail.task.state === 'AWAITING_APPROVAL' && (
                            <label className="mt-2 pt-2 border-t border-[#1f2633] flex items-center gap-2 text-[11px] text-amber-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={sensitiveApproved}
                                onChange={(e) =>
                                  setSensitiveApprovals((prev) => ({ ...prev, [step.id]: e.target.checked }))
                                }
                              />
                              Grant explicit additional authorization for sensitive operation ({step.operationType})
                            </label>
                          )}

                          {/* Explicit Replay Re-authorization Checkbox for Completed Non-Idempotent Steps */}
                          {step.isNonIdempotentSideEffect && selectedDetail.task.state === 'COMPLETED' && (
                            <label className="mt-2 pt-2 border-t border-[#1f2633] flex items-center gap-2 text-[11px] text-purple-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(replayReauthSteps[step.id])}
                                onChange={(e) =>
                                  setReplayReauthSteps((prev) => ({ ...prev, [step.id]: e.target.checked }))
                                }
                              />
                              Re-authorize non-idempotent side-effect step if replaying this task
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Tool Call Audit Log */}
                <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2.5">
                  <h4 className="text-xs font-semibold text-slate-100">
                    Tool Call Audit Log ({selectedDetail.toolCalls.length})
                  </h4>
                  {selectedDetail.toolCalls.length === 0 ? (
                    <p className="text-xs text-slate-500">No tool calls executed yet for this task.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedDetail.toolCalls.map((tc) => (
                        <div
                          key={tc.id}
                          className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded text-[11px] space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-slate-100">
                              {tc.toolName} → <span className="text-blue-400">{tc.targetPath}</span>
                            </span>
                            <span
                              className={`font-mono text-[10px] ${
                                tc.status === 'succeeded' || tc.status === 'replayed_cached'
                                  ? 'text-emerald-400'
                                  : tc.status === 'awaiting_approval'
                                    ? 'text-amber-400'
                                    : 'text-red-400'
                              }`}
                            >
                              {tc.status} · {tc.durationMs}ms
                            </span>
                          </div>
                          {tc.errorMessage && <p className="text-red-300">{tc.errorMessage}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </>
        )}

        {/* Sub-tab 2: Verification Report & File Modification Diffs */}
        {subTab === 'verification' && selectedDetail && (
          <div className="space-y-4">
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-100">Post-Task Verification Report</h4>
                {selectedDetail.task.verificationReport && (
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-medium ${
                      selectedDetail.task.verificationReport.passed ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {selectedDetail.task.verificationReport.passed ? (
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {selectedDetail.task.verificationReport.passed ? 'Verified' : 'Verification Failed'}
                  </span>
                )}
              </div>

              {!selectedDetail.task.verificationReport ? (
                <p className="text-xs text-slate-500">
                  Verification runs automatically after all approved steps finish executing.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-slate-300">{selectedDetail.task.verificationReport.summary}</p>
                  {selectedDetail.task.verificationReport.checks.map((chk) => (
                    <div
                      key={chk.criterionId}
                      className="px-3 py-2 bg-[#0e1116] border border-[#252d3d] rounded flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="text-slate-200">{chk.label}</span>
                      <span className={`font-mono text-[11px] ${chk.passed ? 'text-emerald-400' : 'text-red-400'}`}>
                        {chk.passed ? 'PASS' : 'FAIL'} · {chk.details}
                      </span>
                    </div>
                  ))}
                  {selectedDetail.task.verificationReport.unexpectedChanges.length > 0 && (
                    <div className="p-2.5 bg-red-950/50 border border-red-900/70 rounded text-xs text-red-200">
                      Unexpected changes: {selectedDetail.task.verificationReport.unexpectedChanges.join('; ')}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* File Modification Preview (Unified Diff) */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <h4 className="text-xs font-semibold text-slate-100">
                File Modification Preview ({selectedDetail.snapshots.length} snapshot
                {selectedDetail.snapshots.length === 1 ? '' : 's'})
              </h4>
              {selectedDetail.snapshots.length === 0 ? (
                <p className="text-xs text-slate-500">No files have been modified by this task yet.</p>
              ) : (
                selectedDetail.snapshots.map((snap) => (
                  <div key={snap.id} className="border border-[#252d3d] rounded overflow-hidden bg-[#0b0e13]">
                    <div className="px-3 py-1.5 bg-[#141821] border-b border-[#252d3d] flex items-center justify-between text-[11px]">
                      <span className="font-mono text-slate-200">{snap.relativePath}</span>
                      <span className="font-mono text-slate-500">
                        {snap.beforeSha256 ? snap.beforeSha256.slice(0, 8) : 'new'} →{' '}
                        {snap.afterSha256 ? snap.afterSha256.slice(0, 8) : 'deleted'}
                      </span>
                    </div>
                    <pre className="p-3 text-[11px] font-mono text-slate-300 overflow-x-auto leading-relaxed">
                      {snap.unifiedDiff}
                    </pre>
                  </div>
                ))
              )}
            </section>
          </div>
        )}

        {/* Sub-tab 2: Providers & Managed Git Worktrees */}
        {subTab === 'providers' && (
          <div className="space-y-4">
            {/* Execution Providers & Capability Negotiation */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-blue-400" aria-hidden="true" />
                  <h4 className="text-xs font-semibold text-slate-100">
                    Hybrid Execution Providers &amp; Capability Negotiation
                  </h4>
                  <ContextualHelp
                    title="One Authoritative Control Plane"
                    explanation="Both Native Agent Bridge and Orca-managed Execution must route task contracts, approvals, verification, replay, and recovery through GameDev AI Workspace. Unsupported or unverified capabilities are reported explicitly."
                    helpTopicId="chapter-c"
                    onOpenHelpTopic={onOpenHelpTopic}
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runAction(onRefreshProviders)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Recheck Provider Health
                </button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {providers.map((provider) => {
                  const isDefault = defaultProvider === provider.id;
                  return (
                    <div
                      key={provider.id}
                      className="p-3.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-slate-100">{provider.displayName}</span>
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-mono border rounded ${
                                provider.available
                                  ? 'text-emerald-300 bg-emerald-950/60 border-emerald-800/70'
                                  : 'text-red-300 bg-red-950/60 border-red-900/70'
                              }`}
                            >
                              {provider.available ? 'AVAILABLE' : 'UNAVAILABLE (FAIL-CLOSED)'}
                            </span>
                            {isDefault && (
                              <span className="px-1.5 py-0.5 text-[10px] font-mono border rounded text-blue-300 bg-blue-950/60 border-blue-800/70">
                                DEFAULT
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] font-mono text-slate-400 mt-1">
                            ID: {provider.id} · Version: {provider.version ?? 'n/a'} · Enforcement:{' '}
                            <span
                              className={
                                provider.approvalEnforcementLevel === 'FULL'
                                  ? 'text-emerald-300'
                                  : 'text-red-300'
                              }
                            >
                              {provider.approvalEnforcementLevel}
                            </span>{' '}
                            · Trust: {provider.executionTrustLevel}
                          </p>
                          {provider.executablePath && (
                            <p className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                              Binary: {provider.executablePath}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={busy || !provider.available || isDefault}
                          onClick={() => runAction(() => onSetDefaultProvider(provider.id))}
                          className="px-2.5 py-1 text-[11px] font-medium rounded border border-[#252d3d] bg-[#19202e] text-slate-200 hover:bg-[#232d40] disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                        >
                          {isDefault ? 'Active Default' : 'Set Default'}
                        </button>
                      </div>

                      {provider.unavailableReason && (
                        <div className="p-2 bg-red-950/40 border border-red-900/60 rounded text-[11px] text-red-200">
                          {provider.unavailableReason}
                        </div>
                      )}

                      {provider.warnings.length > 0 && (
                        <div className="space-y-1">
                          {provider.warnings.map((w, idx) => (
                            <div
                              key={idx}
                              className="p-2 bg-amber-950/35 border border-amber-800/50 rounded text-[11px] text-amber-200"
                            >
                              {w}
                            </div>
                          ))}
                        </div>
                      )}

                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                          Discovered Capabilities
                        </div>
                        <div className="grid grid-cols-2 gap-1 text-[10px] font-mono">
                          {Object.entries(provider.capabilities).map(([capKey, status]) => (
                            <div
                              key={capKey}
                              className="px-2 py-1 bg-[#141821] border border-[#222938] rounded flex items-center justify-between gap-1"
                            >
                              <span className="text-slate-300 truncate">{capKey}</span>
                              <span className={`px-1 rounded border ${capabilityTone(status)}`}>{status}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Orca CLI Integration Settings & Diagnostics (Section 11C) */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-blue-400" aria-hidden="true" />
                  <h4 className="text-xs font-semibold text-slate-100">
                    Orca Integration Settings &amp; Diagnostics (Official Orca CLI)
                  </h4>
                  <ContextualHelp
                    title="Orca CLI Integration & Fail-Closed Security"
                    explanation="Orca is treated as an optional external application accessed strictly through official Orca CLI JSON commands. GameDev AI Workspace never launches Gemini through Orca with --yolo or any permission-bypass flag."
                    warning="Orca Manual permission mode alone is NOT proof of end-to-end approval enforcement. Unless verified mutation interception hooks are reported, Orca remains marked INSUFFICIENT / UNVERIFIED and blocked from Strict Deterministic completion."
                    helpTopicId="chapter-a"
                    onOpenHelpTopic={onOpenHelpTopic}
                  />
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runAction(onTestOrcaConnection)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded"
                  >
                    <Activity className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" />
                    Test Connection
                  </button>
                  <button
                    type="button"
                    disabled={busy || !orcaDiagnostics?.installed}
                    title={
                      orcaDiagnostics?.installed
                        ? 'Explicitly open external Orca Desktop app via orca open --json'
                        : 'Install Orca CLI first to open Orca'
                    }
                    onClick={() => runAction(onOpenOrcaApp)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    Open Orca
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runAction(onRefreshOrcaDiagnostics)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    Recheck Capabilities
                  </button>
                </div>
              </div>

              {!orcaDiagnostics ? (
                <p className="text-xs text-slate-400">
                  Click <strong className="text-slate-200">Recheck Capabilities</strong> or{' '}
                  <strong className="text-slate-200">Test Connection</strong> to inspect Orca CLI installation, version,
                  runtime status, and Gemini agent availability.
                </p>
              ) : (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] font-mono">
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-[10px] text-slate-500">Orca CLI Installation</span>
                      <span className={orcaDiagnostics.installed ? 'text-emerald-300' : 'text-red-300'}>
                        {orcaDiagnostics.installed ? 'INSTALLED' : 'NOT FOUND'}
                      </span>
                    </div>
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-[10px] text-slate-500">
                        CLI Version (min {orcaDiagnostics.minimumSupportedVersion})
                      </span>
                      <span
                        className={
                          orcaDiagnostics.versionSupported
                            ? 'text-emerald-300'
                            : orcaDiagnostics.version
                              ? 'text-red-300'
                              : 'text-slate-400'
                        }
                      >
                        {orcaDiagnostics.version ?? 'n/a'}
                        {orcaDiagnostics.version && !orcaDiagnostics.versionSupported ? ' (UNSUPPORTED)' : ''}
                      </span>
                    </div>
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-[10px] text-slate-500">Runtime &amp; Gemini Agent</span>
                      <span className={orcaDiagnostics.runtimeConnected ? 'text-emerald-300' : 'text-amber-300'}>
                        {orcaDiagnostics.runtimeConnected ? 'CONNECTED' : 'DISCONNECTED'} · Gemini:{' '}
                        {orcaDiagnostics.geminiAgentInstalled ? 'YES' : 'NO'}
                      </span>
                    </div>
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-[10px] text-slate-500">Permission Guard</span>
                      <span className="text-emerald-300">
                        --yolo BLOCKED · {orcaDiagnostics.permissionMode.toUpperCase()}
                      </span>
                    </div>
                  </div>

                  <div className="px-3 py-2 bg-[#0e1116] border border-[#222938] rounded text-[11px] font-mono text-slate-300 flex flex-wrap justify-between gap-2">
                    <span className="truncate">
                      Executable Path: {orcaDiagnostics.executablePath ?? 'Not resolved (set GAMEDEV_ORCA_BIN if custom)'}
                    </span>
                    <span className="text-slate-400">
                      Enforcement: {orcaDiagnostics.approvalEnforcementLevel} / Trust: {orcaDiagnostics.executionTrustLevel}
                    </span>
                  </div>

                  {orcaDiagnostics.unavailableReason && (
                    <div className="p-2.5 bg-red-950/40 border border-red-900/60 rounded text-xs text-red-200 flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-400" aria-hidden="true" />
                      <span>{orcaDiagnostics.unavailableReason}</span>
                    </div>
                  )}

                  {orcaDiagnostics.permissionWarnings.length > 0 && (
                    <div className="space-y-1">
                      {orcaDiagnostics.permissionWarnings.map((warn, idx) => (
                        <div
                          key={idx}
                          className="p-2 bg-amber-950/40 border border-amber-800/60 rounded text-[11px] text-amber-200 flex items-start gap-2"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" aria-hidden="true" />
                          <span>{warn}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {orcaDiagnostics.diagnostics.length > 0 && (
                    <div className="p-2.5 bg-[#0e1116] border border-[#222938] rounded space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Connection Diagnostics ({new Date(orcaDiagnostics.checkedAt).toLocaleTimeString()})
                      </div>
                      <ul className="space-y-0.5 text-[11px] font-mono text-slate-400">
                        {orcaDiagnostics.diagnostics.map((line, idx) => (
                          <li key={idx}>• {line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Managed Git Worktrees */}
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-blue-400" aria-hidden="true" />
                  <h4 className="text-xs font-semibold text-slate-100">
                    Managed Git Worktrees ({worktrees.length})
                  </h4>
                  <ContextualHelp
                    title="Safe Git Worktree Isolation"
                    explanation="Git Worktrees let concurrent tasks work on separate branches without disturbing your main working tree. Worktrees are development isolation mechanisms, NOT security sandboxes."
                    warning="Safe removal NEVER uses --force and always blocks removing a worktree that contains uncommitted or untracked changes."
                    helpTopicId="chapter-e"
                    onOpenHelpTopic={onOpenHelpTopic}
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runAction(onRefreshWorktrees)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 bg-[#19202e] hover:bg-[#232d40] border border-[#252d3d] rounded"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Inspect Worktrees
                </button>
              </div>

              {worktreeConflicts.length > 0 && (
                <div className="space-y-1.5">
                  {worktreeConflicts.map((conflict, idx) => (
                    <div
                      key={`${conflict.branchName}-${idx}`}
                      className="p-2.5 bg-amber-950/45 border border-amber-800/70 rounded flex items-start gap-2 text-xs text-amber-200"
                    >
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <span className="font-mono font-semibold">Branch Conflict ({conflict.branchName}): </span>
                        {conflict.reason}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {runtime !== 'electron-desktop' ? (
                <div className="p-3 bg-[#0e1116] border border-[#252d3d] rounded text-xs text-slate-400">
                  Real Git worktree creation and disk inspection run in the <strong className="text-slate-200">Electron Desktop</strong> runtime against a local Git repository. In Browser Preview, persisted worktree records and conflict rules remain inspectable.
                </div>
              ) : (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!project || !wtBranchName.trim()) return;
                    await runAction(async () => {
                      await onCreateWorktree({
                        projectId: project.id,
                        userId: actorId,
                        agentId: activeAgentId,
                        executionProvider: defaultProvider,
                        branchName: wtBranchName.trim(),
                        worktreeName: wtName.trim() || undefined,
                      });
                      setWtName('');
                    });
                  }}
                  className="grid grid-cols-1 md:grid-cols-3 gap-2 p-3 bg-[#0e1116] border border-[#252d3d] rounded"
                >
                  <input
                    type="text"
                    required
                    value={wtBranchName}
                    onChange={(e) => setWtBranchName(e.target.value)}
                    placeholder="Branch name (e.g. feat/ai-dash-tuning)"
                    className="px-2.5 py-1.5 text-xs font-mono bg-[#141821] border border-[#252d3d] rounded text-slate-100"
                  />
                  <input
                    type="text"
                    value={wtName}
                    onChange={(e) => setWtName(e.target.value)}
                    placeholder="Optional folder label"
                    className="px-2.5 py-1.5 text-xs font-mono bg-[#141821] border border-[#252d3d] rounded text-slate-100"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Create Isolated Worktree
                  </button>
                </form>
              )}

              {worktrees.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No managed Git worktrees recorded for this project yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {worktrees.map((wt) => {
                    const isDirty = Boolean(wt.isDirty || wt.lifecycleState === 'dirty');
                    const cannotRemove = Boolean(wt.isMain || wt.lifecycleState === 'unmanaged' || isDirty);
                    return (
                      <div
                        key={wt.id}
                        className="p-3 bg-[#0e1116] border border-[#252d3d] rounded flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-xs font-semibold text-slate-100">
                              {wt.branchName}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-mono border rounded ${
                                isDirty
                                  ? 'text-amber-300 bg-amber-950/60 border-amber-800/70'
                                  : wt.lifecycleState === 'unmanaged'
                                    ? 'text-slate-300 bg-[#19202e] border-[#252d3d]'
                                    : 'text-emerald-300 bg-emerald-950/60 border-emerald-800/70'
                              }`}
                            >
                              {wt.isMain ? 'MAIN' : wt.lifecycleState.toUpperCase()}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">
                              {wt.baseCommit.slice(0, 8)} · {wt.executionProvider}
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-slate-400 truncate">{wt.worktreePath}</p>
                          {isDirty && wt.uncommittedFiles && wt.uncommittedFiles.length > 0 && (
                            <p className="text-[11px] text-amber-300">
                              Protected uncommitted files ({wt.uncommittedFiles.length}):{' '}
                              {wt.uncommittedFiles.slice(0, 3).join(', ')}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={busy || cannotRemove}
                          title={
                            wt.isMain
                              ? 'Main working tree cannot be removed'
                              : wt.lifecycleState === 'unmanaged'
                                ? 'Unmanaged worktrees are read-only here'
                                : isDirty
                                  ? 'Safe removal blocked: commit or stash uncommitted changes first'
                                  : 'Safely remove clean linked worktree'
                          }
                          onClick={() =>
                            runAction(() =>
                              onRemoveWorktree({
                                projectId: project.id,
                                worktreeId: wt.id,
                                actorMemberId: actorId,
                              }),
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-red-300 bg-red-950/40 hover:bg-red-900/50 border border-red-900/60 rounded disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <Trash2 className="w-3 h-3" aria-hidden="true" />
                          Safe Remove
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* Sub-tab 3: Execution History */}
        {subTab === 'history' && (
          <section className="space-y-2">
            {tasks.length === 0 ? (
              <p className="text-xs text-slate-500">No execution history recorded for this project.</p>
            ) : (
              tasks.map((item) => {
                const isSelected = selectedDetail?.task.id === item.task.id;
                return (
                  <button
                    key={item.task.id}
                    type="button"
                    onClick={() => {
                      setSelectedTaskId(item.task.id);
                      setSubTab('active');
                    }}
                    className={`w-full p-3 text-left rounded border transition-colors ${
                      isSelected
                        ? 'bg-[#172133] border-blue-500/70'
                        : 'bg-[#141821] border-[#252d3d] hover:border-slate-600'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono border rounded ${stateTone(item.task.state)}`}
                        >
                          {item.task.state}
                        </span>
                        <span className="text-xs font-semibold text-slate-100 truncate">{item.task.objective}</span>
                      </div>
                      <span className="font-mono text-[10px] text-slate-400">
                        {new Date(item.task.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] font-mono text-slate-400">
                      Provider: {item.task.executionProvider ?? 'native_gemini'} ({item.task.approvalEnforcementLevel ?? 'FULL'}) · Mode: {item.task.executionMode} · Agent: {item.task.agentId} · Steps: {item.task.plannedSteps.length}{' '}
                      · Tool Calls: {item.toolCalls.length} · Files Changed: {item.snapshots.length}
                    </p>
                  </button>
                );
              })
            )}
          </section>
        )}

        {/* Sub-tab 4: Locks, State Transitions & Recorded Environment */}
        {subTab === 'environment' && (
          <div className="space-y-4">
            <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2">
              <h4 className="text-xs font-semibold text-slate-100">
                Active Multi-Agent Task Locks ({workspace?.activeLocks.length ?? 0})
              </h4>
              {!workspace || workspace.activeLocks.length === 0 ? (
                <p className="text-xs text-slate-500">No active file locks held by running execution tasks.</p>
              ) : (
                workspace.activeLocks.map((lock) => (
                  <div
                    key={`${lock.projectId}:${lock.relativePath}`}
                    className="px-3 py-2 bg-[#0e1116] border border-[#252d3d] rounded flex items-center justify-between text-xs font-mono"
                  >
                    <span className="text-slate-200">{lock.relativePath}</span>
                    <span className="text-amber-300">
                      {lock.agentId} ({lock.taskId})
                    </span>
                  </div>
                ))
              )}
            </section>

            {selectedDetail && (
              <>
                <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2">
                  <h4 className="text-xs font-semibold text-slate-100">Recorded Reproducibility Environment</h4>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-[11px] font-mono">
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Model</span>
                      <span className="text-slate-200">{selectedDetail.task.environmentSnapshot.model}</span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Prompt Version</span>
                      <span className="text-slate-200">{selectedDetail.task.environmentSnapshot.promptVersion}</span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Fixed Seed</span>
                      <span className="text-slate-200">{selectedDetail.task.environmentSnapshot.seed}</span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Engine</span>
                      <span className="text-slate-200">
                        {selectedDetail.task.environmentSnapshot.engineType}{' '}
                        {selectedDetail.task.environmentSnapshot.engineVersion}
                      </span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Runtime</span>
                      <span className="text-slate-200">
                        Node {selectedDetail.task.environmentSnapshot.nodeVersion} ({selectedDetail.task.environmentSnapshot.platform})
                      </span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Fingerprint</span>
                      <span className="text-slate-200">
                        {selectedDetail.task.projectStateFingerprint.fingerprintHash.slice(0, 16)}
                      </span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Execution Provider</span>
                      <span className="text-emerald-300">
                        {selectedDetail.task.executionProvider ?? 'native_gemini'} (Attempt #{selectedDetail.task.attemptNumber ?? 1})
                      </span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Approval Enforcement</span>
                      <span className="text-slate-200">
                        {selectedDetail.task.approvalEnforcementLevel ?? 'FULL'} / {selectedDetail.task.executionTrustLevel ?? 'VERIFIED'}
                      </span>
                    </div>
                    <div className="p-2 bg-[#0e1116] border border-[#252d3d] rounded">
                      <span className="block text-slate-500">Provider Version</span>
                      <span className="text-slate-200">
                        {selectedDetail.task.providerVersion ?? 'bridge-v1.2.0'}
                      </span>
                    </div>
                  </div>
                </section>

                <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2">
                  <h4 className="text-xs font-semibold text-slate-100">
                    State Machine Transitions ({selectedDetail.transitions.length})
                  </h4>
                  <div className="space-y-1">
                    {selectedDetail.transitions.map((tr) => (
                      <div
                        key={tr.id}
                        className="px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded flex flex-wrap items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="font-mono text-slate-200">
                          {tr.fromState} → {tr.toState}
                        </span>
                        <span className="text-slate-400 flex-1 truncate">{tr.reason}</span>
                        <span className="font-mono text-[10px] text-slate-500">{tr.actor}</span>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="p-4 bg-[#141821] border border-[#252d3d] rounded-md space-y-2">
                  <h4 className="text-xs font-semibold text-slate-100">
                    Normalized Provider Events ({selectedDetail.providerEvents?.length ?? 0})
                  </h4>
                  {!selectedDetail.providerEvents || selectedDetail.providerEvents.length === 0 ? (
                    <p className="text-xs text-slate-500">No normalized provider events recorded for this task.</p>
                  ) : (
                    <div className="space-y-1">
                      {selectedDetail.providerEvents.map((ev) => (
                        <div
                          key={ev.id}
                          className="px-2.5 py-1.5 bg-[#0e1116] border border-[#252d3d] rounded flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
                        >
                          <span className="text-blue-300">{ev.eventType}</span>
                          <span className="text-slate-400">
                            {ev.executionProvider} · {ev.confirmed ? 'confirmed' : 'inferred'} · {ev.result}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            {new Date(ev.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        )}

        {/* Native Unity CLI & Optional Unity Pipeline Tab */}
        {subTab === 'unity' && (
          <UnityCliPanel
            project={project}
            runtime={runtime}
            unityWorkspace={unityWorkspace}
            loading={unityLoading}
            actorName={activeMember?.displayName ?? 'Local Developer'}
            actorMemberId={activeMember?.id ?? activeMemberId ?? null}
            actorRole={activeMember?.role ?? null}
            onRefresh={async () => {
              if (onRefreshUnity) await onRefreshUnity();
            }}
            onRequestApproval={async (input) => {
              if (!onRequestUnityApproval) throw new Error('Unity approval handler not wired.');
              return onRequestUnityApproval(input);
            }}
            onDecideApproval={async (input) => {
              if (!onDecideUnityApproval) throw new Error('Unity approval decision handler not wired.');
              return onDecideUnityApproval(input);
            }}
            onRevokeApproval={async (input) => {
              if (!onRevokeUnityApproval) return { revoked: false };
              return onRevokeUnityApproval(input);
            }}
            onOpenProject={async (input) => {
              if (!onOpenUnityProject) throw new Error('Unity CLI handler not wired.');
              return onOpenUnityProject(input);
            }}
            onCreateLocalProject={async (input) => {
              if (!onCreateLocalUnityProject) throw new Error('Unity CLI handler not wired.');
              return onCreateLocalUnityProject(input);
            }}
            onInstallEditor={async (input) => {
              if (!onInstallUnityEditor) throw new Error('Unity CLI handler not wired.');
              return onInstallUnityEditor(input);
            }}
            onRunBuild={async (input) => {
              if (!onRunUnityBuild) throw new Error('Unity CLI handler not wired.');
              return onRunUnityBuild(input);
            }}
            onRunTests={async (input) => {
              if (!onRunUnityTests) throw new Error('Unity CLI handler not wired.');
              return onRunUnityTests(input);
            }}
            onRecompileScripts={async (input) => {
              if (!onRecompileUnityScripts) throw new Error('Unity CLI handler not wired.');
              return onRecompileUnityScripts(input);
            }}
            onCancelJob={async (projectId, jobId) => {
              if (onCancelUnityJob) await onCancelUnityJob(projectId, jobId);
            }}
            onInstallPipeline={async (input) => {
              if (!onInstallUnityPipeline) throw new Error('Unity CLI handler not wired.');
              return onInstallUnityPipeline(input);
            }}
            onInvokePipeline={async (input) => {
              if (!onInvokeUnityPipeline) throw new Error('Unity CLI handler not wired.');
              return onInvokeUnityPipeline(input);
            }}
            onOpenFile={onOpenFile}
            onOpenHelpTopic={onOpenHelpTopic}
          />
        )}
      </div>
    </div>
  );
}
