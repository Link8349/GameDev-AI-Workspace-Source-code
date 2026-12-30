import crypto from 'node:crypto';
import {
  SHARED_MIND_CATEGORIES,
  type AuthenticatedPrincipal,
  type SharedMindCategory,
  type SharedMindCheckpointRecord,
  type SharedMindConflictRecord,
  type SharedMindEntry,
  type SharedMindEventRecord,
  type SharedMindEventType,
  type SharedMindKnowledgeKind,
  type SharedMindOfflineQueuedOperation,
  type SharedMindReconcileResult,
  type SharedMindRetrievedContext,
  type SharedMindSourceRef,
  type SharedMindSyncCursor,
  type SharedMindVerificationStatus,
  type SharedMindWorkspaceSnapshot,
} from '../../shared/identityAndMindTypes';
import type { TeamRole } from '../../shared/types';
import { IdentitySecurityError, type TrustedIdentityService } from '../auth/identityService';
import type { WorkspaceDatabase } from '../database/sqliteDatabase';
import type { TeamCollaborationService } from './teamService';

export const SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY = [
  '1. Actual current repository files, Git commits, Unity project files, and verified snapshots',
  '2. Verified build, test, approval, and recovery records',
  '3. Human-approved architecture, design, and art decisions',
  '4. Structured Shared Project Mind entries (versioned with source provenance)',
  '5. Agent proposals, summaries, and unverified hypotheses',
] as const;

export const SHARED_MIND_AUTHORITY_NOTICE = 'SHARED_MIND_READ_ONLY_NO_EXECUTION_AUTHORITY' as const;

const CANONICAL_WRITER_ROLES: ReadonlySet<TeamRole> = new Set<TeamRole>(['owner', 'lead', 'developer']);

const SECRET_LEAK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'Google API key', pattern: /\bAIza[0-9A-Za-z\-_]{20,}\b/ },
  { label: 'OpenAI/provider secret key', pattern: /\bsk-[A-Za-z0-9\-_]{16,}\b/ },
  { label: 'GitHub personal access token', pattern: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { label: 'Bearer / JWT token', pattern: /\bBearer\s+[A-Za-z0-9\-_.]{20,}\b/i },
  { label: 'Raw JWT token', pattern: /\beyJ[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\b/ },
  { label: 'PEM private key', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: 'Session cookie value', pattern: /\bgamedev_ws_session=[A-Za-z0-9%\-_]{12,}/i },
  { label: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Explicit password/secret assignment', pattern: /\b(password|client_secret|access_token|refresh_token|id_token)\s*[:=]\s*["']?[^\s"']{8,}/i },
];

export class SharedMindSecurityError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 403) {
    super(message);
    this.name = 'SharedMindSecurityError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface SharedMindActorContext {
  /** Verified server session token (preferred authoritative path when OIDC/accounts are used). */
  sessionToken?: string | null;
  /** Optional legacy local preview member ID ONLY when no authenticated session is required. */
  memberId?: string | null;
  displayName?: string | null;
  actorType?: 'human' | 'agent' | 'system';
  agentId?: string | null;
  clientId?: string | null;
}

export interface SharedMindProposeInput {
  projectId: string;
  teamId?: string;
  category: SharedMindCategory;
  title: string;
  content: string;
  sourceRefs?: SharedMindSourceRef[];
  sourceCommit?: string | null;
  sourceFileHashes?: Record<string, string>;
  knowledgeKind?: SharedMindKnowledgeKind;
  publishAsCanonical?: boolean;
  idempotencyKey?: string;
  actor: SharedMindActorContext;
}

export interface SharedMindVerifiedEventInput {
  projectId: string;
  teamId?: string;
  category: SharedMindCategory;
  title: string;
  content: string;
  sourceRefs: SharedMindSourceRef[];
  sourceCommit?: string | null;
  sourceFileHashes?: Record<string, string>;
  idempotencyKey?: string;
  actor: SharedMindActorContext;
}

export interface SharedMindVerifyEntryInput {
  projectId: string;
  entryId: string;
  decision: 'verify' | 'reject';
  note?: string;
  actor: SharedMindActorContext;
}

export interface SharedMindUpdateEntryInput {
  projectId: string;
  entryId: string;
  baseVersion: number;
  title: string;
  content: string;
  sourceRefs?: SharedMindSourceRef[];
  sourceCommit?: string | null;
  sourceFileHashes?: Record<string, string>;
  idempotencyKey?: string;
  actor: SharedMindActorContext;
}

export interface SharedMindResolveConflictInput {
  projectId: string;
  conflictId: string;
  resolution: 'keep_server' | 'accept_incoming' | 'merged';
  mergedTitle?: string;
  mergedContent?: string;
  resolutionNote?: string;
  actor: SharedMindActorContext;
}

export interface SharedMindEodSyncInput {
  projectId: string;
  teamId?: string;
  summary: string;
  completedWork?: string[];
  incompleteWork?: string[];
  blockers?: string[];
  recommendedNextSteps?: string[];
  mustNotChange?: string[];
  unresolvedQuestions?: string[];
  checkpointType?: 'eod_handoff' | 'manual' | 'recovery';
  actor: SharedMindActorContext;
}

export interface SharedMindRetrieveInput {
  projectId: string;
  query?: string;
  categories?: SharedMindCategory[];
  tokenBudget?: number;
  includeProposed?: boolean;
  actor?: SharedMindActorContext;
}

export interface SharedProjectMindServiceOptions {
  db: WorkspaceDatabase;
  identityService: TrustedIdentityService;
  teamService?: TeamCollaborationService;
  /** Optional listener invoked after every committed Shared Project Mind event (for SSE/IPC fan-out). */
  onProjectMindChanged?: (event: SharedMindEventRecord) => void;
  now?: () => number;
}

interface ResolvedActor {
  accountId: string | null;
  memberId: string | null;
  displayName: string;
  role: TeamRole;
  actorType: 'human' | 'agent' | 'system';
  agentId: string | null;
  clientId: string;
  authenticated: boolean;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function assertNoSecretLeakInSharedMind(fields: Array<{ name: string; value: string }>): void {
  for (const field of fields) {
    if (!field.value) continue;
    for (const rule of SECRET_LEAK_PATTERNS) {
      if (rule.pattern.test(field.value)) {
        throw new SharedMindSecurityError(
          'CREDENTIAL_LEAK_BLOCKED',
          `Blocked Shared Project Mind write: potential ${rule.label} detected in "${field.name}". Credentials, OAuth tokens, API keys, and session cookies must never enter shared project memory.`,
          400,
        );
      }
    }
  }
}

/**
 * PART D Invariant: Shared Project Mind is strictly informational and NEVER grants
 * execution, file-mutation, Git, or Unity approval authority.
 */
export function assertSharedMindCannotAuthorizeExecution(source: string): void {
  if (source === 'shared_project_mind' || source === SHARED_MIND_AUTHORITY_NOTICE) {
    throw new SharedMindSecurityError(
      'SHARED_MIND_NOT_EXECUTION_AUTHORITY',
      'Shared Project Mind cannot authorize file edits, Git mutations, Unity operations, or approvals.',
      403,
    );
  }
}

/**
 * Centralized Shared Project Mind Service (PART C, PART D, PART E).
 *
 * Provides one authoritative, versioned, provenance-tracked project intelligence store
 * shared across all authenticated team members and their Personal AI Agents.
 */
export class SharedProjectMindService {
  private readonly db: WorkspaceDatabase;
  private readonly identityService: TrustedIdentityService;
  private readonly teamService?: TeamCollaborationService;
  private readonly onProjectMindChanged?: (event: SharedMindEventRecord) => void;
  private readonly now: () => number;

  constructor(options: SharedProjectMindServiceOptions) {
    this.db = options.db;
    this.identityService = options.identityService;
    this.teamService = options.teamService;
    this.onProjectMindChanged = options.onProjectMindChanged;
    this.now = options.now ?? (() => Date.now());
  }

  public getCanonicalSeq(projectId: string): number {
    const row = this.db
      .getConnection()
      .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM shared_mind_events WHERE project_id = ?')
      .get(projectId) as { max_seq: number } | undefined;
    return Number(row?.max_seq ?? 0);
  }

  /**
   * Resolves & authorizes the actor for a Shared Project Mind operation.
   * - If `sessionToken` is provided, ALWAYS verifies via TrustedIdentityService (revoked/expired/non-member fail closed!).
   * - If the project already has active authenticated memberships (`project_memberships`), unauthenticated
   *   calls MUST fail closed (preventing bypass via spoofed `memberId` or `Acting as`).
   * - Only when a project has ZERO registered authenticated memberships (local single-user / unconfigured preview)
   *   does it fall back to read/local preview TeamCollaborationService context.
   */
  private resolveActor(
    projectId: string,
    actor: SharedMindActorContext,
    operation: 'read' | 'propose' | 'canonical_write' | 'system_event',
  ): ResolvedActor {
    const memberships = this.identityService.listProjectMemberships(projectId);
    const hasManagedMemberships = memberships.length > 0;

    if (actor.sessionToken) {
      let principal: AuthenticatedPrincipal;
      try {
        principal = this.identityService.verifySessionToken(actor.sessionToken, {
          projectId,
          requireActiveMembership: true,
        });
      } catch (err) {
        const code = err instanceof IdentitySecurityError ? err.code : 'UNAUTHORIZED';
        const mappedCode =
          code === 'MEMBERSHIP_REVOKED' ||
          code === 'PROJECT_MEMBERSHIP_REQUIRED' ||
          code === 'SESSION_REVOKED' ||
          code === 'ACCOUNT_REVOKED'
            ? 'ACCESS_REVOKED'
            : code;
        throw new SharedMindSecurityError(
          mappedCode,
          err instanceof Error ? err.message : 'Authenticated session is required.',
          403,
        );
      }

      const membership = principal.membership;
      if (!membership || membership.status !== 'active') {
        throw new SharedMindSecurityError(
          'ACCESS_REVOKED',
          `Account "${principal.account.email}" does not have active access to project "${projectId}".`,
          403,
        );
      }

      if (operation === 'canonical_write' && !CANONICAL_WRITER_ROLES.has(membership.role)) {
        throw new SharedMindSecurityError(
          'RBAC_REVIEWER_READ_ONLY',
          `Role "${membership.role}" (${principal.account.displayName}) cannot verify canonical Shared Project Mind entries or resolve conflicts. Reviewer access is read-only + proposals only.`,
          403,
        );
      }

      const actorType = actor.actorType ?? 'human';
      if (operation === 'canonical_write' && actorType === 'agent') {
        throw new SharedMindSecurityError(
          'AGENT_CANNOT_VERIFY_CANONICAL_MEMORY',
          'Personal AI Agents may submit proposals or record verified project events, but cannot approve canonical human decisions.',
          403,
        );
      }

      return {
        accountId: principal.account.id,
        memberId: membership.memberId ?? principal.account.id,
        displayName:
          actorType === 'agent' && principal.personalAgent
            ? `${principal.personalAgent.agentName} (${principal.account.displayName})`
            : principal.account.displayName,
        role: membership.role,
        actorType,
        agentId: actor.agentId ?? principal.personalAgent?.id ?? null,
        clientId: actor.clientId?.trim() || principal.personalAgent?.id || principal.account.id,
        authenticated: true,
      };
    }

    // If the project uses authenticated memberships, unauthenticated requests MUST fail closed
    if (hasManagedMemberships && operation !== 'system_event') {
      throw new SharedMindSecurityError(
        'AUTHENTICATION_REQUIRED',
        `Project "${projectId}" enforces individual authenticated accounts. Provide a verified session token to access Shared Project Mind.`,
        401,
      );
    }

    // Local preview / single-user fallback (when OIDC is not configured & project has no managed accounts yet)
    let displayName = actor.displayName?.trim() || 'Workspace Member';
    let role: TeamRole = 'owner';
    let memberId = actor.memberId?.trim() || null;

    if (this.teamService && this.db.getProject(projectId)) {
      const snapshot = this.teamService.getOrInitWorkspace(projectId);
      const found = memberId
        ? snapshot.members.find((m) => m.id === memberId)
        : snapshot.members[0];
      if (found) {
        memberId = found.id;
        displayName = actor.actorType === 'agent' ? found.agentName : found.displayName;
        role = found.role;
      }
    }

    if (operation === 'canonical_write' && !CANONICAL_WRITER_ROLES.has(role)) {
      throw new SharedMindSecurityError(
        'RBAC_REVIEWER_READ_ONLY',
        `Role "${role}" cannot verify canonical Shared Project Mind entries or resolve conflicts.`,
        403,
      );
    }

    return {
      accountId: null,
      memberId,
      displayName,
      role,
      actorType: actor.actorType ?? 'human',
      agentId: actor.agentId ?? null,
      clientId: actor.clientId?.trim() || memberId || 'local_workspace',
      authenticated: false,
    };
  }

  private resolveTeamId(projectId: string, providedTeamId?: string): string {
    if (providedTeamId && providedTeamId.trim()) return providedTeamId.trim();
    const teams = this.db.listTeamsForProject(projectId);
    if (teams[0]) return teams[0].id;
    const memberships = this.identityService.listProjectMemberships(projectId);
    if (memberships[0]?.teamId) return memberships[0].teamId;
    return `team_${projectId}`;
  }

  private appendOrderedEvent(params: {
    projectId: string;
    idempotencyKey: string;
    eventType: SharedMindEventType;
    entryId: string | null;
    actor: ResolvedActor;
    sourceRef: string | null;
    payload: Record<string, unknown>;
  }): { event: SharedMindEventRecord; deduplicated: boolean } {
    const conn = this.db.getConnection();

    // Check idempotency key first (safe deduplication on reconnect/retry)
    const existing = conn
      .prepare('SELECT * FROM shared_mind_events WHERE project_id = ? AND idempotency_key = ?')
      .get(params.projectId, params.idempotencyKey) as Record<string, unknown> | undefined;
    if (existing) {
      return { event: this.mapEventRow(existing), deduplicated: true };
    }

    const nextSeq = this.getCanonicalSeq(params.projectId) + 1;
    const eventId = `smev_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const nowIso = new Date(this.now()).toISOString();

    conn
      .prepare(
        `INSERT INTO shared_mind_events (
          event_id, project_id, seq, idempotency_key, event_type, entry_id,
          actor_account_id, actor_member_id, actor_name, actor_type, source_ref, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        eventId,
        params.projectId,
        nextSeq,
        params.idempotencyKey,
        params.eventType,
        params.entryId,
        params.actor.accountId,
        params.actor.memberId,
        params.actor.displayName,
        params.actor.actorType,
        params.sourceRef,
        JSON.stringify(params.payload),
        nowIso,
      );

    // Advance actor's own cursor & agent last_sync_seq
    this.upsertSyncCursorInternal({
      projectId: params.projectId,
      clientId: params.actor.clientId,
      accountId: params.actor.accountId,
      agentId: params.actor.agentId,
      lastAckedSeq: nextSeq,
      offlineQueueCount: 0,
      syncStatus: 'synced',
      updatedAt: nowIso,
    });

    const record: SharedMindEventRecord = {
      eventId,
      projectId: params.projectId,
      seq: nextSeq,
      idempotencyKey: params.idempotencyKey,
      eventType: params.eventType,
      entryId: params.entryId,
      actorAccountId: params.actor.accountId,
      actorMemberId: params.actor.memberId,
      actorName: params.actor.displayName,
      actorType: params.actor.actorType,
      sourceRef: params.sourceRef,
      payload: params.payload,
      createdAt: nowIso,
    };

    if (this.onProjectMindChanged) {
      try {
        this.onProjectMindChanged(record);
      } catch {
        // Fan-out listener failure must never roll back durable event commit
      }
    }

    return { event: record, deduplicated: false };
  }

  /**
   * PART C4 — Propose new Shared Project Mind knowledge (from an Agent or Reviewer)
   * OR publish a canonical human decision (Owner / Lead / Developer only).
   */
  public proposeOrPublishEntry(input: SharedMindProposeInput): {
    entry: SharedMindEntry;
    event: SharedMindEventRecord;
    deduplicated: boolean;
  } {
    assertNoSecretLeakInSharedMind([
      { name: 'title', value: input.title },
      { name: 'content', value: input.content },
    ]);

    const wantsCanonicalPublish =
      Boolean(input.publishAsCanonical) &&
      input.actor.actorType !== 'agent';

    const actor = this.resolveActor(
      input.projectId,
      input.actor,
      wantsCanonicalPublish ? 'canonical_write' : 'propose',
    );

    const idempotencyKey =
      input.idempotencyKey?.trim() || `propose_${crypto.randomUUID().replace(/-/g, '')}`;
    const conn = this.db.getConnection();

    // Idempotent replay check
    const dupEvent = conn
      .prepare('SELECT * FROM shared_mind_events WHERE project_id = ? AND idempotency_key = ?')
      .get(input.projectId, idempotencyKey) as Record<string, unknown> | undefined;
    if (dupEvent && typeof dupEvent.entry_id === 'string') {
      const existingEntry = this.getEntryById(dupEvent.entry_id);
      if (existingEntry) {
        return {
          entry: existingEntry,
          event: this.mapEventRow(dupEvent),
          deduplicated: true,
        };
      }
    }

    const nowIso = new Date(this.now()).toISOString();
    const teamId = this.resolveTeamId(input.projectId, input.teamId);
    const entryId = `sment_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    // Agents NEVER self-verify into canonical knowledge; Reviewers ALWAYS submit as proposals
    const isVerifiedNow =
      wantsCanonicalPublish && actor.actorType === 'human' && CANONICAL_WRITER_ROLES.has(actor.role);

    const knowledgeKind: SharedMindKnowledgeKind = isVerifiedNow
      ? input.knowledgeKind === 'verified_fact'
        ? 'verified_fact'
        : 'human_approved_decision'
      : actor.actorType === 'agent'
        ? 'agent_proposal'
        : input.knowledgeKind === 'unverified_hypothesis'
          ? 'unverified_hypothesis'
          : 'agent_proposal';

    const verificationStatus: SharedMindVerificationStatus = isVerifiedNow ? 'verified' : 'proposed';
    const sourceRefs = input.sourceRefs ?? [];
    const sourceFileHashes = input.sourceFileHashes ?? {};

    conn
      .prepare(
        `INSERT INTO shared_mind_entries (
          entry_id, project_id, team_id, category, title, content,
          source_refs_json, source_commit, source_file_hashes_json,
          author_account_id, author_member_id, author_name, author_type,
          knowledge_kind, verification_status, visibility_scope, version,
          supersedes_entry_id, stale_flag, stale_reason,
          verified_by_account_id, verified_by_name, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'shared_project', 1, NULL, 0, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        entryId,
        input.projectId,
        teamId,
        input.category,
        input.title.trim(),
        input.content.trim(),
        JSON.stringify(sourceRefs),
        input.sourceCommit ?? null,
        JSON.stringify(sourceFileHashes),
        actor.accountId,
        actor.memberId,
        actor.displayName,
        actor.actorType === 'agent' ? 'agent' : 'human',
        knowledgeKind,
        verificationStatus,
        isVerifiedNow ? actor.accountId : null,
        isVerifiedNow ? actor.displayName : null,
        isVerifiedNow ? nowIso : null,
        nowIso,
        nowIso,
      );

    const { event, deduplicated } = this.appendOrderedEvent({
      projectId: input.projectId,
      idempotencyKey,
      eventType: isVerifiedNow ? 'knowledge_verified' : 'knowledge_proposed',
      entryId,
      actor,
      sourceRef: sourceRefs[0]?.ref ?? input.sourceCommit ?? null,
      payload: {
        category: input.category,
        title: input.title.trim(),
        knowledgeKind,
        verificationStatus,
        version: 1,
      },
    });

    const entry = this.getEntryById(entryId)!;
    return { entry, event, deduplicated };
  }

  /**
   * PART C4 — Records a Verified Project Event (file commit, build/test result, approved task,
   * recovery checkpoint, Unity inspection) backed by concrete source references.
   */
  public recordVerifiedProjectEvent(input: SharedMindVerifiedEventInput): {
    entry: SharedMindEntry;
    event: SharedMindEventRecord;
    deduplicated: boolean;
  } {
    assertNoSecretLeakInSharedMind([
      { name: 'title', value: input.title },
      { name: 'content', value: input.content },
    ]);

    if (!input.sourceRefs || input.sourceRefs.length === 0) {
      throw new SharedMindSecurityError(
        'VERIFIED_EVENT_PROVENANCE_REQUIRED',
        'Verified project events must cite at least one concrete source reference (file, commit, snapshot, approval, or test report).',
        400,
      );
    }

    const actor = this.resolveActor(input.projectId, input.actor, 'propose');
    const idempotencyKey =
      input.idempotencyKey?.trim() || `vpe_${crypto.randomUUID().replace(/-/g, '')}`;
    const conn = this.db.getConnection();

    const dupEvent = conn
      .prepare('SELECT * FROM shared_mind_events WHERE project_id = ? AND idempotency_key = ?')
      .get(input.projectId, idempotencyKey) as Record<string, unknown> | undefined;
    if (dupEvent && typeof dupEvent.entry_id === 'string') {
      const existingEntry = this.getEntryById(dupEvent.entry_id);
      if (existingEntry) {
        return {
          entry: existingEntry,
          event: this.mapEventRow(dupEvent),
          deduplicated: true,
        };
      }
    }

    const nowIso = new Date(this.now()).toISOString();
    const teamId = this.resolveTeamId(input.projectId, input.teamId);
    const entryId = `sment_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    conn
      .prepare(
        `INSERT INTO shared_mind_entries (
          entry_id, project_id, team_id, category, title, content,
          source_refs_json, source_commit, source_file_hashes_json,
          author_account_id, author_member_id, author_name, author_type,
          knowledge_kind, verification_status, visibility_scope, version,
          supersedes_entry_id, stale_flag, stale_reason,
          verified_by_account_id, verified_by_name, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified_fact', 'verified', 'shared_project', 1, NULL, 0, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        entryId,
        input.projectId,
        teamId,
        input.category,
        input.title.trim(),
        input.content.trim(),
        JSON.stringify(input.sourceRefs),
        input.sourceCommit ?? null,
        JSON.stringify(input.sourceFileHashes ?? {}),
        actor.accountId,
        actor.memberId,
        actor.displayName,
        actor.actorType === 'agent' ? 'agent' : 'human',
        actor.accountId,
        actor.displayName,
        nowIso,
        nowIso,
        nowIso,
      );

    const { event, deduplicated } = this.appendOrderedEvent({
      projectId: input.projectId,
      idempotencyKey,
      eventType: 'verified_project_event',
      entryId,
      actor,
      sourceRef: input.sourceRefs[0]?.ref ?? input.sourceCommit ?? null,
      payload: {
        category: input.category,
        title: input.title.trim(),
        sourceRefs: input.sourceRefs,
      },
    });

    return { entry: this.getEntryById(entryId)!, event, deduplicated };
  }

  /**
   * Human Lead/Owner/Developer verifies or rejects a proposed Shared Project Mind entry.
   * Agents and Reviewers are blocked fail-closed.
   */
  public verifyOrRejectEntry(input: SharedMindVerifyEntryInput): {
    entry: SharedMindEntry;
    event: SharedMindEventRecord;
  } {
    const actor = this.resolveActor(input.projectId, input.actor, 'canonical_write');
    const existing = this.getEntryById(input.entryId);
    if (!existing || existing.projectId !== input.projectId) {
      throw new SharedMindSecurityError('ENTRY_NOT_FOUND', `Shared Mind entry "${input.entryId}" not found.`, 404);
    }

    const nowIso = new Date(this.now()).toISOString();
    const nextVersion = existing.version + 1;
    const nextStatus: SharedMindVerificationStatus = input.decision === 'verify' ? 'verified' : 'rejected';
    const nextKind: SharedMindKnowledgeKind =
      input.decision === 'verify' ? 'human_approved_decision' : existing.knowledgeKind;

    this.db
      .getConnection()
      .prepare(
        `UPDATE shared_mind_entries
         SET verification_status = ?,
             knowledge_kind = ?,
             version = ?,
             verified_by_account_id = ?,
             verified_by_name = ?,
             verified_at = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ?`,
      )
      .run(
        nextStatus,
        nextKind,
        nextVersion,
        actor.accountId,
        actor.displayName,
        nowIso,
        nowIso,
        input.entryId,
        input.projectId,
      );

    const { event } = this.appendOrderedEvent({
      projectId: input.projectId,
      idempotencyKey: `verify_${input.entryId}_v${nextVersion}_${input.decision}`,
      eventType: input.decision === 'verify' ? 'knowledge_verified' : 'knowledge_rejected',
      entryId: input.entryId,
      actor,
      sourceRef: existing.sourceRefs[0]?.ref ?? null,
      payload: {
        decision: input.decision,
        version: nextVersion,
        note: input.note?.trim() ?? null,
      },
    });

    return { entry: this.getEntryById(input.entryId)!, event };
  }

  /**
   * PART C6 — Version-aware update with explicit conflict detection (NO silent last-write-wins).
   * If `baseVersion < current.version`, creates an open conflict in `shared_mind_conflicts`.
   */
  public updateEntryWithVersionCheck(input: SharedMindUpdateEntryInput): {
    conflicted: boolean;
    entry: SharedMindEntry;
    conflict: SharedMindConflictRecord | null;
    event: SharedMindEventRecord;
  } {
    assertNoSecretLeakInSharedMind([
      { name: 'title', value: input.title },
      { name: 'content', value: input.content },
    ]);

    const actor = this.resolveActor(input.projectId, input.actor, 'propose');
    const existing = this.getEntryById(input.entryId);
    if (!existing || existing.projectId !== input.projectId) {
      throw new SharedMindSecurityError('ENTRY_NOT_FOUND', `Shared Mind entry "${input.entryId}" not found.`, 404);
    }

    const nowIso = new Date(this.now()).toISOString();
    const idempotencyKey =
      input.idempotencyKey?.trim() || `upd_${input.entryId}_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;

    // Conflict detection: incoming baseVersion is behind canonical server version!
    if (input.baseVersion < existing.version) {
      const conflictId = `smcf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      this.db
        .getConnection()
        .prepare(
          `INSERT INTO shared_mind_conflicts (
            id, project_id, entry_id, base_version, server_version,
            incoming_title, incoming_content, incoming_source_refs_json,
            submitted_by_account_id, submitted_by_name, submitted_by_agent_id,
            status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
        )
        .run(
          conflictId,
          input.projectId,
          existing.entryId,
          input.baseVersion,
          existing.version,
          input.title.trim(),
          input.content.trim(),
          JSON.stringify(input.sourceRefs ?? []),
          actor.accountId,
          actor.displayName,
          actor.agentId,
          nowIso,
        );

      const { event } = this.appendOrderedEvent({
        projectId: input.projectId,
        idempotencyKey,
        eventType: 'conflict_detected',
        entryId: existing.entryId,
        actor,
        sourceRef: existing.sourceRefs[0]?.ref ?? null,
        payload: {
          conflictId,
          baseVersion: input.baseVersion,
          serverVersion: existing.version,
        },
      });

      this.upsertSyncCursorInternal({
        projectId: input.projectId,
        clientId: actor.clientId,
        accountId: actor.accountId,
        agentId: actor.agentId,
        lastAckedSeq: event.seq,
        offlineQueueCount: 0,
        syncStatus: 'conflict',
        updatedAt: nowIso,
      });

      return {
        conflicted: true,
        entry: existing,
        conflict: this.getConflictById(conflictId),
        event,
      };
    }

    // No version conflict: apply update & increment canonical version
    const nextVersion = existing.version + 1;
    const nextVerification: SharedMindVerificationStatus =
      actor.actorType === 'human' && CANONICAL_WRITER_ROLES.has(actor.role) && existing.verificationStatus === 'verified'
        ? 'verified'
        : 'proposed';

    this.db
      .getConnection()
      .prepare(
        `UPDATE shared_mind_entries
         SET title = ?,
             content = ?,
             source_refs_json = ?,
             source_commit = COALESCE(?, source_commit),
             source_file_hashes_json = ?,
             verification_status = ?,
             version = ?,
             stale_flag = 0,
             stale_reason = NULL,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ?`,
      )
      .run(
        input.title.trim(),
        input.content.trim(),
        JSON.stringify(input.sourceRefs ?? existing.sourceRefs),
        input.sourceCommit ?? null,
        JSON.stringify(input.sourceFileHashes ?? existing.sourceFileHashes),
        nextVerification,
        nextVersion,
        nowIso,
        existing.entryId,
        input.projectId,
      );

    const { event } = this.appendOrderedEvent({
      projectId: input.projectId,
      idempotencyKey,
      eventType: 'knowledge_updated',
      entryId: existing.entryId,
      actor,
      sourceRef: (input.sourceRefs ?? existing.sourceRefs)[0]?.ref ?? null,
      payload: {
        previousVersion: existing.version,
        newVersion: nextVersion,
      },
    });

    return {
      conflicted: false,
      entry: this.getEntryById(existing.entryId)!,
      conflict: null,
      event,
    };
  }

  /**
   * PART C6 — Explicit human conflict resolution (Owner / Lead / Developer only).
   */
  public resolveConflict(input: SharedMindResolveConflictInput): {
    conflict: SharedMindConflictRecord;
    entry: SharedMindEntry;
    event: SharedMindEventRecord;
  } {
    const actor = this.resolveActor(input.projectId, input.actor, 'canonical_write');
    const conflict = this.getConflictById(input.conflictId);
    if (!conflict || conflict.projectId !== input.projectId) {
      throw new SharedMindSecurityError('CONFLICT_NOT_FOUND', `Conflict "${input.conflictId}" not found.`, 404);
    }
    if (conflict.status !== 'open') {
      throw new SharedMindSecurityError('CONFLICT_ALREADY_RESOLVED', `Conflict "${input.conflictId}" is already resolved.`, 409);
    }

    const existing = this.getEntryById(conflict.entryId);
    if (!existing) {
      throw new SharedMindSecurityError('ENTRY_NOT_FOUND', `Entry "${conflict.entryId}" not found.`, 404);
    }

    const nowIso = new Date(this.now()).toISOString();
    const conn = this.db.getConnection();
    let statusDb: SharedMindConflictRecord['status'];
    let nextTitle = existing.title;
    let nextContent = existing.content;
    let nextRefs = existing.sourceRefs;

    if (input.resolution === 'keep_server') {
      statusDb = 'resolved_keep_server';
    } else if (input.resolution === 'accept_incoming') {
      statusDb = 'resolved_accept_incoming';
      nextTitle = conflict.incomingTitle;
      nextContent = conflict.incomingContent;
      nextRefs = conflict.incomingSourceRefs.length > 0 ? conflict.incomingSourceRefs : existing.sourceRefs;
    } else {
      statusDb = 'resolved_merged';
      nextTitle = input.mergedTitle?.trim() || existing.title;
      nextContent = input.mergedContent?.trim() || `${existing.content}\n\n---\n${conflict.incomingContent}`;
      assertNoSecretLeakInSharedMind([
        { name: 'mergedTitle', value: nextTitle },
        { name: 'mergedContent', value: nextContent },
      ]);
    }

    const nextVersion = existing.version + 1;
    conn
      .prepare(
        `UPDATE shared_mind_entries
         SET title = ?,
             content = ?,
             source_refs_json = ?,
             version = ?,
             verification_status = 'verified',
             knowledge_kind = 'human_approved_decision',
             verified_by_account_id = ?,
             verified_by_name = ?,
             verified_at = ?,
             updated_at = ?
         WHERE entry_id = ?`,
      )
      .run(
        nextTitle,
        nextContent,
        JSON.stringify(nextRefs),
        nextVersion,
        actor.accountId,
        actor.displayName,
        nowIso,
        nowIso,
        existing.entryId,
      );

    conn
      .prepare(
        `UPDATE shared_mind_conflicts
         SET status = ?,
             resolution_note = ?,
             resolved_by_account_id = ?,
             resolved_at = ?
         WHERE id = ?`,
      )
      .run(statusDb, input.resolutionNote?.trim() ?? null, actor.accountId, nowIso, conflict.id);

    const { event } = this.appendOrderedEvent({
      projectId: input.projectId,
      idempotencyKey: `resolve_${conflict.id}_v${nextVersion}`,
      eventType: 'conflict_resolved',
      entryId: existing.entryId,
      actor,
      sourceRef: nextRefs[0]?.ref ?? null,
      payload: {
        conflictId: conflict.id,
        resolution: input.resolution,
        newVersion: nextVersion,
      },
    });

    return {
      conflict: this.getConflictById(conflict.id)!,
      entry: this.getEntryById(existing.entryId)!,
      event,
    };
  }

  /**
   * PART C3 — Compares stored source file hashes / Git commit against live workspace hashes
   * and marks outdated entries as `staleFlag = true` with an explicit reason.
   */
  public detectStaleEntries(
    projectId: string,
    liveState: {
      currentCommit?: string | null;
      fileHashes?: Record<string, string>;
    },
  ): SharedMindEntry[] {
    const entries = this.listEntries(projectId);
    const flagged: SharedMindEntry[] = [];
    const conn = this.db.getConnection();
    const nowIso = new Date(this.now()).toISOString();

    for (const entry of entries) {
      const reasons: string[] = [];
      if (liveState.fileHashes) {
        for (const [filePath, recordedHash] of Object.entries(entry.sourceFileHashes)) {
          const liveHash = liveState.fileHashes[filePath];
          if (liveHash && liveHash !== recordedHash) {
            reasons.push(`Source file "${filePath}" changed since this knowledge entry was recorded.`);
          }
        }
      }
      if (
        liveState.currentCommit &&
        entry.sourceCommit &&
        entry.sourceCommit !== liveState.currentCommit &&
        Object.keys(entry.sourceFileHashes).length === 0
      ) {
        reasons.push(`Recorded at commit ${entry.sourceCommit.slice(0, 8)}, workspace is now at ${liveState.currentCommit.slice(0, 8)}.`);
      }

      if (reasons.length > 0) {
        const reason = reasons.join(' ');
        conn
          .prepare('UPDATE shared_mind_entries SET stale_flag = 1, stale_reason = ?, updated_at = ? WHERE entry_id = ?')
          .run(reason, nowIso, entry.entryId);
        flagged.push({ ...entry, staleFlag: true, staleReason: reason });
      }
    }
    return flagged;
  }

  /**
   * PART C5 — Pulls ordered delta events after `sinceSeq` for an Agent or client session.
   */
  public getSyncDelta(params: {
    projectId: string;
    sinceSeq: number;
    actor: SharedMindActorContext;
  }): {
    projectId: string;
    canonicalSeq: number;
    events: SharedMindEventRecord[];
    entries: SharedMindEntry[];
    openConflicts: SharedMindConflictRecord[];
  } {
    const actor = this.resolveActor(params.projectId, params.actor, 'read');
    const conn = this.db.getConnection();
    const rows = conn
      .prepare(
        `SELECT * FROM shared_mind_events
         WHERE project_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT 200`,
      )
      .all(params.projectId, Math.max(0, Math.floor(params.sinceSeq))) as Record<string, unknown>[];

    const events = rows.map((r) => this.mapEventRow(r));
    const canonicalSeq = this.getCanonicalSeq(params.projectId);
    const affectedEntryIds = Array.from(
      new Set(events.map((e) => e.entryId).filter((id): id is string => Boolean(id))),
    );
    const entries = affectedEntryIds
      .map((id) => this.getEntryById(id))
      .filter((e): e is SharedMindEntry => Boolean(e));

    const openConflicts = this.listConflicts(params.projectId, 'open');

    // Update client's acked cursor cleanly
    const nowIso = new Date(this.now()).toISOString();
    this.upsertSyncCursorInternal({
      projectId: params.projectId,
      clientId: actor.clientId,
      accountId: actor.accountId,
      agentId: actor.agentId,
      lastAckedSeq: canonicalSeq,
      offlineQueueCount: 0,
      syncStatus: openConflicts.length > 0 ? 'conflict' : 'synced',
      updatedAt: nowIso,
    });

    return {
      projectId: params.projectId,
      canonicalSeq,
      events,
      entries,
      openConflicts,
    };
  }

  /**
   * PART C6 — Reconciles queued offline operations cleanly on reconnect:
   * 1. Pulls missed server events since `lastAckedSeq`.
   * 2. Replays queued operations in order using idempotency keys (deduplicating already-applied items).
   * 3. Creates explicit conflicts instead of silent last-write-wins if `baseVersion` is stale.
   */
  public reconcileOfflineQueue(params: {
    projectId: string;
    lastAckedSeq: number;
    queuedOperations: SharedMindOfflineQueuedOperation[];
    actor: SharedMindActorContext;
  }): SharedMindReconcileResult {
    const actor = this.resolveActor(params.projectId, params.actor, 'propose');
    const conn = this.db.getConnection();
    const missedRows = conn
      .prepare('SELECT * FROM shared_mind_events WHERE project_id = ? AND seq > ? ORDER BY seq ASC LIMIT 200')
      .all(params.projectId, Math.max(0, Math.floor(params.lastAckedSeq))) as Record<string, unknown>[];
    const missedServerEvents = missedRows.map((r) => this.mapEventRow(r));

    let appliedCount = 0;
    let deduplicatedCount = 0;
    const conflictsCreated: SharedMindConflictRecord[] = [];

    for (const op of params.queuedOperations) {
      if (op.operation === 'update_entry' && op.entryId) {
        const res = this.updateEntryWithVersionCheck({
          projectId: params.projectId,
          entryId: op.entryId,
          baseVersion: op.baseVersion ?? 0,
          title: op.title,
          content: op.content,
          sourceRefs: op.sourceRefs,
          sourceCommit: op.sourceCommit,
          idempotencyKey: op.idempotencyKey,
          actor: params.actor,
        });
        if (res.conflicted && res.conflict) {
          conflictsCreated.push(res.conflict);
        } else {
          appliedCount += 1;
        }
      } else if (op.operation === 'verified_project_event') {
        const res = this.recordVerifiedProjectEvent({
          projectId: params.projectId,
          category: op.category,
          title: op.title,
          content: op.content,
          sourceRefs: op.sourceRefs && op.sourceRefs.length > 0 ? op.sourceRefs : [{ kind: 'task', ref: op.idempotencyKey }],
          sourceCommit: op.sourceCommit,
          idempotencyKey: op.idempotencyKey,
          actor: params.actor,
        });
        if (res.deduplicated) deduplicatedCount += 1;
        else appliedCount += 1;
      } else {
        const res = this.proposeOrPublishEntry({
          projectId: params.projectId,
          category: op.category,
          title: op.title,
          content: op.content,
          sourceRefs: op.sourceRefs,
          sourceCommit: op.sourceCommit,
          knowledgeKind: op.knowledgeKind,
          idempotencyKey: op.idempotencyKey,
          actor: params.actor,
        });
        if (res.deduplicated) deduplicatedCount += 1;
        else appliedCount += 1;
      }
    }

    const newCanonicalSeq = this.getCanonicalSeq(params.projectId);
    const syncStatus: 'synced' | 'conflict' = conflictsCreated.length > 0 ? 'conflict' : 'synced';
    this.upsertSyncCursorInternal({
      projectId: params.projectId,
      clientId: actor.clientId,
      accountId: actor.accountId,
      agentId: actor.agentId,
      lastAckedSeq: newCanonicalSeq,
      offlineQueueCount: 0,
      syncStatus,
      updatedAt: new Date(this.now()).toISOString(),
    });

    return {
      projectId: params.projectId,
      previousAckedSeq: params.lastAckedSeq,
      newCanonicalSeq,
      missedServerEvents,
      appliedCount,
      deduplicatedCount,
      conflictsCreated,
      syncStatus,
    };
  }

  /**
   * PART C7 — End-of-Day Sync, Team Handoff & Recoverable Context Checkpoint.
   */
  public runEndOfDaySync(input: SharedMindEodSyncInput): {
    checkpoint: SharedMindCheckpointRecord;
    event: SharedMindEventRecord;
  } {
    assertNoSecretLeakInSharedMind([
      { name: 'summary', value: input.summary },
      ...(input.completedWork ?? []).map((v, i) => ({ name: `completedWork[${i}]`, value: v })),
      ...(input.blockers ?? []).map((v, i) => ({ name: `blockers[${i}]`, value: v })),
    ]);

    const actor = this.resolveActor(input.projectId, input.actor, 'propose');
    const nowIso = new Date(this.now()).toISOString();
    const teamId = this.resolveTeamId(input.projectId, input.teamId);
    const entries = this.listEntries(input.projectId);
    const canonicalSeq = this.getCanonicalSeq(input.projectId);

    const decisions = entries
      .filter((e) => e.verificationStatus === 'verified' && e.knowledgeKind === 'human_approved_decision')
      .slice(0, 15)
      .map((e) => ({
        entryId: e.entryId,
        title: e.title,
        verifiedBy: e.verifiedByName,
      }));

    const activeOwners: Array<{ memberName: string; agentName: string; activeTask: string }> = [];
    if (this.teamService && this.db.getProject(input.projectId)) {
      const ws = this.teamService.getOrInitWorkspace(input.projectId);
      for (const m of ws.members) {
        activeOwners.push({
          memberName: m.displayName,
          agentName: m.agentName,
          activeTask: m.activeTask?.trim() || 'Idle / Ready for handoff',
        });
      }
    }

    const nextHandoff = {
      recommendedNextSteps: input.recommendedNextSteps ?? [],
      mustNotChange: input.mustNotChange ?? [],
      unresolvedQuestions: input.unresolvedQuestions ?? [],
      activeOwners,
    };

    const checkpointId = `smcp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const checkpointType = input.checkpointType ?? 'eod_handoff';

    this.db
      .getConnection()
      .prepare(
        `INSERT INTO shared_mind_checkpoints (
          id, project_id, team_id, checkpoint_type, canonical_seq, summary,
          completed_work_json, incomplete_work_json, blockers_json, decisions_json,
          next_handoff_json, entries_snapshot_json, created_by_account_id, created_by_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        checkpointId,
        input.projectId,
        teamId,
        checkpointType,
        canonicalSeq,
        input.summary.trim(),
        JSON.stringify(input.completedWork ?? []),
        JSON.stringify(input.incompleteWork ?? []),
        JSON.stringify(input.blockers ?? []),
        JSON.stringify(decisions),
        JSON.stringify(nextHandoff),
        JSON.stringify(entries.filter((e) => e.verificationStatus === 'verified').slice(0, 60)),
        actor.accountId,
        actor.displayName,
        nowIso,
      );

    const { event } = this.appendOrderedEvent({
      projectId: input.projectId,
      idempotencyKey: `eod_${checkpointId}`,
      eventType: 'eod_handoff_created',
      entryId: null,
      actor,
      sourceRef: checkpointId,
      payload: {
        checkpointId,
        checkpointType,
        canonicalSeq,
        summary: input.summary.trim(),
      },
    });

    return {
      checkpoint: this.getCheckpointById(checkpointId)!,
      event,
    };
  }

  /**
   * Restores context snapshot & handoff state from a persisted checkpoint (for next-day startup or crash recovery).
   */
  public restoreFromCheckpoint(params: {
    projectId: string;
    checkpointId: string;
    actor: SharedMindActorContext;
  }): {
    checkpoint: SharedMindCheckpointRecord;
    snapshotEntries: SharedMindEntry[];
    authorityNotice: typeof SHARED_MIND_AUTHORITY_NOTICE;
  } {
    const actor = this.resolveActor(params.projectId, params.actor, 'read');
    const row = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_checkpoints WHERE id = ? AND project_id = ?')
      .get(params.checkpointId, params.projectId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new SharedMindSecurityError('CHECKPOINT_NOT_FOUND', `Checkpoint "${params.checkpointId}" not found.`, 404);
    }

    const checkpoint = this.mapCheckpointRow(row);
    const snapshotEntries = safeJsonParse<SharedMindEntry[]>(String(row.entries_snapshot_json ?? '[]'), []);

    this.appendOrderedEvent({
      projectId: params.projectId,
      idempotencyKey: `restore_${checkpoint.id}_${this.now()}`,
      eventType: 'checkpoint_restored',
      entryId: null,
      actor,
      sourceRef: checkpoint.id,
      payload: { checkpointId: checkpoint.id, canonicalSeq: checkpoint.canonicalSeq },
    });

    return {
      checkpoint,
      snapshotEntries,
      authorityNotice: SHARED_MIND_AUTHORITY_NOTICE,
    };
  }

  /**
   * PART C8 — Token-Budget-Aware Context Retrieval for Personal AI Agents.
   * Preserves provenance, flags stale knowledge, prioritizes verified facts & approved decisions,
   * and NEVER includes any member's private conversation history or execution authority.
   */
  public retrieveRelevantContextForAgent(input: SharedMindRetrieveInput): SharedMindRetrievedContext {
    if (input.actor) {
      this.resolveActor(input.projectId, input.actor, 'read');
    } else if (this.identityService.listProjectMemberships(input.projectId).length > 0) {
      throw new SharedMindSecurityError(
        'AUTHENTICATION_REQUIRED',
        'An authenticated session is required to retrieve Shared Project Mind context for this project.',
        401,
      );
    }

    const tokenBudget = Math.max(256, Math.min(32_000, input.tokenBudget ?? 2_400));
    const entries = this.listEntries(input.projectId).filter((e) => {
      if (e.verificationStatus === 'rejected' || e.verificationStatus === 'superseded') return false;
      if (!input.includeProposed && e.verificationStatus === 'proposed') return false;
      if (input.categories && input.categories.length > 0 && !input.categories.includes(e.category)) {
        return false;
      }
      return true;
    });

    const queryTokens = (input.query ?? '')
      .toLowerCase()
      .split(/[^a-z0-9_/-]+/)
      .filter((t) => t.length >= 2);

    const kindWeight: Record<SharedMindKnowledgeKind, number> = {
      verified_fact: 40,
      human_approved_decision: 35,
      agent_proposal: 10,
      unverified_hypothesis: 5,
      superseded: 0,
    };

    const scored = entries.map((entry) => {
      let score = kindWeight[entry.knowledgeKind] ?? 0;
      if (entry.verificationStatus === 'verified') score += 15;
      if (entry.staleFlag) score -= 12;
      const haystack = `${entry.category} ${entry.title} ${entry.content} ${entry.sourceRefs.map((r) => r.ref).join(' ')}`.toLowerCase();
      for (const token of queryTokens) {
        if (haystack.includes(token)) score += 20;
      }
      return { entry, score };
    });

    scored.sort((a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt));

    const selectedEntries: SharedMindEntry[] = [];
    const staleWarnings: Array<{ entryId: string; title: string; reason: string }> = [];
    let usedTokens = 120; // Reserve budget for header & hierarchy

    for (const item of scored) {
      const formatted = `[${item.entry.category} | ${item.entry.knowledgeKind} | v${item.entry.version}] ${item.entry.title}: ${item.entry.content}`;
      const cost = estimateTokens(formatted);
      if (usedTokens + cost > tokenBudget && selectedEntries.length > 0) {
        continue;
      }
      selectedEntries.push(item.entry);
      usedTokens += cost;
      if (item.entry.staleFlag) {
        staleWarnings.push({
          entryId: item.entry.entryId,
          title: item.entry.title,
          reason: item.entry.staleReason ?? 'Source files changed since recorded.',
        });
      }
    }

    const openConflictsCount = this.listConflicts(input.projectId, 'open').length;
    const checkpoints = this.listCheckpoints(input.projectId);
    const latestHandoff = checkpoints[0] ?? null;

    const lines: string[] = [
      `# Shared Project Mind Context (seq=${this.getCanonicalSeq(input.projectId)})`,
      `AUTHORITY NOTICE: ${SHARED_MIND_AUTHORITY_NOTICE} — Informational only; does NOT grant execution or approval authority.`,
      '',
    ];
    for (const e of selectedEntries) {
      const refs = e.sourceRefs.map((r) => `${r.kind}:${r.ref}`).join(', ');
      lines.push(
        `- [${e.category} | ${e.verificationStatus}/${e.knowledgeKind} | v${e.version}${e.staleFlag ? ' | STALE' : ''}] ${e.title}: ${e.content}${refs ? ` (sources: ${refs})` : ''} — by ${e.authorName}`,
      );
    }
    if (latestHandoff) {
      lines.push('', `Latest Handoff (${latestHandoff.createdAt} by ${latestHandoff.createdByName}): ${latestHandoff.summary}`);
    }

    return {
      projectId: input.projectId,
      canonicalSeq: this.getCanonicalSeq(input.projectId),
      authorityNotice: SHARED_MIND_AUTHORITY_NOTICE,
      sourceOfTruthHierarchy: SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY,
      tokenBudget,
      estimatedTokens: usedTokens,
      selectedEntries,
      staleWarnings,
      openConflictsCount,
      latestHandoff,
      summaryText: lines.join('\n'),
    };
  }

  /**
   * PART C10 — Records member access revocation in Shared Project Mind while strictly
   * preserving historical authorship and audit attribution on existing entries.
   */
  public recordMemberRevocation(params: {
    projectId: string;
    revokedAccountId: string;
    revokedDisplayName: string;
    actor: SharedMindActorContext;
  }): SharedMindEventRecord {
    const actor = this.resolveActor(params.projectId, params.actor, 'canonical_write');
    const { event } = this.appendOrderedEvent({
      projectId: params.projectId,
      idempotencyKey: `revoke_member_${params.revokedAccountId}_${this.now()}`,
      eventType: 'member_access_revoked',
      entryId: null,
      actor,
      sourceRef: params.revokedAccountId,
      payload: {
        revokedAccountId: params.revokedAccountId,
        revokedDisplayName: params.revokedDisplayName,
        historicalAttributionPreserved: true,
      },
    });
    return event;
  }

  /**
   * PART E — Complete Shared Project Mind workspace snapshot for the Team Workspace UI.
   */
  public getWorkspaceSnapshot(
    projectId: string,
    actor?: SharedMindActorContext,
  ): SharedMindWorkspaceSnapshot {
    let resolvedActor: ReturnType<SharedProjectMindService['resolveActor']> | null = null;
    if (actor) {
      resolvedActor = this.resolveActor(projectId, actor, 'read');
    } else if (this.identityService.listProjectMemberships(projectId).length > 0) {
      throw new SharedMindSecurityError(
        'AUTHENTICATION_REQUIRED',
        'An authenticated session is required to view Shared Project Mind for this project.',
        401,
      );
    }

    const teamId = this.resolveTeamId(projectId);
    const canonicalSeq = this.getCanonicalSeq(projectId);
    const entries = this.listEntries(projectId);
    const recentEvents = this.listRecentEvents(projectId, 40);
    const cursors = this.listSyncCursors(projectId);
    const conflicts = this.listConflicts(projectId);
    const checkpoints = this.listCheckpoints(projectId);

    const connectedAgents: SharedMindWorkspaceSnapshot['connectedAgents'] = [];
    const memberships = this.identityService.listProjectMemberships(projectId);

    if (memberships.length > 0) {
      const agents = this.identityService.listPersonalAgentsForProject(projectId);
      for (const m of memberships.filter((x) => x.status === 'active')) {
        const agent = agents.find((a) => a.accountId === m.accountId);
        const cursor = cursors.find((c) => c.accountId === m.accountId || c.agentId === agent?.id);
        const lastAckedSeq = cursor?.lastAckedSeq ?? agent?.lastSyncSeq ?? 0;
        connectedAgents.push({
          agentId: agent?.id ?? `pa_${m.accountId}`,
          agentName: agent?.agentName ?? `${m.displayName ?? 'Member'}'s Agent`,
          memberName: m.displayName ?? m.email ?? m.accountId,
          role: m.role,
          status: agent?.status ?? 'idle',
          lastAckedSeq,
          behindBy: Math.max(0, canonicalSeq - lastAckedSeq),
        });
      }
    } else if (this.teamService && this.db.getProject(projectId)) {
      const ws = this.teamService.getOrInitWorkspace(projectId);
      for (const m of ws.members) {
        const cursor = cursors.find((c) => c.clientId === m.id);
        const lastAckedSeq = cursor?.lastAckedSeq ?? canonicalSeq;
        connectedAgents.push({
          agentId: `local_agent_${m.id}`,
          agentName: m.agentName,
          memberName: m.displayName,
          role: m.role,
          status: m.agentStatus === 'offline' ? 'offline' : m.agentStatus === 'idle' ? 'idle' : 'working',
          lastAckedSeq,
          behindBy: Math.max(0, canonicalSeq - lastAckedSeq),
        });
      }
    }

    const authStatus = this.identityService.getAuthConfigurationStatus();
    const currentUser: SharedMindWorkspaceSnapshot['currentUser'] = resolvedActor?.accountId
      ? {
          authenticated: true,
          accountId: resolvedActor.accountId,
          email: null,
          displayName: resolvedActor.displayName,
          role: resolvedActor.role,
          membershipStatus: 'active',
          canPropose: true,
          canVerifyCanonical: CANONICAL_WRITER_ROLES.has(resolvedActor.role),
          canManageMembers: resolvedActor.role === 'owner' || resolvedActor.role === 'lead',
        }
      : {
          authenticated: false,
          accountId: null,
          email: null,
          displayName: null,
          role: authStatus.configured ? null : (resolvedActor?.role ?? null),
          membershipStatus: null,
          canPropose: !authStatus.configured,
          canVerifyCanonical: !authStatus.configured && Boolean(resolvedActor && CANONICAL_WRITER_ROLES.has(resolvedActor.role)),
          canManageMembers: !authStatus.configured && Boolean(resolvedActor && (resolvedActor.role === 'owner' || resolvedActor.role === 'lead')),
        };

    return {
      projectId,
      teamId,
      canonicalSeq,
      lastSyncedAt: recentEvents[0]?.createdAt ?? null,
      authStatus,
      currentUser,
      entries,
      recentEvents,
      cursors,
      conflicts,
      checkpoints,
      connectedAgents,
      sourceOfTruthHierarchy: SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY,
    };
  }

  public getEntryById(entryId: string): SharedMindEntry | null {
    const row = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_entries WHERE entry_id = ?')
      .get(entryId) as Record<string, unknown> | undefined;
    return row ? this.mapEntryRow(row) : null;
  }

  public listEntries(projectId: string): SharedMindEntry[] {
    const rows = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_entries WHERE project_id = ? ORDER BY updated_at DESC LIMIT 250')
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => this.mapEntryRow(r));
  }

  public listRecentEvents(projectId: string, limit = 50): SharedMindEventRecord[] {
    const rows = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_events WHERE project_id = ? ORDER BY seq DESC LIMIT ?')
      .all(projectId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapEventRow(r));
  }

  public listSyncCursors(projectId: string): SharedMindSyncCursor[] {
    const rows = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_sync_cursors WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => ({
      projectId: String(r.project_id),
      clientId: String(r.client_id),
      accountId: r.account_id ? String(r.account_id) : null,
      agentId: r.agent_id ? String(r.agent_id) : null,
      lastAckedSeq: Number(r.last_acked_seq ?? 0),
      offlineQueueCount: Number(r.offline_queue_count ?? 0),
      syncStatus: String(r.sync_status) as SharedMindSyncCursor['syncStatus'],
      updatedAt: String(r.updated_at),
    }));
  }

  public listConflicts(projectId: string, status?: SharedMindConflictRecord['status']): SharedMindConflictRecord[] {
    const conn = this.db.getConnection();
    const rows = status
      ? (conn
          .prepare('SELECT * FROM shared_mind_conflicts WHERE project_id = ? AND status = ? ORDER BY created_at DESC')
          .all(projectId, status) as Record<string, unknown>[])
      : (conn
          .prepare('SELECT * FROM shared_mind_conflicts WHERE project_id = ? ORDER BY created_at DESC LIMIT 50')
          .all(projectId) as Record<string, unknown>[]);
    return rows.map((r) => this.mapConflictRow(r));
  }

  public getConflictById(conflictId: string): SharedMindConflictRecord | null {
    const row = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_conflicts WHERE id = ?')
      .get(conflictId) as Record<string, unknown> | undefined;
    return row ? this.mapConflictRow(row) : null;
  }

  public listCheckpoints(projectId: string): SharedMindCheckpointRecord[] {
    const rows = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_checkpoints WHERE project_id = ? ORDER BY created_at DESC LIMIT 25')
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => this.mapCheckpointRow(r));
  }

  public getCheckpointById(checkpointId: string): SharedMindCheckpointRecord | null {
    const row = this.db
      .getConnection()
      .prepare('SELECT * FROM shared_mind_checkpoints WHERE id = ?')
      .get(checkpointId) as Record<string, unknown> | undefined;
    return row ? this.mapCheckpointRow(row) : null;
  }

  public getSupportedCategories(): readonly SharedMindCategory[] {
    return SHARED_MIND_CATEGORIES;
  }

  private upsertSyncCursorInternal(cursor: SharedMindSyncCursor): void {
    this.db
      .getConnection()
      .prepare(
        `INSERT INTO shared_mind_sync_cursors (
          project_id, client_id, account_id, agent_id, last_acked_seq, offline_queue_count, sync_status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, client_id) DO UPDATE SET
          account_id = COALESCE(excluded.account_id, shared_mind_sync_cursors.account_id),
          agent_id = COALESCE(excluded.agent_id, shared_mind_sync_cursors.agent_id),
          last_acked_seq = MAX(shared_mind_sync_cursors.last_acked_seq, excluded.last_acked_seq),
          offline_queue_count = excluded.offline_queue_count,
          sync_status = excluded.sync_status,
          updated_at = excluded.updated_at`,
      )
      .run(
        cursor.projectId,
        cursor.clientId,
        cursor.accountId,
        cursor.agentId,
        cursor.lastAckedSeq,
        cursor.offlineQueueCount,
        cursor.syncStatus,
        cursor.updatedAt,
      );

    if (cursor.agentId) {
      try {
        this.db
          .getConnection()
          .prepare('UPDATE personal_agents SET last_sync_seq = MAX(last_sync_seq, ?), updated_at = ? WHERE id = ?')
          .run(cursor.lastAckedSeq, cursor.updatedAt, cursor.agentId);
      } catch {
        // Non-fatal
      }
    }
  }

  private mapEntryRow(r: Record<string, unknown>): SharedMindEntry {
    return {
      entryId: String(r.entry_id),
      projectId: String(r.project_id),
      teamId: String(r.team_id),
      category: String(r.category) as SharedMindCategory,
      title: String(r.title),
      content: String(r.content),
      sourceRefs: safeJsonParse<SharedMindSourceRef[]>(String(r.source_refs_json ?? '[]'), []),
      sourceCommit: r.source_commit ? String(r.source_commit) : null,
      sourceFileHashes: safeJsonParse<Record<string, string>>(String(r.source_file_hashes_json ?? '{}'), {}),
      authorAccountId: r.author_account_id ? String(r.author_account_id) : null,
      authorMemberId: r.author_member_id ? String(r.author_member_id) : null,
      authorName: String(r.author_name),
      authorType: String(r.author_type) as 'human' | 'agent',
      knowledgeKind: String(r.knowledge_kind) as SharedMindKnowledgeKind,
      verificationStatus: String(r.verification_status) as SharedMindVerificationStatus,
      visibilityScope: 'shared_project',
      version: Number(r.version ?? 1),
      supersedesEntryId: r.supersedes_entry_id ? String(r.supersedes_entry_id) : null,
      staleFlag: Number(r.stale_flag ?? 0) === 1,
      staleReason: r.stale_reason ? String(r.stale_reason) : null,
      verifiedByAccountId: r.verified_by_account_id ? String(r.verified_by_account_id) : null,
      verifiedByName: r.verified_by_name ? String(r.verified_by_name) : null,
      verifiedAt: r.verified_at ? String(r.verified_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapEventRow(r: Record<string, unknown>): SharedMindEventRecord {
    return {
      eventId: String(r.event_id),
      projectId: String(r.project_id),
      seq: Number(r.seq),
      idempotencyKey: String(r.idempotency_key),
      eventType: String(r.event_type) as SharedMindEventType,
      entryId: r.entry_id ? String(r.entry_id) : null,
      actorAccountId: r.actor_account_id ? String(r.actor_account_id) : null,
      actorMemberId: r.actor_member_id ? String(r.actor_member_id) : null,
      actorName: String(r.actor_name),
      actorType: String(r.actor_type) as 'human' | 'agent' | 'system',
      sourceRef: r.source_ref ? String(r.source_ref) : null,
      payload: safeJsonParse<Record<string, unknown>>(String(r.payload_json ?? '{}'), {}),
      createdAt: String(r.created_at),
    };
  }

  private mapConflictRow(r: Record<string, unknown>): SharedMindConflictRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      entryId: String(r.entry_id),
      baseVersion: Number(r.base_version),
      serverVersion: Number(r.server_version),
      incomingTitle: String(r.incoming_title),
      incomingContent: String(r.incoming_content),
      incomingSourceRefs: safeJsonParse<SharedMindSourceRef[]>(String(r.incoming_source_refs_json ?? '[]'), []),
      submittedByAccountId: r.submitted_by_account_id ? String(r.submitted_by_account_id) : null,
      submittedByName: String(r.submitted_by_name),
      submittedByAgentId: r.submitted_by_agent_id ? String(r.submitted_by_agent_id) : null,
      status: String(r.status) as SharedMindConflictRecord['status'],
      resolutionNote: r.resolution_note ? String(r.resolution_note) : null,
      resolvedByAccountId: r.resolved_by_account_id ? String(r.resolved_by_account_id) : null,
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    };
  }

  private mapCheckpointRow(r: Record<string, unknown>): SharedMindCheckpointRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      teamId: String(r.team_id),
      checkpointType: String(r.checkpoint_type) as SharedMindCheckpointRecord['checkpointType'],
      canonicalSeq: Number(r.canonical_seq ?? 0),
      summary: String(r.summary),
      completedWork: safeJsonParse<string[]>(String(r.completed_work_json ?? '[]'), []),
      incompleteWork: safeJsonParse<string[]>(String(r.incomplete_work_json ?? '[]'), []),
      blockers: safeJsonParse<string[]>(String(r.blockers_json ?? '[]'), []),
      decisions: safeJsonParse<Array<{ entryId: string; title: string; verifiedBy: string | null }>>(
        String(r.decisions_json ?? '[]'),
        [],
      ),
      nextHandoff: safeJsonParse(String(r.next_handoff_json ?? '{}'), {
        recommendedNextSteps: [],
        mustNotChange: [],
        unresolvedQuestions: [],
        activeOwners: [],
      }),
      createdByAccountId: r.created_by_account_id ? String(r.created_by_account_id) : null,
      createdByName: String(r.created_by_name),
      createdAt: String(r.created_at),
    };
  }
}
