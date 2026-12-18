-- GameDev AI Workspace — SQLite Schema Migration 002
-- Backward-compatible additive extension for Multi-Agent Team Collaboration:
-- multi-user teams, independent per-member Gemini agents, centralized project hosting,
-- shared project knowledge, file claims, synchronization events, and team-wide activity.
-- Preserves all existing tables and data from Migration 001 untouched.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL,
  hosted_repo_url TEXT NOT NULL DEFAULT '',
  default_branch TEXT NOT NULL DEFAULT 'main',
  sync_hub_url TEXT NOT NULL DEFAULT '',
  auto_sync_enabled INTEGER NOT NULL DEFAULT 1,
  require_lock_for_scene_assets INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'lead', 'developer', 'reviewer')),
  specialty TEXT NOT NULL DEFAULT 'Gameplay Systems',
  agent_name TEXT NOT NULL,
  agent_model TEXT NOT NULL DEFAULT 'gemini-2.5-pro',
  agent_status TEXT NOT NULL CHECK (agent_status IN ('idle', 'analyzing', 'proposing', 'syncing', 'offline')),
  active_branch TEXT NOT NULL DEFAULT 'main',
  active_task TEXT NOT NULL DEFAULT '',
  claimed_files_json TEXT NOT NULL DEFAULT '[]',
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shared_knowledge (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('architecture', 'gameplay_rule', 'unity_convention', 'agent_decision', 'known_issue')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  related_files_json TEXT NOT NULL DEFAULT '[]',
  author_member_id TEXT,
  author_name TEXT NOT NULL,
  source_origin TEXT NOT NULL CHECK (source_origin IN ('human', 'agent')),
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_events (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  member_id TEXT,
  member_name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('pull', 'push', 'bidirectional', 'conflict_check')),
  status TEXT NOT NULL CHECK (status IN ('synced', 'ahead', 'behind', 'diverged', 'conflict', 'error')),
  branch_name TEXT NOT NULL,
  commits_ahead INTEGER NOT NULL DEFAULT 0,
  commits_behind INTEGER NOT NULL DEFAULT 0,
  conflict_files_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS team_activity_events (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  member_id TEXT,
  member_name TEXT NOT NULL,
  agent_name TEXT,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  target_path TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'success', 'warning', 'error')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_teams_project ON teams(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_team_members_team ON team_members(team_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_shared_knowledge_team ON shared_knowledge(team_id, pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_events_team ON sync_events(team_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_team_activity_team ON team_activity_events(team_id, created_at DESC);
