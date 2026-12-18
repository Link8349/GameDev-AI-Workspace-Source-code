-- Migration 004: Deterministic Execution Plan Integrity Hardening
-- Backward-compatible additive migration preserving all v1.0.0, v1.1.0, and v1.2.0 tables and data.

ALTER TABLE execution_tasks ADD COLUMN approved_plan_hash TEXT;
