/**
 * Authoritative registry of SQLite schema migrations shipped in backend/database/migrations/.
 * Shared between renderer documentation/modals and backend verification tests so the
 * Runtime Guide never drifts from the actual migration count on disk.
 */
export const SQLITE_MIGRATION_FILES = [
  '001_initial_schema.sql',
  '002_team_collaboration.sql',
  '003_deterministic_execution.sql',
  '004_execution_hardening.sql',
  '005_hybrid_execution_providers.sql',
  '006_orca_provider_sessions_and_switching.sql',
  '007_project_art_direction.sql',
  '008_animation_studio_and_lineage.sql',
  '009_skeletal_2d_animation.sql',
  '010_character_3d_animation.sql',
  '011_token_efficiency_benchmark.sql',
  '012_snapshots_project_created_index.sql',
  '013_trusted_identity_and_shared_project_mind.sql',
] as const;

export const SQLITE_MIGRATION_COUNT = SQLITE_MIGRATION_FILES.length;

function extractMigrationPrefix(filename: string): string {
  const match = /^(\d+)_/.exec(filename);
  return match ? match[1] : filename;
}

export const SQLITE_MIGRATION_FIRST = extractMigrationPrefix(SQLITE_MIGRATION_FILES[0]);
export const SQLITE_MIGRATION_LAST = extractMigrationPrefix(
  SQLITE_MIGRATION_FILES[SQLITE_MIGRATION_FILES.length - 1],
);

export const SQLITE_MIGRATION_RANGE_LABEL = `Migrations ${SQLITE_MIGRATION_FIRST}–${SQLITE_MIGRATION_LAST}`;
