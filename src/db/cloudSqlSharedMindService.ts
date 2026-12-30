import crypto from 'node:crypto';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import {
  type OidcProviderConfigurationStatus,
  type PersonalAgentRecord,
  type PrivateMemberContextPayload,
  type ProjectMembershipRecord,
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
  type UserAccountRecord,
} from '../../shared/identityAndMindTypes.ts';
import type { TeamRole } from '../../shared/types.ts';
import { IdentitySecurityError } from '../../backend/auth/identityService.ts';
import {
  assertNoSecretLeakInSharedMind,
  SHARED_MIND_AUTHORITY_NOTICE,
  SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY,
  SharedMindSecurityError,
} from '../../backend/team/sharedProjectMindService.ts';
import { adminAuth, FIREBASE_ISSUER, FIREBASE_PROJECT_ID } from '../lib/firebase-admin.ts';
import type { VerifiedFirebasePrincipal } from '../middleware/auth.ts';
import { db, type CloudSqlDatabase } from './index.ts';
import {
  personalAgents,
  projectMemberships,
  projectSequences,
  sharedMindCheckpoints,
  sharedMindConflicts,
  sharedMindEntries,
  sharedMindEvents,
  sharedMindSyncCursors,
  userAccounts,
} from './schema.ts';

const CANONICAL_WRITER_ROLES: ReadonlySet<TeamRole> = new Set<TeamRole>(['owner', 'lead', 'developer']);
const ADMIN_ROLES: ReadonlySet<TeamRole> = new Set<TeamRole>(['owner', 'lead']);

export interface CloudSqlActorInput {
  firebaseUser?: VerifiedFirebasePrincipal | null;
  actorType?: 'human' | 'agent' | 'system';
  agentId?: string | null;
  clientId?: string | null;
  memberId?: string | null;
}

interface ResolvedCloudActor {
  accountId: string | null;
  memberId: string | null;
  displayName: string;
  email: string | null;
  role: TeamRole;
  actorType: 'human' | 'agent' | 'system';
  agentId: string | null;
  clientId: string;
  authenticated: boolean;
}

export interface SignedInAccountProfile {
  account: UserAccountRecord;
  memberships: ProjectMembershipRecord[];
  personalAgents: PersonalAgentRecord[];
}

export interface CloudSqlSharedMindServiceOptions {
  database?: CloudSqlDatabase;
  onProjectMindChanged?: (event: SharedMindEventRecord) => void;
  now?: () => number;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function sanitizeDbError(context: string, err: unknown): never {
  if (err instanceof SharedMindSecurityError || err instanceof IdentitySecurityError) {
    throw err;
  }
  console.error(`[CloudSqlSharedMindService] ${context}:`, err);
  throw new Error('Database operation failed. Please try again later.', { cause: err });
}

function mapAccountRow(row: typeof userAccounts.$inferSelect): UserAccountRecord {
  return {
    id: row.id,
    oidcIssuer: row.oidcIssuer,
    oidcSubject: row.oidcSubject,
    email: row.email,
    displayName: row.displayName,
    status: row.status as UserAccountRecord['status'],
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapMembershipRow(
  row: typeof projectMemberships.$inferSelect,
  account?: { email: string; displayName: string } | null,
): ProjectMembershipRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    teamId: row.teamId,
    accountId: row.accountId,
    memberId: row.memberId ?? null,
    role: row.role as TeamRole,
    status: row.status as ProjectMembershipRecord['status'],
    invitedByAccountId: row.invitedByAccountId ?? null,
    personalAgentId: row.personalAgentId ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    revokedAt: toNullableIso(row.revokedAt),
    email: account?.email,
    displayName: account?.displayName,
  };
}

function mapPersonalAgentRow(row: typeof personalAgents.$inferSelect): PersonalAgentRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    projectId: row.projectId,
    agentName: row.agentName,
    agentModel: row.agentModel,
    status: row.status as PersonalAgentRecord['status'],
    lastSyncSeq: Number(row.lastSyncSeq ?? 0),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapEntryRow(row: typeof sharedMindEntries.$inferSelect): SharedMindEntry {
  return {
    entryId: row.entryId,
    projectId: row.projectId,
    teamId: row.teamId,
    category: row.category as SharedMindCategory,
    title: row.title,
    content: row.content,
    sourceRefs: (row.sourceRefsJson ?? []) as SharedMindSourceRef[],
    sourceCommit: row.sourceCommit ?? null,
    sourceFileHashes: (row.sourceFileHashesJson ?? {}) as Record<string, string>,
    authorAccountId: row.authorAccountId ?? null,
    authorMemberId: row.authorMemberId ?? null,
    authorName: row.authorName,
    authorType: row.authorType === 'agent' ? 'agent' : 'human',
    knowledgeKind: row.knowledgeKind as SharedMindKnowledgeKind,
    verificationStatus: row.verificationStatus as SharedMindVerificationStatus,
    visibilityScope: 'shared_project',
    version: Number(row.version ?? 1),
    supersedesEntryId: row.supersedesEntryId ?? null,
    staleFlag: Boolean(row.staleFlag),
    staleReason: row.staleReason ?? null,
    verifiedByAccountId: row.verifiedByAccountId ?? null,
    verifiedByName: row.verifiedByName ?? null,
    verifiedAt: toNullableIso(row.verifiedAt),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapEventRow(row: typeof sharedMindEvents.$inferSelect): SharedMindEventRecord {
  return {
    eventId: row.eventId,
    projectId: row.projectId,
    seq: Number(row.seq ?? 0),
    idempotencyKey: row.idempotencyKey,
    eventType: row.eventType as SharedMindEventType,
    entryId: row.entryId ?? null,
    actorAccountId: row.actorAccountId ?? null,
    actorMemberId: row.actorMemberId ?? null,
    actorName: row.actorName,
    actorType: (row.actorType as SharedMindEventRecord['actorType']) ?? 'human',
    sourceRef: row.sourceRef ?? null,
    payload: (row.payloadJson ?? {}) as Record<string, unknown>,
    createdAt: toIso(row.createdAt),
  };
}

function mapCursorRow(row: typeof sharedMindSyncCursors.$inferSelect): SharedMindSyncCursor {
  return {
    projectId: row.projectId,
    clientId: row.clientId,
    accountId: row.accountId ?? null,
    agentId: row.agentId ?? null,
    lastAckedSeq: Number(row.lastAckedSeq ?? 0),
    offlineQueueCount: Number(row.offlineQueueCount ?? 0),
    syncStatus: row.syncStatus as SharedMindSyncCursor['syncStatus'],
    updatedAt: toIso(row.updatedAt),
  };
}

function mapConflictRow(row: typeof sharedMindConflicts.$inferSelect): SharedMindConflictRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    entryId: row.entryId,
    baseVersion: Number(row.baseVersion),
    serverVersion: Number(row.serverVersion),
    incomingTitle: row.incomingTitle,
    incomingContent: row.incomingContent,
    incomingSourceRefs: (row.incomingSourceRefsJson ?? []) as SharedMindSourceRef[],
    submittedByAccountId: row.submittedByAccountId ?? null,
    submittedByName: row.submittedByName,
    submittedByAgentId: row.submittedByAgentId ?? null,
    status: row.status as SharedMindConflictRecord['status'],
    resolutionNote: row.resolutionNote ?? null,
    resolvedByAccountId: row.resolvedByAccountId ?? null,
    createdAt: toIso(row.createdAt),
    resolvedAt: toNullableIso(row.resolvedAt),
  };
}

function mapCheckpointRow(row: typeof sharedMindCheckpoints.$inferSelect): SharedMindCheckpointRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    teamId: row.teamId,
    checkpointType: row.checkpointType as SharedMindCheckpointRecord['checkpointType'],
    canonicalSeq: Number(row.canonicalSeq ?? 0),
    summary: row.summary,
    completedWork: row.completedWorkJson ?? [],
    incompleteWork: row.incompleteWorkJson ?? [],
    blockers: row.blockersJson ?? [],
    decisions: row.decisionsJson ?? [],
    nextHandoff: row.nextHandoffJson ?? {
      recommendedNextSteps: [],
      mustNotChange: [],
      unresolvedQuestions: [],
      activeOwners: [],
    },
    createdByAccountId: row.createdByAccountId ?? null,
    createdByName: row.createdByName,
    createdAt: toIso(row.createdAt),
  };
}

type DbTransaction = Parameters<Parameters<CloudSqlDatabase['transaction']>[0]>[0];
type QueryExecutor = CloudSqlDatabase | DbTransaction;

/**
 * Multi-instance authoritative Individual Accounts, Personal AI Agents, and
 * Unified Shared Project Mind service backed by Cloud SQL PostgreSQL + Drizzle ORM.
 */
export class CloudSqlSharedMindService {
  private readonly database: CloudSqlDatabase;
  private readonly onProjectMindChanged?: (event: SharedMindEventRecord) => void;
  private readonly now: () => number;

  constructor(options: CloudSqlSharedMindServiceOptions = {}) {
    this.database = options.database ?? db;
    this.onProjectMindChanged = options.onProjectMindChanged;
    this.now = options.now ?? (() => Date.now());
  }

  public getAuthConfigurationStatus(): OidcProviderConfigurationStatus {
    return {
      configured: true,
      providerMode: 'oidc_configured',
      issuer: FIREBASE_ISSUER,
      clientIdConfigured: true,
      audience: FIREBASE_PROJECT_ID,
      redirectUri: null,
      desktopFlow: 'rfc8252_pkce_s256_loopback',
      browserFlow: 'backend_httponly_session_cookie',
      multiMemberUnityApprovalsEnabled: true,
      missingRequirements: [],
      provisioningInstructions: [],
    };
  }

  /**
   * Synchronizes a verified Firebase Auth user into `user_accounts` and enforces
   * account status and cross-instance `revoked_after` session revocation.
   */
  public async syncFirebaseUserAccount(
    firebaseUser: VerifiedFirebasePrincipal,
    executor: QueryExecutor = this.database,
  ): Promise<UserAccountRecord> {
    try {
      const nowDate = new Date(this.now());
      const newId = `acct_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

      const [accountRow] = await executor
        .insert(userAccounts)
        .values({
          id: newId,
          firebaseUid: firebaseUser.uid,
          oidcIssuer: firebaseUser.issuer || FIREBASE_ISSUER,
          oidcSubject: firebaseUser.uid,
          email: firebaseUser.email,
          emailVerified: firebaseUser.emailVerified,
          displayName: firebaseUser.displayName,
          photoUrl: firebaseUser.photoUrl,
          status: 'active',
          createdAt: nowDate,
          updatedAt: nowDate,
        })
        .onConflictDoUpdate({
          target: userAccounts.firebaseUid,
          set: {
            email: firebaseUser.email,
            emailVerified: firebaseUser.emailVerified,
            displayName: firebaseUser.displayName,
            photoUrl: firebaseUser.photoUrl,
            updatedAt: nowDate,
          },
        })
        .returning();

      if (!accountRow) {
        throw new IdentitySecurityError('ACCOUNT_SYNC_FAILED', 'Failed to load user account.', 500);
      }

      if (accountRow.status !== 'active') {
        throw new IdentitySecurityError(
          'ACCOUNT_REVOKED',
          `Account "${accountRow.email}" is ${accountRow.status} and cannot access workspace projects.`,
          403,
        );
      }

      if (accountRow.revokedAfter && firebaseUser.authTimeMs < accountRow.revokedAfter.getTime()) {
        throw new IdentitySecurityError(
          'SESSION_REVOKED',
          'Your session was revoked. Please sign in again.',
          401,
        );
      }

      return mapAccountRow(accountRow);
    } catch (err) {
      sanitizeDbError('syncFirebaseUserAccount', err);
    }
  }

  /**
   * Immediately revokes a user's active tokens across all Cloud Run instances by
   * recording `revoked_after` in PostgreSQL and calling Firebase Admin `revokeRefreshTokens`.
   */
  public async revokeUserSessions(firebaseUser: VerifiedFirebasePrincipal): Promise<void> {
    try {
      const nowDate = new Date(this.now());
      await this.database
        .update(userAccounts)
        .set({ revokedAfter: nowDate, updatedAt: nowDate })
        .where(eq(userAccounts.firebaseUid, firebaseUser.uid));

      try {
        await adminAuth.revokeRefreshTokens(firebaseUser.uid);
      } catch {
        // Best-effort refresh token revocation; PostgreSQL revoked_after already enforces rejection
      }
    } catch (err) {
      sanitizeDbError('revokeUserSessions', err);
    }
  }

  public async getSignedInAccountProfile(
    firebaseUser: VerifiedFirebasePrincipal,
  ): Promise<SignedInAccountProfile> {
    try {
      const account = await this.syncFirebaseUserAccount(firebaseUser);
      const [membershipRows, agentRows] = await Promise.all([
        this.database
          .select()
          .from(projectMemberships)
          .where(eq(projectMemberships.accountId, account.id))
          .orderBy(desc(projectMemberships.updatedAt)),
        this.database
          .select()
          .from(personalAgents)
          .where(eq(personalAgents.accountId, account.id))
          .orderBy(desc(personalAgents.updatedAt)),
      ]);

      return {
        account,
        memberships: membershipRows.map((m) =>
          mapMembershipRow(m, { email: account.email, displayName: account.displayName }),
        ),
        personalAgents: agentRows.map(mapPersonalAgentRow),
      };
    } catch (err) {
      sanitizeDbError('getSignedInAccountProfile', err);
    }
  }

  private async ensurePersonalAgent(
    executor: QueryExecutor,
    account: UserAccountRecord,
    projectId: string,
  ): Promise<PersonalAgentRecord> {
    const nowDate = new Date(this.now());
    const agentId = `pagent_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const defaultAgentName = `${account.displayName.split(' ')[0]}'s Gemini Agent`;

    await executor
      .insert(personalAgents)
      .values({
        id: agentId,
        accountId: account.id,
        projectId,
        agentName: defaultAgentName,
        agentModel: 'gemini-3.8-flash',
        status: 'idle',
        lastSyncSeq: 0,
        privateContextJson: { conversations: [], notes: [], drafts: [] },
        createdAt: nowDate,
        updatedAt: nowDate,
      })
      .onConflictDoNothing({
        target: [personalAgents.accountId, personalAgents.projectId],
      });

    const [row] = await executor
      .select()
      .from(personalAgents)
      .where(and(eq(personalAgents.accountId, account.id), eq(personalAgents.projectId, projectId)))
      .limit(1);

    if (!row) {
      throw new SharedMindSecurityError('AGENT_PROVISION_FAILED', 'Could not provision Personal AI Agent.', 500);
    }
    return mapPersonalAgentRow(row);
  }

  private async ensureOrResolveMembership(
    executor: QueryExecutor,
    projectId: string,
    teamId: string,
    account: UserAccountRecord,
  ): Promise<{ membership: ProjectMembershipRecord; personalAgent: PersonalAgentRecord }> {
    const [existing] = await executor
      .select()
      .from(projectMemberships)
      .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.accountId, account.id)))
      .limit(1);

    if (existing) {
      if (existing.status === 'revoked') {
        throw new SharedMindSecurityError(
          'ACCESS_REVOKED',
          `Access for "${account.email}" has been revoked on project "${projectId}".`,
          403,
        );
      }

      const personalAgent = await this.ensurePersonalAgent(executor, account, projectId);
      if (existing.status === 'invited' || !existing.personalAgentId) {
        const nowDate = new Date(this.now());
        const [activated] = await executor
          .update(projectMemberships)
          .set({
            status: 'active',
            personalAgentId: personalAgent.id,
            updatedAt: nowDate,
          })
          .where(eq(projectMemberships.id, existing.id))
          .returning();
        return {
          membership: mapMembershipRow(activated ?? existing, {
            email: account.email,
            displayName: account.displayName,
          }),
          personalAgent,
        };
      }

      return {
        membership: mapMembershipRow(existing, {
          email: account.email,
          displayName: account.displayName,
        }),
        personalAgent,
      };
    }

    // Check if this project already has any memberships
    const existingProjectMembers = await executor
      .select({ id: projectMemberships.id, status: projectMemberships.status })
      .from(projectMemberships)
      .where(eq(projectMemberships.projectId, projectId))
      .limit(1);

    const isFirstProjectUser = existingProjectMembers.length === 0;
    const personalAgent = await this.ensurePersonalAgent(executor, account, projectId);
    const nowDate = new Date(this.now());
    const membershipId = `pmem_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    // First authenticated user initializes project ownership; subsequent authenticated
    // team members join cleanly as developer (or can be promoted/revoked by owner/lead).
    const assignedRole: TeamRole = isFirstProjectUser ? 'owner' : 'developer';

    const [created] = await executor
      .insert(projectMemberships)
      .values({
        id: membershipId,
        projectId,
        teamId,
        accountId: account.id,
        memberId: account.id,
        role: assignedRole,
        status: 'active',
        personalAgentId: personalAgent.id,
        createdAt: nowDate,
        updatedAt: nowDate,
      })
      .onConflictDoNothing({
        target: [projectMemberships.projectId, projectMemberships.accountId],
      })
      .returning();

    const row =
      created ??
      (
        await executor
          .select()
          .from(projectMemberships)
          .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.accountId, account.id)))
          .limit(1)
      )[0];

    if (!row || row.status === 'revoked') {
      throw new SharedMindSecurityError(
        'ACCESS_REVOKED',
        `Access for "${account.email}" is not active on project "${projectId}".`,
        403,
      );
    }

    return {
      membership: mapMembershipRow(row, { email: account.email, displayName: account.displayName }),
      personalAgent,
    };
  }

  private async resolveActor(
    executor: QueryExecutor,
    projectId: string,
    teamId: string,
    actor: CloudSqlActorInput,
    operation: 'read' | 'propose' | 'canonical_write' | 'admin',
  ): Promise<ResolvedCloudActor> {
    if (!actor.firebaseUser) {
      throw new SharedMindSecurityError(
        'AUTHENTICATION_REQUIRED',
        'Sign in with your individual account to perform Shared Project Mind updates.',
        401,
      );
    }

    const account = await this.syncFirebaseUserAccount(actor.firebaseUser, executor);
    const { membership, personalAgent } = await this.ensureOrResolveMembership(
      executor,
      projectId,
      teamId,
      account,
    );

    if (operation === 'admin' && !ADMIN_ROLES.has(membership.role)) {
      throw new SharedMindSecurityError(
        'RBAC_ADMIN_REQUIRED',
        `Only project owners or leads can manage team memberships (current role: "${membership.role}").`,
        403,
      );
    }

    if (operation === 'canonical_write' && !CANONICAL_WRITER_ROLES.has(membership.role)) {
      throw new SharedMindSecurityError(
        'RBAC_REVIEWER_READ_ONLY',
        `Role "${membership.role}" (${account.displayName}) cannot verify canonical Shared Project Mind entries or resolve conflicts.`,
        403,
      );
    }

    const actorType = actor.actorType ?? 'human';
    if (operation === 'canonical_write' && actorType === 'agent') {
      throw new SharedMindSecurityError(
        'AGENT_CANNOT_VERIFY_CANONICAL_MEMORY',
        'Personal AI Agents may submit proposals, but cannot approve canonical human decisions.',
        403,
      );
    }

    return {
      accountId: account.id,
      memberId: membership.memberId ?? account.id,
      displayName:
        actorType === 'agent'
          ? `${personalAgent.agentName} (${account.displayName})`
          : account.displayName,
      email: account.email,
      role: membership.role,
      actorType,
      agentId: actor.agentId ?? personalAgent.id,
      clientId: actor.clientId?.trim() || personalAgent.id,
      authenticated: true,
    };
  }

  /**
   * Atomically allocates the next monotonic per-project `seq` using `SELECT ... FOR UPDATE`
   * on `project_sequences`, eliminating race conditions across multiple Cloud Run instances.
   */
  private async allocateNextProjectSeq(tx: DbTransaction, projectId: string): Promise<number> {
    const nowDate = new Date(this.now());
    await tx
      .insert(projectSequences)
      .values({ projectId, lastSeq: 0, updatedAt: nowDate })
      .onConflictDoNothing({ target: projectSequences.projectId });

    const lockResult = await tx.execute(
      sql`SELECT last_seq FROM project_sequences WHERE project_id = ${projectId} FOR UPDATE`,
    );
    const currentSeq = Number(
      (lockResult.rows?.[0] as { last_seq?: number | string } | undefined)?.last_seq ?? 0,
    );
    const nextSeq = currentSeq + 1;

    await tx
      .update(projectSequences)
      .set({ lastSeq: nextSeq, updatedAt: nowDate })
      .where(eq(projectSequences.projectId, projectId));

    return nextSeq;
  }

  private async getCanonicalSeq(executor: QueryExecutor, projectId: string): Promise<number> {
    const [row] = await executor
      .select({ lastSeq: projectSequences.lastSeq })
      .from(projectSequences)
      .where(eq(projectSequences.projectId, projectId))
      .limit(1);
    return Number(row?.lastSeq ?? 0);
  }

  private async upsertSyncCursor(
    executor: QueryExecutor,
    params: {
      projectId: string;
      clientId: string;
      accountId: string | null;
      agentId: string | null;
      lastAckedSeq: number;
      offlineQueueCount: number;
      syncStatus: SharedMindSyncCursor['syncStatus'];
    },
  ): Promise<void> {
    const nowDate = new Date(this.now());
    await executor
      .insert(sharedMindSyncCursors)
      .values({
        projectId: params.projectId,
        clientId: params.clientId,
        accountId: params.accountId,
        agentId: params.agentId,
        lastAckedSeq: params.lastAckedSeq,
        offlineQueueCount: params.offlineQueueCount,
        syncStatus: params.syncStatus,
        updatedAt: nowDate,
      })
      .onConflictDoUpdate({
        target: [sharedMindSyncCursors.projectId, sharedMindSyncCursors.clientId],
        set: {
          accountId: params.accountId,
          agentId: params.agentId,
          lastAckedSeq: params.lastAckedSeq,
          offlineQueueCount: params.offlineQueueCount,
          syncStatus: params.syncStatus,
          updatedAt: nowDate,
        },
      });

    if (params.agentId) {
      await executor
        .update(personalAgents)
        .set({ lastSyncSeq: params.lastAckedSeq, updatedAt: nowDate })
        .where(eq(personalAgents.id, params.agentId));
    }
  }

  private async appendOrderedEventTx(
    tx: DbTransaction,
    params: {
      projectId: string;
      idempotencyKey: string;
      eventType: SharedMindEventType;
      entryId: string | null;
      actor: ResolvedCloudActor;
      sourceRef: string | null;
      payload: Record<string, unknown>;
    },
  ): Promise<{ event: SharedMindEventRecord; deduplicated: boolean }> {
    const [existing] = await tx
      .select()
      .from(sharedMindEvents)
      .where(
        and(
          eq(sharedMindEvents.projectId, params.projectId),
          eq(sharedMindEvents.idempotencyKey, params.idempotencyKey),
        ),
      )
      .limit(1);

    if (existing) {
      return { event: mapEventRow(existing), deduplicated: true };
    }

    const nextSeq = await this.allocateNextProjectSeq(tx, params.projectId);
    const eventId = `smev_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const nowDate = new Date(this.now());

    const [inserted] = await tx
      .insert(sharedMindEvents)
      .values({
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
        payloadJson: params.payload,
        createdAt: nowDate,
      })
      .returning();

    await this.upsertSyncCursor(tx, {
      projectId: params.projectId,
      clientId: params.actor.clientId,
      accountId: params.actor.accountId,
      agentId: params.actor.agentId,
      lastAckedSeq: nextSeq,
      offlineQueueCount: 0,
      syncStatus: 'synced',
    });

    return { event: mapEventRow(inserted), deduplicated: false };
  }

  private emitProjectMindChanged(event: SharedMindEventRecord): void {
    if (!this.onProjectMindChanged) return;
    try {
      this.onProjectMindChanged(event);
    } catch {
      // Fan-out errors must never interrupt durable commits
    }
  }

  public async getWorkspaceSnapshot(
    projectId: string,
    actor: CloudSqlActorInput = {},
  ): Promise<SharedMindWorkspaceSnapshot> {
    try {
      const teamId = `team_${projectId}`;

      // If signed in, synchronize user account and ensure active membership + Personal Agent
      let currentUser: SharedMindWorkspaceSnapshot['currentUser'] = {
        authenticated: false,
        accountId: null,
        email: null,
        displayName: null,
        role: null,
        membershipStatus: null,
        canPropose: false,
        canVerifyCanonical: false,
        canManageMembers: false,
      };
      if (actor.firebaseUser) {
        const resolved = await this.database.transaction(async (tx) => {
          const account = await this.syncFirebaseUserAccount(actor.firebaseUser!, tx);
          const { membership } = await this.ensureOrResolveMembership(tx, projectId, teamId, account);
          return { account, membership };
        });
        const isActive = resolved.membership.status === 'active';
        currentUser = {
          authenticated: true,
          accountId: resolved.account.id,
          email: resolved.account.email,
          displayName: resolved.account.displayName,
          role: resolved.membership.role,
          membershipStatus: resolved.membership.status,
          canPropose: isActive,
          canVerifyCanonical: isActive && CANONICAL_WRITER_ROLES.has(resolved.membership.role),
          canManageMembers: isActive && ADMIN_ROLES.has(resolved.membership.role),
        };
      }

      const [
        canonicalSeq,
        entryRows,
        eventRows,
        cursorRows,
        conflictRows,
        checkpointRows,
        agentJoinRows,
      ] = await Promise.all([
        this.getCanonicalSeq(this.database, projectId),
        this.database
          .select()
          .from(sharedMindEntries)
          .where(eq(sharedMindEntries.projectId, projectId))
          .orderBy(desc(sharedMindEntries.updatedAt))
          .limit(200),
        this.database
          .select()
          .from(sharedMindEvents)
          .where(eq(sharedMindEvents.projectId, projectId))
          .orderBy(desc(sharedMindEvents.seq))
          .limit(60),
        this.database
          .select()
          .from(sharedMindSyncCursors)
          .where(eq(sharedMindSyncCursors.projectId, projectId))
          .orderBy(desc(sharedMindSyncCursors.updatedAt))
          .limit(50),
        this.database
          .select()
          .from(sharedMindConflicts)
          .where(eq(sharedMindConflicts.projectId, projectId))
          .orderBy(desc(sharedMindConflicts.createdAt))
          .limit(50),
        this.database
          .select()
          .from(sharedMindCheckpoints)
          .where(eq(sharedMindCheckpoints.projectId, projectId))
          .orderBy(desc(sharedMindCheckpoints.createdAt))
          .limit(20),
        this.database
          .select({
            agentId: personalAgents.id,
            agentName: personalAgents.agentName,
            agentStatus: personalAgents.status,
            lastSyncSeq: personalAgents.lastSyncSeq,
            memberName: userAccounts.displayName,
            role: projectMemberships.role,
            membershipStatus: projectMemberships.status,
          })
          .from(projectMemberships)
          .innerJoin(userAccounts, eq(projectMemberships.accountId, userAccounts.id))
          .innerJoin(
            personalAgents,
            and(
              eq(personalAgents.accountId, projectMemberships.accountId),
              eq(personalAgents.projectId, projectMemberships.projectId),
            ),
          )
          .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.status, 'active'))),
      ]);

      const entries = entryRows.map(mapEntryRow);
      const recentEvents = eventRows.map(mapEventRow);
      const cursors = cursorRows.map(mapCursorRow);
      const conflicts = conflictRows.map(mapConflictRow);
      const checkpoints = checkpointRows.map(mapCheckpointRow);

      const connectedAgents = agentJoinRows.map((row) => {
        const acked = Number(row.lastSyncSeq ?? 0);
        return {
          agentId: row.agentId,
          agentName: row.agentName,
          memberName: row.memberName,
          role: row.role as TeamRole,
          status: row.agentStatus,
          lastAckedSeq: acked,
          behindBy: Math.max(0, canonicalSeq - acked),
        };
      });

      return {
        projectId,
        teamId: entries[0]?.teamId ?? teamId,
        canonicalSeq,
        lastSyncedAt: recentEvents[0]?.createdAt ?? null,
        authStatus: this.getAuthConfigurationStatus(),
        currentUser,
        entries,
        recentEvents,
        cursors,
        conflicts,
        checkpoints,
        connectedAgents,
        sourceOfTruthHierarchy: SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY,
      };
    } catch (err) {
      sanitizeDbError('getWorkspaceSnapshot', err);
    }
  }

  public async proposeOrPublishEntry(input: {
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
    actor: CloudSqlActorInput;
  }): Promise<{
    entry: SharedMindEntry;
    event: SharedMindEventRecord;
    deduplicated: boolean;
  }> {
    assertNoSecretLeakInSharedMind([
      { name: 'title', value: input.title },
      { name: 'content', value: input.content },
    ]);

    try {
      const teamId = input.teamId?.trim() || `team_${input.projectId}`;
      const wantsCanonicalPublish =
        Boolean(input.publishAsCanonical) && input.actor.actorType !== 'agent';
      const idempotencyKey =
        input.idempotencyKey?.trim() || `propose_${crypto.randomUUID().replace(/-/g, '')}`;

      const result = await this.database.transaction(async (tx) => {
        const actor = await this.resolveActor(
          tx,
          input.projectId,
          teamId,
          input.actor,
          wantsCanonicalPublish ? 'canonical_write' : 'propose',
        );

        const [dupEvent] = await tx
          .select()
          .from(sharedMindEvents)
          .where(
            and(
              eq(sharedMindEvents.projectId, input.projectId),
              eq(sharedMindEvents.idempotencyKey, idempotencyKey),
            ),
          )
          .limit(1);

        if (dupEvent?.entryId) {
          const [existingEntry] = await tx
            .select()
            .from(sharedMindEntries)
            .where(eq(sharedMindEntries.entryId, dupEvent.entryId))
            .limit(1);
          if (existingEntry) {
            return {
              entry: mapEntryRow(existingEntry),
              event: mapEventRow(dupEvent),
              deduplicated: true,
            };
          }
        }

        const nowDate = new Date(this.now());
        const entryId = `sment_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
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

        const [insertedEntry] = await tx
          .insert(sharedMindEntries)
          .values({
            entryId,
            projectId: input.projectId,
            teamId,
            category: input.category,
            title: input.title.trim(),
            content: input.content.trim(),
            sourceRefsJson: sourceRefs,
            sourceCommit: input.sourceCommit ?? null,
            sourceFileHashesJson: sourceFileHashes,
            authorAccountId: actor.accountId,
            authorMemberId: actor.memberId,
            authorName: actor.displayName,
            authorType: actor.actorType === 'agent' ? 'agent' : 'human',
            knowledgeKind,
            verificationStatus,
            visibilityScope: 'shared_project',
            version: 1,
            supersedesEntryId: null,
            staleFlag: false,
            staleReason: null,
            verifiedByAccountId: isVerifiedNow ? actor.accountId : null,
            verifiedByName: isVerifiedNow ? actor.displayName : null,
            verifiedAt: isVerifiedNow ? nowDate : null,
            createdAt: nowDate,
            updatedAt: nowDate,
          })
          .returning();

        const { event, deduplicated } = await this.appendOrderedEventTx(tx, {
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

        return { entry: mapEntryRow(insertedEntry), event, deduplicated };
      });

      if (!result.deduplicated) {
        this.emitProjectMindChanged(result.event);
      }
      return result;
    } catch (err) {
      sanitizeDbError('proposeOrPublishEntry', err);
    }
  }

  public async verifyOrRejectEntry(input: {
    projectId: string;
    entryId: string;
    decision: 'verify' | 'reject';
    note?: string;
    actor: CloudSqlActorInput;
  }): Promise<{
    entry: SharedMindEntry;
    event: SharedMindEventRecord;
  }> {
    try {
      const teamId = `team_${input.projectId}`;
      const result = await this.database.transaction(async (tx) => {
        const actor = await this.resolveActor(
          tx,
          input.projectId,
          teamId,
          { ...input.actor, actorType: 'human' },
          'canonical_write',
        );

        const [existing] = await tx
          .select()
          .from(sharedMindEntries)
          .where(
            and(
              eq(sharedMindEntries.entryId, input.entryId),
              eq(sharedMindEntries.projectId, input.projectId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new SharedMindSecurityError('ENTRY_NOT_FOUND', `Shared Mind entry "${input.entryId}" not found.`, 404);
        }

        const nowDate = new Date(this.now());
        const nextVersion = existing.version + 1;
        const nextStatus: SharedMindVerificationStatus = input.decision === 'verify' ? 'verified' : 'rejected';
        const nextKind: SharedMindKnowledgeKind =
          input.decision === 'verify'
            ? 'human_approved_decision'
            : (existing.knowledgeKind as SharedMindKnowledgeKind);

        const [updated] = await tx
          .update(sharedMindEntries)
          .set({
            verificationStatus: nextStatus,
            knowledgeKind: nextKind,
            version: nextVersion,
            verifiedByAccountId: actor.accountId,
            verifiedByName: actor.displayName,
            verifiedAt: nowDate,
            updatedAt: nowDate,
          })
          .where(
            and(
              eq(sharedMindEntries.entryId, input.entryId),
              eq(sharedMindEntries.projectId, input.projectId),
              eq(sharedMindEntries.version, existing.version),
            ),
          )
          .returning();

        if (!updated) {
          throw new SharedMindSecurityError(
            'CONCURRENT_MODIFICATION',
            'Entry was modified concurrently by another team member. Refresh and try again.',
            409,
          );
        }

        const { event } = await this.appendOrderedEventTx(tx, {
          projectId: input.projectId,
          idempotencyKey: `verify_${input.entryId}_v${nextVersion}_${input.decision}`,
          eventType: input.decision === 'verify' ? 'knowledge_verified' : 'knowledge_rejected',
          entryId: input.entryId,
          actor,
          sourceRef: (existing.sourceRefsJson ?? [])[0]?.ref ?? null,
          payload: {
            decision: input.decision,
            version: nextVersion,
            note: input.note?.trim() ?? null,
          },
        });

        return { entry: mapEntryRow(updated), event };
      });

      this.emitProjectMindChanged(result.event);
      return result;
    } catch (err) {
      sanitizeDbError('verifyOrRejectEntry', err);
    }
  }

  /**
   * Optimistic version-checked update inside a single PostgreSQL transaction:
   * `WHERE entry_id = ? AND project_id = ? AND version = ?`.
   * If `baseVersion < current.version` or concurrent update occurred, opens a conflict
   * record instead of silently overwriting!
   */
  public async updateEntryWithVersionCheck(input: {
    projectId: string;
    entryId: string;
    baseVersion: number;
    title: string;
    content: string;
    sourceRefs?: SharedMindSourceRef[];
    sourceCommit?: string | null;
    sourceFileHashes?: Record<string, string>;
    idempotencyKey?: string;
    actor: CloudSqlActorInput;
  }): Promise<{
    conflicted: boolean;
    entry: SharedMindEntry;
    conflict: SharedMindConflictRecord | null;
    event: SharedMindEventRecord;
  }> {
    assertNoSecretLeakInSharedMind([
      { name: 'title', value: input.title },
      { name: 'content', value: input.content },
    ]);

    try {
      const teamId = `team_${input.projectId}`;
      const idempotencyKey =
        input.idempotencyKey?.trim() || `upd_${input.entryId}_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;

      const result = await this.database.transaction(async (tx) => {
        const actor = await this.resolveActor(tx, input.projectId, teamId, input.actor, 'propose');

        const [existing] = await tx
          .select()
          .from(sharedMindEntries)
          .where(
            and(
              eq(sharedMindEntries.entryId, input.entryId),
              eq(sharedMindEntries.projectId, input.projectId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new SharedMindSecurityError('ENTRY_NOT_FOUND', `Shared Mind entry "${input.entryId}" not found.`, 404);
        }

        const nowDate = new Date(this.now());

        const createConflict = async (serverVersion: number) => {
          const conflictId = `smcf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
          const [conflictRow] = await tx
            .insert(sharedMindConflicts)
            .values({
              id: conflictId,
              projectId: input.projectId,
              entryId: existing.entryId,
              baseVersion: input.baseVersion,
              serverVersion,
              incomingTitle: input.title.trim(),
              incomingContent: input.content.trim(),
              incomingSourceRefsJson: input.sourceRefs ?? [],
              submittedByAccountId: actor.accountId,
              submittedByName: actor.displayName,
              submittedByAgentId: actor.agentId,
              status: 'open',
              createdAt: nowDate,
            })
            .returning();

          const { event } = await this.appendOrderedEventTx(tx, {
            projectId: input.projectId,
            idempotencyKey,
            eventType: 'conflict_detected',
            entryId: existing.entryId,
            actor,
            sourceRef: (existing.sourceRefsJson ?? [])[0]?.ref ?? null,
            payload: {
              conflictId,
              baseVersion: input.baseVersion,
              serverVersion,
            },
          });

          await this.upsertSyncCursor(tx, {
            projectId: input.projectId,
            clientId: actor.clientId,
            accountId: actor.accountId,
            agentId: actor.agentId,
            lastAckedSeq: event.seq,
            offlineQueueCount: 0,
            syncStatus: 'conflict',
          });

          return {
            conflicted: true,
            entry: mapEntryRow(existing),
            conflict: mapConflictRow(conflictRow),
            event,
          };
        };

        if (input.baseVersion < existing.version) {
          return createConflict(existing.version);
        }

        const nextVersion = existing.version + 1;
        const nextVerification: SharedMindVerificationStatus =
          actor.actorType === 'human' &&
          CANONICAL_WRITER_ROLES.has(actor.role) &&
          existing.verificationStatus === 'verified'
            ? 'verified'
            : 'proposed';

        const [updated] = await tx
          .update(sharedMindEntries)
          .set({
            title: input.title.trim(),
            content: input.content.trim(),
            sourceRefsJson: input.sourceRefs ?? existing.sourceRefsJson,
            sourceCommit: input.sourceCommit ?? existing.sourceCommit,
            sourceFileHashesJson: input.sourceFileHashes ?? existing.sourceFileHashesJson,
            verificationStatus: nextVerification,
            version: nextVersion,
            staleFlag: false,
            staleReason: null,
            updatedAt: nowDate,
          })
          .where(
            and(
              eq(sharedMindEntries.entryId, existing.entryId),
              eq(sharedMindEntries.projectId, input.projectId),
              eq(sharedMindEntries.version, input.baseVersion),
            ),
          )
          .returning();

        if (!updated) {
          const [latest] = await tx
            .select()
            .from(sharedMindEntries)
            .where(eq(sharedMindEntries.entryId, existing.entryId))
            .limit(1);
          return createConflict(latest?.version ?? existing.version);
        }

        const { event } = await this.appendOrderedEventTx(tx, {
          projectId: input.projectId,
          idempotencyKey,
          eventType: 'knowledge_updated',
          entryId: existing.entryId,
          actor,
          sourceRef: (input.sourceRefs ?? (existing.sourceRefsJson as SharedMindSourceRef[]))[0]?.ref ?? null,
          payload: {
            previousVersion: existing.version,
            newVersion: nextVersion,
          },
        });

        return {
          conflicted: false,
          entry: mapEntryRow(updated),
          conflict: null,
          event,
        };
      });

      this.emitProjectMindChanged(result.event);
      return result;
    } catch (err) {
      sanitizeDbError('updateEntryWithVersionCheck', err);
    }
  }

  public async resolveConflict(input: {
    projectId: string;
    conflictId: string;
    resolution: 'keep_server' | 'accept_incoming' | 'merged';
    mergedTitle?: string;
    mergedContent?: string;
    resolutionNote?: string;
    actor: CloudSqlActorInput;
  }): Promise<{
    conflict: SharedMindConflictRecord;
    entry: SharedMindEntry;
    event: SharedMindEventRecord;
  }> {
    try {
      const teamId = `team_${input.projectId}`;
      const result = await this.database.transaction(async (tx) => {
        const actor = await this.resolveActor(
          tx,
          input.projectId,
          teamId,
          { ...input.actor, actorType: 'human' },
          'canonical_write',
        );

        const [conflict] = await tx
          .select()
          .from(sharedMindConflicts)
          .where(
            and(
              eq(sharedMindConflicts.id, input.conflictId),
              eq(sharedMindConflicts.projectId, input.projectId),
            ),
          )
          .limit(1);

        if (!conflict) {
          throw new SharedMindSecurityError('CONFLICT_NOT_FOUND', `Conflict "${input.conflictId}" not found.`, 404);
        }
        if (conflict.status !== 'open') {
          throw new SharedMindSecurityError(
            'CONFLICT_ALREADY_RESOLVED',
            `Conflict "${input.conflictId}" is already resolved.`,
            409,
          );
        }

        const [existing] = await tx
          .select()
          .from(sharedMindEntries)
          .where(eq(sharedMindEntries.entryId, conflict.entryId))
          .limit(1);

        if (!existing) {
          throw new SharedMindSecurityError('ENTRY_NOT_FOUND', `Entry "${conflict.entryId}" not found.`, 404);
        }

        let statusDb: SharedMindConflictRecord['status'];
        let nextTitle = existing.title;
        let nextContent = existing.content;
        let nextRefs = (existing.sourceRefsJson ?? []) as SharedMindSourceRef[];
        const incomingRefs = (conflict.incomingSourceRefsJson ?? []) as SharedMindSourceRef[];

        if (input.resolution === 'keep_server') {
          statusDb = 'resolved_keep_server';
        } else if (input.resolution === 'accept_incoming') {
          statusDb = 'resolved_accept_incoming';
          nextTitle = conflict.incomingTitle;
          nextContent = conflict.incomingContent;
          nextRefs = incomingRefs.length > 0 ? incomingRefs : nextRefs;
        } else {
          statusDb = 'resolved_merged';
          nextTitle = input.mergedTitle?.trim() || existing.title;
          nextContent = input.mergedContent?.trim() || `${existing.content}\n\n---\n${conflict.incomingContent}`;
          assertNoSecretLeakInSharedMind([
            { name: 'mergedTitle', value: nextTitle },
            { name: 'mergedContent', value: nextContent },
          ]);
        }

        const nowDate = new Date(this.now());
        const nextVersion = existing.version + 1;

        const [updatedEntry] = await tx
          .update(sharedMindEntries)
          .set({
            title: nextTitle,
            content: nextContent,
            sourceRefsJson: nextRefs,
            version: nextVersion,
            verificationStatus: 'verified',
            knowledgeKind: 'human_approved_decision',
            verifiedByAccountId: actor.accountId,
            verifiedByName: actor.displayName,
            verifiedAt: nowDate,
            updatedAt: nowDate,
          })
          .where(eq(sharedMindEntries.entryId, existing.entryId))
          .returning();

        const [updatedConflict] = await tx
          .update(sharedMindConflicts)
          .set({
            status: statusDb,
            resolutionNote: input.resolutionNote?.trim() ?? null,
            resolvedByAccountId: actor.accountId,
            resolvedAt: nowDate,
          })
          .where(eq(sharedMindConflicts.id, conflict.id))
          .returning();

        const { event } = await this.appendOrderedEventTx(tx, {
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
          conflict: mapConflictRow(updatedConflict),
          entry: mapEntryRow(updatedEntry),
          event,
        };
      });

      this.emitProjectMindChanged(result.event);
      return result;
    } catch (err) {
      sanitizeDbError('resolveConflict', err);
    }
  }

  public async getSyncDelta(params: {
    projectId: string;
    sinceSeq: number;
    actor: CloudSqlActorInput;
  }): Promise<{
    projectId: string;
    canonicalSeq: number;
    events: SharedMindEventRecord[];
    entries: SharedMindEntry[];
    openConflicts: SharedMindConflictRecord[];
  }> {
    try {
      const teamId = `team_${params.projectId}`;
      let resolvedActor: ResolvedCloudActor | null = null;
      if (params.actor.firebaseUser) {
        resolvedActor = await this.resolveActor(
          this.database,
          params.projectId,
          teamId,
          params.actor,
          'read',
        );
      }

      const safeSince = Math.max(0, Math.floor(params.sinceSeq));
      const [canonicalSeq, eventRows, openConflictRows] = await Promise.all([
        this.getCanonicalSeq(this.database, params.projectId),
        this.database
          .select()
          .from(sharedMindEvents)
          .where(and(eq(sharedMindEvents.projectId, params.projectId), gt(sharedMindEvents.seq, safeSince)))
          .orderBy(sharedMindEvents.seq)
          .limit(200),
        this.database
          .select()
          .from(sharedMindConflicts)
          .where(and(eq(sharedMindConflicts.projectId, params.projectId), eq(sharedMindConflicts.status, 'open')))
          .orderBy(desc(sharedMindConflicts.createdAt)),
      ]);

      const events = eventRows.map(mapEventRow);
      const affectedEntryIds = Array.from(
        new Set(events.map((e) => e.entryId).filter((id): id is string => Boolean(id))),
      );

      let entries: SharedMindEntry[] = [];
      if (affectedEntryIds.length > 0) {
        const allEntries = await this.database
          .select()
          .from(sharedMindEntries)
          .where(eq(sharedMindEntries.projectId, params.projectId));
        const affectedSet = new Set(affectedEntryIds);
        entries = allEntries.filter((e) => affectedSet.has(e.entryId)).map(mapEntryRow);
      }

      const openConflicts = openConflictRows.map(mapConflictRow);

      if (resolvedActor) {
        await this.upsertSyncCursor(this.database, {
          projectId: params.projectId,
          clientId: resolvedActor.clientId,
          accountId: resolvedActor.accountId,
          agentId: resolvedActor.agentId,
          lastAckedSeq: canonicalSeq,
          offlineQueueCount: 0,
          syncStatus: openConflicts.length > 0 ? 'conflict' : 'synced',
        });
      }

      return {
        projectId: params.projectId,
        canonicalSeq,
        events,
        entries,
        openConflicts,
      };
    } catch (err) {
      sanitizeDbError('getSyncDelta', err);
    }
  }

  public async reconcileOfflineQueue(params: {
    projectId: string;
    lastAckedSeq: number;
    queuedOperations: SharedMindOfflineQueuedOperation[];
    actor: CloudSqlActorInput;
  }): Promise<SharedMindReconcileResult> {
    try {
      const teamId = `team_${params.projectId}`;
      const actor = await this.resolveActor(this.database, params.projectId, teamId, params.actor, 'propose');

      const missedRows = await this.database
        .select()
        .from(sharedMindEvents)
        .where(
          and(
            eq(sharedMindEvents.projectId, params.projectId),
            gt(sharedMindEvents.seq, Math.max(0, Math.floor(params.lastAckedSeq))),
          ),
        )
        .orderBy(sharedMindEvents.seq)
        .limit(200);
      const missedServerEvents = missedRows.map(mapEventRow);

      let appliedCount = 0;
      let deduplicatedCount = 0;
      const conflictsCreated: SharedMindConflictRecord[] = [];

      for (const op of params.queuedOperations) {
        if (op.operation === 'update_entry' && op.entryId) {
          const res = await this.updateEntryWithVersionCheck({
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
        } else {
          const res = await this.proposeOrPublishEntry({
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

      const newCanonicalSeq = await this.getCanonicalSeq(this.database, params.projectId);
      const syncStatus: 'synced' | 'conflict' = conflictsCreated.length > 0 ? 'conflict' : 'synced';
      await this.upsertSyncCursor(this.database, {
        projectId: params.projectId,
        clientId: actor.clientId,
        accountId: actor.accountId,
        agentId: actor.agentId,
        lastAckedSeq: newCanonicalSeq,
        offlineQueueCount: 0,
        syncStatus,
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
    } catch (err) {
      sanitizeDbError('reconcileOfflineQueue', err);
    }
  }

  public async runEndOfDaySync(input: {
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
    actor: CloudSqlActorInput;
  }): Promise<{
    checkpoint: SharedMindCheckpointRecord;
    event: SharedMindEventRecord;
  }> {
    assertNoSecretLeakInSharedMind([
      { name: 'summary', value: input.summary },
      ...(input.completedWork ?? []).map((v, i) => ({ name: `completedWork[${i}]`, value: v })),
      ...(input.blockers ?? []).map((v, i) => ({ name: `blockers[${i}]`, value: v })),
    ]);

    try {
      const teamId = input.teamId?.trim() || `team_${input.projectId}`;
      const result = await this.database.transaction(async (tx) => {
        const actor = await this.resolveActor(
          tx,
          input.projectId,
          teamId,
          { ...input.actor, actorType: 'human' },
          'propose',
        );

        const [canonicalSeq, entryRows, memberRows] = await Promise.all([
          this.getCanonicalSeq(tx, input.projectId),
          tx
            .select()
            .from(sharedMindEntries)
            .where(eq(sharedMindEntries.projectId, input.projectId))
            .orderBy(desc(sharedMindEntries.updatedAt))
            .limit(100),
          tx
            .select({
              memberName: userAccounts.displayName,
              agentName: personalAgents.agentName,
            })
            .from(projectMemberships)
            .innerJoin(userAccounts, eq(projectMemberships.accountId, userAccounts.id))
            .innerJoin(
              personalAgents,
              and(
                eq(personalAgents.accountId, projectMemberships.accountId),
                eq(personalAgents.projectId, projectMemberships.projectId),
              ),
            )
            .where(and(eq(projectMemberships.projectId, input.projectId), eq(projectMemberships.status, 'active'))),
        ]);

        const entries = entryRows.map(mapEntryRow);
        const decisions = entries
          .filter((e) => e.verificationStatus === 'verified' && e.knowledgeKind === 'human_approved_decision')
          .slice(0, 15)
          .map((e) => ({ entryId: e.entryId, title: e.title, verifiedBy: e.verifiedByName }));

        const nextHandoff = {
          recommendedNextSteps: input.recommendedNextSteps ?? [],
          mustNotChange: input.mustNotChange ?? [],
          unresolvedQuestions: input.unresolvedQuestions ?? [],
          activeOwners: memberRows.map((m) => ({
            memberName: m.memberName,
            agentName: m.agentName,
            activeTask: 'Ready for handoff',
          })),
        };

        const checkpointId = `smcp_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const checkpointType = input.checkpointType ?? 'eod_handoff';
        const nowDate = new Date(this.now());

        const [insertedCheckpoint] = await tx
          .insert(sharedMindCheckpoints)
          .values({
            id: checkpointId,
            projectId: input.projectId,
            teamId,
            checkpointType,
            canonicalSeq,
            summary: input.summary.trim(),
            completedWorkJson: input.completedWork ?? [],
            incompleteWorkJson: input.incompleteWork ?? [],
            blockersJson: input.blockers ?? [],
            decisionsJson: decisions,
            nextHandoffJson: nextHandoff,
            entriesSnapshotJson: entries
              .filter((e) => e.verificationStatus === 'verified')
              .slice(0, 60) as unknown as Array<Record<string, unknown>>,
            createdByAccountId: actor.accountId,
            createdByName: actor.displayName,
            createdAt: nowDate,
          })
          .returning();

        const { event } = await this.appendOrderedEventTx(tx, {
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

        return { checkpoint: mapCheckpointRow(insertedCheckpoint), event };
      });

      this.emitProjectMindChanged(result.event);
      return result;
    } catch (err) {
      sanitizeDbError('runEndOfDaySync', err);
    }
  }

  public async retrieveRelevantContextForAgent(input: {
    projectId: string;
    query?: string;
    categories?: SharedMindCategory[];
    tokenBudget?: number;
    includeProposed?: boolean;
    actor?: CloudSqlActorInput;
  }): Promise<SharedMindRetrievedContext> {
    try {
      const teamId = `team_${input.projectId}`;
      if (input.actor?.firebaseUser) {
        await this.resolveActor(this.database, input.projectId, teamId, input.actor, 'read');
      }

      const [canonicalSeq, entryRows, openConflicts, latestCheckpoints] = await Promise.all([
        this.getCanonicalSeq(this.database, input.projectId),
        this.database
          .select()
          .from(sharedMindEntries)
          .where(eq(sharedMindEntries.projectId, input.projectId))
          .orderBy(desc(sharedMindEntries.updatedAt))
          .limit(200),
        this.database
          .select()
          .from(sharedMindConflicts)
          .where(and(eq(sharedMindConflicts.projectId, input.projectId), eq(sharedMindConflicts.status, 'open'))),
        this.database
          .select()
          .from(sharedMindCheckpoints)
          .where(eq(sharedMindCheckpoints.projectId, input.projectId))
          .orderBy(desc(sharedMindCheckpoints.createdAt))
          .limit(1),
      ]);

      const budget = Math.max(200, Math.min(8000, Math.floor(input.tokenBudget ?? 1800)));
      const includeProposed = input.includeProposed ?? true;
      const categorySet = input.categories?.length ? new Set(input.categories) : null;
      const queryTokens = (input.query ?? '')
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter((t) => t.length >= 2);

      const candidates = entryRows
        .map(mapEntryRow)
        .filter((entry) => {
          if (entry.verificationStatus === 'rejected' || entry.verificationStatus === 'superseded') return false;
          if (!includeProposed && entry.verificationStatus !== 'verified') return false;
          if (categorySet && !categorySet.has(entry.category)) return false;
          return true;
        })
        .map((entry) => {
          let score = entry.verificationStatus === 'verified' ? 40 : 12;
          if (entry.knowledgeKind === 'human_approved_decision') score += 15;
          if (entry.staleFlag) score -= 20;
          const haystack = `${entry.title} ${entry.content} ${entry.category} ${entry.sourceRefs.map((r) => r.ref).join(' ')}`.toLowerCase();
          for (const tok of queryTokens) {
            if (haystack.includes(tok)) score += 25;
          }
          return { entry, score };
        })
        .sort((a, b) => b.score - a.score);

      const selectedEntries: SharedMindEntry[] = [];
      const staleWarnings: Array<{ entryId: string; title: string; reason: string }> = [];
      let estimatedTokens = 90;

      for (const { entry } of candidates) {
        const chunkText = `[${entry.category}] (${entry.verificationStatus}/${entry.knowledgeKind} v${entry.version}) ${entry.title}: ${entry.content}`;
        const chunkTokens = estimateTokens(chunkText);
        if (estimatedTokens + chunkTokens > budget && selectedEntries.length > 0) continue;
        selectedEntries.push(entry);
        estimatedTokens += chunkTokens;
        if (entry.staleFlag) {
          staleWarnings.push({
            entryId: entry.entryId,
            title: entry.title,
            reason: entry.staleReason ?? 'Linked source files changed since entry was recorded.',
          });
        }
      }

      const latestHandoff = latestCheckpoints[0] ? mapCheckpointRow(latestCheckpoints[0]) : null;
      const lines: string[] = [
        `Shared Project Mind Context (project=${input.projectId}, canonicalSeq=#${canonicalSeq})`,
        `AUTHORITY: ${SHARED_MIND_AUTHORITY_NOTICE} (Informational context only; verify against live repository files.)`,
      ];
      if (latestHandoff) {
        lines.push(`Latest Handoff (#${latestHandoff.canonicalSeq}): ${latestHandoff.summary}`);
      }
      for (const e of selectedEntries) {
        const refs = e.sourceRefs.map((r) => `${r.kind}:${r.ref}`).join(', ');
        lines.push(
          `- [${e.category}] ${e.title} (${e.verificationStatus}, v${e.version}${e.staleFlag ? ', STALE' : ''})${refs ? ` [refs: ${refs}]` : ''}: ${e.content}`,
        );
      }

      return {
        projectId: input.projectId,
        canonicalSeq,
        authorityNotice: SHARED_MIND_AUTHORITY_NOTICE,
        sourceOfTruthHierarchy: SHARED_MIND_SOURCE_OF_TRUTH_HIERARCHY,
        tokenBudget: budget,
        estimatedTokens,
        selectedEntries,
        staleWarnings,
        openConflictsCount: openConflicts.length,
        latestHandoff,
        summaryText: lines.join('\n'),
      };
    } catch (err) {
      sanitizeDbError('retrieveRelevantContextForAgent', err);
    }
  }

  public async listProjectMemberships(projectId: string): Promise<ProjectMembershipRecord[]> {
    try {
      const rows = await this.database
        .select({
          membership: projectMemberships,
          email: userAccounts.email,
          displayName: userAccounts.displayName,
        })
        .from(projectMemberships)
        .innerJoin(userAccounts, eq(projectMemberships.accountId, userAccounts.id))
        .where(eq(projectMemberships.projectId, projectId))
        .orderBy(desc(projectMemberships.updatedAt));

      return rows.map((r) =>
        mapMembershipRow(r.membership, { email: r.email, displayName: r.displayName }),
      );
    } catch (err) {
      sanitizeDbError('listProjectMemberships', err);
    }
  }

  public async updateOrRevokeMembership(input: {
    projectId: string;
    targetAccountId: string;
    role?: TeamRole;
    revoke?: boolean;
    actor: CloudSqlActorInput;
  }): Promise<{ membership: ProjectMembershipRecord; event: SharedMindEventRecord | null }> {
    try {
      const teamId = `team_${input.projectId}`;
      const result = await this.database.transaction(async (tx) => {
        const actor = await this.resolveActor(
          tx,
          input.projectId,
          teamId,
          { ...input.actor, actorType: 'human' },
          'admin',
        );

        const [existing] = await tx
          .select()
          .from(projectMemberships)
          .where(
            and(
              eq(projectMemberships.projectId, input.projectId),
              eq(projectMemberships.accountId, input.targetAccountId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new SharedMindSecurityError('MEMBERSHIP_NOT_FOUND', 'Project membership not found.', 404);
        }

        const nowDate = new Date(this.now());

        if (input.revoke) {
          const [revoked] = await tx
            .update(projectMemberships)
            .set({ status: 'revoked', revokedAt: nowDate, updatedAt: nowDate })
            .where(eq(projectMemberships.id, existing.id))
            .returning();

          await tx
            .update(personalAgents)
            .set({ status: 'disabled', updatedAt: nowDate })
            .where(
              and(
                eq(personalAgents.accountId, input.targetAccountId),
                eq(personalAgents.projectId, input.projectId),
              ),
            );

          const { event } = await this.appendOrderedEventTx(tx, {
            projectId: input.projectId,
            idempotencyKey: `revoke_${input.targetAccountId}_${nowDate.getTime()}`,
            eventType: 'member_access_revoked',
            entryId: null,
            actor,
            sourceRef: input.targetAccountId,
            payload: { revokedAccountId: input.targetAccountId },
          });

          return { membership: mapMembershipRow(revoked), event };
        }

        const nextRole = input.role ?? (existing.role as TeamRole);
        const [updated] = await tx
          .update(projectMemberships)
          .set({ role: nextRole, updatedAt: nowDate })
          .where(eq(projectMemberships.id, existing.id))
          .returning();

        return { membership: mapMembershipRow(updated), event: null };
      });

      if (result.event) {
        this.emitProjectMindChanged(result.event);
      }
      return result;
    } catch (err) {
      sanitizeDbError('updateOrRevokeMembership', err);
    }
  }

  /**
   * Strict per-account Personal AI Agent private workspace boundary:
   * Only the owning authenticated user can read or append to their own private turns.
   */
  public async getPersonalAgentPrivateContext(
    projectId: string,
    firebaseUser: VerifiedFirebasePrincipal,
  ): Promise<{ personalAgent: PersonalAgentRecord; privateContext: PrivateMemberContextPayload }> {
    try {
      const teamId = `team_${projectId}`;
      const account = await this.syncFirebaseUserAccount(firebaseUser);
      const { personalAgent } = await this.ensureOrResolveMembership(this.database, projectId, teamId, account);

      const [row] = await this.database
        .select()
        .from(personalAgents)
        .where(and(eq(personalAgents.id, personalAgent.id), eq(personalAgents.accountId, account.id)))
        .limit(1);

      const raw = row?.privateContextJson ?? { conversations: [], notes: [], drafts: [] };
      const privateContext: PrivateMemberContextPayload = {
        conversations: raw.conversations ?? [],
        notes: (raw.notes ?? []).map((n) => ({
          id: n.id,
          title: 'Note',
          content: n.text,
          createdAt: n.createdAt,
        })),
        drafts: raw.drafts ?? [],
      };
      return { personalAgent, privateContext };
    } catch (err) {
      sanitizeDbError('getPersonalAgentPrivateContext', err);
    }
  }

  public async appendPersonalAgentPrivateTurn(input: {
    projectId: string;
    firebaseUser: VerifiedFirebasePrincipal;
    prompt: string;
    response: string;
  }): Promise<{ personalAgent: PersonalAgentRecord; privateContext: PrivateMemberContextPayload }> {
    try {
      const teamId = `team_${input.projectId}`;
      return await this.database.transaction(async (tx) => {
        const account = await this.syncFirebaseUserAccount(input.firebaseUser, tx);
        const { personalAgent } = await this.ensureOrResolveMembership(tx, input.projectId, teamId, account);

        const [row] = await tx
          .select()
          .from(personalAgents)
          .where(and(eq(personalAgents.id, personalAgent.id), eq(personalAgents.accountId, account.id)))
          .limit(1);

        const current = row?.privateContextJson ?? { conversations: [], notes: [], drafts: [] };
        const nowIso = new Date(this.now()).toISOString();
        const nextConversations = [
          ...(current.conversations ?? []).slice(-99),
          {
            id: `turn_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
            prompt: input.prompt,
            response: input.response,
            createdAt: nowIso,
          },
        ];

        const nextJson = {
          conversations: nextConversations,
          notes: current.notes ?? [],
          drafts: current.drafts ?? [],
        };

        const [updated] = await tx
          .update(personalAgents)
          .set({ privateContextJson: nextJson, updatedAt: new Date(this.now()) })
          .where(and(eq(personalAgents.id, personalAgent.id), eq(personalAgents.accountId, account.id)))
          .returning();

        return {
          personalAgent: mapPersonalAgentRow(updated),
          privateContext: {
            conversations: nextJson.conversations,
            notes: nextJson.notes.map((n) => ({
              id: n.id,
              title: 'Note',
              content: n.text,
              createdAt: n.createdAt,
            })),
            drafts: nextJson.drafts,
          },
        };
      });
    } catch (err) {
      sanitizeDbError('appendPersonalAgentPrivateTurn', err);
    }
  }
}
