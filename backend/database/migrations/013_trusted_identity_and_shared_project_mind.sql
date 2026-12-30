-- GameDev AI Workspace — SQLite Schema Migration 013
-- Additive, backward-compatible schema for Phase 4.4:
--   1. Individual User Accounts, OIDC/PKCE Trusted Sessions, Project Memberships & Personal Agents
--   2. Dedicated Durable Unity Approval Records (independent of audit_logs pruning)
--   3. Unified Shared Project Mind (15 canonical categories, ordered sync events,
--      per-client cursors, version-aware conflicts, and End-of-Day handoff checkpoints)
-- Preserves all tables and records from Migrations 001–012 untouched.

PRAGMA foreign_keys = ON;

-- 1. Individual User Accounts (provider-neutral OIDC subject binding)
CREATE TABLE IF NOT EXISTS user_accounts (
  id TEXT PRIMARY KEY,
  oidc_issuer TEXT NOT NULL,
  oidc_subject TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (oidc_issuer, oidc_subject)
);

-- 2. Server-Authoritative Authenticated Sessions (stores SHA-256 token hash only — never raw tokens)
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  client_type TEXT NOT NULL CHECK (client_type IN ('browser_preview', 'electron_desktop')),
  oidc_issuer TEXT NOT NULL,
  oidc_audience TEXT NOT NULL,
  nonce_hash TEXT,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revocation_reason TEXT,
  last_seen_at TEXT NOT NULL
);

-- 3. Server-Authoritative Project Memberships & RBAC Roles
CREATE TABLE IF NOT EXISTS project_memberships (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  member_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'lead', 'developer', 'reviewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'revoked')),
  invited_by_account_id TEXT,
  personal_agent_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  UNIQUE (project_id, account_id)
);

-- 4. Personal AI Agent per Authenticated Member (strictly bound to account + project)
CREATE TABLE IF NOT EXISTS personal_agents (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  agent_model TEXT NOT NULL DEFAULT 'gemini-3.8-flash',
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'analyzing', 'proposing', 'syncing', 'offline', 'disabled')),
  last_sync_seq INTEGER NOT NULL DEFAULT 0,
  private_context_json TEXT NOT NULL DEFAULT '{"conversations":[],"notes":[],"drafts":[]}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (account_id, project_id)
);

-- 5. Dedicated Durable Unity Approval Records (Wave 2 — immune to audit_logs rotation)
CREATE TABLE IF NOT EXISTS unity_approval_records (
  approval_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  operation_kind TEXT NOT NULL,
  permission_category TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'revoked', 'consumed')),
  plan_hash TEXT NOT NULL,
  project_state_fingerprint TEXT NOT NULL,
  requester_account_id TEXT,
  requester_member_id TEXT NOT NULL,
  requester_type TEXT NOT NULL CHECK (requester_type IN ('human', 'agent', 'external_provider')),
  approver_account_id TEXT,
  approver_member_id TEXT,
  approver_session_id TEXT,
  approver_role TEXT,
  allow_agent_skill_install INTEGER NOT NULL DEFAULT 0,
  approve_agent_skill_install INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  consumed_at TEXT,
  revoked_at TEXT,
  revocation_reason TEXT
);

-- 6. Shared Project Mind — Canonical Memory Entries (15 Categories + Source-of-Truth Provenance)
CREATE TABLE IF NOT EXISTS shared_mind_entries (
  entry_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN (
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
    'team_knowledge_handoffs'
  )),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  source_commit TEXT,
  source_file_hashes_json TEXT NOT NULL DEFAULT '{}',
  author_account_id TEXT,
  author_member_id TEXT,
  author_name TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('human', 'agent')),
  knowledge_kind TEXT NOT NULL CHECK (knowledge_kind IN (
    'verified_fact',
    'human_approved_decision',
    'agent_proposal',
    'unverified_hypothesis',
    'superseded'
  )),
  verification_status TEXT NOT NULL CHECK (verification_status IN ('proposed', 'verified', 'superseded', 'rejected')),
  visibility_scope TEXT NOT NULL DEFAULT 'shared_project' CHECK (visibility_scope IN ('shared_project')),
  version INTEGER NOT NULL DEFAULT 1,
  supersedes_entry_id TEXT,
  stale_flag INTEGER NOT NULL DEFAULT 0,
  stale_reason TEXT,
  verified_by_account_id TEXT,
  verified_by_name TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 7. Shared Project Mind — Durable Ordered Project Sync Events (Idempotent per Project)
CREATE TABLE IF NOT EXISTS shared_mind_events (
  event_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'verified_project_event',
    'knowledge_proposed',
    'knowledge_verified',
    'knowledge_rejected',
    'knowledge_updated',
    'knowledge_superseded',
    'conflict_detected',
    'conflict_resolved',
    'eod_handoff_created',
    'checkpoint_restored',
    'member_access_revoked'
  )),
  entry_id TEXT,
  actor_account_id TEXT,
  actor_member_id TEXT,
  actor_name TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system')),
  source_ref TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, seq),
  UNIQUE (project_id, idempotency_key)
);

-- 8. Shared Project Mind — Per-Client / Per-Agent Synchronization Cursors
CREATE TABLE IF NOT EXISTS shared_mind_sync_cursors (
  project_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  account_id TEXT,
  agent_id TEXT,
  last_acked_seq INTEGER NOT NULL DEFAULT 0,
  offline_queue_count INTEGER NOT NULL DEFAULT 0,
  sync_status TEXT NOT NULL DEFAULT 'synced' CHECK (sync_status IN ('synced', 'behind', 'offline', 'conflict')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, client_id)
);

-- 9. Shared Project Mind — Version-Aware Conflicts Requiring Explicit Resolution
CREATE TABLE IF NOT EXISTS shared_mind_conflicts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  entry_id TEXT NOT NULL REFERENCES shared_mind_entries(entry_id) ON DELETE CASCADE,
  base_version INTEGER NOT NULL,
  server_version INTEGER NOT NULL,
  incoming_title TEXT NOT NULL,
  incoming_content TEXT NOT NULL,
  incoming_source_refs_json TEXT NOT NULL DEFAULT '[]',
  submitted_by_account_id TEXT,
  submitted_by_name TEXT NOT NULL,
  submitted_by_agent_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved_keep_server', 'resolved_accept_incoming', 'resolved_merged')),
  resolution_note TEXT,
  resolved_by_account_id TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

-- 10. Shared Project Mind — End-of-Day Handoff & Recoverable Context Checkpoints
CREATE TABLE IF NOT EXISTS shared_mind_checkpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  checkpoint_type TEXT NOT NULL CHECK (checkpoint_type IN ('eod_handoff', 'manual', 'recovery')),
  canonical_seq INTEGER NOT NULL,
  summary TEXT NOT NULL,
  completed_work_json TEXT NOT NULL DEFAULT '[]',
  incomplete_work_json TEXT NOT NULL DEFAULT '[]',
  blockers_json TEXT NOT NULL DEFAULT '[]',
  decisions_json TEXT NOT NULL DEFAULT '[]',
  next_handoff_json TEXT NOT NULL DEFAULT '{}',
  entries_snapshot_json TEXT NOT NULL DEFAULT '[]',
  created_by_account_id TEXT,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_account ON auth_sessions(account_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_memberships_proj ON project_memberships(project_id, status);
CREATE INDEX IF NOT EXISTS idx_personal_agents_proj ON personal_agents(project_id, status);
CREATE INDEX IF NOT EXISTS idx_unity_approvals_proj_status ON unity_approval_records(project_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_mind_entries_proj_cat ON shared_mind_entries(project_id, category, verification_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_mind_events_proj_seq ON shared_mind_events(project_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_shared_mind_conflicts_proj_status ON shared_mind_conflicts(project_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_mind_checkpoints_proj ON shared_mind_checkpoints(project_id, created_at DESC);
