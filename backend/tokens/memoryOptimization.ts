import crypto from 'node:crypto';
import type {
  KnowledgeDuplicateCandidate,
  KnowledgeLifecycleRecord,
  KnowledgeVerificationStatus,
} from '../../shared/tokenTypes';
import type { SharedKnowledgeEntry } from '../../shared/types';
import type { TokenRepository } from './tokenRepository';

export type KnowledgeScopeName = 'personal_agent_memory' | 'shared_project_knowledge' | 'project_files_git';

export interface ScopedKnowledgeEntry extends SharedKnowledgeEntry {
  scope: KnowledgeScopeName;
  verificationStatus: KnowledgeVerificationStatus;
  lifecycleVersion: number;
  sourceRefs: string[];
  archived: boolean;
}

const VERIFICATION_WEIGHT: Record<KnowledgeVerificationStatus, number> = {
  user_approved: 120,
  verified: 100,
  unverified: 35,
  agent_assumption: 15,
  deprecated: -1000,
};

function tokenizeNormalized(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3),
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

const CONFLICT_ANTONYM_PAIRS: Array<[RegExp, RegExp]> = [
  [/\b(use|enable|allow|require|must)\b/i, /\b(never|disable|forbid|avoid|do not|prohibit)\b/i],
  [/\burp\b/i, /\bhdrp\b/i],
  [/\bpoint\b/i, /\btrilinear\b/i],
  [/\b2d\b/i, /\b3d\b/i],
];

function detectPotentialConflict(contentA: string, contentB: string): boolean {
  for (const [rxA, rxB] of CONFLICT_ANTONYM_PAIRS) {
    if ((rxA.test(contentA) && rxB.test(contentB)) || (rxB.test(contentA) && rxA.test(contentB))) {
      return true;
    }
  }
  return false;
}

/**
 * Phase 3: Project-Aware Retrieval & Memory Optimization (Part III §6.1–6.4).
 * Strictly preserves the three independent knowledge scopes (never merges them),
 * prioritizes verified/user-approved records, excludes deprecated/archived entries by default,
 * and detects duplicates/conflicts without silently deleting conflicting decisions.
 */
export class MemoryOptimizationService {
  private readonly repo: TokenRepository;

  constructor(repo: TokenRepository) {
    this.repo = repo;
  }

  public setKnowledgeLifecycle(input: {
    projectId: string;
    knowledgeEntryId: string;
    verificationStatus: KnowledgeVerificationStatus;
    supersedesEntryId?: string | null;
    sourceRefs?: string[];
    archived?: boolean;
  }): KnowledgeLifecycleRecord {
    const existing = this.repo
      .listKnowledgeLifecycle(input.projectId)
      .find((r) => r.knowledgeEntryId === input.knowledgeEntryId);

    const record: KnowledgeLifecycleRecord = {
      id: existing?.id ?? `klife_${crypto.randomUUID()}`,
      projectId: input.projectId,
      knowledgeEntryId: input.knowledgeEntryId,
      verificationStatus: input.verificationStatus,
      version: (existing?.version ?? 0) + 1,
      supersedesEntryId: input.supersedesEntryId ?? existing?.supersedesEntryId ?? null,
      sourceRefs: input.sourceRefs ?? existing?.sourceRefs ?? [],
      archived: input.archived ?? existing?.archived ?? false,
      updatedAt: new Date().toISOString(),
    };

    this.repo.upsertKnowledgeLifecycle(record);
    return record;
  }

  /**
   * Retrieves ranked entries strictly from Shared Project Knowledge (Scope 2),
   * never merging Personal Agent Memory (Scope 1) or Project Files/Git (Scope 3).
   */
  public retrieveScopedSharedKnowledge(input: {
    projectId: string;
    entries: SharedKnowledgeEntry[];
    prompt: string;
    referencedFiles?: string[];
    assetIds?: string[];
    includeDeprecated?: boolean;
    limit?: number;
  }): ScopedKnowledgeEntry[] {
    const lifecycleMap = new Map(
      this.repo.listKnowledgeLifecycle(input.projectId).map((r) => [r.knowledgeEntryId, r]),
    );
    const lowerPrompt = input.prompt.toLowerCase();
    const promptTokens = tokenizeNormalized(input.prompt);
    const refSet = new Set((input.referencedFiles ?? []).map((f) => f.toLowerCase()));
    const assetSet = new Set((input.assetIds ?? []).map((a) => a.toLowerCase()));
    const limit = input.limit ?? 5;

    const scored: Array<{ entry: ScopedKnowledgeEntry; score: number }> = [];

    for (const raw of input.entries) {
      if (raw.projectId !== input.projectId) continue;
      const life = lifecycleMap.get(raw.id);
      const verificationStatus: KnowledgeVerificationStatus =
        life?.verificationStatus ?? (raw.pinned ? 'user_approved' : 'verified');
      const archived = life?.archived ?? false;

      if (archived) continue;
      if (!input.includeDeprecated && verificationStatus === 'deprecated') continue;

      let score = VERIFICATION_WEIGHT[verificationStatus] ?? 35;
      if (raw.pinned) score += 60;

      for (const rel of raw.relatedFiles) {
        if (refSet.has(rel.toLowerCase())) score += 50;
        else if (lowerPrompt.includes(rel.split('/').pop()?.toLowerCase() ?? '___')) score += 20;
      }
      for (const tag of raw.tags) {
        const lt = tag.toLowerCase();
        if (assetSet.has(lt)) score += 35;
        if (lt.length >= 2 && lowerPrompt.includes(lt)) score += 14;
      }

      const entryTokens = tokenizeNormalized(`${raw.title} ${raw.content}`);
      score += Math.round(jaccardSimilarity(promptTokens, entryTokens) * 60);

      scored.push({
        entry: {
          ...raw,
          scope: 'shared_project_knowledge',
          verificationStatus,
          lifecycleVersion: life?.version ?? 1,
          sourceRefs: life?.sourceRefs ?? raw.relatedFiles,
          archived,
        },
        score,
      });
    }

    // Deduplicate identical titles while retaining highest-authority version
    const seenKeys = new Set<string>();
    const results: ScopedKnowledgeEntry[] = [];
    for (const item of scored.sort(
      (a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt),
    )) {
      const key = `${item.entry.category}:${item.entry.title.trim().toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push(item.entry);
      if (results.length >= limit) break;
    }

    return results;
  }

  /**
   * Detects duplicate and overlapping knowledge entries safely without silently dropping
   * conflicting technical decisions (Part III §6.3).
   */
  public detectDuplicatesAndConflicts(
    entries: SharedKnowledgeEntry[],
    similarityThreshold = 0.55,
  ): KnowledgeDuplicateCandidate[] {
    const candidates: KnowledgeDuplicateCandidate[] = [];
    const tokenized = entries.map((e) => ({
      entry: e,
      tokens: tokenizeNormalized(`${e.title} ${e.content}`),
    }));

    for (let i = 0; i < tokenized.length; i++) {
      for (let j = i + 1; j < tokenized.length; j++) {
        const a = tokenized[i];
        const b = tokenized[j];
        const sim = jaccardSimilarity(a.tokens, b.tokens);
        if (sim >= similarityThreshold) {
          const hasConflict = detectPotentialConflict(a.entry.content, b.entry.content);
          candidates.push({
            entryIdA: a.entry.id,
            entryIdB: b.entry.id,
            titleA: a.entry.title,
            titleB: b.entry.title,
            similarityScore: Number(sim.toFixed(3)),
            hasConflict,
            reason: hasConflict
              ? 'Overlapping topic with conflicting directives — manual human review required (never silently merged).'
              : 'High semantic overlap — safe candidate for traceable consolidation preserving source references.',
          });
        }
      }
    }

    return candidates.sort((a, b) => b.similarityScore - a.similarityScore);
  }
}
