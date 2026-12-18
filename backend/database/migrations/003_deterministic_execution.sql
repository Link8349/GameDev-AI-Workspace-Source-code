-- Migration 003: Deterministic Agent Execution Framework
-- Backward-compatible additive schema extension preserving all v1.0.0 & v1.1.0 tables and data.

CREATE TABLE IF NOT EXISTS execution_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  member_id TEXT,
  objective TEXT NOT NULL,
  execution_mode TEXT NOT NULL,
  state TEXT NOT NULL,
  base_git_commit TEXT NOT NULL,
  project_state_fingerprint TEXT NOT NULL,
  seed INTEGER NOT NULL DEFAULT 1337,
  prompt_version TEXT NOT NULL DEFAULT 'v1.2.0-det',
  allowed_operations_json TEXT NOT NULL,
  restricted_operations_json TEXT NOT NULL,
  target_files_json TEXT NOT NULL,
  planned_steps_json TEXT NOT NULL,
  required_approvals_json TEXT NOT NULL,
  approved_step_ids_json TEXT NOT NULL DEFAULT '[]',
  sensitive_approvals_json TEXT NOT NULL DEFAULT '[]',
  validation_criteria_json TEXT NOT NULL,
  expected_outcomes_json TEXT NOT NULL,
  environment_snapshot_json TEXT NOT NULL,
  verification_report_json TEXT,
  current_step_index INTEGER NOT NULL DEFAULT 0,
  replayed_from_task_id TEXT,
  block_reason TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS execution_tool_calls (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  operation_type TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  target_path TEXT NOT NULL,
  input_json TEXT NOT NULL,
  output_json TEXT,
  status TEXT NOT NULL,
  requires_extra_approval INTEGER NOT NULL DEFAULT 0,
  approved_by TEXT,
  error_message TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE(task_id, idempotency_key),
  FOREIGN KEY (task_id) REFERENCES execution_tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS execution_state_transitions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES execution_tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS execution_file_snapshots (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  existed_before INTEGER NOT NULL,
  before_content TEXT,
  before_sha256 TEXT,
  after_content TEXT,
  after_sha256 TEXT,
  unified_diff TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES execution_tasks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS execution_file_locks (
  project_id TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  member_id TEXT,
  acquired_at TEXT NOT NULL,
  PRIMARY KEY (project_id, relative_path),
  FOREIGN KEY (task_id) REFERENCES execution_tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_exec_tasks_project ON execution_tasks(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_exec_tasks_state ON execution_tasks(state);
CREATE INDEX IF NOT EXISTS idx_exec_tool_calls_task ON execution_tool_calls(task_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_exec_transitions_task ON execution_state_transitions(task_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_exec_snapshots_task ON execution_file_snapshots(task_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_exec_locks_task ON execution_file_locks(task_id);
