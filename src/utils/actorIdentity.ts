import type { TeamMember } from '../../shared/types';

/**
 * Unified local fallback actor identifier used only when no team membership
 * record has loaded yet across Art Direction, Animation Studio, and Execution.
 */
export const DEFAULT_LOCAL_ACTOR_ID = 'local_developer';

export function resolveActiveActorMemberId(
  activeMemberId: string | null | undefined,
  members?: readonly Pick<TeamMember, 'id'>[] | null,
): string {
  const trimmed = activeMemberId?.trim();
  if (trimmed) return trimmed;
  const firstMemberId = members?.[0]?.id?.trim();
  if (firstMemberId) return firstMemberId;
  return DEFAULT_LOCAL_ACTOR_ID;
}
