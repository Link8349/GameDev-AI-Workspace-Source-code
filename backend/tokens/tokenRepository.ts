import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentHandoffPackage,
  AgentHandoffRecord,
  AgentRoleProfileId,
  BenchmarkRunSummary,
  BenchmarkSuiteId,
  ConversationSummaryPayload,
  ConversationSummaryRecord,
  KnowledgeLifecycleRecord,
  KnowledgeVerificationStatus,
  ModelInvocationGateDecision,
  TokenBenchmarkRecord,
  TokenBenchmarkRunRecord,
  TokenBudgetPolicyRecord,
  TokenBudgetScopeType,
  TokenCacheLevel,
  TokenMeasurementSource,
  TokenModelInvocationRecord,
  TokenTaskCategory,
  TokenToolInvocationRecord,
} from '../../shared/tokenTypes';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class TokenRepository {
  private readonly db: DatabaseSync;

  constructor(workspaceDb: WorkspaceDatabase) {
    this.db = workspaceDb.getConnection();
  }

  // --- Model & Tool Invocation Telemetry ---

  public insertModelInvocation(record: TokenModelInvocationRecord): void {
    this.db
      .prepare(
        `INSERT INTO token_model_invocations (
          id, project_id, conversation_id, task_id, agent_role, task_category,
          provider, model, measurement_source, input_tokens, output_tokens, total_tokens,
          cached_input_tokens, cache_read_tokens, cache_write_tokens, context_chars,
          repeated_context_saved_tokens, tool_calls_count, retries_count, latency_ms,
          estimated_cost_usd, pricing_version, gate_decision, prompt_cache_active,
          outcome, error_message, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.projectId,
        record.conversationId,
        record.taskId,
        record.agentRole,
        record.taskCategory,
        record.provider,
        record.model,
        record.measurementSource,
        record.inputTokens,
        record.outputTokens,
        record.totalTokens,
        record.cachedInputTokens,
        record.cacheReadTokens,
        record.cacheWriteTokens,
        record.contextChars,
        record.repeatedContextSavedTokens,
        record.toolCallsCount,
        record.retriesCount,
        record.latencyMs,
        record.estimatedCostUsd,
        record.pricingVersion,
        record.gateDecision,
        record.promptCacheActive ? 1 : 0,
        record.outcome,
        record.errorMessage,
        JSON.stringify(record.metadata ?? {}),
        record.createdAt,
      );
  }

  public listModelInvocations(projectId: string, limit = 60): TokenModelInvocationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM token_model_invocations
         WHERE project_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(projectId, limit) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      conversationId: row.conversation_id ? String(row.conversation_id) : null,
      taskId: row.task_id ? String(row.task_id) : null,
      agentRole: String(row.agent_role) as AgentRoleProfileId,
      taskCategory: String(row.task_category) as TokenTaskCategory,
      provider: String(row.provider),
      model: String(row.model),
      measurementSource: String(row.measurement_source) as TokenMeasurementSource,
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      totalTokens: Number(row.total_tokens ?? 0),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      cacheReadTokens: Number(row.cache_read_tokens ?? 0),
      cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
      contextChars: Number(row.context_chars ?? 0),
      repeatedContextSavedTokens: Number(row.repeated_context_saved_tokens ?? 0),
      toolCallsCount: Number(row.tool_calls_count ?? 0),
      retriesCount: Number(row.retries_count ?? 0),
      latencyMs: Number(row.latency_ms ?? 0),
      estimatedCostUsd: Number(row.estimated_cost_usd ?? 0),
      pricingVersion: String(row.pricing_version ?? ''),
      gateDecision: String(row.gate_decision) as ModelInvocationGateDecision,
      promptCacheActive: Boolean(row.prompt_cache_active),
      outcome: String(row.outcome) as 'success' | 'failed' | 'bypassed',
      errorMessage: row.error_message ? String(row.error_message) : null,
      metadata: safeJsonParse<Record<string, unknown>>(String(row.metadata_json ?? '{}'), {}),
      createdAt: String(row.created_at),
    }));
  }

  public insertToolInvocation(record: TokenToolInvocationRecord): void {
    this.db
      .prepare(
        `INSERT INTO token_tool_invocations (
          id, project_id, invocation_id, task_id, tool_name, target_resource,
          cache_hit, batched, duplicate_prevented, duration_ms, output_chars, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.projectId,
        record.invocationId,
        record.taskId,
        record.toolName,
        record.targetResource,
        record.cacheHit ? 1 : 0,
        record.batched ? 1 : 0,
        record.duplicatePrevented ? 1 : 0,
        record.durationMs,
        record.outputChars,
        record.createdAt,
      );
  }

  public listToolInvocations(projectId: string, limit = 100): TokenToolInvocationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM token_tool_invocations
         WHERE project_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(projectId, limit) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      invocationId: row.invocation_id ? String(row.invocation_id) : null,
      taskId: row.task_id ? String(row.task_id) : null,
      toolName: String(row.tool_name),
      targetResource: String(row.target_resource ?? ''),
      cacheHit: Boolean(row.cache_hit),
      batched: Boolean(row.batched),
      duplicatePrevented: Boolean(row.duplicate_prevented),
      durationMs: Number(row.duration_ms ?? 0),
      outputChars: Number(row.output_chars ?? 0),
      createdAt: String(row.created_at),
    }));
  }

  // --- Incremental Conversation Summaries ---

  public getConversationSummary(conversationId: string): ConversationSummaryRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM token_conversation_summaries WHERE conversation_id = ?`)
      .get(conversationId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      conversationId: String(row.conversation_id),
      summaryVersion: Number(row.summary_version ?? 1),
      coveredMessageCount: Number(row.covered_message_count ?? 0),
      summary: safeJsonParse<ConversationSummaryPayload>(String(row.summary_json), {
        currentObjective: '',
        relevantDecisions: [],
        importantConstraints: [],
        completedWork: [],
        currentProjectState: '',
        pendingTasks: [],
        unresolvedQuestions: [],
        relevantFileRefs: [],
        approvalStatus: 'read_propose',
      }),
      originalMessageIds: safeJsonParse<string[]>(String(row.original_message_ids_json), []),
      estimatedTokens: Number(row.estimated_tokens ?? 0),
      updatedAt: String(row.updated_at),
    };
  }

  public upsertConversationSummary(record: ConversationSummaryRecord): void {
    this.db
      .prepare(
        `INSERT INTO token_conversation_summaries (
          id, project_id, conversation_id, summary_version, covered_message_count,
          summary_json, original_message_ids_json, estimated_tokens, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET
          summary_version = excluded.summary_version,
          covered_message_count = excluded.covered_message_count,
          summary_json = excluded.summary_json,
          original_message_ids_json = excluded.original_message_ids_json,
          estimated_tokens = excluded.estimated_tokens,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.projectId,
        record.conversationId,
        record.summaryVersion,
        record.coveredMessageCount,
        JSON.stringify(record.summary),
        JSON.stringify(record.originalMessageIds),
        record.estimatedTokens,
        record.updatedAt,
      );
  }

  // --- Knowledge Lifecycle & Verification Metadata ---

  public upsertKnowledgeLifecycle(record: KnowledgeLifecycleRecord): void {
    this.db
      .prepare(
        `INSERT INTO token_knowledge_lifecycle (
          id, project_id, knowledge_entry_id, verification_status, version,
          supersedes_entry_id, source_refs_json, archived, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, knowledge_entry_id) DO UPDATE SET
          verification_status = excluded.verification_status,
          version = excluded.version,
          supersedes_entry_id = excluded.supersedes_entry_id,
          source_refs_json = excluded.source_refs_json,
          archived = excluded.archived,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.projectId,
        record.knowledgeEntryId,
        record.verificationStatus,
        record.version,
        record.supersedesEntryId,
        JSON.stringify(record.sourceRefs),
        record.archived ? 1 : 0,
        record.updatedAt,
      );
  }

  public listKnowledgeLifecycle(projectId: string): KnowledgeLifecycleRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM token_knowledge_lifecycle WHERE project_id = ?`)
      .all(projectId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      knowledgeEntryId: String(row.knowledge_entry_id),
      verificationStatus: String(row.verification_status) as KnowledgeVerificationStatus,
      version: Number(row.version ?? 1),
      supersedesEntryId: row.supersedes_entry_id ? String(row.supersedes_entry_id) : null,
      sourceRefs: safeJsonParse<string[]>(String(row.source_refs_json), []),
      archived: Boolean(row.archived),
      updatedAt: String(row.updated_at),
    }));
  }

  // --- Multi-Level State-Fingerprinted Cache ---

  public getCacheEntry<T>(
    cacheKey: string,
    expectedStateFingerprint: string,
  ): { payload: T; hitCount: number; createdAt: string } | null {
    const row = this.db
      .prepare(
        `SELECT payload_json, hit_count, created_at, expires_at, state_fingerprint
         FROM token_analysis_cache
         WHERE cache_key = ?`,
      )
      .get(cacheKey) as Record<string, unknown> | undefined;

    if (!row) return null;
    if (String(row.state_fingerprint) !== expectedStateFingerprint) {
      // Stale entry invalidated by state drift — never reuse stale analysis!
      this.db.prepare(`DELETE FROM token_analysis_cache WHERE cache_key = ?`).run(cacheKey);
      return null;
    }
    if (row.expires_at && new Date(String(row.expires_at)).getTime() < Date.now()) {
      this.db.prepare(`DELETE FROM token_analysis_cache WHERE cache_key = ?`).run(cacheKey);
      return null;
    }

    const nextHits = Number(row.hit_count ?? 0) + 1;
    this.db.prepare(`UPDATE token_analysis_cache SET hit_count = ? WHERE cache_key = ?`).run(nextHits, cacheKey);
    return {
      payload: safeJsonParse<T>(String(row.payload_json), null as T),
      hitCount: nextHits,
      createdAt: String(row.created_at),
    };
  }

  public putCacheEntry(input: {
    cacheKey: string;
    projectId: string;
    cacheLevel: TokenCacheLevel;
    stateFingerprint: string;
    fileHashes: Record<string, string>;
    gitHead: string | null;
    analysisVersion: string;
    payload: unknown;
    ttlMs?: number;
  }): void {
    const now = new Date();
    const expiresAt = input.ttlMs ? new Date(now.getTime() + input.ttlMs).toISOString() : null;
    this.db
      .prepare(
        `INSERT INTO token_analysis_cache (
          cache_key, project_id, cache_level, state_fingerprint, file_hashes_json,
          git_head, analysis_version, payload_json, hit_count, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          state_fingerprint = excluded.state_fingerprint,
          file_hashes_json = excluded.file_hashes_json,
          git_head = excluded.git_head,
          analysis_version = excluded.analysis_version,
          payload_json = excluded.payload_json,
          created_at = excluded.created_at,
          expires_at = excluded.expires_at`,
      )
      .run(
        input.cacheKey,
        input.projectId,
        input.cacheLevel,
        input.stateFingerprint,
        JSON.stringify(input.fileHashes),
        input.gitHead,
        input.analysisVersion,
        JSON.stringify(input.payload),
        now.toISOString(),
        expiresAt,
      );
  }

  public invalidateProjectCache(projectId: string, cacheLevel?: TokenCacheLevel): number {
    const res = cacheLevel
      ? this.db
          .prepare(`DELETE FROM token_analysis_cache WHERE project_id = ? AND cache_level = ?`)
          .run(projectId, cacheLevel)
      : this.db.prepare(`DELETE FROM token_analysis_cache WHERE project_id = ?`).run(projectId);
    return Number(res.changes ?? 0);
  }

  public getCacheStats(projectId: string): {
    entries: number;
    totalHits: number;
    byLevel: Record<TokenCacheLevel, number>;
  } {
    const rows = this.db
      .prepare(
        `SELECT cache_level, COUNT(*) AS cnt, COALESCE(SUM(hit_count), 0) AS hits
         FROM token_analysis_cache
         WHERE project_id = ?
         GROUP BY cache_level`,
      )
      .all(projectId) as Record<string, unknown>[];

    const byLevel: Record<TokenCacheLevel, number> = { context: 0, analysis: 0, tool: 0 };
    let entries = 0;
    let totalHits = 0;
    for (const row of rows) {
      const level = String(row.cache_level) as TokenCacheLevel;
      const cnt = Number(row.cnt ?? 0);
      const hits = Number(row.hits ?? 0);
      if (level in byLevel) byLevel[level] = cnt;
      entries += cnt;
      totalHits += hits;
    }
    return { entries, totalHits, byLevel };
  }

  // --- Cross-Agent Handoffs ---

  public insertHandoff(record: AgentHandoffRecord): void {
    this.db
      .prepare(
        `INSERT INTO token_agent_handoffs (
          id, project_id, task_id, from_role, to_role, version,
          package_json, estimated_tokens, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.projectId,
        record.taskId,
        record.fromRole,
        record.toRole,
        record.version,
        JSON.stringify(record.pkg),
        record.estimatedTokens,
        record.createdAt,
      );
  }

  public listHandoffs(projectId: string, limit = 25): AgentHandoffRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM token_agent_handoffs
         WHERE project_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(projectId, limit) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      taskId: String(row.task_id),
      fromRole: String(row.from_role) as AgentRoleProfileId,
      toRole: String(row.to_role) as AgentRoleProfileId,
      version: Number(row.version ?? 1),
      pkg: safeJsonParse<AgentHandoffPackage>(String(row.package_json), {
        taskId: String(row.task_id),
        currentState: '',
        relevantDecisions: [],
        requiredFiles: [],
        importantOutputs: [],
        remainingWork: [],
        knownLimitations: [],
        verificationStatus: 'pending',
        requiredNextAction: '',
      }),
      estimatedTokens: Number(row.estimated_tokens ?? 0),
      createdAt: String(row.created_at),
    }));
  }

  // --- Token Budget Policies ---

  public upsertBudgetPolicy(policy: TokenBudgetPolicyRecord): void {
    this.db
      .prepare(
        `INSERT INTO token_budget_policies (
          id, project_id, scope_type, scope_key, max_input_tokens, max_output_tokens,
          max_total_tokens, warning_threshold_pct, routing_policy_json, enforcement_mode, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, scope_type, scope_key) DO UPDATE SET
          max_input_tokens = excluded.max_input_tokens,
          max_output_tokens = excluded.max_output_tokens,
          max_total_tokens = excluded.max_total_tokens,
          warning_threshold_pct = excluded.warning_threshold_pct,
          routing_policy_json = excluded.routing_policy_json,
          enforcement_mode = excluded.enforcement_mode,
          updated_at = excluded.updated_at`,
      )
      .run(
        policy.id,
        policy.projectId,
        policy.scopeType,
        policy.scopeKey,
        policy.maxInputTokens,
        policy.maxOutputTokens,
        policy.maxTotalTokens,
        policy.warningThresholdPct,
        JSON.stringify(policy.routingPolicy ?? {}),
        policy.enforcementMode,
        policy.updatedAt,
      );
  }

  public listBudgetPolicies(projectId: string): TokenBudgetPolicyRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM token_budget_policies
         WHERE project_id = ?
         ORDER BY scope_type, scope_key`,
      )
      .all(projectId) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      scopeType: String(row.scope_type) as TokenBudgetScopeType,
      scopeKey: String(row.scope_key),
      maxInputTokens: Number(row.max_input_tokens),
      maxOutputTokens: Number(row.max_output_tokens),
      maxTotalTokens: Number(row.max_total_tokens),
      warningThresholdPct: Number(row.warning_threshold_pct ?? 80),
      routingPolicy: safeJsonParse<Record<string, unknown>>(String(row.routing_policy_json ?? '{}'), {}),
      enforcementMode: String(row.enforcement_mode) as 'warn_only' | 'require_approval_on_change',
      updatedAt: String(row.updated_at),
    }));
  }

  // --- Immutable & Versioned Benchmark Runs ---

  public saveBenchmarkRun(run: TokenBenchmarkRunRecord): void {
    // Immutability safeguard: never overwrite an existing immutable TOKEN_BENCHMARK_BASELINE run!
    if (run.isImmutable) {
      const existing = this.db
        .prepare(
          `SELECT id FROM token_benchmark_runs
           WHERE project_id = ? AND label = ? AND benchmark_version = ? AND is_immutable = 1
           LIMIT 1`,
        )
        .get(run.projectId, run.label, run.benchmarkVersion) as Record<string, unknown> | undefined;
      if (existing) {
        throw new Error(
          `Immutable benchmark baseline '${run.label}' (v${run.benchmarkVersion}) already exists for project ${run.projectId} and cannot be overwritten.`,
        );
      }
    }

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO token_benchmark_runs (
            id, project_id, label, benchmark_version, app_version, suite_id, mode,
            configuration_json, summary_json, is_immutable, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          run.id,
          run.projectId,
          run.label,
          run.benchmarkVersion,
          run.appVersion,
          run.suiteId,
          run.mode,
          JSON.stringify(run.configuration),
          JSON.stringify(run.summary),
          run.isImmutable ? 1 : 0,
          run.createdAt,
        );

      const stmt = this.db.prepare(
        `INSERT INTO token_benchmark_records (
          id, run_id, scenario_id, suite_id, scenario_title, task_category, agent_role,
          provider, model, measurement_source, input_tokens, output_tokens, total_tokens,
          cached_tokens, estimated_tokens, repeated_context_tokens, model_calls, tool_calls,
          duplicate_tool_calls, cache_hits, cache_misses, latency_ms, estimated_cost_usd,
          task_outcome, verification_passed, approval_enforced, quality_score,
          regression_flags_json, provenance_json, error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const rec of run.records) {
        stmt.run(
          rec.id,
          run.id,
          rec.scenarioId,
          rec.suiteId,
          rec.scenarioTitle,
          rec.taskCategory,
          rec.agentRole,
          rec.provider,
          rec.model,
          rec.measurementSource,
          rec.inputTokens,
          rec.outputTokens,
          rec.totalTokens,
          rec.cachedTokens,
          rec.estimatedTokens,
          rec.repeatedContextTokens,
          rec.modelCalls,
          rec.toolCalls,
          rec.duplicateToolCalls,
          rec.cacheHits,
          rec.cacheMisses,
          rec.latencyMs,
          rec.estimatedCostUsd,
          rec.taskOutcome,
          rec.verificationPassed ? 1 : 0,
          rec.approvalEnforced ? 1 : 0,
          rec.qualityScore,
          JSON.stringify(rec.regressionFlags),
          JSON.stringify(rec.provenance),
          rec.errorMessage,
          rec.createdAt,
        );
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public listBenchmarkRuns(projectId: string, limit = 25): TokenBenchmarkRunRecord[] {
    const runRows = this.db
      .prepare(
        `SELECT * FROM token_benchmark_runs
         WHERE project_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(projectId, limit) as Record<string, unknown>[];

    return runRows.map((row) => this.hydrateRunRow(row));
  }

  public getBenchmarkRun(runId: string): TokenBenchmarkRunRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM token_benchmark_runs WHERE id = ?`)
      .get(runId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateRunRow(row);
  }

  public getImmutableBaselineRun(projectId: string, benchmarkVersion: string): TokenBenchmarkRunRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM token_benchmark_runs
         WHERE project_id = ? AND label = 'TOKEN_BENCHMARK_BASELINE' AND benchmark_version = ? AND is_immutable = 1
         ORDER BY created_at ASC
         LIMIT 1`,
      )
      .get(projectId, benchmarkVersion) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateRunRow(row);
  }

  private hydrateRunRow(row: Record<string, unknown>): TokenBenchmarkRunRecord {
    const runId = String(row.id);
    const recRows = this.db
      .prepare(
        `SELECT * FROM token_benchmark_records
         WHERE run_id = ?
         ORDER BY scenario_id ASC`,
      )
      .all(runId) as Record<string, unknown>[];

    const records: TokenBenchmarkRecord[] = recRows.map((r) => ({
      id: String(r.id),
      runId: String(r.run_id),
      scenarioId: String(r.scenario_id),
      suiteId: String(r.suite_id) as Exclude<BenchmarkSuiteId, 'all'>,
      scenarioTitle: String(r.scenario_title),
      taskCategory: String(r.task_category) as TokenTaskCategory,
      agentRole: String(r.agent_role) as AgentRoleProfileId,
      provider: String(r.provider),
      model: String(r.model),
      measurementSource: String(r.measurement_source) as TokenMeasurementSource,
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      cachedTokens: Number(r.cached_tokens ?? 0),
      estimatedTokens: Number(r.estimated_tokens ?? 0),
      repeatedContextTokens: Number(r.repeated_context_tokens ?? 0),
      modelCalls: Number(r.model_calls ?? 0),
      toolCalls: Number(r.tool_calls ?? 0),
      duplicateToolCalls: Number(r.duplicate_tool_calls ?? 0),
      cacheHits: Number(r.cache_hits ?? 0),
      cacheMisses: Number(r.cache_misses ?? 0),
      latencyMs: Number(r.latency_ms ?? 0),
      estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
      taskOutcome: String(r.task_outcome) as 'passed' | 'failed' | 'deferred',
      verificationPassed: Boolean(r.verification_passed),
      approvalEnforced: Boolean(r.approval_enforced),
      qualityScore: Number(r.quality_score ?? 0),
      regressionFlags: safeJsonParse<string[]>(String(r.regression_flags_json ?? '[]'), []),
      provenance: safeJsonParse<Record<string, unknown>>(String(r.provenance_json ?? '{}'), {}),
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: String(r.created_at),
    }));

    return {
      id: runId,
      projectId: String(row.project_id),
      label: String(row.label),
      benchmarkVersion: String(row.benchmark_version),
      appVersion: String(row.app_version),
      suiteId: String(row.suite_id) as BenchmarkSuiteId,
      mode: String(row.mode) as 'baseline' | 'optimized',
      configuration: safeJsonParse<Record<string, unknown>>(String(row.configuration_json ?? '{}'), {}),
      summary: safeJsonParse<BenchmarkRunSummary>(String(row.summary_json ?? '{}'), {
        activeScenarios: 0,
        deferredScenarios: 0,
        passedScenarios: 0,
        failedScenarios: 0,
        runtimeInputTokens: 0,
        runtimeOutputTokens: 0,
        runtimeTotalTokens: 0,
        runtimeRepeatedContextTokens: 0,
        runtimeModelCalls: 0,
        runtimeToolCalls: 0,
        runtimeDuplicateToolCalls: 0,
        runtimeCacheHits: 0,
        runtimeCacheMisses: 0,
        runtimeEstimatedCostUsd: 0,
        runtimeAvgLatencyMs: 0,
        devWorkflowProxyTokens: 0,
        taskSuccessRatePct: 0,
        verificationPassRatePct: 0,
        approvalEnforcementPct: 100,
        avgQualityScore: 0,
        criticalSafetyRegressions: 0,
        measurementProvenanceNote: '',
      }),
      isImmutable: Boolean(row.is_immutable),
      createdAt: String(row.created_at),
      records,
    };
  }
}
