-- GameDev AI Workspace — SQLite Schema Migration 005
-- Global Phase 1: Hybrid Execution Provider Interface & Git Worktree Foundation
-- Strictly additive & backward-compatible with Migrations 001–004.
-- Preserves all existing tasks, approvals, snapshots, checkpoints, and team data untouched.

PRAGMA foreign_keys = ON;

ALTER TABLE execution_tasks ADD COLUMN execution_provider TEXT NOT NULL DEFAULT 'native_gemini';
ALTER TABLE execution_tasks ADD COLUMN provider_version TEXT;
ALTER TABLE execution_tasks ADD COLUMN provider_capabilities_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE execution_tasks ADD COLUMN provider_session_id TEXT;
ALTER TABLE execution_tasks ADD COLUMN provider_worktree_id TEXT;
ALTER TABLE execution_tasks ADD COLUMN launch_operation_id TEXT;
ALTER TABLE execution_tasks ADD COLUMN provider_config_version TEXT;
ALTER TABLE execution_tasks ADD COLUMN approval_enforcement_level TEXT NOT NULL DEFAULT 'FULL';
ALTER TABLE execution_tasks ADD COLUMN execution_trust_level TEXT NOT NULL DEFAULT 'VERIFIED';
ALTER TABLE execution_tasks ADD COLUMN attempt_number INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS provider_configurations (
  project_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  config_version TEXT NOT NULL DEFAULT 'v1',
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, provider_id)
);

CREATE TABLE IF NOT EXISTS provider_worktrees (
  id TEXT PRIMARY KEY,
  team_id TEXT,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  task_id TEXT,
  agent_id TEXT,
  execution_provider TEXT NOT NULL DEFAULT 'native_gemini',
  external_worktree_id TEXT,
  worktree_path TEXT NOT NULL,
  git_repository_id TEXT,
  branch_name TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  lifecycle_state TEXT NOT NULL CHECK (lifecycle_state IN ('active', 'dirty', 'stale', 'unmanaged', 'removed', 'error')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_operation_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  team_id TEXT,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  execution_provider TEXT NOT NULL,
  provider_session_id TEXT,
  worktree_id TEXT,
  event_type TEXT NOT NULL,
  operation_id TEXT,
  result TEXT NOT NULL,
  approval_reference TEXT,
  file_refs_json TEXT NOT NULL DEFAULT '[]',
  git_ref TEXT,
  confirmed INTEGER NOT NULL DEFAULT 1,
  raw_payload_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_health_checks (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  available INTEGER NOT NULL DEFAULT 0,
  connected INTEGER NOT NULL DEFAULT 0,
  version TEXT,
  approval_enforcement_level TEXT NOT NULL,
  execution_trust_level TEXT NOT NULL,
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  unavailable_reason TEXT,
  checked_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_worktrees_project ON provider_worktrees(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_provider_worktrees_task ON provider_worktrees(task_id);
CREATE INDEX IF NOT EXISTS idx_provider_events_task ON provider_operation_events(task_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_provider_events_project ON provider_operation_events(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_provider_health_provider ON provider_health_checks(provider_id, checked_at DESC);
