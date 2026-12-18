-- GameDev AI Workspace — SQLite Schema Migration 008
-- Strictly additive schema for Global Phase 4:
--   - Animation Art Studio (2D Frame-by-Frame active; 2D Skeletal, 3D Character, VFX schema-ready)
--   - Cloud Generation Jobs & Cost Budgets (NO raw API keys stored in SQLite)
--   - Immutable Animation Asset Versions & Deterministic Local Processing Operations (Operation Replay)
--   - Visual Consistency Validator Runs & Evidence Results
--   - Dedicated Unity Asset Importer Records & Recovery Checkpoints
-- Preserves all historical tables and rows from migrations 001–007.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS animation_projects (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  team_id TEXT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  unity_target_dir TEXT NOT NULL DEFAULT 'Assets/Art/Animations',
  default_art_bible_version INTEGER,
  default_profile_id TEXT,
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_animation_projects_project
  ON animation_projects(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS animation_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  animation_project_id TEXT NOT NULL REFERENCES animation_projects(id) ON DELETE CASCADE,
  team_id TEXT,
  user_id TEXT NOT NULL,
  agent_id TEXT,
  asset_id TEXT NOT NULL,
  title TEXT NOT NULL,
  animation_type TEXT NOT NULL CHECK (
    animation_type IN ('2d_frame_by_frame', '2d_skeletal', '3d_character', 'vfx_environment')
  ),
  preset_name TEXT NOT NULL DEFAULT 'custom',
  contract_id TEXT NOT NULL REFERENCES asset_production_contracts(id),
  art_bible_version INTEGER NOT NULL,
  profile_id TEXT NOT NULL,
  profile_version INTEGER NOT NULL,
  recipe_id TEXT,
  recipe_version INTEGER,
  character_id TEXT,
  reference_ids_json TEXT NOT NULL DEFAULT '[]',
  reference_hashes_json TEXT NOT NULL DEFAULT '{}',
  target_provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  frame_count INTEGER NOT NULL DEFAULT 8,
  fps INTEGER NOT NULL DEFAULT 12,
  width_px INTEGER NOT NULL DEFAULT 64,
  height_px INTEGER NOT NULL DEFAULT 64,
  loop_enabled INTEGER NOT NULL DEFAULT 1,
  seed INTEGER,
  status TEXT NOT NULL CHECK (
    status IN (
      'QUEUED',
      'VALIDATING',
      'AWAITING_APPROVAL',
      'SUBMITTING',
      'SUBMITTED',
      'PROCESSING',
      'DOWNLOADING',
      'POST_PROCESSING',
      'VERIFYING',
      'AWAITING_REVIEW',
      'COMPLETED',
      'FAILED',
      'BLOCKED',
      'CANCELLED',
      'COST_LIMIT_REACHED'
    )
  ),
  block_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_animation_tasks_project
  ON animation_tasks(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS animation_generation_jobs (
  id TEXT PRIMARY KEY,
  animation_task_id TEXT NOT NULL REFERENCES animation_tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  team_id TEXT,
  user_id TEXT NOT NULL,
  agent_id TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_params_json TEXT NOT NULL DEFAULT '{}',
  input_reference_hashes_json TEXT NOT NULL DEFAULT '{}',
  estimated_cost_usd REAL,
  actual_cost_usd REAL,
  cost_limit_usd REAL,
  cost_estimate_status TEXT NOT NULL DEFAULT 'unavailable'
    CHECK (cost_estimate_status IN ('unavailable', 'approximate', 'provider_quoted')),
  status TEXT NOT NULL CHECK (
    status IN (
      'QUEUED',
      'VALIDATING',
      'AWAITING_APPROVAL',
      'SUBMITTING',
      'SUBMITTED',
      'PROCESSING',
      'DOWNLOADING',
      'POST_PROCESSING',
      'VERIFYING',
      'AWAITING_REVIEW',
      'COMPLETED',
      'FAILED',
      'BLOCKED',
      'CANCELLED',
      'COST_LIMIT_REACHED'
    )
  ),
  approval_status TEXT NOT NULL DEFAULT 'awaiting_approval'
    CHECK (approval_status IN ('awaiting_approval', 'approved', 'rejected')),
  approved_by TEXT,
  approved_at TEXT,
  provider_request_id TEXT,
  result_references_json TEXT NOT NULL DEFAULT '[]',
  output_hashes_json TEXT NOT NULL DEFAULT '{}',
  error_details TEXT,
  retry_history_json TEXT NOT NULL DEFAULT '[]',
  cancellation_state TEXT NOT NULL DEFAULT 'none'
    CHECK (cancellation_state IN ('none', 'local_cancelled', 'confirmed_remote_cancelled')),
  is_test_fixture INTEGER NOT NULL DEFAULT 0,
  provenance_source TEXT NOT NULL DEFAULT 'locally_recorded_processing_data'
    CHECK (provenance_source IN ('confirmed_provider_data', 'locally_recorded_processing_data', 'inferred_information')),
  submitted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_animation_jobs_task
  ON animation_generation_jobs(animation_task_id, created_at DESC);

CREATE TABLE IF NOT EXISTS animation_asset_versions (
  id TEXT PRIMARY KEY,
  animation_task_id TEXT NOT NULL REFERENCES animation_tasks(id) ON DELETE CASCADE,
  generation_job_id TEXT NOT NULL REFERENCES animation_generation_jobs(id),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  team_id TEXT,
  asset_id TEXT NOT NULL,
  revision_number INTEGER NOT NULL,
  parent_version_id TEXT,
  art_bible_version INTEGER NOT NULL,
  profile_id TEXT NOT NULL,
  profile_version INTEGER NOT NULL,
  recipe_id TEXT,
  recipe_version INTEGER,
  contract_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  raw_output_dir TEXT NOT NULL,
  processed_output_dir TEXT NOT NULL,
  raw_files_json TEXT NOT NULL DEFAULT '[]',
  frames_json TEXT NOT NULL DEFAULT '[]',
  spritesheet_path TEXT,
  spritesheet_sha256 TEXT,
  metadata_path TEXT,
  metadata_sha256 TEXT,
  width_px INTEGER NOT NULL,
  height_px INTEGER NOT NULL,
  frame_count INTEGER NOT NULL,
  fps INTEGER NOT NULL,
  loop_enabled INTEGER NOT NULL DEFAULT 1,
  pivot_x REAL NOT NULL DEFAULT 0.5,
  pivot_y REAL NOT NULL DEFAULT 0.0,
  review_status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (review_status IN ('pending_review', 'approved', 'rejected')),
  reviewed_by TEXT,
  review_note TEXT,
  reviewed_at TEXT,
  is_test_fixture INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(animation_task_id, revision_number)
);

CREATE INDEX IF NOT EXISTS idx_animation_versions_project
  ON animation_asset_versions(project_id, asset_id, revision_number DESC);

CREATE TABLE IF NOT EXISTS asset_processing_operations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  animation_task_id TEXT NOT NULL REFERENCES animation_tasks(id) ON DELETE CASCADE,
  asset_version_id TEXT NOT NULL REFERENCES animation_asset_versions(id) ON DELETE CASCADE,
  operation_type TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  tool_version TEXT NOT NULL,
  input_hashes_json TEXT NOT NULL DEFAULT '{}',
  parameters_json TEXT NOT NULL DEFAULT '{}',
  output_hashes_json TEXT NOT NULL DEFAULT '{}',
  output_files_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
  error_message TEXT,
  replayed_from_operation_id TEXT,
  executed_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_processing_ops_version
  ON asset_processing_operations(asset_version_id, created_at ASC);

CREATE TABLE IF NOT EXISTS visual_consistency_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  animation_task_id TEXT REFERENCES animation_tasks(id) ON DELETE CASCADE,
  asset_version_id TEXT NOT NULL REFERENCES animation_asset_versions(id) ON DELETE CASCADE,
  art_bible_version INTEGER NOT NULL,
  profile_id TEXT NOT NULL,
  validator_version TEXT NOT NULL,
  overall_status TEXT NOT NULL CHECK (overall_status IN ('PASS', 'WARNING', 'FAIL', 'UNVERIFIED')),
  can_approve INTEGER NOT NULL DEFAULT 0,
  requires_human_review INTEGER NOT NULL DEFAULT 1,
  blocking_reasons_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  executed_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_consistency_runs_version
  ON visual_consistency_runs(asset_version_id, created_at DESC);

CREATE TABLE IF NOT EXISTS visual_consistency_results (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES visual_consistency_runs(id) ON DELETE CASCADE,
  criterion_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('technical', 'visual', 'animation')),
  expected_rule_or_ref TEXT NOT NULL,
  actual_measurement TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PASS', 'WARNING', 'FAIL', 'NOT_APPLICABLE', 'UNVERIFIED')),
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'major', 'minor', 'info')),
  confidence REAL,
  supporting_evidence TEXT NOT NULL,
  validator_version TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_consistency_results_run
  ON visual_consistency_results(run_id, category, criterion_id);

CREATE TABLE IF NOT EXISTS unity_asset_imports (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  animation_task_id TEXT NOT NULL REFERENCES animation_tasks(id) ON DELETE CASCADE,
  asset_version_id TEXT NOT NULL REFERENCES animation_asset_versions(id) ON DELETE CASCADE,
  target_engine TEXT NOT NULL DEFAULT 'unity',
  destination_dir TEXT NOT NULL,
  proposed_files_json TEXT NOT NULL DEFAULT '[]',
  overwritten_files_json TEXT NOT NULL DEFAULT '[]',
  unity_import_config_json TEXT NOT NULL DEFAULT '{}',
  approval_status TEXT NOT NULL DEFAULT 'awaiting_approval'
    CHECK (approval_status IN ('awaiting_approval', 'approved', 'rejected', 'imported', 'rolled_back', 'failed')),
  approved_by TEXT,
  approved_at TEXT,
  recovery_task_id TEXT,
  git_checkpoint_ref TEXT,
  git_commit_hash TEXT,
  post_import_validation_json TEXT,
  imported_files_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_unity_imports_version
  ON unity_asset_imports(asset_version_id, created_at DESC);

CREATE TABLE IF NOT EXISTS animation_cost_budgets (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  per_job_limit_usd REAL NOT NULL DEFAULT 1.0,
  project_budget_limit_usd REAL NOT NULL DEFAULT 25.0,
  user_quota_limit_usd REAL,
  warning_threshold_pct INTEGER NOT NULL DEFAULT 80,
  total_estimated_usd REAL NOT NULL DEFAULT 0.0,
  total_actual_usd REAL NOT NULL DEFAULT 0.0,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
