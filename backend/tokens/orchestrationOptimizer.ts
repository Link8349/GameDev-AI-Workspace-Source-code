import crypto from 'node:crypto';
import type {
  AgentHandoffPackage,
  AgentHandoffRecord,
  AgentRoleProfileId,
  ModelRoutingDecision,
  TokenCacheLevel,
  TokenTaskCategory,
} from '../../shared/tokenTypes';
import { estimateTokensLocal } from './pricingAndTelemetry';
import type { TokenRepository } from './tokenRepository';

export interface AgentRoleProfileDefinition {
  id: AgentRoleProfileId;
  displayName: string;
  allowedTools: string[];
  defaultModel: string;
  compactDirective: string;
  available: boolean;
  availabilityNote?: string;
}

export const AGENT_ROLE_PROFILES: Record<AgentRoleProfileId, AgentRoleProfileDefinition> = {
  main_agent: {
    id: 'main_agent',
    displayName: 'Main GameDev Agent',
    allowedTools: ['read_file', 'search_files', 'git_status', 'propose_patch'],
    defaultModel: 'gemini-2.5-pro',
    compactDirective: 'Coordinate tasks, propose minimal scoped plans, require human approval.',
    available: true,
  },
  game_design: {
    id: 'game_design',
    displayName: 'Game Design Agent',
    allowedTools: ['read_file', 'read_knowledge'],
    defaultModel: 'gemini-2.5-flash',
    compactDirective: 'Design concise gameplay systems, mechanics, tuning tables, and constraints.',
    available: true,
  },
  coding: {
    id: 'coding',
    displayName: 'Coding Agent',
    allowedTools: ['read_file', 'search_files', 'run_tests', 'propose_patch'],
    defaultModel: 'gemini-2.5-pro',
    compactDirective: 'Produce minimal exact patches preserving API contracts, types, and tests.',
    available: true,
  },
  unity: {
    id: 'unity',
    displayName: 'Unity Integration Agent',
    allowedTools: ['unity_meta_inspect', 'unity_log_filter', 'read_file', 'propose_patch'],
    defaultModel: 'gemini-2.5-flash',
    compactDirective: 'Validate Unity scripts, .meta import settings, asmdefs, prefabs, and compile diagnostics.',
    available: true,
  },
  blender_placeholder: {
    id: 'blender_placeholder',
    displayName: 'Blender Production Agent (Deferred)',
    allowedTools: [],
    defaultModel: 'none',
    compactDirective: 'Blender bridge not yet integrated in this repository; scaffold only.',
    available: false,
    availabilityNote: 'Blender integration is not currently present in the codebase. Deferred until Blender bridge is implemented.',
  },
  art_asset: {
    id: 'art_asset',
    displayName: 'Art & Asset Pipeline Agent',
    allowedTools: ['art_bible_compile', 'asset_validate', 'read_file'],
    defaultModel: 'gemini-2.5-flash',
    compactDirective: 'Enforce locked Art Bible rules, palettes, silhouettes, and Asset Production Contracts.',
    available: true,
  },
  verification: {
    id: 'verification',
    displayName: 'Verification Agent',
    allowedTools: ['run_tests', 'validate_contract', 'diff_check'],
    defaultModel: 'gemini-2.5-flash',
    compactDirective: 'Verify Task Contract criteria, diffs, and tests. Output concise structured verdict.',
    available: true,
  },
  team_knowledge: {
    id: 'team_knowledge',
    displayName: 'Team Knowledge Agent',
    allowedTools: ['read_knowledge', 'deduplicate_knowledge', 'create_handoff'],
    defaultModel: 'gemini-2.5-flash',
    compactDirective: 'Consolidate verified team decisions while preserving 3-scope separation and conflict transparency.',
    available: true,
  },
};

const DETERMINISTIC_PATTERNS: Array<{ rx: RegExp; operation: string }> = [
  { rx: /^\s*(?:check|verify)\s+(?:if\s+)?file\s+exists\b/i, operation: 'deterministic_file_exists' },
  { rx: /^\s*(?:compute|get|check)\s+(?:sha256|hash|checksum)\b/i, operation: 'deterministic_sha256_hash' },
  { rx: /^\s*(?:git\s+status|check\s+git\s+(?:status|branch))\b/i, operation: 'deterministic_git_status' },
  { rx: /^\s*(?:validate|inspect|check)\s+(?:unity\s+)?(?:\.meta|import\s+settings|naming)\b/i, operation: 'deterministic_unity_meta_inspect' },
  { rx: /^\s*(?:list|count)\s+(?:files|scripts|scenes|prefabs)\b/i, operation: 'deterministic_directory_inventory' },
  { rx: /^\s*(?:parse|filter)\s+unity\s+(?:compile|build)\s+log\b/i, operation: 'deterministic_unity_log_filter' },
];

const HIGH_IMPACT_CATEGORIES = new Set<TokenTaskCategory>([
  'multi_file_change',
  'complex_debugging',
  'recovery_replay',
  'end_to_end',
]);

const HIGH_COMPLEXITY_KEYWORDS = /\b(architect|refactor|migration|security|deadlock|race condition|memory leak|rollback|multi[- ]file|retarget|database schema)\b/i;

export interface ModelRoutingInput {
  prompt: string;
  taskCategory: TokenTaskCategory;
  agentRole: AgentRoleProfileId;
  contextTokens: number;
  hasValidCacheHit?: boolean;
  highImpact?: boolean;
  preferredModel?: string | null;
  allowDowngradeForLowRisk?: boolean;
}

/**
 * Phase 4 & 6: Model Invocation Gate + Intelligent Model Router (Part IV §7.1 & Part VIII §11).
 * - Never invokes an LLM when deterministic code or a valid state-fingerprinted cache suffices.
 * - Never silently downgrades models for high-impact tasks.
 * - Keeps Deterministic Framework & approval requirements strictly independent of model choice.
 */
export function evaluateModelGateAndRoute(input: ModelRoutingInput): ModelRoutingDecision {
  // Step 1: Deterministic Gate check
  for (const rule of DETERMINISTIC_PATTERNS) {
    if (rule.rx.test(input.prompt)) {
      return {
        selectedModel: 'none',
        provider: 'deterministic-local',
        complexity: 'low',
        highImpact: false,
        reason: `Handled deterministically via ${rule.operation} without invoking an LLM.`,
        gateDecision: 'deterministic_bypass',
        deterministicOperation: rule.operation,
        downgradeBlocked: false,
      };
    }
  }

  // Step 2: Valid state-fingerprinted cache reuse check (never bypasses approvals/verification)
  if (input.hasValidCacheHit) {
    return {
      selectedModel: 'none',
      provider: 'deterministic-local',
      complexity: 'low',
      highImpact: Boolean(input.highImpact),
      reason: 'Reused valid state-fingerprinted analysis cache entry (0 LLM tokens consumed).',
      gateDecision: 'cache_reuse',
      deterministicOperation: 'state_fingerprinted_cache_hit',
      downgradeBlocked: false,
    };
  }

  // Step 3: Complexity & impact classification
  const highImpact =
    Boolean(input.highImpact) ||
    HIGH_IMPACT_CATEGORIES.has(input.taskCategory) ||
    HIGH_COMPLEXITY_KEYWORDS.test(input.prompt);

  const complexity: 'low' | 'medium' | 'high' = highImpact
    ? 'high'
    : input.contextTokens > 4500 || input.taskCategory === 'architecture_question'
      ? 'medium'
      : 'low';

  // Never silently downgrade high-impact tasks
  if (highImpact) {
    const requestedLow = input.preferredModel === 'gemini-2.5-flash';
    return {
      selectedModel: 'gemini-2.5-pro',
      provider: 'gemini',
      complexity: 'high',
      highImpact: true,
      reason: requestedLow
        ? 'Blocked silent downgrade to gemini-2.5-flash because task is classified high-impact; routed to gemini-2.5-pro.'
        : 'High-impact / complex reasoning task routed to gemini-2.5-pro.',
      gateDecision: 'invoke_llm',
      deterministicOperation: null,
      downgradeBlocked: requestedLow,
    };
  }

  const allowFlash = input.allowDowngradeForLowRisk ?? true;
  if (
    allowFlash &&
    (complexity === 'low' ||
      input.taskCategory === 'simple_code_edit' ||
      input.taskCategory === 'unity_integration' ||
      input.taskCategory === 'team_handoff' ||
      input.taskCategory === 'eod_sync' ||
      input.agentRole === 'verification' ||
      input.agentRole === 'team_knowledge')
  ) {
    return {
      selectedModel: 'gemini-2.5-flash',
      provider: 'gemini',
      complexity,
      highImpact: false,
      reason: `Low/medium-risk ${input.taskCategory} routed to fast, lower-cost gemini-2.5-flash.`,
      gateDecision: 'invoke_llm',
      deterministicOperation: null,
      downgradeBlocked: false,
    };
  }

  return {
    selectedModel: input.preferredModel || 'gemini-2.5-pro',
    provider: 'gemini',
    complexity,
    highImpact: false,
    reason: `Selected ${input.preferredModel || 'gemini-2.5-pro'} for ${input.taskCategory} (${complexity} complexity).`,
    gateDecision: 'invoke_llm',
    deterministicOperation: null,
    downgradeBlocked: false,
  };
}

/**
 * Phase 4 §7.4: Safe Deterministic Batching for independent read-only operations.
 * Refuses to batch dependent, approval-requiring, or state-changing operations.
 */
export interface BatchableOperation<T> {
  id: string;
  operationName: string;
  targetResource: string;
  isStateChanging: boolean;
  requiresIndividualApproval: boolean;
  dependsOnIds?: string[];
  execute: () => T;
}

export interface BatchExecutionResult<T> {
  batchedCount: number;
  sequentialFallbackCount: number;
  deduplicatedCount: number;
  results: Array<{ id: string; targetResource: string; value: T; deduplicated: boolean }>;
  rejectedBatchReasons: string[];
}

export function executeSafeDeterministicBatch<T>(
  operations: Array<BatchableOperation<T>>,
): BatchExecutionResult<T> {
  const results: Array<{ id: string; targetResource: string; value: T; deduplicated: boolean }> = [];
  const rejectedBatchReasons: string[] = [];
  const memo = new Map<string, T>();
  let batchedCount = 0;
  let sequentialFallbackCount = 0;
  let deduplicatedCount = 0;

  for (const op of operations) {
    const canBatch =
      !op.isStateChanging &&
      !op.requiresIndividualApproval &&
      (!op.dependsOnIds || op.dependsOnIds.length === 0);

    if (!canBatch) {
      sequentialFallbackCount += 1;
      const reason = op.isStateChanging
        ? `${op.id}: state-changing operations cannot be batched`
        : op.requiresIndividualApproval
          ? `${op.id}: requires individual approval`
          : `${op.id}: has upstream dependencies (${(op.dependsOnIds ?? []).join(', ')})`;
      rejectedBatchReasons.push(reason);
      results.push({ id: op.id, targetResource: op.targetResource, value: op.execute(), deduplicated: false });
      continue;
    }

    const dedupeKey = `${op.operationName}::${op.targetResource}`;
    if (memo.has(dedupeKey)) {
      deduplicatedCount += 1;
      results.push({ id: op.id, targetResource: op.targetResource, value: memo.get(dedupeKey) as T, deduplicated: true });
      continue;
    }

    batchedCount += 1;
    const value = op.execute();
    memo.set(dedupeKey, value);
    results.push({ id: op.id, targetResource: op.targetResource, value, deduplicated: false });
  }

  return {
    batchedCount,
    sequentialFallbackCount,
    deduplicatedCount,
    results,
    rejectedBatchReasons,
  };
}

/**
 * Phase 5 §9.5: Deterministic Unity Log Filter & Asset Metadata Inspector.
 * Extracts only compiler errors, affected files, and concise import settings
 * instead of dumping huge Unity Editor.log files into LLM prompts.
 */
export interface FilteredUnityLogSummary {
  totalLogLines: number;
  errorCount: number;
  warningCount: number;
  errors: Array<{ file: string; line: number; code: string; message: string }>;
  warnings: Array<{ file: string; line: number; code: string; message: string }>;
  affectedFiles: string[];
  compactSummary: string;
}

export function filterUnityCompileLogDeterministic(rawLog: string): FilteredUnityLogSummary {
  const lines = rawLog.split(/\r?\n/);
  const errors: FilteredUnityLogSummary['errors'] = [];
  const warnings: FilteredUnityLogSummary['warnings'] = [];
  const affectedSet = new Set<string>();

  const diagRx = /^([^\s(]+\.cs)\((\d+),\d+\):\s*(error|warning)\s+([A-Z]+\d+):\s*(.+)$/i;
  for (const line of lines) {
    const match = line.trim().match(diagRx);
    if (!match) continue;
    const [, file, lineStr, severity, code, message] = match;
    affectedSet.add(file);
    const entry = { file, line: Number(lineStr), code, message: message.trim() };
    if (severity.toLowerCase() === 'error') {
      errors.push(entry);
    } else {
      warnings.push(entry);
    }
  }

  const affectedFiles = Array.from(affectedSet);
  const topErrors = errors.slice(0, 8).map((e) => `${e.file}:${e.line} ${e.code} ${e.message}`);
  const compactSummary = [
    `UnityLogSummary: lines=${lines.length}, errors=${errors.length}, warnings=${warnings.length}, affectedFiles=${affectedFiles.length}`,
    ...topErrors,
  ].join('\n');

  return {
    totalLogLines: lines.length,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    affectedFiles,
    compactSummary,
  };
}

export interface UnityMetaInspectionResult {
  relativePath: string;
  guid: string | null;
  importerType: string;
  spritePixelsPerUnit: number | null;
  filterMode: string | null;
  valid: boolean;
  issues: string[];
}

export function inspectUnityMetaDeterministic(relativePath: string, metaContent: string): UnityMetaInspectionResult {
  const guid = metaContent.match(/^\s*guid:\s*([a-f0-9]+)\s*$/im)?.[1] ?? null;
  const importerType = metaContent.match(/^([A-Za-z0-9]+Importer):/m)?.[1] ?? 'UnknownImporter';
  const ppuRaw = metaContent.match(/^\s*spritePixelsToUnits:\s*([0-9.]+)\s*$/im)?.[1];
  const filterRaw = metaContent.match(/^\s*filterMode:\s*([0-9]+|[A-Za-z]+)\s*$/im)?.[1] ?? null;

  const issues: string[] = [];
  if (!guid) issues.push('Missing Unity asset GUID.');
  if (importerType === 'UnknownImporter') issues.push('Missing recognizable Unity importer section.');

  return {
    relativePath,
    guid,
    importerType,
    spritePixelsPerUnit: ppuRaw ? Number(ppuRaw) : null,
    filterMode: filterRaw,
    valid: issues.length === 0,
    issues,
  };
}

/**
 * Phase 5 §9.1–9.4: Truthful Blender Integration Status Contract.
 * Explicitly reports unavailable because no Blender bridge exists in this codebase yet.
 */
export function getBlenderIntegrationStatus(): {
  available: boolean;
  message: string;
  supportedTemplates: string[];
} {
  return {
    available: false,
    message:
      'Blender integration is not currently implemented in this workspace (Unity and Unreal adapters are active). Blender scene inspection, Python templates, and Benchmark Scenarios 4–5 are truthfully deferred until a Blender bridge is added.',
    supportedTemplates: [],
  };
}

/**
 * Phase 4 §8.1 & Phase 6 §10: Orchestration Cache & Versioned Handoff Manager.
 */
export class OrchestrationOptimizationService {
  private readonly repo: TokenRepository;

  constructor(repo: TokenRepository) {
    this.repo = repo;
  }

  public computeStateFingerprint(input: {
    projectId: string;
    fileHashes: Record<string, string>;
    gitHead: string | null;
    analysisVersion: string;
  }): string {
    const sorted = Object.entries(input.fileHashes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('|');
    return crypto
      .createHash('sha256')
      .update(`${input.projectId}::${input.gitHead ?? 'nogit'}::${input.analysisVersion}::${sorted}`)
      .digest('hex')
      .slice(0, 24);
  }

  public getOrComputeCachedAnalysis<T>(input: {
    projectId: string;
    cacheLevel: TokenCacheLevel;
    cacheKeySeed: string;
    fileHashes: Record<string, string>;
    gitHead: string | null;
    analysisVersion: string;
    ttlMs?: number;
    compute: () => T;
  }): { value: T; cacheHit: boolean; stateFingerprint: string } {
    const stateFingerprint = this.computeStateFingerprint({
      projectId: input.projectId,
      fileHashes: input.fileHashes,
      gitHead: input.gitHead,
      analysisVersion: input.analysisVersion,
    });
    const cacheKey = `${input.projectId}:${input.cacheLevel}:${crypto
      .createHash('sha256')
      .update(input.cacheKeySeed)
      .digest('hex')
      .slice(0, 20)}`;

    const existing = this.repo.getCacheEntry<T>(cacheKey, stateFingerprint);
    if (existing) {
      return { value: existing.payload, cacheHit: true, stateFingerprint };
    }

    const value = input.compute();
    this.repo.putCacheEntry({
      cacheKey,
      projectId: input.projectId,
      cacheLevel: input.cacheLevel,
      stateFingerprint,
      fileHashes: input.fileHashes,
      gitHead: input.gitHead,
      analysisVersion: input.analysisVersion,
      payload: value,
      ttlMs: input.ttlMs,
    });
    return { value, cacheHit: false, stateFingerprint };
  }

  public createVersionedHandoff(input: {
    projectId: string;
    fromRole: AgentRoleProfileId;
    toRole: AgentRoleProfileId;
    pkg: AgentHandoffPackage;
  }): AgentHandoffRecord {
    const existingForTask = this.repo
      .listHandoffs(input.projectId, 50)
      .filter((h) => h.taskId === input.pkg.taskId);
    const nextVersion =
      existingForTask.length > 0 ? Math.max(...existingForTask.map((h) => h.version)) + 1 : 1;

    const record: AgentHandoffRecord = {
      id: `hoff_${crypto.randomUUID()}`,
      projectId: input.projectId,
      taskId: input.pkg.taskId,
      fromRole: input.fromRole,
      toRole: input.toRole,
      version: nextVersion,
      pkg: input.pkg,
      estimatedTokens: estimateTokensLocal(JSON.stringify(input.pkg)),
      createdAt: new Date().toISOString(),
    };
    this.repo.insertHandoff(record);
    return record;
  }
}
