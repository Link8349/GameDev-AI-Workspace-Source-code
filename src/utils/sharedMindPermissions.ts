import type {
  SharedMindWorkspaceSnapshot,
} from '../../shared/identityAndMindTypes';
import type { TeamRole } from '../../shared/types';

export interface DerivedSharedMindPermissions {
  isAuthenticated: boolean;
  requiresSignInForWrites: boolean;
  effectiveRole: TeamRole | null;
  canPropose: boolean;
  canVerifyCanonical: boolean;
  canManageMembers: boolean;
}

const CANONICAL_WRITER_ROLES = new Set<string>(['owner', 'lead', 'developer']);
const ADMIN_ROLES = new Set<string>(['owner', 'lead']);

/**
 * Computes Shared Project Mind UI permissions using server-authoritative session/membership
 * data (`mindSnapshot.currentUser`) whenever available.
 *
 * Security invariant: The local Team Member preview selector (`previewMemberRole`) MUST NEVER
 * grant write or canonical-verification capabilities when an identity provider is configured
 * or when the server provides `currentUser`.
 */
export function deriveSharedMindPermissions(input: {
  mindSnapshot: Pick<SharedMindWorkspaceSnapshot, 'authStatus' | 'currentUser'> | null;
  hasSignedInClientUser: boolean;
  previewMemberRole?: string | null;
}): DerivedSharedMindPermissions {
  const { mindSnapshot, hasSignedInClientUser, previewMemberRole } = input;
  const authConfigured = Boolean(mindSnapshot?.authStatus?.configured);
  const serverUser = mindSnapshot?.currentUser;

  if (serverUser) {
    const isAuthenticated = Boolean(serverUser.authenticated);
    const requiresSignInForWrites = authConfigured && !isAuthenticated;
    return {
      isAuthenticated,
      requiresSignInForWrites,
      effectiveRole: serverUser.role,
      canPropose: !requiresSignInForWrites && Boolean(serverUser.canPropose),
      canVerifyCanonical: !requiresSignInForWrites && Boolean(serverUser.canVerifyCanonical),
      canManageMembers: !requiresSignInForWrites && Boolean(serverUser.canManageMembers),
    };
  }

  // Fallback for older snapshots without `currentUser`: fail closed whenever auth is configured.
  if (authConfigured) {
    if (!hasSignedInClientUser) {
      return {
        isAuthenticated: false,
        requiresSignInForWrites: true,
        effectiveRole: null,
        canPropose: false,
        canVerifyCanonical: false,
        canManageMembers: false,
      };
    }
    // Authenticated client waiting for server role metadata: allow proposing, withhold canonical
    // verify until server confirms role (never trust local preview dropdown).
    return {
      isAuthenticated: true,
      requiresSignInForWrites: false,
      effectiveRole: null,
      canPropose: true,
      canVerifyCanonical: false,
      canManageMembers: false,
    };
  }

  // Unconfigured local-only offline mode (no OIDC/Firebase configured)
  const role = (previewMemberRole as TeamRole | null | undefined) ?? null;
  return {
    isAuthenticated: false,
    requiresSignInForWrites: false,
    effectiveRole: role,
    canPropose: true,
    canVerifyCanonical: Boolean(role && CANONICAL_WRITER_ROLES.has(role)),
    canManageMembers: Boolean(role && ADMIN_ROLES.has(role)),
  };
}
