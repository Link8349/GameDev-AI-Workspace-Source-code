-- Global Phase 6 (Workstream 2 Phase 3): Module C — 3D Character Animation
-- Additive, strictly backward-compatible migration preserving all prior tables and rows.
-- Stores structured 3D character skeletons (Humanoid / Generic), Unity Mecanim bone maps,
-- root motion & retargeting metadata, and 3D Euler/Position motion clips separately from
-- raster preview frames and external binary FBX assets.

CREATE TABLE IF NOT EXISTS character_3d_skeletons (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  animation_task_id TEXT NOT NULL,
  asset_version_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  skeleton_version INTEGER NOT NULL DEFAULT 1,
  data_classification TEXT NOT NULL DEFAULT 'structured_3d_skeleton'
    CHECK (data_classification IN ('structured_3d_skeleton')),
  motion_source TEXT NOT NULL
    CHECK (motion_source IN (
      'local_structured_text_to_motion',
      'non_production_test_fixture',
      'cloud_verified_motion_provider'
    )),
  rig_type TEXT NOT NULL CHECK (rig_type IN ('humanoid', 'generic')),
  coordinate_space TEXT NOT NULL DEFAULT 'unity_3d_left_handed_y_up_meters',
  export_format TEXT NOT NULL DEFAULT 'unity_anim_yaml_and_rig_json'
    CHECK (export_format IN ('unity_anim_yaml_and_rig_json')),
  native_fbx_fabricated INTEGER NOT NULL DEFAULT 0 CHECK (native_fbx_fabricated IN (0, 1)),
  bones_json TEXT NOT NULL DEFAULT '[]',
  humanoid_bone_map_json TEXT NOT NULL DEFAULT '{}',
  skeleton_metadata_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (animation_task_id) REFERENCES animation_tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (asset_version_id) REFERENCES animation_asset_versions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS character_3d_motion_clips (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  animation_task_id TEXT NOT NULL,
  asset_version_id TEXT NOT NULL,
  skeleton_id TEXT NOT NULL,
  clip_name TEXT NOT NULL,
  preset_name TEXT NOT NULL,
  rig_type TEXT NOT NULL CHECK (rig_type IN ('humanoid', 'generic')),
  fps INTEGER NOT NULL,
  duration_sec REAL NOT NULL,
  loop_enabled INTEGER NOT NULL DEFAULT 1,
  root_motion_mode TEXT NOT NULL DEFAULT 'in_place'
    CHECK (root_motion_mode IN ('in_place', 'apply_root_motion', 'bake_into_pose')),
  motion_params_json TEXT NOT NULL DEFAULT '{}',
  keyframes_json TEXT NOT NULL DEFAULT '[]',
  retargeting_report_json TEXT NOT NULL DEFAULT '{}',
  character_references_json TEXT NOT NULL DEFAULT '[]',
  revision_note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (animation_task_id) REFERENCES animation_tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (asset_version_id) REFERENCES animation_asset_versions(id) ON DELETE CASCADE,
  FOREIGN KEY (skeleton_id) REFERENCES character_3d_skeletons(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_char3d_skeletons_project ON character_3d_skeletons(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_char3d_skeletons_version ON character_3d_skeletons(asset_version_id);
CREATE INDEX IF NOT EXISTS idx_char3d_clips_project ON character_3d_motion_clips(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_char3d_clips_version ON character_3d_motion_clips(asset_version_id);
CREATE INDEX IF NOT EXISTS idx_char3d_clips_skeleton ON character_3d_motion_clips(skeleton_id);
