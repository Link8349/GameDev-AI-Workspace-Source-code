-- Migration 006: Orca Provider Sessions, Launch Reliability & Safe Provider Switching (Global Phase 2)
-- Strictly additive migration preserving all v1.0.0 - v1.3.0 tables and existing rows.

CREATE TABLE IF NOT EXISTS provider_sessions (
  id TEXT PRIMARY KEY,
  launch_operation_id TEXT NOT NULL UNIQUE,
  provider_session_id TEXT,
  task_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  team_id TEXT,
  user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  execution_provider TEXT NOT NULL,
  worktree_id TEXT,
  status TEXT NOT NULL DEFAULT 'unknown',
  confirmed INTEGER NOT NULL DEFAULT 0,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  last_message TEXT,
  raw_state_json TEXT,
  launched_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_provider_sessions_task
  ON provider_sessions(task_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_provider_sessions_provider_sid
  ON provider_sessions(execution_provider, provider_session_id);

CREATE INDEX IF NOT EXISTS idx_provider_sessions_project_status
  ON provider_sessions(project_id, status);

CREATE TABLE IF NOT EXISTS provider_switch_audit (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  actor_member_id TEXT NOT NULL,
  from_provider TEXT NOT NULL,
  to_provider TEXT NOT NULL,
  previous_session_id TEXT,
  previous_attempt_number INTEGER NOT NULL,
  new_attempt_number INTEGER NOT NULL,
  reconciled_fingerprint_hash TEXT NOT NULL,
  external_changes_detected_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_switch_audit_task
  ON provider_switch_audit(task_id, created_at DESC);
