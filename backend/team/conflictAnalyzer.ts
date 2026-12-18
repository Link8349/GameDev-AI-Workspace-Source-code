import type {
  CollaborationConflictWarning,
  SharedKnowledgeEntry,
  TeamMember,
} from '../../shared/types';

const LOCK_SENSITIVE_EXTENSIONS = new Set([
  '.unity',
  '.prefab',
  '.asset',
  '.mat',
  '.controller',
  '.anim',
  '.fbx',
  '.uasset',
  '.umap',
  '.blend',
  '.psd',
]);

/**
 * Identifies Unity / Unreal binary or serialized scene assets that are notoriously
 * difficult to three-way merge in Git and benefit from soft-locking / claims.
 */
export function isEngineLockSensitiveAsset(relativePath: string): boolean {
  const lower = relativePath.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return LOCK_SENSITIVE_EXTENSIONS.has(lower.slice(dotIdx));
}

/**
 * Pure conflict analyzer comparing active teammate file claims and pending local
 * approval batch paths to surface merge-conflict risks before code or scenes diverge.
 */
export function detectCollaborationConflicts(input: {
  members: TeamMember[];
  pendingApprovalPaths?: string[];
  activeMemberId?: string | null;
}): CollaborationConflictWarning[] {
  const pathOwners = new Map<string, Set<string>>();

  for (const member of input.members) {
    if (member.agentStatus === 'offline') continue;
    for (const filePath of member.claimedFiles) {
      const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normalized) continue;
      let owners = pathOwners.get(normalized);
      if (!owners) {
        owners = new Set();
        pathOwners.set(normalized, owners);
      }
      owners.add(`${member.displayName} (${member.agentName})`);
    }
  }

  const activeMember = input.members.find((m) => m.id === input.activeMemberId);
  const localLabel = activeMember
    ? `${activeMember.displayName} (Pending Proposal)`
    : 'Local Agent (Pending Proposal)';

  for (const rawPath of input.pendingApprovalPaths ?? []) {
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) continue;
    const owners = pathOwners.get(normalized);
    if (owners && owners.size > 0) {
      // Only flag overlap if someone OTHER than the active member holds a claim
      const otherMemberHoldsClaim = input.members.some(
        (m) =>
          m.id !== input.activeMemberId &&
          m.agentStatus !== 'offline' &&
          m.claimedFiles.some((c) => c.replace(/\\/g, '/').replace(/^\/+/, '') === normalized),
      );
      if (otherMemberHoldsClaim) {
        owners.add(localLabel);
      }
    }
  }

  const warnings: CollaborationConflictWarning[] = [];

  for (const [relativePath, ownersSet] of pathOwners.entries()) {
    const involvedMembers = Array.from(ownersSet);
    if (involvedMembers.length >= 2) {
      const isEngineAsset = isEngineLockSensitiveAsset(relativePath);
      warnings.push({
        relativePath,
        riskLevel: isEngineAsset ? 'high' : 'medium',
        reason: isEngineAsset
          ? 'Multiple teammates/agents are targeting a lock-sensitive engine scene or binary asset.'
          : 'Overlapping active work detected across multiple independent agents on the same source file.',
        involvedMembers,
        isEngineBinaryOrScene: isEngineAsset,
      });
    }
  }

  return warnings.sort((a, b) => {
    if (a.riskLevel !== b.riskLevel) return a.riskLevel === 'high' ? -1 : 1;
    return a.relativePath.localeCompare(b.relativePath);
  });
}

/**
 * Selects the highest-priority team Shared Knowledge entries to inject into a
 * teammate's independent Gemini CLI context preamble (pinned entries first, then
 * entries whose tags or relatedFiles match the user prompt or explicit files).
 */
export function selectSharedKnowledgeForPrompt(
  entries: SharedKnowledgeEntry[],
  prompt: string,
  referencedFiles: string[] = [],
  limit = 5,
): SharedKnowledgeEntry[] {
  const lowerPrompt = prompt.toLowerCase();
  const refSet = new Set(referencedFiles.map((f) => f.toLowerCase()));

  const scored = entries.map((entry) => {
    let score = entry.pinned ? 100 : 0;
    for (const rel of entry.relatedFiles) {
      if (refSet.has(rel.toLowerCase())) score += 40;
      else if (lowerPrompt.includes(rel.split('/').pop()?.toLowerCase() ?? '___')) score += 15;
    }
    for (const tag of entry.tags) {
      if (tag.length >= 2 && lowerPrompt.includes(tag.toLowerCase())) score += 12;
    }
    if (lowerPrompt.includes(entry.title.toLowerCase())) score += 20;
    return { entry, score };
  });

  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt))
    .slice(0, limit)
    .map((item) => item.entry);
}
