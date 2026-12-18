# SQLite Database Schema (Source-Generated)

Migrations directory: `backend/database/migrations/` (11 ordered migrations).

### 001_initial_schema.sql
- Tables (11): `schema_migrations`, `projects`, `conversations`, `messages`, `agent_sessions`, `tasks`, `operations`, `approval_requests`, `file_snapshots`, `git_checkpoints`, `app_settings`
### 002_team_collaboration.sql
- Tables (5): `teams`, `team_members`, `shared_knowledge`, `sync_events`, `team_activity_events`
### 003_deterministic_execution.sql
- Tables (5): `execution_tasks`, `execution_tool_calls`, `execution_state_transitions`, `execution_file_snapshots`, `execution_file_locks`
### 004_execution_hardening.sql
- Tables (0): ALTER TABLE / indexes only
### 005_hybrid_execution_providers.sql
- Tables (4): `provider_configurations`, `provider_worktrees`, `provider_operation_events`, `provider_health_checks`
### 006_orca_provider_sessions_and_switching.sql
- Tables (2): `provider_sessions`, `provider_switch_audit`
### 007_project_art_direction.sql
- Tables (8): `art_bibles`, `art_bible_versions`, `reference_assets`, `character_profiles`, `art_direction_profiles`, `asset_production_recipes`, `asset_production_contracts`, `art_direction_impact_reports`
### 008_animation_studio_and_lineage.sql
- Tables (9): `animation_projects`, `animation_tasks`, `animation_generation_jobs`, `animation_asset_versions`, `asset_processing_operations`, `visual_consistency_runs`, `visual_consistency_results`, `unity_asset_imports`, `animation_cost_budgets`
### 009_skeletal_2d_animation.sql
- Tables (2): `skeletal_2d_rigs`, `skeletal_2d_clips`
### 010_character_3d_animation.sql
- Tables (2): `character_3d_skeletons`, `character_3d_motion_clips`
### 011_token_efficiency_benchmark.sql
- Tables (9): `token_model_invocations`, `token_tool_invocations`, `token_conversation_summaries`, `token_knowledge_lifecycle`, `token_analysis_cache`, `token_agent_handoffs`, `token_budget_policies`, `token_benchmark_runs`, `token_benchmark_records`
