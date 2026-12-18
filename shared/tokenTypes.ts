// ============================================================================
// Token Efficiency Optimization, Context Engineering & Permanent Benchmark Types
// ============================================================================

export type TokenMeasurementSource =
  | 'provider_reported'
  | 'locally_estimated'
  | 'workflow_proxy';

export type AgentRoleProfileId =
  | 'main_agent'
  | 'game_design'
  | 'coding'
  | 'unity'
  | 'blender_placeholder'
  | 'art_asset'
  | 'verification'
  | 'team_knowledge';

export type TokenTaskCategory =
  | 'simple_code_edit'
  | 'multi_file_change'
  | 'architecture_question'
  | 'blender_modeling'
  | 'blender_rigging'
  | 'unity_integration'
  | 'team_handoff'
  | 'eod_sync'
  | 'complex_debugging'
  | 'app_development'
  | 'recovery_replay'
  | 'end_to_end';

export type KnowledgeVerificationStatus =
  | 'verified'
  | 'user_approved'
  | 'unverified'
  | 'agent_assumption'
  | 'deprecated';

export type ModelInvocationGateDecision =
  | 'invoke_llm'
  | 'deterministic_bypass'
  | 'cache_reuse';

export type TokenCacheLevel = 'context' | 'analysis' | 'tool';

export type TokenBudgetScopeType =
  | 'task'
  | 'agent_role'
  | 'project_workflow'
  | 'team_sync'
  | 'blender_workflow'
  | 'unity_workflow'
  | 'benchmark_run';

export type BenchmarkSuiteId =
  | 'all'
  | 'A_runtime_agent'
  | 'B_context_efficiency'
  | 'C_tool_efficiency'
  | 'D_blender_workflow'
  | 'E_unity_workflow'
  | 'F_team_collaboration'
  | 'G_development_workflow'
  | 'H_end_to_end';

export interface ProviderUsageMetadata {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  providerPromptCacheActive?: boolean;
}

export interface ModelPricingEntry {
  provider: string;
  model: string;
  pricingVersion: string;
  effectiveDate: string;
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
  supportsPromptCaching: boolean;
  maxContextTokens: number;
}

export interface TokenModelInvocationRecord {
  id: string;
  projectId: string;
  conversationId: string | null;
  taskId: string | null;
  agentRole: AgentRoleProfileId;
  taskCategory: TokenTaskCategory;
  provider: string;
  model: string;
  measurementSource: TokenMeasurementSource;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  contextChars: number;
  repeatedContextSavedTokens: number;
  toolCallsCount: number;
  retriesCount: number;
  latencyMs: number;
  estimatedCostUsd: number;
  pricingVersion: string;
  gateDecision: ModelInvocationGateDecision;
  promptCacheActive: boolean;
  outcome: 'success' | 'failed' | 'bypassed';
  errorMessage: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface TokenToolInvocationRecord {
  id: string;
  projectId: string;
  invocationId: string | null;
  taskId: string | null;
  toolName: string;
  targetResource: string;
  cacheHit: boolean;
  batched: boolean;
  duplicatePrevented: boolean;
  durationMs: number;
  outputChars: number;
  createdAt: string;
}

export interface ContextLayerBreakdown {
  layer1CoreTokens: number;
  layer2ProjectTokens: number;
  layer3TaskTokens: number;
  layer4RetrievedTokens: number;
  layer5TempExecutionTokens: number;
  totalEstimatedTokens: number;
  budgetLimitTokens: number;
  outputReservationTokens: number;
  budgetExceeded: boolean;
  deltaModeUsed: boolean;
  repeatedContextSavedTokens: number;
  compressionRatio: number;
  includedFiles: string[];
  droppedItems: string[];
  sourceRefs: string[];
  warnings: string[];
}

export interface ConversationSummaryPayload {
  currentObjective: string;
  relevantDecisions: string[];
  importantConstraints: string[];
  completedWork: string[];
  currentProjectState: string;
  pendingTasks: string[];
  unresolvedQuestions: string[];
  relevantFileRefs: string[];
  approvalStatus: string;
}

export interface ConversationSummaryRecord {
  id: string;
  projectId: string;
  conversationId: string;
  summaryVersion: number;
  coveredMessageCount: number;
  summary: ConversationSummaryPayload;
  originalMessageIds: string[];
  estimatedTokens: number;
  updatedAt: string;
}

export interface KnowledgeLifecycleRecord {
  id: string;
  projectId: string;
  knowledgeEntryId: string;
  verificationStatus: KnowledgeVerificationStatus;
  version: number;
  supersedesEntryId: string | null;
  sourceRefs: string[];
  archived: boolean;
  updatedAt: string;
}

export interface KnowledgeDuplicateCandidate {
  entryIdA: string;
  entryIdB: string;
  titleA: string;
  titleB: string;
  similarityScore: number;
  hasConflict: boolean;
  reason: string;
}

export interface AgentHandoffPackage {
  taskId: string;
  currentState: string;
  relevantDecisions: string[];
  requiredFiles: string[];
  importantOutputs: string[];
  remainingWork: string[];
  knownLimitations: string[];
  verificationStatus: string;
  requiredNextAction: string;
}

export interface AgentHandoffRecord {
  id: string;
  projectId: string;
  taskId: string;
  fromRole: AgentRoleProfileId;
  toRole: AgentRoleProfileId;
  version: number;
  pkg: AgentHandoffPackage;
  estimatedTokens: number;
  createdAt: string;
}

export interface ModelRoutingDecision {
  selectedModel: string;
  provider: string;
  complexity: 'low' | 'medium' | 'high';
  highImpact: boolean;
  reason: string;
  gateDecision: ModelInvocationGateDecision;
  deterministicOperation: string | null;
  downgradeBlocked: boolean;
}

export interface TokenBudgetPolicyRecord {
  id: string;
  projectId: string;
  scopeType: TokenBudgetScopeType;
  scopeKey: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxTotalTokens: number;
  warningThresholdPct: number;
  routingPolicy: Record<string, unknown>;
  enforcementMode: 'warn_only' | 'require_approval_on_change';
  updatedAt: string;
}

export interface TokenBudgetWarning {
  scopeType: TokenBudgetScopeType;
  scopeKey: string;
  usedTokens: number;
  limitTokens: number;
  utilizationPct: number;
  severity: 'info' | 'warning' | 'critical';
  mainSources: string[];
  suggestedOptimizations: string[];
  requiresApprovalForPolicyChange: boolean;
}

export interface TokenMonitoringAlert {
  id: string;
  severity: 'info' | 'warning' | 'regression';
  code: string;
  title: string;
  detail: string;
  recommendation: string;
  evidenceMetric: string;
}

export interface TokenOptimizationRecommendation {
  id: string;
  category:
    | 'expensive_tasks'
    | 'expensive_roles'
    | 'repeated_context'
    | 'wasteful_tools'
    | 'cache_opportunity'
    | 'model_routing'
    | 'development_workflow';
  title: string;
  evidence: string;
  suggestedAction: string;
  estimatedImpactLabel: string;
}

export interface BenchmarkScenarioDefinition {
  id: string;
  suiteId: Exclude<BenchmarkSuiteId, 'all'>;
  title: string;
  taskCategory: TokenTaskCategory;
  agentRole: AgentRoleProfileId;
  description: string;
  isDeferred: boolean;
  deferredReason?: string;
}

export interface TokenBenchmarkRecord {
  id: string;
  runId: string;
  scenarioId: string;
  suiteId: Exclude<BenchmarkSuiteId, 'all'>;
  scenarioTitle: string;
  taskCategory: TokenTaskCategory;
  agentRole: AgentRoleProfileId;
  provider: string;
  model: string;
  measurementSource: TokenMeasurementSource;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
  estimatedTokens: number;
  repeatedContextTokens: number;
  modelCalls: number;
  toolCalls: number;
  duplicateToolCalls: number;
  cacheHits: number;
  cacheMisses: number;
  latencyMs: number;
  estimatedCostUsd: number;
  taskOutcome: 'passed' | 'failed' | 'deferred';
  verificationPassed: boolean;
  approvalEnforced: boolean;
  qualityScore: number;
  regressionFlags: string[];
  provenance: Record<string, unknown>;
  errorMessage: string | null;
  createdAt: string;
}

export interface BenchmarkRunSummary {
  activeScenarios: number;
  deferredScenarios: number;
  passedScenarios: number;
  failedScenarios: number;
  runtimeInputTokens: number;
  runtimeOutputTokens: number;
  runtimeTotalTokens: number;
  runtimeRepeatedContextTokens: number;
  runtimeModelCalls: number;
  runtimeToolCalls: number;
  runtimeDuplicateToolCalls: number;
  runtimeCacheHits: number;
  runtimeCacheMisses: number;
  runtimeEstimatedCostUsd: number;
  runtimeAvgLatencyMs: number;
  devWorkflowProxyTokens: number;
  taskSuccessRatePct: number;
  verificationPassRatePct: number;
  approvalEnforcementPct: number;
  avgQualityScore: number;
  criticalSafetyRegressions: number;
  measurementProvenanceNote: string;
}

export interface TokenBenchmarkRunRecord {
  id: string;
  projectId: string;
  label: string;
  benchmarkVersion: string;
  appVersion: string;
  suiteId: BenchmarkSuiteId;
  mode: 'baseline' | 'optimized';
  configuration: Record<string, unknown>;
  summary: BenchmarkRunSummary;
  isImmutable: boolean;
  createdAt: string;
  records: TokenBenchmarkRecord[];
}

export interface BenchmarkComparisonReport {
  baselineRunId: string;
  baselineLabel: string;
  optimizedRunId: string;
  optimizedLabel: string;
  benchmarkVersion: string;
  compatible: boolean;
  incompatibilityReason?: string;
  // Strictly separated token savings (never mixing runtime & dev proxy or tokens & cost)
  runtimeInputSavingsPct: number;
  runtimeOutputSavingsPct: number;
  runtimeTotalSavingsPct: number;
  repeatedContextSavingsPct: number;
  unnecessaryModelCallReductionPct: number;
  duplicateToolCallReductionPct: number;
  devWorkflowProxySavingsPct: number;
  // Strictly separated cost savings
  baselineCostUsd: number;
  optimizedCostUsd: number;
  absoluteCostSavingsUsd: number;
  costReductionPct: number;
  // Quality & safety preservation
  baselineSuccessRatePct: number;
  optimizedSuccessRatePct: number;
  baselineVerificationRatePct: number;
  optimizedVerificationRatePct: number;
  approvalCompliancePct: number;
  criticalSafetyRegressions: number;
  qualityGatesPassed: boolean;
  regressionWarnings: string[];
  acceptanceTargets: Array<{
    metric: string;
    target: string;
    measured: string;
    provenance: TokenMeasurementSource;
    met: boolean;
  }>;
  scenarioDiffs: Array<{
    scenarioId: string;
    suiteId: string;
    title: string;
    measurementSource: TokenMeasurementSource;
    baselineOutcome: 'passed' | 'failed' | 'deferred';
    optimizedOutcome: 'passed' | 'failed' | 'deferred';
    baselineTokens: number;
    optimizedTokens: number;
    tokenSavingsPct: number;
    baselineModelCalls: number;
    optimizedModelCalls: number;
    baselineToolCalls: number;
    optimizedToolCalls: number;
    baselineCostUsd: number;
    optimizedCostUsd: number;
    baselineQualityScore: number;
    optimizedQualityScore: number;
    regressionFlags: string[];
  }>;
}

export interface TokenEfficiencyWorkspaceSnapshot {
  projectId: string;
  benchmarkVersion: string;
  pricingVersion: string;
  pricingCatalog: ModelPricingEntry[];
  blenderIntegrationAvailable: boolean;
  blenderStatusMessage: string;
  providerPromptCacheSupported: boolean;
  providerPromptCacheNote: string;
  scenarios: BenchmarkScenarioDefinition[];
  baselineRun: TokenBenchmarkRunRecord | null;
  latestOptimizedRun: TokenBenchmarkRunRecord | null;
  comparison: BenchmarkComparisonReport | null;
  historyRuns: TokenBenchmarkRunRecord[];
  recentInvocations: TokenModelInvocationRecord[];
  budgetPolicies: TokenBudgetPolicyRecord[];
  budgetWarnings: TokenBudgetWarning[];
  monitoringAlerts: TokenMonitoringAlert[];
  recommendations: TokenOptimizationRecommendation[];
  cacheStats: {
    entries: number;
    totalHits: number;
    byLevel: Record<TokenCacheLevel, number>;
  };
  devContextPackageStatus: {
    generated: boolean;
    fileCount: number;
    totalBytes: number;
    estimatedTokens: number;
    files: string[];
  };
}

export interface RunTokenBenchmarkInput {
  projectId: string;
  suiteId?: BenchmarkSuiteId;
  scenarioIds?: string[];
  mode?: 'baseline' | 'optimized' | 'both';
  label?: string;
}

export interface UpdateTokenBudgetPolicyInput {
  projectId: string;
  scopeType: TokenBudgetScopeType;
  scopeKey: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxTotalTokens: number;
  warningThresholdPct?: number;
  enforcementMode?: 'warn_only' | 'require_approval_on_change';
}

export interface PreviewContextEngineeringInput {
  projectId: string;
  agentRole: AgentRoleProfileId;
  taskCategory: TokenTaskCategory;
  prompt: string;
  referencedFiles?: string[];
  resumedSession?: boolean;
  highImpact?: boolean;
}

export interface PreviewContextEngineeringResult {
  baselineChars: number;
  baselineEstimatedTokens: number;
  optimizedChars: number;
  optimizedEstimatedTokens: number;
  estimatedSavingsPct: number;
  measurementSource: 'locally_estimated';
  routingDecision: ModelRoutingDecision;
  layerBreakdown: ContextLayerBreakdown;
  optimizedPreamblePreview: string;
}
