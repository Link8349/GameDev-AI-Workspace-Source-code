-- Migration 012: Phase 3 (QPO-03) — Add verified C1 index only.
-- Strictly additive and backward-compatible with Migrations 001–011.
-- Eliminates full table scan + temp B-tree sort for WorkspaceDatabase.listFileSnapshots(projectId):
--   SELECT * FROM file_snapshots WHERE project_id = ? ORDER BY created_at DESC
--
-- Scope note: C2 (task_id, created_at DESC), C3 (execution_tasks state, updated_at),
-- and C4 (execution_file_locks project_id, acquired_at) were intentionally NOT added.
-- Safe manual rollback SQL (if ever needed):
--   DROP INDEX IF EXISTS idx_snapshots_project_created;

CREATE INDEX IF NOT EXISTS idx_snapshots_project_created
  ON file_snapshots(project_id, created_at DESC);
