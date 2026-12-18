-- GameDev AI Workspace — SQLite Schema Migration 001
-- Stores workspace metadata, conversation history, task audit trail, approval records,
-- file snapshots, and Git checkpoints. Never stores Gemini CLI credentials or API keys.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  engine_type TEXT NOT NULL CHECK (engine_type IN ('unity', 'unreal', 'custom')),
  engine_version TEXT NOT NULL DEFAULT 'Unknown',
  git_initialized INTEGER NOT NULL DEFAULT 0,
  git_branch TEXT,
  summary_json TEXT,
  last_accessed_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  cli_session_id TEXT,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  category TEXT NOT NULL CHECK (category IN ('analysis', 'proposal', 'completed', 'discussion', 'system_notice')),
  content TEXT NOT NULL,
  referenced_files_json TEXT NOT NULL DEFAULT '[]',
  tool_events_json TEXT NOT NULL DEFAULT '[]',
  approval_batch_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  cli_session_id TEXT,
  transport_mode TEXT NOT NULL CHECK (transport_mode IN ('acp', 'stream-json')),
  model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('idle', 'running', 'paused', 'closed', 'error')),
  started_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'awaiting_approval', 'in_progress', 'completed', 'rolled_back', 'rejected', 'failed', 'crashed_recovered')),
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS operations (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('user', 'agent', 'snapshot', 'system')),
  summary TEXT NOT NULL,
  target_path TEXT,
  result TEXT NOT NULL CHECK (result IN ('success', 'rejected', 'error', 'info')),
  details TEXT,
  timestamp TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_title TEXT NOT NULL,
  batch_summary TEXT NOT NULL,
  operation_type TEXT NOT NULL,
  target_path TEXT NOT NULL,
  secondary_path TEXT,
  description TEXT NOT NULL,
  consequences TEXT NOT NULL,
  before_content TEXT,
  after_content TEXT,
  unified_diff TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'applied', 'failed')),
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS file_snapshots (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  existed_before INTEGER NOT NULL,
  before_content TEXT,
  before_sha256 TEXT,
  after_sha256 TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS git_checkpoints (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  branch_name TEXT NOT NULL,
  head_commit TEXT NOT NULL,
  checkpoint_ref TEXT NOT NULL,
  had_uncommitted_user_changes INTEGER NOT NULL DEFAULT 0,
  affected_files_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  restored_at TEXT
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_operations_project ON operations(project_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_approvals_project ON approval_requests(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_task ON file_snapshots(task_id);
CREATE INDEX IF NOT EXISTS idx_git_checkpoints_project ON git_checkpoints(project_id, created_at DESC);
