import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileText,
  Gauge,
  Layers,
  Play,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type {
  AgentRoleProfileId,
  BenchmarkComparisonReport,
  BenchmarkSuiteId,
  PreviewContextEngineeringInput,
  PreviewContextEngineeringResult,
  RunTokenBenchmarkInput,
  TokenBudgetScopeType,
  TokenEfficiencyWorkspaceSnapshot,
  TokenMeasurementSource,
  TokenTaskCategory,
  UpdateTokenBudgetPolicyInput,
} from '../../shared/tokenTypes';
import type { Project } from '../../shared/types';
import type { DeferredCacheStatus } from '../hooks/useDeferredWorkspaceCache';

interface TokenBenchmarkWorkspaceProps {
  project: Project | null;
  workspace: TokenEfficiencyWorkspaceSnapshot | null;
  onRefresh: () => Promise<void>;
  onRunBenchmark: (input: RunTokenBenchmarkInput) => Promise<void>;
  onCompareRuns: (baselineRunId: string, optimizedRunId: string) => Promise<BenchmarkComparisonReport>;
  onPreviewContext: (input: PreviewContextEngineeringInput) => Promise<PreviewContextEngineeringResult>;
  onUpdateBudgetPolicy: (input: UpdateTokenBudgetPolicyInput) => Promise<void>;
  onExportReport: (format: 'json' | 'markdown') => Promise<{ filename: string; mimeType: string; content: string }>;
  loadingState?: DeferredCacheStatus;
  loadError?: string | null;
  onRetryLoad?: () => Promise<void> | void;
}

type InnerTab = 'benchmark' | 'context_lab' | 'governance';

const SUITE_OPTIONS: Array<{ id: BenchmarkSuiteId; label: string }> = [
  { id: 'all', label: 'All Suites (A–H)' },
  { id: 'A_runtime_agent', label: 'Suite A — Runtime Agent' },
  { id: 'B_context_efficiency', label: 'Suite B — Context Efficiency' },
  { id: 'C_tool_efficiency', label: 'Suite C — Tool Efficiency' },
  { id: 'D_blender_workflow', label: 'Suite D — Blender (Deferred)' },
  { id: 'E_unity_workflow', label: 'Suite E — Unity Workflow' },
  { id: 'F_team_collaboration', label: 'Suite F — Team Collaboration' },
  { id: 'G_development_workflow', label: 'Suite G — Dev Workflow Proxy' },
  { id: 'H_end_to_end', label: 'Suite H — End-to-End' },
];

function provenanceLabel(src: TokenMeasurementSource): { text: string; cls: string } {
  if (src === 'provider_reported') {
    return { text: 'Provider-Reported', cls: 'text-emerald-300 border-emerald-700/60 bg-emerald-950/50' };
  }
  if (src === 'workflow_proxy') {
    return { text: 'Workflow Proxy', cls: 'text-amber-300 border-amber-700/60 bg-amber-950/50' };
  }
  return { text: 'Locally Estimated', cls: 'text-sky-300 border-sky-700/60 bg-sky-950/50' };
}

function triggerFileDownload(filename: string, mimeType: string, content: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function TokenBenchmarkWorkspace({
  project,
  workspace,
  onRefresh,
  onRunBenchmark,
  onCompareRuns,
  onPreviewContext,
  onUpdateBudgetPolicy,
  onExportReport,
  loadingState,
  loadError,
  onRetryLoad,
}: TokenBenchmarkWorkspaceProps) {
  const [tab, setTab] = useState<InnerTab>('benchmark');
  const [selectedSuite, setSelectedSuite] = useState<BenchmarkSuiteId>('all');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusIsError, setStatusIsError] = useState(false);
  const [customComparison, setCustomComparison] = useState<BenchmarkComparisonReport | null>(null);
  const [compareBaseId, setCompareBaseId] = useState<string>('');
  const [compareOptId, setCompareOptId] = useState<string>('');

  // Context Engineering Lab state
  const [labRole, setLabRole] = useState<AgentRoleProfileId>('coding');
  const [labCategory, setLabCategory] = useState<TokenTaskCategory>('simple_code_edit');
  const [labPrompt, setLabPrompt] = useState(
    'Update dash cooldown in PlayerController.cs to 0.9f and verify FixedUpdate determinism.',
  );
  const [labResumed, setLabResumed] = useState(true);
  const [labHighImpact, setLabHighImpact] = useState(false);
  const [labResult, setLabResult] = useState<PreviewContextEngineeringResult | null>(null);

  // Budget policy editor state
  const [budgetScope, setBudgetScope] = useState<TokenBudgetScopeType>('task');
  const [budgetKey, setBudgetKey] = useState('default_task');
  const [budgetMaxIn, setBudgetMaxIn] = useState(4500);
  const [budgetMaxOut, setBudgetMaxOut] = useState(1500);
  const [budgetMaxTotal, setBudgetMaxTotal] = useState(6000);
  const [budgetWarnPct, setBudgetWarnPct] = useState(80);

  const activeComparison = customComparison ?? workspace?.comparison ?? null;

  const filteredDiffs = useMemo(() => {
    if (!activeComparison) return [];
    if (selectedSuite === 'all') return activeComparison.scenarioDiffs;
    return activeComparison.scenarioDiffs.filter((d) => d.suiteId === selectedSuite);
  }, [activeComparison, selectedSuite]);

  if (!project) {
    return (
      <div className="h-full flex items-center justify-center bg-[#0e1116] text-slate-400 text-sm p-8">
        Select or register a project to open the Token Efficiency &amp; Benchmark dashboard.
      </div>
    );
  }

  if (!workspace) {
    const triggerRetry = () => {
      void (onRetryLoad ? onRetryLoad() : onRefresh());
    };
    if (loadingState === 'error') {
      return (
        <div
          role="alert"
          className="h-full flex flex-col items-center justify-center gap-3 bg-[#0e1116] text-slate-300 text-sm p-8"
        >
          <AlertTriangle className="w-6 h-6 text-amber-400" aria-hidden="true" />
          <div className="text-center max-w-md space-y-1">
            <p className="font-medium text-slate-100">Unable to load Token Efficiency &amp; Benchmark workspace</p>
            <p className="text-xs text-slate-400">
              {loadError || 'An unexpected error occurred while retrieving Token Benchmark data.'}
            </p>
          </div>
          <button
            type="button"
            onClick={triggerRetry}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1f293d] text-slate-100 border border-[#2f3b52] rounded hover:bg-[#27344d]"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry Load
          </button>
        </div>
      );
    }

    const isLoading = loadingState === 'loading' || loadingState === 'stale';
    return (
      <div
        role="status"
        aria-busy={isLoading}
        className="h-full flex flex-col items-center justify-center gap-3 bg-[#0e1116] text-slate-400 text-sm p-8"
      >
        <Gauge className={`w-6 h-6 text-slate-500 ${isLoading ? 'animate-pulse' : ''}`} aria-hidden="true" />
        <p>{isLoading ? 'Loading Token Efficiency & Benchmark workspace...' : 'Preparing Token Efficiency & Benchmark workspace...'}</p>
        <button
          type="button"
          onClick={triggerRetry}
          className="px-3 py-1.5 text-xs font-medium bg-[#1f293d] text-slate-100 border border-[#2f3b52] rounded hover:bg-[#27344d]"
        >
          {isLoading ? 'Retry Load' : 'Load Workspace'}
        </button>
      </div>
    );
  }

  const handleRunSuite = async (mode: 'optimized' | 'both', scenarioIds?: string[]) => {
    setBusy(true);
    setStatusMsg(null);
    setStatusIsError(false);
    try {
      await onRunBenchmark({
        projectId: project.id,
        suiteId: selectedSuite,
        scenarioIds,
        mode,
      });
      setCustomComparison(null);
      setStatusMsg(
        scenarioIds
          ? `Completed scenario ${scenarioIds.join(', ')} (${mode}).`
          : `Completed ${selectedSuite === 'all' ? 'full benchmark suite' : selectedSuite} (${mode}).`,
      );
    } catch (err) {
      setStatusIsError(true);
      setStatusMsg(err instanceof Error ? err.message : 'Benchmark execution failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompareSelected = async () => {
    const bId = compareBaseId || workspace.baselineRun?.id || '';
    const oId = compareOptId || workspace.latestOptimizedRun?.id || '';
    if (!bId || !oId) return;
    setBusy(true);
    setStatusMsg(null);
    setStatusIsError(false);
    try {
      const report = await onCompareRuns(bId, oId);
      setCustomComparison(report);
      setStatusMsg(`Compared ${report.baselineLabel} vs ${report.optimizedLabel} (v${report.benchmarkVersion}).`);
    } catch (err) {
      setStatusIsError(true);
      setStatusMsg(err instanceof Error ? err.message : 'Comparison failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewContext = async () => {
    setBusy(true);
    setStatusMsg(null);
    setStatusIsError(false);
    try {
      const res = await onPreviewContext({
        projectId: project.id,
        agentRole: labRole,
        taskCategory: labCategory,
        prompt: labPrompt,
        resumedSession: labResumed,
        highImpact: labHighImpact,
      });
      setLabResult(res);
    } catch (err) {
      setStatusIsError(true);
      setStatusMsg(err instanceof Error ? err.message : 'Context preview failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBudget = async () => {
    setBusy(true);
    setStatusMsg(null);
    setStatusIsError(false);
    try {
      await onUpdateBudgetPolicy({
        projectId: project.id,
        scopeType: budgetScope,
        scopeKey: budgetKey.trim() || 'default',
        maxInputTokens: Number(budgetMaxIn),
        maxOutputTokens: Number(budgetMaxOut),
        maxTotalTokens: Number(budgetMaxTotal),
        warningThresholdPct: Number(budgetWarnPct),
        enforcementMode: 'warn_only',
      });
      setStatusMsg(`Updated warning-only token budget policy for ${budgetScope}:${budgetKey}.`);
    } catch (err) {
      setStatusIsError(true);
      setStatusMsg(err instanceof Error ? err.message : 'Failed to save budget policy.');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (format: 'json' | 'markdown') => {
    setBusy(true);
    setStatusMsg(null);
    setStatusIsError(false);
    try {
      const exported = await onExportReport(format);
      triggerFileDownload(exported.filename, exported.mimeType, exported.content);
      setStatusMsg(`Exported ${exported.filename}.`);
    } catch (err) {
      setStatusIsError(true);
      setStatusMsg(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefresh = async () => {
    setBusy(true);
    setStatusMsg(null);
    setStatusIsError(false);
    try {
      await onRefresh();
      setStatusMsg('Refreshed token efficiency workspace.');
    } catch (err) {
      setStatusIsError(true);
      setStatusMsg(err instanceof Error ? err.message : 'Failed to refresh token efficiency workspace.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full flex flex-col bg-[#0e1116] text-slate-200 overflow-hidden">
      {/* Header Bar */}
      <div className="shrink-0 px-5 py-3 bg-[#141821] border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Gauge className="w-5 h-5 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 truncate">
              Token Efficiency Optimization &amp; Permanent Benchmark
            </h2>
            <p className="text-[11px] text-slate-400 font-mono">
              Benchmark v{workspace.benchmarkVersion} · Pricing {workspace.pricingVersion} · Immutable Baseline:{' '}
              {workspace.baselineRun ? workspace.baselineRun.label : 'Not yet recorded'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex bg-[#0e1116] border border-[#252d3d] rounded p-0.5 overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setTab('benchmark')}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                tab === 'benchmark' ? 'bg-[#1f293d] text-slate-100 font-medium' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Benchmark Suite
            </button>
            <button
              type="button"
              onClick={() => setTab('context_lab')}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                tab === 'context_lab' ? 'bg-[#1f293d] text-slate-100 font-medium' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Context Engineering Lab
            </button>
            <button
              type="button"
              onClick={() => setTab('governance')}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                tab === 'governance' ? 'bg-[#1f293d] text-slate-100 font-medium' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Governance &amp; Budgets
            </button>
          </div>

          <div className="inline-flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunSuite('optimized')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 shrink-0" />
              Run Optimized Suite
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExport('markdown')}
              title="Export Markdown benchmark report"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-[#182030] hover:bg-[#1f293d] border border-[#2b364d] text-slate-200 rounded whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              MD
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExport('json')}
              title="Export JSON benchmark report"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-[#182030] hover:bg-[#1f293d] border border-[#2b364d] text-slate-200 rounded whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              JSON
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRefresh()}
              className="p-1.5 text-slate-400 hover:text-slate-100 disabled:opacity-45 border border-[#252d3d] rounded shrink-0"
              title="Refresh workspace"
              aria-label="Refresh token benchmark workspace"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {statusMsg && (
        <div
          role={statusIsError ? 'alert' : 'status'}
          className={`shrink-0 px-5 py-2 border-b text-xs flex items-center justify-between gap-3 ${
            statusIsError
              ? 'bg-red-950/60 border-red-800/70 text-red-200'
              : 'bg-[#131c2b] border-[#24324a] text-sky-300'
          }`}
        >
          <span>{statusMsg}</span>
          <button
            type="button"
            onClick={() => {
              setStatusMsg(null);
              setStatusIsError(false);
            }}
            className="text-slate-400 hover:text-slate-200 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Scrollable Content */}
      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {tab === 'benchmark' && activeComparison && (
          <>
            {/* Truthful Capabilities & Provenance Banner */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded flex items-start gap-2.5">
                <ShieldCheck
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    activeComparison.qualityGatesPassed ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                />
                <div className="space-y-0.5">
                  <div className="font-semibold text-slate-100">
                    Quality &amp; Safety Gates:{' '}
                    <span className={activeComparison.qualityGatesPassed ? 'text-emerald-400' : 'text-rose-400'}>
                      {activeComparison.qualityGatesPassed ? 'ALL PASSED' : 'REGRESSION DETECTED'}
                    </span>
                  </div>
                  <p className="text-slate-400">
                    Approval Compliance: <span className="font-mono text-slate-200">{activeComparison.approvalCompliancePct}%</span> ·
                    Verification Pass: <span className="font-mono text-slate-200">{activeComparison.optimizedVerificationRatePct}%</span> ·
                    Critical Safety Regressions: <span className="font-mono text-slate-200">{activeComparison.criticalSafetyRegressions}</span>
                  </p>
                </div>
              </div>

              <div className="p-3 bg-[#141821] border border-amber-900/50 rounded flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold text-amber-200">Truthful Scope &amp; Provenance Notice</div>
                  <p className="text-slate-400">
                    {workspace.blenderStatusMessage} Runtime scenarios are <span className="text-sky-300 font-mono">locally_estimated</span>;
                    Dev Workflow S10 is <span className="text-amber-300 font-mono">workflow_proxy</span>; provider prompt caching is reported only when emitted by provider metadata.
                  </p>
                </div>
              </div>
            </div>

            {/* Strictly Separated KPI Grid: Runtime Tokens vs Repeated Context vs Cost vs Dev Proxy */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <div className="text-[11px] text-slate-400">Runtime Total Savings</div>
                <div className="text-xl font-mono font-semibold text-emerald-400 tabular-nums mt-1">
                  -{activeComparison.runtimeTotalSavingsPct}%
                </div>
                <div className="text-[10px] text-sky-300 font-mono mt-1">
                  {workspace.baselineRun?.summary.runtimeTotalTokens.toLocaleString()} →{' '}
                  {workspace.latestOptimizedRun?.summary.runtimeTotalTokens.toLocaleString()} est.
                </div>
              </div>

              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <div className="text-[11px] text-slate-400">Repeated Context Cut</div>
                <div className="text-xl font-mono font-semibold text-emerald-400 tabular-nums mt-1">
                  -{activeComparison.repeatedContextSavingsPct}%
                </div>
                <div className="text-[10px] text-slate-400 font-mono mt-1">Delta-only --resume turns</div>
              </div>

              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <div className="text-[11px] text-slate-400">Model Calls Reduced</div>
                <div className="text-xl font-mono font-semibold text-emerald-400 tabular-nums mt-1">
                  -{activeComparison.unnecessaryModelCallReductionPct}%
                </div>
                <div className="text-[10px] text-slate-400 font-mono mt-1">
                  {workspace.baselineRun?.summary.runtimeModelCalls} →{' '}
                  {workspace.latestOptimizedRun?.summary.runtimeModelCalls} calls
                </div>
              </div>

              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <div className="text-[11px] text-slate-400">Duplicate Tool Calls</div>
                <div className="text-xl font-mono font-semibold text-emerald-400 tabular-nums mt-1">
                  -{activeComparison.duplicateToolCallReductionPct}%
                </div>
                <div className="text-[10px] text-slate-400 font-mono mt-1">
                  {workspace.baselineRun?.summary.runtimeDuplicateToolCalls} →{' '}
                  {workspace.latestOptimizedRun?.summary.runtimeDuplicateToolCalls} dupes
                </div>
              </div>

              <div className="p-3 bg-[#141821] border border-[#252d3d] rounded">
                <div className="text-[11px] text-slate-400">Est. Cost Savings (Separate)</div>
                <div className="text-xl font-mono font-semibold text-emerald-300 tabular-nums mt-1">
                  -{activeComparison.costReductionPct}%
                </div>
                <div className="text-[10px] text-slate-400 font-mono mt-1">
                  ${activeComparison.baselineCostUsd.toFixed(4)} → ${activeComparison.optimizedCostUsd.toFixed(4)}
                </div>
              </div>

              <div className="p-3 bg-[#141821] border border-amber-900/40 rounded">
                <div className="text-[11px] text-amber-200">Dev Workflow Proxy</div>
                <div className="text-xl font-mono font-semibold text-amber-300 tabular-nums mt-1">
                  -{activeComparison.devWorkflowProxySavingsPct}%
                </div>
                <div className="text-[10px] text-amber-300/80 font-mono mt-1">
                  workflow_proxy (S10)
                </div>
              </div>
            </div>

            {/* Acceptance Criteria Verification Table */}
            <div className="bg-[#141821] border border-[#252d3d] rounded overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#252d3d] flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-100">
                  Part XIII Acceptance Criteria vs. Immutable Baseline ({activeComparison.baselineLabel})
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  {activeComparison.acceptanceTargets.filter((t) => t.met).length}/
                  {activeComparison.acceptanceTargets.length} targets met
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#0e1116] text-slate-400 border-b border-[#252d3d]">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Metric</th>
                      <th className="text-left px-4 py-2 font-medium">Initial Target</th>
                      <th className="text-left px-4 py-2 font-medium">Measured Result</th>
                      <th className="text-left px-4 py-2 font-medium">Provenance</th>
                      <th className="text-right px-4 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1e2636]">
                    {activeComparison.acceptanceTargets.map((t) => {
                      const prov = provenanceLabel(t.provenance);
                      return (
                        <tr key={t.metric} className="hover:bg-[#18202e]">
                          <td className="px-4 py-2 text-slate-200">{t.metric}</td>
                          <td className="px-4 py-2 font-mono text-slate-400">{t.target}</td>
                          <td className="px-4 py-2 font-mono text-slate-100">{t.measured}</td>
                          <td className="px-4 py-2 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono border rounded whitespace-nowrap ${prov.cls}`}
                            >
                              {prov.text}
                            </span>
                          </td>
                          <td className="px-4 py-2 text-right">
                            <span
                              className={`inline-flex items-center gap-1 font-mono text-[11px] ${
                                t.met ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {t.met ? 'PASS' : 'MISS'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Suite Filter & Historical Run Comparison Controls */}
            <div className="bg-[#141821] border border-[#252d3d] rounded overflow-hidden">
              <div className="px-4 py-3 border-b border-[#252d3d] flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-slate-100">Standardized 12-Scenario Suite</span>
                  <select
                    value={selectedSuite}
                    onChange={(e) => setSelectedSuite(e.target.value as BenchmarkSuiteId)}
                    className="bg-[#0e1116] border border-[#2b364d] text-xs text-slate-200 rounded px-2 py-1"
                  >
                    {SUITE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {workspace.historyRuns.length >= 2 && (
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    <select
                      value={compareBaseId || workspace.baselineRun?.id || ''}
                      onChange={(e) => setCompareBaseId(e.target.value)}
                      className="bg-[#0e1116] border border-[#2b364d] text-xs text-slate-300 rounded px-2 py-1 max-w-[200px]"
                    >
                      {workspace.historyRuns.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label} ({r.mode} · {r.createdAt.slice(11, 19)})
                        </option>
                      ))}
                    </select>
                    <span className="text-slate-500">vs</span>
                    <select
                      value={compareOptId || workspace.latestOptimizedRun?.id || ''}
                      onChange={(e) => setCompareOptId(e.target.value)}
                      className="bg-[#0e1116] border border-[#2b364d] text-xs text-slate-300 rounded px-2 py-1 max-w-[200px]"
                    >
                      {workspace.historyRuns.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label} ({r.mode} · {r.createdAt.slice(11, 19)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCompareSelected()}
                      className="px-2.5 py-1 bg-[#1f293d] hover:bg-[#2a3852] text-slate-100 border border-[#324260] rounded"
                    >
                      Compare
                    </button>
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#0e1116] text-slate-400 border-b border-[#252d3d]">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Scenario</th>
                      <th className="text-left px-3 py-2 font-medium">Provenance</th>
                      <th className="text-right px-3 py-2 font-medium">Baseline Tokens</th>
                      <th className="text-right px-3 py-2 font-medium">Optimized Tokens</th>
                      <th className="text-right px-3 py-2 font-medium">Token Savings</th>
                      <th className="text-center px-3 py-2 font-medium">Model Calls</th>
                      <th className="text-center px-3 py-2 font-medium">Tool Calls</th>
                      <th className="text-right px-3 py-2 font-medium">Quality</th>
                      <th className="text-right px-4 py-2 font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1e2636]">
                    {filteredDiffs.map((row) => {
                      const prov = provenanceLabel(row.measurementSource);
                      const isDeferred = row.optimizedOutcome === 'deferred';
                      return (
                        <tr key={row.scenarioId} className="hover:bg-[#18202e]">
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-slate-100">{row.title}</div>
                            <div className="text-[10px] font-mono text-slate-500">
                              {row.scenarioId} · {row.suiteId}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono border rounded whitespace-nowrap ${prov.cls}`}
                            >
                              {prov.text}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                            {isDeferred ? '—' : row.baselineTokens.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-100">
                            {isDeferred ? '—' : row.optimizedTokens.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {isDeferred ? (
                              <span className="text-amber-400">Deferred</span>
                            ) : (
                              <span className={row.tokenSavingsPct > 0 ? 'text-emerald-400' : 'text-slate-400'}>
                                -{row.tokenSavingsPct}%
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center font-mono text-slate-300">
                            {isDeferred ? '—' : `${row.baselineModelCalls} → ${row.optimizedModelCalls}`}
                          </td>
                          <td className="px-3 py-2.5 text-center font-mono text-slate-300">
                            {isDeferred ? '—' : `${row.baselineToolCalls} → ${row.optimizedToolCalls}`}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono">
                            {isDeferred ? (
                              <span className="text-slate-500">N/A</span>
                            ) : (
                              <span className="text-emerald-300">{row.optimizedQualityScore}/100</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRunSuite('optimized', [row.scenarioId])}
                              className="px-2 py-1 text-[11px] bg-[#1a2436] hover:bg-[#233149] border border-[#2d3d59] text-slate-200 rounded"
                            >
                              Run
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {tab === 'context_lab' && (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Input Panel */}
            <div className="bg-[#141821] border border-[#252d3d] rounded p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                <Layers className="w-4 h-4 text-sky-400" />
                5-Layer Context Engineering &amp; Model Gate Preview
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="text-slate-400 block">Agent Role Profile</span>
                  <select
                    value={labRole}
                    onChange={(e) => setLabRole(e.target.value as AgentRoleProfileId)}
                    className="w-full bg-[#0e1116] border border-[#2b364d] rounded px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="main_agent">Main GameDev Agent</option>
                    <option value="coding">Coding Agent</option>
                    <option value="unity">Unity Integration Agent</option>
                    <option value="game_design">Game Design Agent</option>
                    <option value="art_asset">Art &amp; Asset Pipeline Agent</option>
                    <option value="verification">Verification Agent</option>
                    <option value="team_knowledge">Team Knowledge Agent</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-slate-400 block">Task Category</span>
                  <select
                    value={labCategory}
                    onChange={(e) => setLabCategory(e.target.value as TokenTaskCategory)}
                    className="w-full bg-[#0e1116] border border-[#2b364d] rounded px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="simple_code_edit">Simple Code Edit</option>
                    <option value="multi_file_change">Multi-File Change (High-Impact)</option>
                    <option value="architecture_question">Architecture Question</option>
                    <option value="unity_integration">Unity Integration</option>
                    <option value="complex_debugging">Complex Debugging (High-Impact)</option>
                    <option value="team_handoff">Team Handoff</option>
                    <option value="eod_sync">End-of-Day Sync</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-slate-400">Task Prompt (Try &quot;Validate Unity .meta import settings&quot; to test deterministic bypass)</span>
                <textarea
                  rows={4}
                  value={labPrompt}
                  onChange={(e) => setLabPrompt(e.target.value)}
                  className="w-full bg-[#0e1116] border border-[#2b364d] rounded p-2.5 text-xs font-mono text-slate-100"
                />
              </label>

              <div className="flex items-center gap-5 text-xs text-slate-300">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={labResumed}
                    onChange={(e) => setLabResumed(e.target.checked)}
                  />
                  Simulate Resumed CLI Session (Delta Mode)
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={labHighImpact}
                    onChange={(e) => setLabHighImpact(e.target.checked)}
                  />
                  Mark High-Impact (Blocks Downgrade)
                </label>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePreviewContext()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white rounded"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Assemble &amp; Compare Context
              </button>
            </div>

            {/* Output Breakdown */}
            <div className="bg-[#141821] border border-[#252d3d] rounded p-4 space-y-3">
              <div className="text-xs font-semibold text-slate-100">Context Budget &amp; Routing Breakdown</div>
              {!labResult ? (
                <p className="text-xs text-slate-400">
                  Run the Context Engineering preview to inspect exact Layer 1–5 token allocations, Model Invocation Gate routing, and compressed output versus the legacy flat 24k context builder.
                </p>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <div className="text-[10px] text-slate-400">Legacy Flat Preamble</div>
                      <div className="text-base font-mono text-slate-200">{labResult.baselineEstimatedTokens} tok</div>
                      <div className="text-[10px] text-slate-500">{labResult.baselineChars} chars</div>
                    </div>
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <div className="text-[10px] text-slate-400">Engineered 5-Layer</div>
                      <div className="text-base font-mono text-emerald-400">{labResult.optimizedEstimatedTokens} tok</div>
                      <div className="text-[10px] text-emerald-300">-{labResult.estimatedSavingsPct}% (locally_estimated)</div>
                    </div>
                    <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded">
                      <div className="text-[10px] text-slate-400">Gate &amp; Model Route</div>
                      <div className="text-sm font-mono text-sky-300 truncate">{labResult.routingDecision.selectedModel}</div>
                      <div className="text-[10px] text-slate-400">{labResult.routingDecision.gateDecision}</div>
                    </div>
                  </div>

                  <div className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded space-y-1 font-mono text-[11px]">
                    <div className="text-slate-300">Routing: {labResult.routingDecision.reason}</div>
                    <div className="text-slate-400">
                      L1={labResult.layerBreakdown.layer1CoreTokens} · L2={labResult.layerBreakdown.layer2ProjectTokens} ·
                      L3={labResult.layerBreakdown.layer3TaskTokens} · L4={labResult.layerBreakdown.layer4RetrievedTokens} ·
                      L5={labResult.layerBreakdown.layer5TempExecutionTokens} / Budget={labResult.layerBreakdown.budgetLimitTokens}
                    </div>
                    <div className="text-emerald-400">
                      Delta Mode: {labResult.layerBreakdown.deltaModeUsed ? 'ACTIVE' : 'OFF'} · Repeated Saved:{' '}
                      {labResult.layerBreakdown.repeatedContextSavedTokens} tok · Compression Ratio:{' '}
                      {labResult.layerBreakdown.compressionRatio}
                    </div>
                  </div>

                  <pre className="p-3 bg-[#0a0d12] border border-[#252d3d] rounded text-[11px] font-mono text-slate-300 overflow-x-auto max-h-64 whitespace-pre-wrap">
                    {labResult.optimizedPreamblePreview}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'governance' && (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Continuous Monitoring & Evidence-Based Recommendations */}
            <div className="space-y-4">
              <div className="bg-[#141821] border border-[#252d3d] rounded p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  <Activity className="w-4 h-4 text-emerald-400" />
                  Continuous Token Efficiency Monitoring
                </div>
                {workspace.monitoringAlerts.map((alert) => (
                  <div
                    key={alert.id}
                    className={`p-3 rounded border text-xs ${
                      alert.severity === 'regression'
                        ? 'bg-rose-950/30 border-rose-800/60'
                        : alert.severity === 'warning'
                          ? 'bg-amber-950/30 border-amber-800/60'
                          : 'bg-[#0e1116] border-[#252d3d]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-100">{alert.title}</span>
                      <span className="font-mono text-[10px] text-slate-400">{alert.evidenceMetric}</span>
                    </div>
                    <p className="text-slate-400 mt-1">{alert.detail}</p>
                    <p className="text-sky-300 mt-1 text-[11px]">Next: {alert.recommendation}</p>
                  </div>
                ))}
              </div>

              <div className="bg-[#141821] border border-[#252d3d] rounded p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  <FileText className="w-4 h-4 text-amber-400" />
                  Developer Context Package (Phase 7 — Development Efficiency)
                </div>
                <div className="text-xs text-slate-300 flex items-center justify-between">
                  <span>
                    Status:{' '}
                    <strong className={workspace.devContextPackageStatus.generated ? 'text-emerald-400' : 'text-amber-400'}>
                      {workspace.devContextPackageStatus.generated ? 'Source-Generated & Ready' : 'Not Generated'}
                    </strong>
                  </span>
                  <span className="font-mono text-slate-400">
                    {workspace.devContextPackageStatus.fileCount} files · ~
                    {workspace.devContextPackageStatus.estimatedTokens.toLocaleString()} est. tokens
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {workspace.devContextPackageStatus.files.slice(0, 12).map((f) => (
                    <span
                      key={f}
                      className="px-2 py-0.5 bg-[#0e1116] border border-[#252d3d] rounded font-mono text-[10px] text-slate-300"
                    >
                      {f.replace('docs/dev-context/', '')}
                    </span>
                  ))}
                </div>
              </div>

              <div className="bg-[#141821] border border-[#252d3d] rounded p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  <Database className="w-4 h-4 text-sky-400" />
                  Multi-Level Cache &amp; Evidence-Based Recommendations
                </div>
                <div className="text-xs font-mono text-slate-300">
                  Cache Entries: {workspace.cacheStats.entries} · Total Hits: {workspace.cacheStats.totalHits} (Context:{' '}
                  {workspace.cacheStats.byLevel.context}, Analysis: {workspace.cacheStats.byLevel.analysis}, Tool:{' '}
                  {workspace.cacheStats.byLevel.tool})
                </div>
                <div className="space-y-2">
                  {workspace.recommendations.map((rec) => (
                    <div key={rec.id} className="p-2.5 bg-[#0e1116] border border-[#252d3d] rounded text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-100">{rec.title}</span>
                        <span className="font-mono text-[10px] text-emerald-400">{rec.estimatedImpactLabel}</span>
                      </div>
                      <p className="text-slate-400 text-[11px] mt-0.5">{rec.evidence}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Configurable Warning-Only Token Budgets & Runtime Invocation Log */}
            <div className="space-y-4">
              <div className="bg-[#141821] border border-[#252d3d] rounded p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  <Sliders className="w-4 h-4 text-sky-400" />
                  Configurable Token Budgets (Warning-Only by Default)
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <select
                    value={budgetScope}
                    onChange={(e) => setBudgetScope(e.target.value as TokenBudgetScopeType)}
                    className="bg-[#0e1116] border border-[#2b364d] rounded px-2 py-1.5 text-slate-200"
                  >
                    <option value="task">Individual Task</option>
                    <option value="agent_role">Agent Role</option>
                    <option value="project_workflow">Project Workflow</option>
                    <option value="team_sync">Team Synchronization</option>
                    <option value="unity_workflow">Unity Workflow</option>
                    <option value="blender_workflow">Blender Workflow (Deferred)</option>
                    <option value="benchmark_run">Benchmark Run</option>
                  </select>
                  <input
                    value={budgetKey}
                    onChange={(e) => setBudgetKey(e.target.value)}
                    placeholder="Scope key (e.g. coding)"
                    className="bg-[#0e1116] border border-[#2b364d] rounded px-2 py-1.5 text-slate-200 font-mono"
                  />
                  <input
                    type="number"
                    value={budgetMaxIn}
                    onChange={(e) => setBudgetMaxIn(Number(e.target.value))}
                    className="bg-[#0e1116] border border-[#2b364d] rounded px-2 py-1.5 text-slate-200 font-mono"
                    title="Max input tokens"
                  />
                  <input
                    type="number"
                    value={budgetMaxOut}
                    onChange={(e) => setBudgetMaxOut(Number(e.target.value))}
                    className="bg-[#0e1116] border border-[#2b364d] rounded px-2 py-1.5 text-slate-200 font-mono"
                    title="Max output tokens"
                  />
                  <input
                    type="number"
                    value={budgetMaxTotal}
                    onChange={(e) => setBudgetMaxTotal(Number(e.target.value))}
                    className="bg-[#0e1116] border border-[#2b364d] rounded px-2 py-1.5 text-slate-200 font-mono"
                    title="Max total tokens"
                  />
                  <input
                    type="number"
                    value={budgetWarnPct}
                    onChange={(e) => setBudgetWarnPct(Number(e.target.value))}
                    className="bg-[#0e1116] border border-[#2b364d] rounded px-2 py-1.5 text-slate-200 font-mono"
                    title="Warning threshold %"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveBudget()}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1f293d] hover:bg-[#2a3852] border border-[#324260] text-slate-100 rounded"
                >
                  Save Warning-Only Budget Policy
                </button>

                <div className="divide-y divide-[#1e2636] border-t border-[#252d3d] pt-2 max-h-48 overflow-y-auto text-xs">
                  {workspace.budgetPolicies.map((p) => (
                    <div key={p.id} className="py-1.5 flex items-center justify-between font-mono text-[11px]">
                      <span className="text-slate-200">
                        {p.scopeType}:{p.scopeKey}
                      </span>
                      <span className="text-slate-400">
                        in {p.maxInputTokens} / out {p.maxOutputTokens} / total {p.maxTotalTokens} (warn {p.warningThresholdPct}%)
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-[#141821] border border-[#252d3d] rounded p-4 space-y-2">
                <div className="text-xs font-semibold text-slate-100">
                  Recent Runtime Model Invocations ({workspace.recentInvocations.length})
                </div>
                {workspace.recentInvocations.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No live Gemini CLI turns recorded yet for this project. Live invocations automatically log provider-reported usageMetadata when available or clearly labeled local estimates otherwise.
                  </p>
                ) : (
                  <div className="divide-y divide-[#1e2636] max-h-56 overflow-y-auto text-[11px] font-mono">
                    {workspace.recentInvocations.slice(0, 15).map((inv) => (
                      <div key={inv.id} className="py-1.5 flex items-center justify-between gap-2">
                        <span className="text-slate-200 truncate">
                          {inv.model} · {inv.agentRole} · {inv.gateDecision}
                        </span>
                        <span className="text-slate-400 shrink-0">
                          {inv.totalTokens} tok ({inv.measurementSource}) · ${inv.estimatedCostUsd.toFixed(5)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
