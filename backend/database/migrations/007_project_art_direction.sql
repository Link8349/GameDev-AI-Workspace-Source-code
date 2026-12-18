-- Global Phase 3: Project Art Direction System, Reference Library, Character Identity,
-- Production Profiles, Basic Asset Production Recipes, Asset Production Contracts,
-- and Art Bible Change Impact Reports.
-- Strictly additive migration preserving all existing tables (001-006) and user data.

CREATE TABLE IF NOT EXISTS art_bibles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE,
  team_id TEXT,
  title TEXT NOT NULL,
  active_approved_version INTEGER,
  latest_version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS art_bible_versions (
  id TEXT PRIMARY KEY,
  art_bible_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  summary TEXT NOT NULL,
  sections_json TEXT NOT NULL,
  rules_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_by TEXT NOT NULL,
  approved_by TEXT,
  approval_note TEXT,
  created_at TEXT NOT NULL,
  approved_at TEXT,
  UNIQUE(art_bible_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_art_bible_versions_project
  ON art_bible_versions(project_id, version_number DESC);

CREATE TABLE IF NOT EXISTS reference_assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT,
  name TEXT NOT NULL,
  asset_kind TEXT NOT NULL,
  role TEXT NOT NULL,
  character_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  relative_path TEXT,
  source_origin TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  mime_type TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0,
  preview_data_url TEXT,
  notes TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL,
  approval_status TEXT NOT NULL DEFAULT 'pending',
  approved_by TEXT,
  promoted_from_asset_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reference_assets_project
  ON reference_assets(project_id, role, approval_status);

CREATE TABLE IF NOT EXISTS character_profiles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  front_ref_id TEXT,
  side_ref_id TEXT,
  back_ref_id TEXT,
  reference_ids_json TEXT NOT NULL DEFAULT '[]',
  style_reference_ids_json TEXT NOT NULL DEFAULT '[]',
  approved_ref_versions_json TEXT NOT NULL DEFAULT '{}',
  color_palette_json TEXT NOT NULL DEFAULT '[]',
  appearance_attributes_json TEXT NOT NULL DEFAULT '{}',
  clothing_equipment TEXT NOT NULL DEFAULT '',
  proportions TEXT NOT NULL DEFAULT '',
  distinctive_features TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL,
  approval_status TEXT NOT NULL DEFAULT 'draft',
  approved_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_character_profiles_project
  ON character_profiles(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS art_direction_profiles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  art_bible_version INTEGER NOT NULL,
  reference_ids_json TEXT NOT NULL DEFAULT '[]',
  technical_requirements_json TEXT NOT NULL DEFAULT '{}',
  generation_requirements_json TEXT NOT NULL DEFAULT '{}',
  processing_rules_json TEXT NOT NULL DEFAULT '[]',
  validation_criteria_json TEXT NOT NULL DEFAULT '[]',
  export_requirements_json TEXT NOT NULL DEFAULT '{}',
  category_overrides_json TEXT NOT NULL DEFAULT '[]',
  owner_id TEXT NOT NULL,
  approval_status TEXT NOT NULL DEFAULT 'draft',
  approved_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_art_direction_profiles_project
  ON art_direction_profiles(project_id, category, version DESC);

CREATE TABLE IF NOT EXISTS asset_production_recipes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT,
  name TEXT NOT NULL,
  asset_category TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  art_bible_version INTEGER NOT NULL,
  profile_id TEXT,
  supported_providers_json TEXT NOT NULL DEFAULT '[]',
  required_capabilities_json TEXT NOT NULL DEFAULT '[]',
  required_reference_roles_json TEXT NOT NULL DEFAULT '[]',
  generation_settings_json TEXT NOT NULL DEFAULT '{}',
  prompt_template TEXT NOT NULL,
  negative_prompt_template TEXT,
  processing_pipeline_json TEXT NOT NULL DEFAULT '[]',
  validation_criteria_json TEXT NOT NULL DEFAULT '[]',
  export_config_json TEXT NOT NULL DEFAULT '{}',
  unity_import_settings_json TEXT NOT NULL DEFAULT '{}',
  owner_id TEXT NOT NULL,
  approval_state TEXT NOT NULL DEFAULT 'draft',
  approved_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_asset_production_recipes_project
  ON asset_production_recipes(project_id, asset_category, updated_at DESC);

CREATE TABLE IF NOT EXISTS asset_production_contracts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT,
  user_id TEXT NOT NULL,
  agent_id TEXT,
  asset_id TEXT NOT NULL,
  asset_category TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  art_bible_version INTEGER NOT NULL,
  profile_id TEXT NOT NULL,
  profile_version INTEGER NOT NULL,
  recipe_id TEXT,
  recipe_version INTEGER,
  character_id TEXT,
  reference_ids_json TEXT NOT NULL DEFAULT '[]',
  reference_hashes_json TEXT NOT NULL DEFAULT '{}',
  target_provider_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  negative_prompt TEXT,
  compiled_package_json TEXT NOT NULL,
  technical_requirements_json TEXT NOT NULL DEFAULT '{}',
  expected_outputs_json TEXT NOT NULL DEFAULT '[]',
  processing_pipeline_json TEXT NOT NULL DEFAULT '[]',
  validation_criteria_json TEXT NOT NULL DEFAULT '[]',
  target_directories_json TEXT NOT NULL DEFAULT '[]',
  estimated_cost_usd REAL,
  cost_limit_usd REAL,
  cost_estimate_status TEXT NOT NULL DEFAULT 'unavailable',
  approval_status TEXT NOT NULL DEFAULT 'awaiting_approval',
  approved_by TEXT,
  approved_at TEXT,
  invalidation_reason TEXT,
  recovery_strategy TEXT NOT NULL DEFAULT 'preserve_previous_revisions',
  contract_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_asset_production_contracts_project
  ON asset_production_contracts(project_id, approval_status, updated_at DESC);

CREATE TABLE IF NOT EXISTS art_direction_impact_reports (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  from_art_bible_version INTEGER,
  to_art_bible_version INTEGER NOT NULL,
  affected_profile_ids_json TEXT NOT NULL DEFAULT '[]',
  affected_recipe_ids_json TEXT NOT NULL DEFAULT '[]',
  affected_contract_ids_json TEXT NOT NULL DEFAULT '[]',
  invalidated_contract_ids_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL,
  migration_plan_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_art_direction_impact_project
  ON art_direction_impact_reports(project_id, created_at DESC);
