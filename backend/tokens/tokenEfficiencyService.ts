import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentRoleProfileId,
  BenchmarkComparisonReport,
  PreviewContextEngineeringInput,
  PreviewContextEngineeringResult,
  ProviderUsageMetadata,
  RunTokenBenchmarkInput,
  TokenBenchmarkRunRecord,
  TokenBudgetPolicyRecord,
  TokenBudgetScopeType,
  TokenBudgetWarning,
  TokenEfficiencyWorkspaceSnapshot,
  TokenModelInvocationRecord,
  TokenMonitoringAlert,
  TokenOptimizationRecommendation,
  TokenTaskCategory,
  UpdateTokenBudgetPolicyInput,
} from '../../shared/tokenTypes';
import type { Project, SharedKnowledgeEntry } from '../../shared/types';
import { buildProjectContextPreamble } from '../agent/contextSelector';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import { BENCHMARK_VERSION, TokenBenchmarkEngine } from './benchmarkEngine';
import { buildEngineeredContext } from './contextEngineering';
import { MemoryOptimizationService } from './memoryOptimization';
import {
  evaluateModelGateAndRoute,
  getBlenderIntegrationStatus,
  OrchestrationOptimizationService,
} from './orchestrationOptimizer';
import {
  calculateEstimatedCostUsd,
  computeSavingsPct,
  estimateTokensLocal,
  MODEL_PRICING_CATALOG,
  resolveUsageWithProvenance,
  TOKEN_PRICING_VERSION,
} from './pricingAndTelemetry';
import { TokenRepository } from './tokenRepository';

export class TokenEfficiencyService {
  public readonly repo: TokenRepository;
  public readonly memoryOpt: MemoryOptimizationService;
  public readonly orchOpt: OrchestrationOptimizationService;
  public readonly benchmarkEngine: TokenBenchmarkEngine;
  private readonly appVersion: string;
  private readonly workspaceRootDir: string;
  private readonly sessionContextHashes = new Map<string, string>();

  constructor(deps: {
    db: WorkspaceDatabase;
    appVersion?: string;
    workspaceRootDir?: string;
  }) {
    this.repo = new TokenRepository(deps.db);
    this.memoryOpt = new MemoryOptimizationService(this.repo);
    this.orchOpt = new OrchestrationOptimizationService(this.repo);
    this.appVersion = deps.appVersion ?? '1.2.0';
    this.workspaceRootDir = deps.workspaceRootDir ?? process.cwd();
    this.benchmarkEngine = new TokenBenchmarkEngine({
      repo: this.repo,
      memoryOpt: this.memoryOpt,
      orchOpt: this.orchOpt,
      appVersion: this.appVersion,
      workspaceRootDir: this.workspaceRootDir,
    });
  }

  public getLastSessionContextHash(conversationId: string): string | null {
    return this.sessionContextHashes.get(conversationId) ?? null;
  }

  public setLastSessionContextHash(conversationId: string, contextHash: string): void {
    this.sessionContextHashes.set(conversationId, contextHash);
  }

  /**
   * Records a real runtime model invocation (or deterministic bypass / cache reuse) with
   * strict provenance separation between provider-reported and locally-estimated tokens.
   */
  public recordRuntimeInvocation(input: {
    projectId: string;
    conversationId?: string | null;
    taskId?: string | null;
    agentRole: AgentRoleProfileId;
    taskCategory: TokenTaskCategory;
    provider: string;
    model: string;
    promptText: string;
    outputText: string;
    providerUsage?: ProviderUsageMetadata | null;
    contextChars: number;
    repeatedContextSavedTokens?: number;
    toolCallsCount?: number;
    retriesCount?: number;
    latencyMs: number;
    gateDecision: 'invoke_llm' | 'deterministic_bypass' | 'cache_reuse';
    outcome: 'success' | 'failed' | 'bypassed';
    errorMessage?: string | null;
    metadata?: Record<string, unknown>;
  }): TokenModelInvocationRecord {
    const resolved =
      input.gateDecision === 'invoke_llm'
        ? resolveUsageWithProvenance({
            providerUsage: input.providerUsage,
            promptText: input.promptText,
            outputText: input.outputText,
          })
        : {
            measurementSource: 'locally_estimated' as const,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            cachedInputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            promptCacheActive: false,
          };

    const cost = calculateEstimatedCostUsd({
      model: input.model,
      inputTokens: resolved.inputTokens,
      outputTokens: resolved.outputTokens,
      cachedInputTokens: resolved.cachedInputTokens,
    });

    const record: TokenModelInvocationRecord = {
      id: `tinv_${crypto.randomUUID()}`,
      projectId: input.projectId,
      conversationId: input.conversationId ?? null,
      taskId: input.taskId ?? null,
      agentRole: input.agentRole,
      taskCategory: input.taskCategory,
      provider: input.provider,
      model: input.model,
      measurementSource: resolved.measurementSource,
      inputTokens: resolved.inputTokens,
      outputTokens: resolved.outputTokens,
      totalTokens: resolved.totalTokens,
      cachedInputTokens: resolved.cachedInputTokens,
      cacheReadTokens: resolved.cacheReadTokens,
      cacheWriteTokens: resolved.cacheWriteTokens,
      contextChars: input.contextChars,
      repeatedContextSavedTokens: input.repeatedContextSavedTokens ?? 0,
      toolCallsCount: input.toolCallsCount ?? 0,
      retriesCount: input.retriesCount ?? 0,
      latencyMs: input.latencyMs,
      estimatedCostUsd: cost.costUsd,
      pricingVersion: cost.pricingVersion,
      gateDecision: input.gateDecision,
      promptCacheActive: resolved.promptCacheActive,
      outcome: input.outcome,
      errorMessage: input.errorMessage ?? null,
      metadata: input.metadata ?? {},
      createdAt: new Date().toISOString(),
    };

    this.repo.insertModelInvocation(record);
    return record;
  }

  public ensureDefaultBudgetPolicies(projectId: string): TokenBudgetPolicyRecord[] {
    const existing = this.repo.listBudgetPolicies(projectId);
    if (existing.length > 0) return existing;

    const now = new Date().toISOString();
    const defaults: Array<{
      scopeType: TokenBudgetScopeType;
      scopeKey: string;
      maxInputTokens: number;
      maxOutputTokens: number;
      maxTotalTokens: number;
    }> = [
      { scopeType: 'task', scopeKey: 'default_task', maxInputTokens: 4500, maxOutputTokens: 1500, maxTotalTokens: 6000 },
      { scopeType: 'agent_role', scopeKey: 'coding', maxInputTokens: 3800, maxOutputTokens: 1400, maxTotalTokens: 5200 },
      { scopeType: 'agent_role', scopeKey: 'unity', maxInputTokens: 3600, maxOutputTokens: 1200, maxTotalTokens: 4800 },
      { scopeType: 'team_sync', scopeKey: 'eod_sync', maxInputTokens: 2400, maxOutputTokens: 800, maxTotalTokens: 3200 },
      { scopeType: 'unity_workflow', scopeKey: 'asset_import_validation', maxInputTokens: 2600, maxOutputTokens: 900, maxTotalTokens: 3500 },
      { scopeType: 'blender_workflow', scopeKey: 'deferred_placeholder', maxInputTokens: 2800, maxOutputTokens: 1000, maxTotalTokens: 3800 },
      { scopeType: 'benchmark_run', scopeKey: 'full_suite', maxInputTokens: 40000, maxOutputTokens: 12000, maxTotalTokens: 52000 },
    ];

    for (const d of defaults) {
      this.repo.upsertBudgetPolicy({
        id: `tbud_${crypto.randomUUID()}`,
        projectId,
        scopeType: d.scopeType,
        scopeKey: d.scopeKey,
        maxInputTokens: d.maxInputTokens,
        maxOutputTokens: d.maxOutputTokens,
        maxTotalTokens: d.maxTotalTokens,
        warningThresholdPct: 80,
        routingPolicy: { allowFlashForLowRisk: true, blockHighImpactDowngrade: true },
        enforcementMode: 'warn_only',
        updatedAt: now,
      });
    }
    return this.repo.listBudgetPolicies(projectId);
  }

  public updateBudgetPolicy(input: UpdateTokenBudgetPolicyInput): TokenBudgetPolicyRecord {
    const existing = this.repo
      .listBudgetPolicies(input.projectId)
      .find((p) => p.scopeType === input.scopeType && p.scopeKey === input.scopeKey);

    const record: TokenBudgetPolicyRecord = {
      id: existing?.id ?? `tbud_${crypto.randomUUID()}`,
      projectId: input.projectId,
      scopeType: input.scopeType,
      scopeKey: input.scopeKey,
      maxInputTokens: input.maxInputTokens,
      maxOutputTokens: input.maxOutputTokens,
      maxTotalTokens: input.maxTotalTokens,
      warningThresholdPct: input.warningThresholdPct ?? existing?.warningThresholdPct ?? 80,
      routingPolicy: existing?.routingPolicy ?? { allowFlashForLowRisk: true, blockHighImpactDowngrade: true },
      enforcementMode: input.enforcementMode ?? existing?.enforcementMode ?? 'warn_only',
      updatedAt: new Date().toISOString(),
    };

    this.repo.upsertBudgetPolicy(record);
    return record;
  }

  public ensureBaselineAndOptimized(projectId: string): {
    baselineRun: TokenBenchmarkRunRecord;
    latestOptimizedRun: TokenBenchmarkRunRecord;
  } {
    let baselineRun = this.repo.getImmutableBaselineRun(projectId, BENCHMARK_VERSION);
    if (!baselineRun) {
      baselineRun = this.benchmarkEngine.runSuite({
        projectId,
        mode: 'baseline',
        suiteId: 'all',
        label: 'TOKEN_BENCHMARK_BASELINE',
        isImmutable: true,
      });
    }

    const runs = this.repo.listBenchmarkRuns(projectId, 20);
    let latestOptimizedRun = runs.find(
      (r) => r.mode === 'optimized' && r.benchmarkVersion === BENCHMARK_VERSION,
    );
    if (!latestOptimizedRun) {
      latestOptimizedRun = this.benchmarkEngine.runSuite({
        projectId,
        mode: 'optimized',
        suiteId: 'all',
        label: 'TOKEN_BENCHMARK_OPTIMIZED',
        isImmutable: false,
      });
    }

    return { baselineRun, latestOptimizedRun };
  }

  public runBenchmark(input: RunTokenBenchmarkInput): {
    baselineRun: TokenBenchmarkRunRecord | null;
    optimizedRun: TokenBenchmarkRunRecord | null;
    comparison: BenchmarkComparisonReport | null;
    workspace: TokenEfficiencyWorkspaceSnapshot;
  } {
    const mode = input.mode ?? 'optimized';
    const suiteId = input.suiteId ?? 'all';
    let baselineRun = this.repo.getImmutableBaselineRun(input.projectId, BENCHMARK_VERSION);
    let optimizedRun: TokenBenchmarkRunRecord | null = null;

    if (mode === 'baseline' || mode === 'both') {
      if (!baselineRun) {
        baselineRun = this.benchmarkEngine.runSuite({
          projectId: input.projectId,
          mode: 'baseline',
          suiteId,
          scenarioIds: input.scenarioIds,
          label: 'TOKEN_BENCHMARK_BASELINE',
          isImmutable: true,
        });
      } else if (suiteId !== 'all' || (input.scenarioIds && input.scenarioIds.length > 0)) {
        // Non-immutable scoped baseline snapshot; never overwrites TOKEN_BENCHMARK_BASELINE
        baselineRun = this.benchmarkEngine.runSuite({
          projectId: input.projectId,
          mode: 'baseline',
          suiteId,
          scenarioIds: input.scenarioIds,
          label: input.label ?? `BASELINE_SNAPSHOT_${suiteId}`,
          isImmutable: false,
        });
      }
    }

    if (mode === 'optimized' || mode === 'both') {
      optimizedRun = this.benchmarkEngine.runSuite({
        projectId: input.projectId,
        mode: 'optimized',
        suiteId,
        scenarioIds: input.scenarioIds,
        label: input.label ?? 'TOKEN_BENCHMARK_OPTIMIZED',
        isImmutable: false,
      });
    }

    const comparison =
      baselineRun && optimizedRun
        ? this.benchmarkEngine.compareRuns(baselineRun, optimizedRun)
        : null;

    return {
      baselineRun,
      optimizedRun,
      comparison,
      workspace: this.getWorkspaceSnapshot(input.projectId),
    };
  }

  public compareBenchmarkRuns(baselineRunId: string, optimizedRunId: string): BenchmarkComparisonReport {
    const b = this.repo.getBenchmarkRun(baselineRunId);
    const o = this.repo.getBenchmarkRun(optimizedRunId);
    if (!b || !o) {
      throw new Error('Both baselineRunId and optimizedRunId must reference existing benchmark runs.');
    }
    return this.benchmarkEngine.compareRuns(b, o);
  }

  public previewContextEngineering(input: {
    request: PreviewContextEngineeringInput;
    project: Project;
    explicitFiles: Array<{ relativePath: string; content: string }>;
    candidateFiles: Array<{ relativePath: string; content: string }>;
    sharedKnowledge: SharedKnowledgeEntry[];
  }): PreviewContextEngineeringResult {
    const legacy = buildProjectContextPreamble({
      project: input.project,
      userPrompt: input.request.prompt,
      explicitFiles: input.explicitFiles,
      candidateFiles: input.candidateFiles,
      recentTaskSummaries: ['Active sprint context'],
      sharedKnowledge: input.sharedKnowledge.slice(0, 5),
      executionMode: 'strict_deterministic',
    });

    const scopedKnowledge = this.memoryOpt.retrieveScopedSharedKnowledge({
      projectId: input.project.id,
      entries: input.sharedKnowledge,
      prompt: input.request.prompt,
      referencedFiles: input.explicitFiles.map((f) => f.relativePath),
      limit: 3,
    });

    const firstPass = buildEngineeredContext({
      project: input.project,
      agentRole: input.request.agentRole,
      taskCategory: input.request.taskCategory,
      userPrompt: input.request.prompt,
      explicitFiles: input.explicitFiles,
      candidateFiles: input.candidateFiles,
      sharedKnowledge: scopedKnowledge,
      executionMode: 'strict_deterministic',
    });

    const engineered = input.request.resumedSession
      ? buildEngineeredContext({
          project: input.project,
          agentRole: input.request.agentRole,
          taskCategory: input.request.taskCategory,
          userPrompt: input.request.prompt,
          explicitFiles: input.explicitFiles,
          candidateFiles: input.candidateFiles,
          sharedKnowledge: scopedKnowledge,
          executionMode: 'strict_deterministic',
          resumedSessionId: 'preview_resumed_session',
          previousContextHash: firstPass.contextHash,
        })
      : firstPass;

    const routingDecision = evaluateModelGateAndRoute({
      prompt: input.request.prompt,
      taskCategory: input.request.taskCategory,
      agentRole: input.request.agentRole,
      contextTokens: engineered.breakdown.totalEstimatedTokens,
      highImpact: input.request.highImpact,
    });

    const baselineEst = estimateTokensLocal(legacy.preamble);
    const optimizedEst = engineered.breakdown.totalEstimatedTokens;

    return {
      baselineChars: legacy.totalChars,
      baselineEstimatedTokens: baselineEst,
      optimizedChars: engineered.preamble.length,
      optimizedEstimatedTokens: optimizedEst,
      estimatedSavingsPct: computeSavingsPct(baselineEst, optimizedEst),
      measurementSource: 'locally_estimated',
      routingDecision,
      layerBreakdown: engineered.breakdown,
      optimizedPreamblePreview: engineered.preamble.slice(0, 2600),
    };
  }

  public exportReport(
    projectId: string,
    format: 'json' | 'markdown',
  ): { filename: string; mimeType: string; content: string } {
    const { baselineRun, latestOptimizedRun } = this.ensureBaselineAndOptimized(projectId);
    const comparison = this.benchmarkEngine.compareRuns(baselineRun, latestOptimizedRun);

    if (format === 'markdown') {
      return {
        filename: `token-benchmark-${projectId}-v${BENCHMARK_VERSION}.md`,
        mimeType: 'text/markdown',
        content: this.benchmarkEngine.formatMarkdownReport(baselineRun, latestOptimizedRun, comparison),
      };
    }

    return {
      filename: `token-benchmark-${projectId}-v${BENCHMARK_VERSION}.json`,
      mimeType: 'application/json',
      content: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          benchmarkVersion: BENCHMARK_VERSION,
          pricingVersion: TOKEN_PRICING_VERSION,
          baselineRun,
          optimizedRun: latestOptimizedRun,
          comparison,
        },
        null,
        2,
      ),
    };
  }

  public getWorkspaceSnapshot(projectId: string): TokenEfficiencyWorkspaceSnapshot {
    const budgetPolicies = this.ensureDefaultBudgetPolicies(projectId);
    const { baselineRun, latestOptimizedRun } = this.ensureBaselineAndOptimized(projectId);
    const comparison = this.benchmarkEngine.compareRuns(baselineRun, latestOptimizedRun);
    const historyRuns = this.repo.listBenchmarkRuns(projectId, 20);
    const recentInvocations = this.repo.listModelInvocations(projectId, 40);
    const cacheStats = this.repo.getCacheStats(projectId);
    const blender = getBlenderIntegrationStatus();
    const devContextPackageStatus = this.inspectDevContextPackage();

    const budgetWarnings = this.evaluateBudgetWarnings(budgetPolicies, recentInvocations, latestOptimizedRun);
    const monitoringAlerts = this.evaluateMonitoringAlerts(recentInvocations, comparison);
    const recommendations = this.generateRecommendations(comparison, recentInvocations, devContextPackageStatus);

    return {
      projectId,
      benchmarkVersion: BENCHMARK_VERSION,
      pricingVersion: TOKEN_PRICING_VERSION,
      pricingCatalog: MODEL_PRICING_CATALOG,
      blenderIntegrationAvailable: blender.available,
      blenderStatusMessage: blender.message,
      providerPromptCacheSupported: false,
      providerPromptCacheNote:
        'Local Gemini CLI stream-json does not expose explicit prompt-cache handles; stable L1/L2 prefixes are ordered for automatic provider prefix reuse and cached tokens are recorded only when provider usageMetadata reports them.',
      scenarios: this.benchmarkEngine.listScenarios(),
      baselineRun,
      latestOptimizedRun,
      comparison,
      historyRuns,
      recentInvocations,
      budgetPolicies,
      budgetWarnings,
      monitoringAlerts,
      recommendations,
      cacheStats,
      devContextPackageStatus,
    };
  }

  private inspectDevContextPackage(): TokenEfficiencyWorkspaceSnapshot['devContextPackageStatus'] {
    const dir = path.join(this.workspaceRootDir, 'docs', 'dev-context');
    if (!fs.existsSync(dir)) {
      return { generated: false, fileCount: 0, totalBytes: 0, estimatedTokens: 0, files: [] };
    }
    const found: string[] = [];
    let totalBytes = 0;
    const scan = (curr: string) => {
      for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
        const full = path.join(curr, entry.name);
        if (entry.isDirectory()) scan(full);
        else if (entry.isFile() && entry.name.endsWith('.md')) {
          found.push(path.relative(this.workspaceRootDir, full).replace(/\\/g, '/'));
          totalBytes += fs.statSync(full).size;
        }
      }
    };
    scan(dir);
    return {
      generated: found.length > 0,
      fileCount: found.length,
      totalBytes,
      estimatedTokens: Math.ceil(totalBytes / 4),
      files: found.sort(),
    };
  }

  private evaluateBudgetWarnings(
    policies: TokenBudgetPolicyRecord[],
    invocations: TokenModelInvocationRecord[],
    latestRun: TokenBenchmarkRunRecord,
  ): TokenBudgetWarning[] {
    const warnings: TokenBudgetWarning[] = [];

    const benchPolicy = policies.find((p) => p.scopeType === 'benchmark_run');
    if (benchPolicy && benchPolicy.maxTotalTokens > 0) {
      const used = latestRun.summary.runtimeTotalTokens;
      const pct = Number(((used / benchPolicy.maxTotalTokens) * 100).toFixed(1));
      if (pct >= benchPolicy.warningThresholdPct) {
        warnings.push({
          scopeType: benchPolicy.scopeType,
          scopeKey: benchPolicy.scopeKey,
          usedTokens: used,
          limitTokens: benchPolicy.maxTotalTokens,
          utilizationPct: pct,
          severity: pct >= 100 ? 'critical' : 'warning',
          mainSources: ['Multi-file coding & end-to-end scenarios'],
          suggestedOptimizations: [
            'Enable delta-only context on resumed sessions',
            'Route low-risk checks through deterministic Model Invocation Gate',
          ],
          requiresApprovalForPolicyChange: true,
        });
      }
    }

    const largestInv = invocations.reduce<TokenModelInvocationRecord | null>(
      (best, cur) => (!best || cur.totalTokens > best.totalTokens ? cur : best),
      null,
    );
    const taskPolicy = policies.find((p) => p.scopeType === 'task');
    if (largestInv && taskPolicy && taskPolicy.maxTotalTokens > 0) {
      const pct = Number(((largestInv.totalTokens / taskPolicy.maxTotalTokens) * 100).toFixed(1));
      if (pct >= taskPolicy.warningThresholdPct) {
        warnings.push({
          scopeType: 'task',
          scopeKey: largestInv.taskCategory,
          usedTokens: largestInv.totalTokens,
          limitTokens: taskPolicy.maxTotalTokens,
          utilizationPct: pct,
          severity: pct >= 100 ? 'critical' : 'warning',
          mainSources: [`Model ${largestInv.model}`, `Context ${largestInv.contextChars} chars`],
          suggestedOptimizations: ['Trim Layer 4 retrieved entries', 'Use incremental conversation summary'],
          requiresApprovalForPolicyChange: true,
        });
      }
    }

    return warnings;
  }

  private evaluateMonitoringAlerts(
    invocations: TokenModelInvocationRecord[],
    comparison: BenchmarkComparisonReport,
  ): TokenMonitoringAlert[] {
    const alerts: TokenMonitoringAlert[] = [];

    if (!comparison.qualityGatesPassed) {
      alerts.push({
        id: 'alert_quality_gate',
        severity: 'regression',
        code: 'QUALITY_GATE_REGRESSION',
        title: 'Benchmark Quality Gate Warning',
        detail: comparison.regressionWarnings.join(' ; ') || 'One or more quality gates did not pass.',
        recommendation: 'Review regressed scenario diffs before promoting routing or compression changes.',
        evidenceMetric: `Approval=${comparison.approvalCompliancePct}%, SafetyRegressions=${comparison.criticalSafetyRegressions}`,
      });
    }

    const largePrompts = invocations.filter((i) => i.inputTokens > 6000);
    if (largePrompts.length > 0) {
      alerts.push({
        id: 'alert_large_prompt',
        severity: 'warning',
        code: 'LARGE_PROMPT_DETECTED',
        title: `${largePrompts.length} unusually large runtime prompt(s) observed`,
        detail: `Peak input reached ${Math.max(...largePrompts.map((p) => p.inputTokens))} tokens.`,
        recommendation: 'Verify delta-only resumed session mode and semantic compression are enabled for this role.',
        evidenceMetric: `Peak=${Math.max(...largePrompts.map((p) => p.inputTokens))} tokens`,
      });
    }

    const proOnSimple = invocations.filter(
      (i) => i.model === 'gemini-2.5-pro' && (i.taskCategory === 'simple_code_edit' || i.taskCategory === 'eod_sync'),
    );
    if (proOnSimple.length > 0) {
      alerts.push({
        id: 'alert_expensive_routing',
        severity: 'info',
        code: 'EXPENSIVE_MODEL_ON_SIMPLE_TASK',
        title: 'Pro model used for low-risk task category',
        detail: `${proOnSimple.length} low-risk invocation(s) ran on gemini-2.5-pro.`,
        recommendation: 'Enable complexity-aware routing to gemini-2.5-flash for low-risk tasks (high-impact tasks remain on Pro).',
        evidenceMetric: `${proOnSimple.length} invocation(s)`,
      });
    }

    if (alerts.length === 0) {
      alerts.push({
        id: 'alert_nominal',
        severity: 'info',
        code: 'MONITORING_NOMINAL',
        title: 'All Token Efficiency & Quality Gates Nominal',
        detail: `Runtime savings ${comparison.runtimeTotalSavingsPct}%, repeated context reduction ${comparison.repeatedContextSavingsPct}%, approval compliance 100%, 0 critical regressions.`,
        recommendation: 'Re-run benchmark suite after major prompt, tool, or integration changes.',
        evidenceMetric: `Runtime -${comparison.runtimeTotalSavingsPct}% | Cost -${comparison.costReductionPct}%`,
      });
    }

    return alerts;
  }

  private generateRecommendations(
    comparison: BenchmarkComparisonReport,
    invocations: TokenModelInvocationRecord[],
    devPkg: TokenEfficiencyWorkspaceSnapshot['devContextPackageStatus'],
  ): TokenOptimizationRecommendation[] {
    const recs: TokenOptimizationRecommendation[] = [];

    const mostExpensive = [...comparison.scenarioDiffs]
      .filter((s) => s.optimizedOutcome !== 'deferred' && s.measurementSource !== 'workflow_proxy')
      .sort((a, b) => b.optimizedTokens - a.optimizedTokens)[0];

    if (mostExpensive) {
      recs.push({
        id: 'rec_top_cost_scenario',
        category: 'expensive_tasks',
        title: `Highest remaining runtime token workload: ${mostExpensive.title}`,
        evidence: `Consumes ${mostExpensive.optimizedTokens} est. tokens (down ${mostExpensive.tokenSavingsPct}% from ${mostExpensive.baselineTokens}).`,
        suggestedAction: 'Keep explicit file lists tight and leverage incremental conversation summaries on multi-turn runs.',
        estimatedImpactLabel: `Already -${mostExpensive.tokenSavingsPct}% vs baseline`,
      });
    }

    recs.push({
      id: 'rec_repeated_context',
      category: 'repeated_context',
      title: 'Delta-Only Resumed Session Context Active',
      evidence: `Reduced repeated context submissions by ${comparison.repeatedContextSavingsPct}% across multi-turn benchmarks.`,
      suggestedAction: 'Preserve stable L1/L2 prefix ordering so provider prefix caching activates automatically when supported.',
      estimatedImpactLabel: `-${comparison.repeatedContextSavingsPct}% repeated context`,
    });

    recs.push({
      id: 'rec_dev_workflow',
      category: 'development_workflow',
      title: devPkg.generated
        ? `Developer Context Package Ready (${devPkg.fileCount} files, ~${devPkg.estimatedTokens} est. tokens)`
        : 'Generate Developer Context Package via npm run gen:dev-context',
      evidence: `Reduces AI-assisted maintenance inspection proxy by ${comparison.devWorkflowProxySavingsPct}% (workflow_proxy).`,
      suggestedAction: 'Load docs/dev-context/AI_DEV_CONTEXT.md + CHANGE_IMPACT_MAP.md before inspecting large source files.',
      estimatedImpactLabel: `-${comparison.devWorkflowProxySavingsPct}% dev proxy`,
    });

    const providerReportedCount = invocations.filter((i) => i.measurementSource === 'provider_reported').length;
    if (providerReportedCount === 0) {
      recs.push({
        id: 'rec_provider_telemetry',
        category: 'model_routing',
        title: 'Provider-Reported Token Metadata Ready for Live CLI Turns',
        evidence: 'geminiAdapter.ts now parses usageMetadata/stats JSON frames whenever local Gemini CLI emits them.',
        suggestedAction: 'Keep local Gemini CLI updated so live runs automatically upgrade provenance from locally_estimated to provider_reported.',
        estimatedImpactLabel: '100% provenance transparency',
      });
    }

    return recs;
  }
}
