-- Migration 011: Token Efficiency Optimization, Context Engineering & Permanent Benchmark System
-- Adds dedicated, isolated tables for token telemetry, context summarization,
-- memory verification lifecycle, state-fingerprinted analysis caching,
-- cross-agent handoffs, token budget policies, and versioned immutable benchmarks.

CREATE TABLE IF NOT EXISTS token_model_invocations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  conversation_id TEXT,
  task_id TEXT,
  agent_role TEXT NOT NULL,
  task_category TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  measurement_source TEXT NOT NULL CHECK (measurement_source IN ('provider_reported', 'locally_estimated', 'workflow_proxy')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  context_chars INTEGER NOT NULL DEFAULT 0,
  repeated_context_saved_tokens INTEGER NOT NULL DEFAULT 0,
  tool_calls_count INTEGER NOT NULL DEFAULT 0,
  retries_count INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  pricing_version TEXT NOT NULL,
  gate_decision TEXT NOT NULL CHECK (gate_decision IN ('invoke_llm', 'deterministic_bypass', 'cache_reuse')),
  prompt_cache_active INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed', 'bypassed')),
  error_message TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_token_invocations_project_created
  ON token_model_invocations (project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_token_invocations_role_category
  ON token_model_invocations (project_id, agent_role, task_category);

CREATE TABLE IF NOT EXISTS token_tool_invocations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  invocation_id TEXT,
  task_id TEXT,
  tool_name TEXT NOT NULL,
  target_resource TEXT NOT NULL DEFAULT '',
  cache_hit INTEGER NOT NULL DEFAULT 0,
  batched INTEGER NOT NULL DEFAULT 0,
  duplicate_prevented INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_token_tool_invocations_project
  ON token_tool_invocations (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS token_conversation_summaries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL UNIQUE,
  summary_version INTEGER NOT NULL DEFAULT 1,
  covered_message_count INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT NOT NULL,
  original_message_ids_json TEXT NOT NULL DEFAULT '[]',
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS token_knowledge_lifecycle (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  knowledge_entry_id TEXT NOT NULL,
  verification_status TEXT NOT NULL CHECK (verification_status IN ('verified', 'user_approved', 'unverified', 'agent_assumption', 'deprecated')),
  version INTEGER NOT NULL DEFAULT 1,
  supersedes_entry_id TEXT,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, knowledge_entry_id)
);

CREATE TABLE IF NOT EXISTS token_analysis_cache (
  cache_key TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  cache_level TEXT NOT NULL CHECK (cache_level IN ('context', 'analysis', 'tool')),
  state_fingerprint TEXT NOT NULL,
  file_hashes_json TEXT NOT NULL DEFAULT '{}',
  git_head TEXT,
  analysis_version TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_token_cache_project_level
  ON token_analysis_cache (project_id, cache_level, state_fingerprint);

CREATE TABLE IF NOT EXISTS token_agent_handoffs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  from_role TEXT NOT NULL,
  to_role TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  package_json TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_token_handoffs_project_task
  ON token_agent_handoffs (project_id, task_id, version DESC);

CREATE TABLE IF NOT EXISTS token_budget_policies (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('task', 'agent_role', 'project_workflow', 'team_sync', 'blender_workflow', 'unity_workflow', 'benchmark_run')),
  scope_key TEXT NOT NULL,
  max_input_tokens INTEGER NOT NULL,
  max_output_tokens INTEGER NOT NULL,
  max_total_tokens INTEGER NOT NULL,
  warning_threshold_pct INTEGER NOT NULL DEFAULT 80,
  routing_policy_json TEXT NOT NULL DEFAULT '{}',
  enforcement_mode TEXT NOT NULL DEFAULT 'warn_only' CHECK (enforcement_mode IN ('warn_only', 'require_approval_on_change')),
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, scope_type, scope_key)
);

CREATE TABLE IF NOT EXISTS token_benchmark_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  label TEXT NOT NULL,
  benchmark_version TEXT NOT NULL,
  app_version TEXT NOT NULL,
  suite_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('baseline', 'optimized')),
  configuration_json TEXT NOT NULL DEFAULT '{}',
  summary_json TEXT NOT NULL DEFAULT '{}',
  is_immutable INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_token_benchmark_runs_project
  ON token_benchmark_runs (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS token_benchmark_records (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES token_benchmark_runs(id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  suite_id TEXT NOT NULL,
  scenario_title TEXT NOT NULL,
  task_category TEXT NOT NULL,
  agent_role TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  measurement_source TEXT NOT NULL CHECK (measurement_source IN ('provider_reported', 'locally_estimated', 'workflow_proxy')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  repeated_context_tokens INTEGER NOT NULL DEFAULT 0,
  model_calls INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  duplicate_tool_calls INTEGER NOT NULL DEFAULT 0,
  cache_hits INTEGER NOT NULL DEFAULT 0,
  cache_misses INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  task_outcome TEXT NOT NULL CHECK (task_outcome IN ('passed', 'failed', 'deferred')),
  verification_passed INTEGER NOT NULL DEFAULT 1,
  approval_enforced INTEGER NOT NULL DEFAULT 1,
  quality_score REAL NOT NULL DEFAULT 100,
  regression_flags_json TEXT NOT NULL DEFAULT '[]',
  provenance_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_token_benchmark_records_run
  ON token_benchmark_records (run_id, scenario_id);
