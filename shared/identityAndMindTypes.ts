import type { TeamRole } from './types';

// ============================================================================
// PART A & B — Individual User Accounts, OIDC/PKCE Auth & Personal AI Agents
// ============================================================================

export type AuthClientType = 'browser_preview' | 'electron_desktop';
export type AccountStatus = 'active' | 'suspended' | 'revoked';
export type MembershipStatus = 'invited' | 'active' | 'revoked';
export type PersonalAgentStatus = 'idle' | 'analyzing' | 'proposing' | 'syncing' | 'offline' | 'disabled';

export interface OidcProviderConfigurationStatus {
  configured: boolean;
  providerMode: 'oidc_configured' | 'unconfigured_fail_closed';
  issuer: string | null;
  clientIdConfigured: boolean;
  audience: string | null;
  redirectUri: string | null;
  desktopFlow: 'rfc8252_pkce_s256_loopback';
  browserFlow: 'backend_httponly_session_cookie';
  multiMemberUnityApprovalsEnabled: boolean;
  missingRequirements: string[];
  provisioningInstructions: string[];
}

export interface PkceAuthorizationTransaction {
  transactionId: string;
  authorizationUrl: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  redirectUri: string;
  clientType: AuthClientType;
  expiresAt: string;
}

export interface UserAccountRecord {
  id: string;
  oidcIssuer: string;
  oidcSubject: string;
  email: string;
  displayName: string;
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionSummary {
  sessionId: string;
  accountId: string;
  email: string;
  displayName: string;
  oidcIssuer: string;
  oidcAudience: string;
  clientType: AuthClientType;
  issuedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string;
}

export interface ProjectMembershipRecord {
  id: string;
  projectId: string;
  teamId: string;
  accountId: string;
  memberId: string | null;
  role: TeamRole;
  status: MembershipStatus;
  invitedByAccountId: string | null;
  personalAgentId: string | null;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  // Hydrated account metadata
  email?: string;
  displayName?: string;
}

export interface PersonalAgentRecord {
  id: string;
  accountId: string;
  projectId: string;
  agentName: string;
  agentModel: string;
  status: PersonalAgentStatus;
  lastSyncSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface PrivateMemberContextPayload {
  conversations: Array<{
    id: string;
    prompt: string;
    response: string;
    createdAt: string;
  }>;
  notes: Array<{
    id: string;
    title: string;
    content: string;
    createdAt: string;
  }>;
  drafts: Array<{
    id: string;
    title: string;
    content: string;
    createdAt: string;
  }>;
}

export interface AuthenticatedPrincipal {
  sessionId: string;
  account: UserAccountRecord;
  clientType: AuthClientType;
  oidcIssuer: string;
  oidcAudience: string;
  membership: ProjectMembershipRecord | null;
  personalAgent: PersonalAgentRecord | null;
}

// ============================================================================
// PART C, D & E — Unified Shared Project Mind
// ============================================================================

export const SHARED_MIND_CATEGORIES = [
  'project_identity_goals',
  'architecture_decisions',
  'game_design_mechanics',
  'art_direction_assets',
  'animation_rigging',
  'unity_engine_config',
  'files_module_relationships',
  'development_standards',
  'active_tasks_ownership',
  'current_project_state',
  'known_bugs_limitations',
  'build_test_history',
  'approval_recovery_history',
  'decisions_rationale',
  'team_knowledge_handoffs',
] as const;

export type SharedMindCategory = (typeof SHARED_MIND_CATEGORIES)[number];

export type SharedMindKnowledgeKind =
  | 'verified_fact'
  | 'human_approved_decision'
  | 'agent_proposal'
  | 'unverified_hypothesis'
  | 'superseded';

export type SharedMindVerificationStatus = 'proposed' | 'verified' | 'superseded' | 'rejected';

export type SharedMindSourceRefKind =
  | 'file'
  | 'git_commit'
  | 'snapshot'
  | 'task'
  | 'approval'
  | 'doc_section'
  | 'test_report';

export interface SharedMindSourceRef {
  kind: SharedMindSourceRefKind;
  ref: string;
  label?: string;
}

export interface SharedMindEntry {
  entryId: string;
  projectId: string;
  teamId: string;
  category: SharedMindCategory;
  title: string;
  content: string;
  sourceRefs: SharedMindSourceRef[];
  sourceCommit: string | null;
  sourceFileHashes: Record<string, string>;
  authorAccountId: string | null;
  authorMemberId: string | null;
  authorName: string;
  authorType: 'human' | 'agent';
  knowledgeKind: SharedMindKnowledgeKind;
  verificationStatus: SharedMindVerificationStatus;
  visibilityScope: 'shared_project';
  version: number;
  supersedesEntryId: string | null;
  staleFlag: boolean;
  staleReason: string | null;
  verifiedByAccountId: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SharedMindEventType =
  | 'verified_project_event'
  | 'knowledge_proposed'
  | 'knowledge_verified'
  | 'knowledge_rejected'
  | 'knowledge_updated'
  | 'knowledge_superseded'
  | 'conflict_detected'
  | 'conflict_resolved'
  | 'eod_handoff_created'
  | 'checkpoint_restored'
  | 'member_access_revoked';

export interface SharedMindEventRecord {
  eventId: string;
  projectId: string;
  seq: number;
  idempotencyKey: string;
  eventType: SharedMindEventType;
  entryId: string | null;
  actorAccountId: string | null;
  actorMemberId: string | null;
  actorName: string;
  actorType: 'human' | 'agent' | 'system';
  sourceRef: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface SharedMindSyncCursor {
  projectId: string;
  clientId: string;
  accountId: string | null;
  agentId: string | null;
  lastAckedSeq: number;
  offlineQueueCount: number;
  syncStatus: 'synced' | 'behind' | 'offline' | 'conflict';
  updatedAt: string;
}

export interface SharedMindConflictRecord {
  id: string;
  projectId: string;
  entryId: string;
  baseVersion: number;
  serverVersion: number;
  incomingTitle: string;
  incomingContent: string;
  incomingSourceRefs: SharedMindSourceRef[];
  submittedByAccountId: string | null;
  submittedByName: string;
  submittedByAgentId: string | null;
  status: 'open' | 'resolved_keep_server' | 'resolved_accept_incoming' | 'resolved_merged';
  resolutionNote: string | null;
  resolvedByAccountId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SharedMindCheckpointRecord {
  id: string;
  projectId: string;
  teamId: string;
  checkpointType: 'eod_handoff' | 'manual' | 'recovery';
  canonicalSeq: number;
  summary: string;
  completedWork: string[];
  incompleteWork: string[];
  blockers: string[];
  decisions: Array<{ entryId: string; title: string; verifiedBy: string | null }>;
  nextHandoff: {
    recommendedNextSteps: string[];
    mustNotChange: string[];
    unresolvedQuestions: string[];
    activeOwners: Array<{ memberName: string; agentName: string; activeTask: string }>;
  };
  createdByAccountId: string | null;
  createdByName: string;
  createdAt: string;
}

export interface SharedMindRetrievedContext {
  projectId: string;
  canonicalSeq: number;
  authorityNotice: 'SHARED_MIND_READ_ONLY_NO_EXECUTION_AUTHORITY';
  sourceOfTruthHierarchy: readonly string[];
  tokenBudget: number;
  estimatedTokens: number;
  selectedEntries: SharedMindEntry[];
  staleWarnings: Array<{ entryId: string; title: string; reason: string }>;
  openConflictsCount: number;
  latestHandoff: SharedMindCheckpointRecord | null;
  summaryText: string;
}

export interface SharedMindCurrentUserAccess {
  authenticated: boolean;
  accountId: string | null;
  email: string | null;
  displayName: string | null;
  role: TeamRole | null;
  membershipStatus: 'active' | 'invited' | 'revoked' | null;
  canPropose: boolean;
  canVerifyCanonical: boolean;
  canManageMembers: boolean;
}

export interface SharedMindWorkspaceSnapshot {
  projectId: string;
  teamId: string;
  canonicalSeq: number;
  lastSyncedAt: string | null;
  authStatus: OidcProviderConfigurationStatus;
  currentUser?: SharedMindCurrentUserAccess;
  entries: SharedMindEntry[];
  recentEvents: SharedMindEventRecord[];
  cursors: SharedMindSyncCursor[];
  conflicts: SharedMindConflictRecord[];
  checkpoints: SharedMindCheckpointRecord[];
  connectedAgents: Array<{
    agentId: string;
    agentName: string;
    memberName: string;
    role: TeamRole;
    status: string;
    lastAckedSeq: number;
    behindBy: number;
  }>;
  sourceOfTruthHierarchy: readonly string[];
}

export interface SharedMindOfflineQueuedOperation {
  idempotencyKey: string;
  operation: 'propose_entry' | 'update_entry' | 'verified_project_event';
  entryId?: string;
  baseVersion?: number;
  category: SharedMindCategory;
  title: string;
  content: string;
  sourceRefs?: SharedMindSourceRef[];
  sourceCommit?: string | null;
  knowledgeKind?: SharedMindKnowledgeKind;
  queuedAt: string;
}

export interface SharedMindReconcileResult {
  projectId: string;
  previousAckedSeq: number;
  newCanonicalSeq: number;
  missedServerEvents: SharedMindEventRecord[];
  appliedCount: number;
  deduplicatedCount: number;
  conflictsCreated: SharedMindConflictRecord[];
  syncStatus: 'synced' | 'conflict';
}
