-- Migration 009: Global Phase 5 — 2D Skeletal Animation Module (Module B)
-- Additive schema for structured 2D skeletal rigs, layered character parts,
-- bone hierarchy, joint constraints, animation clips, keyframes, and motion parameters.
-- Strictly preserves all existing tables and data from migrations 001–008.

CREATE TABLE IF NOT EXISTS skeletal_2d_rigs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  animation_task_id TEXT NOT NULL REFERENCES animation_tasks(id) ON DELETE CASCADE,
  asset_version_id TEXT NOT NULL REFERENCES animation_asset_versions(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  rig_version INTEGER NOT NULL DEFAULT 1,
  data_classification TEXT NOT NULL DEFAULT 'structured_skeletal_rig'
    CHECK (data_classification IN ('structured_skeletal_rig')),
  visual_asset_source TEXT NOT NULL
    CHECK (visual_asset_source IN ('ai_cloud_visual_layers', 'local_structured_authoring', 'non_production_test_fixture')),
  coordinate_space TEXT NOT NULL DEFAULT 'unity_2d_xy_ccw_deg',
  pixels_per_unit INTEGER NOT NULL DEFAULT 100,
  target_unity_package TEXT NOT NULL DEFAULT 'com.unity.2d.animation',
  layers_json TEXT NOT NULL DEFAULT '[]',
  bones_json TEXT NOT NULL DEFAULT '[]',
  joints_json TEXT NOT NULL DEFAULT '[]',
  rig_metadata_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skeletal_2d_clips (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  animation_task_id TEXT NOT NULL REFERENCES animation_tasks(id) ON DELETE CASCADE,
  asset_version_id TEXT NOT NULL REFERENCES animation_asset_versions(id) ON DELETE CASCADE,
  rig_id TEXT NOT NULL REFERENCES skeletal_2d_rigs(id) ON DELETE CASCADE,
  clip_name TEXT NOT NULL,
  preset_name TEXT NOT NULL DEFAULT 'idle',
  fps INTEGER NOT NULL DEFAULT 12,
  duration_sec REAL NOT NULL DEFAULT 1.0,
  loop_enabled INTEGER NOT NULL DEFAULT 1,
  motion_params_json TEXT NOT NULL DEFAULT '{}',
  keyframes_json TEXT NOT NULL DEFAULT '[]',
  pose_references_json TEXT NOT NULL DEFAULT '[]',
  revision_note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skeletal_2d_rigs_project_version
  ON skeletal_2d_rigs(project_id, asset_version_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_skeletal_2d_clips_project_version
  ON skeletal_2d_clips(project_id, asset_version_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_skeletal_2d_clips_rig
  ON skeletal_2d_clips(rig_id);
