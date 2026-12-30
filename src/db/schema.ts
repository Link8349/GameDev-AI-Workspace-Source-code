import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. Individual User Accounts (Firebase Auth / OIDC subject binding)
export const userAccounts = pgTable(
  'user_accounts',
  {
    id: text('id').primaryKey(),
    firebaseUid: text('firebase_uid').notNull().unique(),
    oidcIssuer: text('oidc_issuer').notNull(),
    oidcSubject: text('oidc_subject').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    displayName: text('display_name').notNull(),
    photoUrl: text('photo_url'),
    status: text('status').notNull().default('active'), // 'active' | 'suspended' | 'revoked'
    revokedAfter: timestamp('revoked_after', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_user_accounts_issuer_sub').on(table.oidcIssuer, table.oidcSubject),
    index('idx_user_accounts_email').on(table.email),
  ],
);

// 2. Server-Authoritative Project Memberships & RBAC Roles
export const projectMemberships = pgTable(
  'project_memberships',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    teamId: text('team_id').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => userAccounts.id, { onDelete: 'cascade' }),
    memberId: text('member_id'),
    role: text('role').notNull().default('developer'), // 'owner' | 'lead' | 'developer' | 'reviewer'
    status: text('status').notNull().default('active'), // 'invited' | 'active' | 'revoked'
    invitedByAccountId: text('invited_by_account_id'),
    personalAgentId: text('personal_agent_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_project_memberships_proj_acct').on(table.projectId, table.accountId),
    index('idx_project_memberships_proj_status').on(table.projectId, table.status),
  ],
);

// 3. Personal AI Agent per Authenticated Member (strictly isolated to account + project)
export const personalAgents = pgTable(
  'personal_agents',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => userAccounts.id, { onDelete: 'cascade' }),
    projectId: text('project_id').notNull(),
    agentName: text('agent_name').notNull(),
    agentModel: text('agent_model').notNull().default('gemini-3.8-flash'),
    status: text('status').notNull().default('idle'), // 'idle' | 'analyzing' | 'proposing' | 'syncing' | 'offline' | 'disabled'
    lastSyncSeq: integer('last_sync_seq').notNull().default(0),
    privateContextJson: jsonb('private_context_json')
      .$type<{
        conversations: Array<{ id: string; prompt: string; response: string; createdAt: string }>;
        notes: Array<{ id: string; text: string; createdAt: string }>;
        drafts: Array<{ id: string; title: string; content: string; createdAt: string }>;
      }>()
      .notNull()
      .default({ conversations: [], notes: [], drafts: [] }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_personal_agents_acct_proj').on(table.accountId, table.projectId),
    index('idx_personal_agents_proj_status').on(table.projectId, table.status),
  ],
);

// 4. Atomic Per-Project Sequence Counter (prevents multi-instance seq collisions)
export const projectSequences = pgTable('project_sequences', {
  projectId: text('project_id').primaryKey(),
  lastSeq: integer('last_seq').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 5. Shared Project Mind — Canonical Memory Entries (15 Categories + Source-of-Truth Provenance)
export const sharedMindEntries = pgTable(
  'shared_mind_entries',
  {
    entryId: text('entry_id').primaryKey(),
    projectId: text('project_id').notNull(),
    teamId: text('team_id').notNull(),
    category: text('category').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    sourceRefsJson: jsonb('source_refs_json')
      .$type<Array<{ kind: string; ref: string; detail?: string }>>()
      .notNull()
      .default([]),
    sourceCommit: text('source_commit'),
    sourceFileHashesJson: jsonb('source_file_hashes_json')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    authorAccountId: text('author_account_id'),
    authorMemberId: text('author_member_id'),
    authorName: text('author_name').notNull(),
    authorType: text('author_type').notNull(), // 'human' | 'agent'
    knowledgeKind: text('knowledge_kind').notNull(),
    verificationStatus: text('verification_status').notNull(), // 'proposed' | 'verified' | 'superseded' | 'rejected'
    visibilityScope: text('visibility_scope').notNull().default('shared_project'),
    version: integer('version').notNull().default(1),
    supersedesEntryId: text('supersedes_entry_id'),
    staleFlag: boolean('stale_flag').notNull().default(false),
    staleReason: text('stale_reason'),
    verifiedByAccountId: text('verified_by_account_id'),
    verifiedByName: text('verified_by_name'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_shared_mind_entries_proj_cat').on(
      table.projectId,
      table.category,
      table.verificationStatus,
      table.updatedAt,
    ),
  ],
);

// 6. Shared Project Mind — Durable Ordered Project Sync Events (Idempotent across Cloud Run instances)
export const sharedMindEvents = pgTable(
  'shared_mind_events',
  {
    eventId: text('event_id').primaryKey(),
    projectId: text('project_id').notNull(),
    seq: integer('seq').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    eventType: text('event_type').notNull(),
    entryId: text('entry_id'),
    actorAccountId: text('actor_account_id'),
    actorMemberId: text('actor_member_id'),
    actorName: text('actor_name').notNull(),
    actorType: text('actor_type').notNull(), // 'human' | 'agent' | 'system'
    sourceRef: text('source_ref'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_shared_mind_events_proj_seq').on(table.projectId, table.seq),
    uniqueIndex('uq_shared_mind_events_proj_idem').on(table.projectId, table.idempotencyKey),
    index('idx_shared_mind_events_proj_seq').on(table.projectId, table.seq),
  ],
);

// 7. Shared Project Mind — Per-Client / Per-Agent Synchronization Cursors
export const sharedMindSyncCursors = pgTable(
  'shared_mind_sync_cursors',
  {
    projectId: text('project_id').notNull(),
    clientId: text('client_id').notNull(),
    accountId: text('account_id'),
    agentId: text('agent_id'),
    lastAckedSeq: integer('last_acked_seq').notNull().default(0),
    offlineQueueCount: integer('offline_queue_count').notNull().default(0),
    syncStatus: text('sync_status').notNull().default('synced'), // 'synced' | 'behind' | 'offline' | 'conflict'
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.clientId] })],
);

// 8. Shared Project Mind — Version-Aware Conflicts Requiring Explicit Resolution
export const sharedMindConflicts = pgTable(
  'shared_mind_conflicts',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    entryId: text('entry_id')
      .notNull()
      .references(() => sharedMindEntries.entryId, { onDelete: 'cascade' }),
    baseVersion: integer('base_version').notNull(),
    serverVersion: integer('server_version').notNull(),
    incomingTitle: text('incoming_title').notNull(),
    incomingContent: text('incoming_content').notNull(),
    incomingSourceRefsJson: jsonb('incoming_source_refs_json')
      .$type<Array<{ kind: string; ref: string; detail?: string }>>()
      .notNull()
      .default([]),
    submittedByAccountId: text('submitted_by_account_id'),
    submittedByName: text('submitted_by_name').notNull(),
    submittedByAgentId: text('submitted_by_agent_id'),
    status: text('status').notNull().default('open'), // 'open' | 'resolved_keep_server' | 'resolved_accept_incoming' | 'resolved_merged'
    resolutionNote: text('resolution_note'),
    resolvedByAccountId: text('resolved_by_account_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [index('idx_shared_mind_conflicts_proj_status').on(table.projectId, table.status, table.createdAt)],
);

// 9. Shared Project Mind — End-of-Day Handoff & Recoverable Checkpoints
export const sharedMindCheckpoints = pgTable(
  'shared_mind_checkpoints',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    teamId: text('team_id').notNull(),
    checkpointType: text('checkpoint_type').notNull(), // 'eod_handoff' | 'manual' | 'recovery'
    canonicalSeq: integer('canonical_seq').notNull(),
    summary: text('summary').notNull(),
    completedWorkJson: jsonb('completed_work_json').$type<string[]>().notNull().default([]),
    incompleteWorkJson: jsonb('incomplete_work_json').$type<string[]>().notNull().default([]),
    blockersJson: jsonb('blockers_json').$type<string[]>().notNull().default([]),
    decisionsJson: jsonb('decisions_json')
      .$type<Array<{ entryId: string; title: string; verifiedBy: string | null }>>()
      .notNull()
      .default([]),
    nextHandoffJson: jsonb('next_handoff_json')
      .$type<{
        recommendedNextSteps: string[];
        mustNotChange: string[];
        unresolvedQuestions: string[];
        activeOwners: Array<{ memberName: string; agentName: string; activeTask: string }>;
      }>()
      .notNull()
      .default({ recommendedNextSteps: [], mustNotChange: [], unresolvedQuestions: [], activeOwners: [] }),
    entriesSnapshotJson: jsonb('entries_snapshot_json').$type<Array<Record<string, unknown>>>().notNull().default([]),
    createdByAccountId: text('created_by_account_id'),
    createdByName: text('created_by_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_shared_mind_checkpoints_proj').on(table.projectId, table.createdAt)],
);

// 10. Dedicated Durable Unity Approval Records (Atomic Multi-Instance Approval Store)
export const unityApprovalRecords = pgTable(
  'unity_approval_records',
  {
    approvalId: text('approval_id').primaryKey(),
    projectId: text('project_id').notNull(),
    operationKind: text('operation_kind').notNull(),
    permissionCategory: text('permission_category').notNull(),
    status: text('status').notNull(), // 'pending' | 'approved' | 'rejected' | 'expired' | 'revoked' | 'consumed'
    planHash: text('plan_hash').notNull(),
    projectStateFingerprint: text('project_state_fingerprint').notNull(),
    requesterAccountId: text('requester_account_id'),
    requesterMemberId: text('requester_member_id').notNull(),
    requesterType: text('requester_type').notNull(), // 'human' | 'agent' | 'external_provider'
    approverAccountId: text('approver_account_id'),
    approverMemberId: text('approver_member_id'),
    approverSessionId: text('approver_session_id'),
    approverRole: text('approver_role'),
    allowAgentSkillInstall: boolean('allow_agent_skill_install').notNull().default(false),
    approveAgentSkillInstall: boolean('approve_agent_skill_install').notNull().default(false),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revocationReason: text('revocation_reason'),
  },
  (table) => [index('idx_unity_approvals_proj_status').on(table.projectId, table.status, table.createdAt)],
);

export const userAccountsRelations = relations(userAccounts, ({ many }) => ({
  memberships: many(projectMemberships),
  personalAgents: many(personalAgents),
}));

export const projectMembershipsRelations = relations(projectMemberships, ({ one }) => ({
  account: one(userAccounts, {
    fields: [projectMemberships.accountId],
    references: [userAccounts.id],
  }),
}));

export const personalAgentsRelations = relations(personalAgents, ({ one }) => ({
  account: one(userAccounts, {
    fields: [personalAgents.accountId],
    references: [userAccounts.id],
  }),
}));

export const sharedMindConflictsRelations = relations(sharedMindConflicts, ({ one }) => ({
  entry: one(sharedMindEntries, {
    fields: [sharedMindConflicts.entryId],
    references: [sharedMindEntries.entryId],
  }),
}));
