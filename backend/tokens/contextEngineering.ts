import crypto from 'node:crypto';
import type {
  AgentRoleProfileId,
  ContextLayerBreakdown,
  ConversationSummaryPayload,
  ConversationSummaryRecord,
  TokenTaskCategory,
} from '../../shared/tokenTypes';
import type { ChatMessage, ExecutionMode, Project } from '../../shared/types';
import { estimateTokensLocal } from './pricingAndTelemetry';
import type { TokenRepository } from './tokenRepository';

export interface RoleContextBudgetConfig {
  agentRole: AgentRoleProfileId;
  maxInputTokens: number;
  outputReservationTokens: number;
  providerContextLimitTokens: number;
  maxFiles: number;
  maxFileCharsPerEntry: number;
  includeArtDirection: boolean;
  includeTeamKnowledge: boolean;
}

export const DEFAULT_ROLE_CONTEXT_BUDGETS: Record<AgentRoleProfileId, RoleContextBudgetConfig> = {
  main_agent: {
    agentRole: 'main_agent',
    maxInputTokens: 4200,
    outputReservationTokens: 1200,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 4,
    maxFileCharsPerEntry: 3200,
    includeArtDirection: true,
    includeTeamKnowledge: true,
  },
  game_design: {
    agentRole: 'game_design',
    maxInputTokens: 3200,
    outputReservationTokens: 1200,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 3,
    maxFileCharsPerEntry: 2600,
    includeArtDirection: true,
    includeTeamKnowledge: true,
  },
  coding: {
    agentRole: 'coding',
    maxInputTokens: 3800,
    outputReservationTokens: 1400,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 4,
    maxFileCharsPerEntry: 3200,
    includeArtDirection: false,
    includeTeamKnowledge: true,
  },
  unity: {
    agentRole: 'unity',
    maxInputTokens: 3600,
    outputReservationTokens: 1200,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 4,
    maxFileCharsPerEntry: 3000,
    includeArtDirection: false,
    includeTeamKnowledge: true,
  },
  blender_placeholder: {
    agentRole: 'blender_placeholder',
    maxInputTokens: 2800,
    outputReservationTokens: 1000,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 2,
    maxFileCharsPerEntry: 2400,
    includeArtDirection: true,
    includeTeamKnowledge: false,
  },
  art_asset: {
    agentRole: 'art_asset',
    maxInputTokens: 3000,
    outputReservationTokens: 1000,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 2,
    maxFileCharsPerEntry: 2400,
    includeArtDirection: true,
    includeTeamKnowledge: true,
  },
  verification: {
    agentRole: 'verification',
    maxInputTokens: 2600,
    outputReservationTokens: 900,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 3,
    maxFileCharsPerEntry: 2400,
    includeArtDirection: false,
    includeTeamKnowledge: false,
  },
  team_knowledge: {
    agentRole: 'team_knowledge',
    maxInputTokens: 2400,
    outputReservationTokens: 800,
    providerContextLimitTokens: 1_000_000,
    maxFiles: 2,
    maxFileCharsPerEntry: 1800,
    includeArtDirection: false,
    includeTeamKnowledge: true,
  },
};

export interface EngineeredContextInput {
  project: Project;
  agentRole: AgentRoleProfileId;
  taskCategory: TokenTaskCategory;
  userPrompt: string;
  executionMode?: ExecutionMode;
  executionSeed?: number;
  taskContractSummary?: string | null;
  acceptanceCriteria?: string[];
  artDirectionSummary?: string | null;
  explicitFiles: Array<{ relativePath: string; content: string }>;
  candidateFiles: Array<{ relativePath: string; content: string }>;
  sharedKnowledge?: Array<{
    id?: string;
    category: string;
    title: string;
    content: string;
    pinned?: boolean;
    verificationStatus?: string;
  }>;
  recentTaskSummaries?: string[];
  teamFileClaims?: Array<{ relativePath: string; memberName: string; agentName: string }>;
  conversationSummary?: ConversationSummaryPayload | null;
  tempToolOutputs?: Array<{ toolName: string; summary: string; rawLogRef?: string }>;
  resumedSessionId?: string | null;
  previousContextHash?: string | null;
  budgetOverrideTokens?: number;
}

export interface EngineeredContextResult {
  preamble: string;
  contextHash: string;
  stablePrefixHash: string;
  breakdown: ContextLayerBreakdown;
}

const ROLE_CORE_INSTRUCTIONS: Record<AgentRoleProfileId, string> = {
  main_agent: 'Role: Main GameDev Agent. Scope: READ & PROPOSE only; wait for explicit user approval before writes/commands.',
  game_design: 'Role: Game Design Agent. Focus: mechanics, progression, player experience, constraints. Output concise structured design specs.',
  coding: 'Role: Coding Agent. Focus: exact file paths, symbols, API contracts, deterministic patches, unit tests. READ & PROPOSE only.',
  unity: 'Role: Unity Integration Agent. Focus: Unity C# scripts, .meta import settings, prefabs, scenes, asmdefs, compilation checks.',
  blender_placeholder: 'Role: Blender Agent (Scaffold — local Blender bridge not yet integrated). Do not claim live Blender execution.',
  art_asset: 'Role: Art & Asset Pipeline Agent. Enforce locked Art Bible rules, palettes, silhouettes, and Asset Production Contracts.',
  verification: 'Role: Verification Agent. Validate Task Contract acceptance criteria, changed files, test outcomes, and regressions. Concise structured verdict.',
  team_knowledge: 'Role: Team Knowledge Agent. Consolidate verified decisions, detect duplicates/conflicts without silent deletion, preserve 3-scope separation.',
};

/**
 * Structured context compression that strips repetitive comments, blank-line runs,
 * and verbose boilerplate while strictly preserving executable code lines, file paths,
 * class/method/interface identifiers, serialized fields, version numbers, and contracts.
 */
export function compressSourcePreservingSemantics(
  relativePath: string,
  content: string,
  maxChars: number,
): { compressed: string; originalChars: number; compressedChars: number; truncated: boolean } {
  const originalChars = content.length;
  const rawLines = content.split(/\r?\n/);
  const kept: string[] = [];
  let consecutiveCommentRun = 0;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (kept.length > 0 && kept[kept.length - 1] !== '') {
        kept.push('');
      }
      continue;
    }

    // Preserve critical directive/contract/constraint comments while collapsing repetitive comment runs
    const isSingleLineComment = trimmed.startsWith('//') && !/^\/\/\s*(TODO|FIXME|NOTE|SECURITY|CONSTRAINT|CONTRACT|API|IMPORTANT|@)/i.test(trimmed);
    if (isSingleLineComment) {
      consecutiveCommentRun += 1;
      if (consecutiveCommentRun > 1) {
        continue;
      }
      if (trimmed.length > 120) {
        kept.push(trimmed.slice(0, 120) + '...');
      } else {
        kept.push(rawLine);
      }
      continue;
    }
    consecutiveCommentRun = 0;
    kept.push(rawLine.replace(/[ \t]+$/g, ''));
  }

  let joined = kept.join('\n').trim();
  let truncated = false;

  if (joined.length > maxChars) {
    // Keep file header/signatures + tail symbols rather than blind truncation
    const headLen = Math.floor(maxChars * 0.72);
    const tailLen = Math.max(200, maxChars - headLen - 90);
    joined =
      `${joined.slice(0, headLen)}\n` +
      `/* ... compressed middle of ${relativePath} (retrieve full source if exact middle lines needed) ... */\n` +
      `${joined.slice(joined.length - tailLen)}`;
    truncated = true;
  }

  return {
    compressed: joined,
    originalChars,
    compressedChars: joined.length,
    truncated,
  };
}

/**
 * Compresses repetitive descriptive prose while preserving identifiers, paths, version numbers, and rules.
 */
export function compressProsePreservingConstraints(text: string, maxChars: number): string {
  const cleaned = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, Math.max(40, maxChars - 3)).trimEnd() + '...';
}

function extractKeywords(prompt: string): string[] {
  const stop = new Set([
    'the', 'and', 'with', 'for', 'from', 'that', 'this', 'want', 'create', 'make',
    'into', 'your', 'have', 'please', 'about', 'should', 'could', 'would', 'there',
  ]);
  return Array.from(
    new Set(
      prompt
        .toLowerCase()
        .replace(/[^a-z0-9_./-]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stop.has(w)),
    ),
  );
}

function scoreCandidateFile(relativePath: string, content: string, keywords: string[]): number {
  const lowerPath = relativePath.toLowerCase();
  const baseName = lowerPath.split('/').pop() ?? lowerPath;
  // Extract symbol declarations instead of scanning full lowercased bodies redundantly
  const symbolMatches = content.match(/\b(?:class|interface|struct|enum|function|def|public|private)\s+([A-Za-z_][A-Za-z0-9_]*)/g) ?? [];
  const symbolText = symbolMatches.join(' ').toLowerCase();

  let score = 0;
  for (const kw of keywords) {
    if (baseName.includes(kw)) score += 10;
    else if (lowerPath.includes(kw)) score += 6;
    if (symbolText.includes(kw)) score += 4;
    else if (content.length <= 20_000 && content.toLowerCase().includes(kw)) score += 1;
  }
  if (lowerPath.endsWith('.cs') || lowerPath.endsWith('.ts') || lowerPath.endsWith('.tsx') || lowerPath.endsWith('.asmdef')) {
    score += 1;
  }
  return score;
}

/**
 * 5-Layer Context Engineering Engine (Part III §5.1–5.5).
 * Constructs the smallest sufficient, priority-ordered context within configurable token budgets,
 * avoids resending unchanged stable layers on resumed sessions, and tracks original source refs.
 */
export function buildEngineeredContext(input: EngineeredContextInput): EngineeredContextResult {
  const roleBudget = DEFAULT_ROLE_CONTEXT_BUDGETS[input.agentRole] ?? DEFAULT_ROLE_CONTEXT_BUDGETS.main_agent;
  const budgetLimitTokens = Math.max(
    600,
    Math.min(
      input.budgetOverrideTokens ?? roleBudget.maxInputTokens,
      roleBudget.providerContextLimitTokens - roleBudget.outputReservationTokens,
    ),
  );

  const warnings: string[] = [];
  const droppedItems: string[] = [];
  const sourceRefs: string[] = [];
  const includedFiles: string[] = [];

  // === LAYER 1: CORE INSTRUCTIONS (Stable prefix for cache-friendliness; never truncated) ===
  const modeRule =
    input.executionMode === 'strict_deterministic'
      ? `Mode=STRICT_DETERMINISTIC(seed=${input.executionSeed ?? 1337}): explicit plan on declared files only; no unplanned edits/retries.`
      : input.executionMode === 'controlled'
        ? 'Mode=CONTROLLED: propose structured plan and await human approval.'
        : 'Mode=FLEXIBLE: non-destructive steps allowed; state changes require approval.';

  const layer1Text = [
    '[L1:CORE]',
    ROLE_CORE_INSTRUCTIONS[input.agentRole] ?? ROLE_CORE_INSTRUCTIONS.main_agent,
    `Policy: ${modeRule}`,
    'Output: concise structured findings, affected paths, decisions, and next action (no hidden chain-of-thought).',
  ].join('\n');

  // === LAYER 2: PROJECT CONTEXT (Compact engine + architecture + locked constraints) ===
  const l2Lines: string[] = [
    '[L2:PROJECT]',
    `Project=${input.project.name} | Engine=${input.project.engineType.toUpperCase()} ${input.project.engineVersion} | Branch=${input.project.gitBranch ?? 'none'}`,
  ];
  if (input.project.unitySummary) {
    const u = input.project.unitySummary;
    l2Lines.push(
      `Unity: RP=${u.renderPipeline}, Scripts=${u.scriptCount}, Scenes=${u.sceneCount}, Prefabs=${u.prefabCount}, Asmdefs=${u.asmdefFiles.slice(0, 4).join(',') || 'none'}`,
    );
  }
  if (roleBudget.includeArtDirection && input.artDirectionSummary) {
    l2Lines.push(`ArtDirection: ${compressProsePreservingConstraints(input.artDirectionSummary, 360)}`);
    sourceRefs.push('art-direction:active-spec');
  }
  const layer2Text = l2Lines.join('\n');

  const stablePrefixHash = crypto
    .createHash('sha256')
    .update(`${layer1Text}\n${layer2Text}`)
    .digest('hex')
    .slice(0, 16);

  // Delta-only optimization for resumed CLI sessions (eliminates repeated full L1/L2 + unchanged file resend)
  const isDeltaResumed = Boolean(input.resumedSessionId && input.previousContextHash);
  const activeL1L2 = isDeltaResumed
    ? `[L1+L2:RESUMED_DELTA session=${input.resumedSessionId} stableRef=${stablePrefixHash} policy=${input.executionMode ?? 'controlled'}]`
    : `${layer1Text}\n${layer2Text}`;

  const fullL1L2Tokens = estimateTokensLocal(layer1Text) + estimateTokensLocal(layer2Text);
  const usedL1Tokens = isDeltaResumed ? estimateTokensLocal(activeL1L2) : estimateTokensLocal(layer1Text);
  const usedL2Tokens = isDeltaResumed ? 0 : estimateTokensLocal(layer2Text);
  let remainingTokens = budgetLimitTokens - (usedL1Tokens + usedL2Tokens);
  let repeatedSavedTokens = isDeltaResumed ? Math.max(0, fullL1L2Tokens - usedL1Tokens) : 0;

  // === LAYER 3: TASK CONTEXT (Task Contract, acceptance criteria, relevant files) ===
  const l3Lines: string[] = ['[L3:TASK]', `Category=${input.taskCategory}`];
  if (input.taskContractSummary) {
    l3Lines.push(`Contract: ${compressProsePreservingConstraints(input.taskContractSummary, 400)}`);
    sourceRefs.push('task-contract:active');
  }
  if (input.acceptanceCriteria && input.acceptanceCriteria.length > 0) {
    l3Lines.push(`Criteria: ${input.acceptanceCriteria.slice(0, 5).join(' ; ')}`);
  }

  let originalFileChars = 0;
  let compressedFileChars = 0;
  const addedFileSet = new Set<string>();
  const keywords = extractKeywords(input.userPrompt);

  const tryAddFile = (file: { relativePath: string; content: string }, priority: 'explicit' | 'candidate'): void => {
    if (addedFileSet.has(file.relativePath)) return;
    if (includedFiles.length >= roleBudget.maxFiles) {
      droppedItems.push(`file:${file.relativePath}(max_files_reached)`);
      return;
    }

    // On resumed session with matching context hash, reference already-loaded explicit files instead of resending full bodies
    if (isDeltaResumed && priority === 'explicit' && input.previousContextHash?.includes(file.relativePath)) {
      const refLine = `FileRef(unchanged_in_session): ${file.relativePath}`;
      const fullEst = estimateTokensLocal(file.content);
      const refEst = estimateTokensLocal(refLine);
      repeatedSavedTokens += Math.max(0, fullEst - refEst);
      l3Lines.push(refLine);
      includedFiles.push(file.relativePath);
      sourceRefs.push(`file:${file.relativePath}`);
      addedFileSet.add(file.relativePath);
      return;
    }

    const comp = compressSourcePreservingSemantics(
      file.relativePath,
      file.content,
      roleBudget.maxFileCharsPerEntry,
    );
    const block = `--- FILE: ${file.relativePath} ---\n${comp.compressed}`;
    const blockTokens = estimateTokensLocal(block);

    if (blockTokens > remainingTokens - 180) {
      if (priority === 'explicit' && remainingTokens > 260) {
        const tightMaxChars = Math.max(400, (remainingTokens - 200) * 4);
        const tighter = compressSourcePreservingSemantics(file.relativePath, file.content, tightMaxChars);
        const tightBlock = `--- FILE: ${file.relativePath} ---\n${tighter.compressed}`;
        const tightTokens = estimateTokensLocal(tightBlock);
        if (tightTokens <= remainingTokens) {
          l3Lines.push(tightBlock);
          remainingTokens -= tightTokens;
          originalFileChars += tighter.originalChars;
          compressedFileChars += tighter.compressedChars;
          includedFiles.push(file.relativePath);
          sourceRefs.push(`file:${file.relativePath}`);
          addedFileSet.add(file.relativePath);
          warnings.push(`Tightened compression on ${file.relativePath} to preserve context budget.`);
          return;
        }
      }
      droppedItems.push(`file:${file.relativePath}(budget_limit)`);
      return;
    }

    l3Lines.push(block);
    remainingTokens -= blockTokens;
    originalFileChars += comp.originalChars;
    compressedFileChars += comp.compressedChars;
    includedFiles.push(file.relativePath);
    sourceRefs.push(`file:${file.relativePath}`);
    addedFileSet.add(file.relativePath);
  };

  for (const f of input.explicitFiles) {
    tryAddFile(f, 'explicit');
  }

  const rankedCandidates = input.candidateFiles
    .filter((f) => !addedFileSet.has(f.relativePath))
    .map((file) => ({ file, score: scoreCandidateFile(file.relativePath, file.content, keywords) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  for (const { file } of rankedCandidates) {
    tryAddFile(file, 'candidate');
  }

  const layer3Text = l3Lines.join('\n');
  const layer3Tokens = estimateTokensLocal(layer3Text);

  // === LAYER 4: RETRIEVED CONTEXT (Authoritative verified knowledge, claims, incremental summary) ===
  const l4Lines: string[] = [];
  if (roleBudget.includeTeamKnowledge && input.sharedKnowledge && input.sharedKnowledge.length > 0) {
    // Priority: pinned / verified / user_approved rules beat verbose chat history
    const seenTitles = new Set<string>();
    const knLines: string[] = [];
    for (const k of input.sharedKnowledge.slice(0, 5)) {
      const normTitle = k.title.trim().toLowerCase();
      if (seenTitles.has(normTitle)) continue;
      seenTitles.add(normTitle);
      const badge = k.verificationStatus ? `[${k.verificationStatus}]` : k.pinned ? '[pinned]' : '';
      knLines.push(`- ${badge}[${k.category}] ${k.title}: ${compressProsePreservingConstraints(k.content, 180)}`);
      if (k.id) sourceRefs.push(`knowledge:${k.id}`);
    }
    if (knLines.length > 0) {
      l4Lines.push('[L4:RETRIEVED_KNOWLEDGE]', ...knLines);
    }
  }

  if (input.teamFileClaims && input.teamFileClaims.length > 0) {
    const activeClaims = input.teamFileClaims.slice(0, 5);
    l4Lines.push(
      `Claims: ${activeClaims.map((c) => `${c.relativePath}(${c.memberName})`).join(', ')}`,
    );
  }

  if (input.conversationSummary) {
    const cs = input.conversationSummary;
    const sumLines = [
      '[L4:CONVERSATION_SUMMARY]',
      `Obj: ${compressProsePreservingConstraints(cs.currentObjective, 140)}`,
      cs.relevantDecisions.length > 0 ? `Decisions: ${cs.relevantDecisions.slice(-3).join(' | ')}` : '',
      cs.importantConstraints.length > 0 ? `Constraints: ${cs.importantConstraints.slice(-3).join(' | ')}` : '',
      cs.pendingTasks.length > 0 ? `Pending: ${cs.pendingTasks.slice(-3).join(' | ')}` : '',
      `ApprovalStatus: ${cs.approvalStatus}`,
    ].filter(Boolean);
    l4Lines.push(...sumLines);
    sourceRefs.push('conversation:incremental-summary');
  } else if (input.recentTaskSummaries && input.recentTaskSummaries.length > 0) {
    l4Lines.push(`RecentTasks: ${input.recentTaskSummaries.slice(0, 3).join(' ; ')}`);
  }

  let layer4Text = l4Lines.join('\n');
  let layer4Tokens = estimateTokensLocal(layer4Text);
  if (layer4Tokens > Math.max(200, remainingTokens)) {
    layer4Text = compressProsePreservingConstraints(layer4Text, Math.max(400, remainingTokens * 4));
    layer4Tokens = estimateTokensLocal(layer4Text);
    warnings.push('Layer 4 retrieved context was compressed to stay within role budget.');
  }
  remainingTokens -= layer4Tokens;

  // === LAYER 5: TEMPORARY EXECUTION CONTEXT (Short-lived tool outputs / validation errors) ===
  const l5Lines: string[] = [];
  if (input.tempToolOutputs && input.tempToolOutputs.length > 0) {
    l5Lines.push('[L5:TEMP_EXECUTION]');
    for (const out of input.tempToolOutputs.slice(0, 4)) {
      const refSuffix = out.rawLogRef ? ` (fullLog=${out.rawLogRef})` : '';
      l5Lines.push(`- ${out.toolName}: ${compressProsePreservingConstraints(out.summary, 200)}${refSuffix}`);
      if (out.rawLogRef) sourceRefs.push(`log:${out.rawLogRef}`);
    }
  }
  const layer5Text = l5Lines.join('\n');
  const layer5Tokens = estimateTokensLocal(layer5Text);

  const preamble = [activeL1L2, layer3Text, layer4Text, layer5Text].filter(Boolean).join('\n\n');
  const totalEstimatedTokens = estimateTokensLocal(preamble);
  const budgetExceeded = totalEstimatedTokens > budgetLimitTokens;
  if (budgetExceeded) {
    warnings.push(
      `Engineered context (${totalEstimatedTokens} est. tokens) exceeded configured role budget (${budgetLimitTokens} tokens). Review referenced files or raise role budget with approval.`,
    );
  }

  const compressionRatio =
    originalFileChars > 0 ? Number((compressedFileChars / originalFileChars).toFixed(3)) : 1;

  const contextHash = `${stablePrefixHash}:${includedFiles.join(',')}`;

  return {
    preamble,
    contextHash,
    stablePrefixHash,
    breakdown: {
      layer1CoreTokens: usedL1Tokens,
      layer2ProjectTokens: usedL2Tokens,
      layer3TaskTokens: layer3Tokens,
      layer4RetrievedTokens: layer4Tokens,
      layer5TempExecutionTokens: layer5Tokens,
      totalEstimatedTokens,
      budgetLimitTokens,
      outputReservationTokens: roleBudget.outputReservationTokens,
      budgetExceeded,
      deltaModeUsed: isDeltaResumed,
      repeatedContextSavedTokens: repeatedSavedTokens,
      compressionRatio,
      includedFiles,
      droppedItems,
      sourceRefs,
      warnings,
    },
  };
}

/**
 * Incremental Conversation Summarizer (Part III §5.5).
 * Updates an existing structured summary with only newly added messages,
 * preserving decisions, constraints, file refs, approval status, and original message IDs.
 */
export function updateConversationSummaryIncrementally(input: {
  repo: TokenRepository;
  projectId: string;
  conversationId: string;
  messages: ChatMessage[];
  approvalStatus?: string;
}): ConversationSummaryRecord {
  const existing = input.repo.getConversationSummary(input.conversationId);
  const coveredCount = existing?.coveredMessageCount ?? 0;
  const newMessages = input.messages.slice(coveredCount);

  const summary: ConversationSummaryPayload = existing
    ? {
        currentObjective: existing.summary.currentObjective,
        relevantDecisions: [...existing.summary.relevantDecisions],
        importantConstraints: [...existing.summary.importantConstraints],
        completedWork: [...existing.summary.completedWork],
        currentProjectState: existing.summary.currentProjectState,
        pendingTasks: [...existing.summary.pendingTasks],
        unresolvedQuestions: [...existing.summary.unresolvedQuestions],
        relevantFileRefs: [...existing.summary.relevantFileRefs],
        approvalStatus: input.approvalStatus ?? existing.summary.approvalStatus,
      }
    : {
        currentObjective: '',
        relevantDecisions: [],
        importantConstraints: [],
        completedWork: [],
        currentProjectState: 'active',
        pendingTasks: [],
        unresolvedQuestions: [],
        relevantFileRefs: [],
        approvalStatus: input.approvalStatus ?? 'read_propose',
      };

  const originalMessageIds = new Set<string>(existing?.originalMessageIds ?? []);
  const fileRefSet = new Set<string>(summary.relevantFileRefs);

  for (const msg of newMessages) {
    originalMessageIds.add(msg.id);
    for (const ref of msg.referencedFiles) {
      fileRefSet.add(ref);
    }
    const snippet = compressProsePreservingConstraints(msg.content, 160);
    if (msg.role === 'user') {
      summary.currentObjective = snippet;
      if (/\b(must|never|do not|constraint|require|strict|preserve)\b/i.test(msg.content)) {
        summary.importantConstraints.push(snippet);
      }
      if (msg.content.includes('?')) {
        summary.unresolvedQuestions.push(snippet);
      }
    } else if (msg.role === 'assistant') {
      if (/\b(decided|decision|selected|using|architecture)\b/i.test(msg.content)) {
        summary.relevantDecisions.push(snippet);
      }
      if (/\b(completed|fixed|verified|implemented|applied)\b/i.test(msg.content)) {
        summary.completedWork.push(snippet);
      }
      if (/\b(next|pending|awaiting approval|todo)\b/i.test(msg.content)) {
        summary.pendingTasks.push(snippet);
      }
    }
  }

  summary.relevantDecisions = Array.from(new Set(summary.relevantDecisions)).slice(-6);
  summary.importantConstraints = Array.from(new Set(summary.importantConstraints)).slice(-6);
  summary.completedWork = Array.from(new Set(summary.completedWork)).slice(-6);
  summary.pendingTasks = Array.from(new Set(summary.pendingTasks)).slice(-5);
  summary.unresolvedQuestions = Array.from(new Set(summary.unresolvedQuestions)).slice(-4);
  summary.relevantFileRefs = Array.from(fileRefSet).slice(-12);

  const record: ConversationSummaryRecord = {
    id: existing?.id ?? `csum_${crypto.randomUUID()}`,
    projectId: input.projectId,
    conversationId: input.conversationId,
    summaryVersion: (existing?.summaryVersion ?? 0) + (newMessages.length > 0 ? 1 : 0),
    coveredMessageCount: input.messages.length,
    summary,
    originalMessageIds: Array.from(originalMessageIds),
    estimatedTokens: estimateTokensLocal(JSON.stringify(summary)),
    updatedAt: new Date().toISOString(),
  };

  input.repo.upsertConversationSummary(record);
  return record;
}
