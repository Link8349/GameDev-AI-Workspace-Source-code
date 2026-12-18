# Changelog

All notable changes to **GameDev AI Workspace** are documented in this file.

## [1.2.0] - 2026-12-16

### Added
- **Deterministic Agent Execution Framework:** Added `Execution` workspace view in the top bar and an inline Execution Mode switcher inside the Gemini Agent header.
- **Three Execution Modes:** Configurable **Flexible**, **Controlled**, and **Strict Deterministic** execution modes with explicit communication that execution-layer determinism cannot guarantee identical outputs from a probabilistic LLM or nondeterministic external tools.
- **Explicit Execution State Machine:** Backend-enforced, SQLite-persisted lifecycle (`IDLE -> PLANNING -> VALIDATION -> AWAITING_APPROVAL -> EXECUTING -> VERIFYING -> COMPLETED`, plus `REJECTED`, `FAILED`, `CANCELLED`, `BLOCKED`, and `ROLLBACK_REQUIRED`).
- **Centralized Tool & File Operation Controller:** Backend enforcement of RBAC permissions, path boundary confinement, sensitive-operation double approval, unplanned modification rejection, and SQLite idempotency keys preventing duplicate tool execution.
- **Project State Fingerprinting & Multi-Agent Lock Consistency:** Captures Git commit + SHA-256 file hashes + environment snapshot, blocks execution on unexpected external drift, and coordinates with Team file claims and task-level locks to prevent concurrent uncoordinated edits.
- **Post-Task Verification, Crash Recovery, Safe Rollback & Audited Replay:** Verifies expected outcomes and zero unexpected changes, recovers interrupted tasks on startup, rolls back task files without clobbering newer external edits, and blocks blind replay of non-idempotent side effects without renewed authorization.
- **SQLite Migration `003_deterministic_execution.sql`:** Additive, backward-compatible migration preserving 100% of existing `v1.0.0` and `v1.1.0` data.
- **Automated Test Suite (`tests/deterministicExecution.test.ts`):** 10 new integration tests covering Migration `003`, unauthorized ops, state drift, idempotency, crash recovery, concurrent agent locks, failed validation, rollback safety, and replay authorization (21/21 total tests passing).

## [1.1.0] - 2026-12-15

### Added
- **Multi-Agent Team Collaboration Workspace:** Added `Team` view in the top bar, `Team Collaboration` rail section in the left sidebar, `Team Feed` tab in the bottom panel, and `Team Coordination` panel inside the `File Info` inspector.
- **Team Members & Independent Agents:** Manage team rosters with role-based permissions (`owner`, `lead`, `developer`, `reviewer`), independent per-member local Gemini CLI agent tracking, branch presence, and zero shared credentials.
- **Soft File Claims & Overlap Conflict Detection:** Claim or release files and detect medium-risk script overlaps and high-risk `.unity` / `.prefab` / `.asset` / `.uasset` scene-lock conflicts.
- **Shared Project Intelligence:** Publish, search, filter, link to files, and pin team knowledge notes so pinned/relevant entries and active teammate file claims are automatically injected into each teammate's Gemini CLI context preamble.
- **Centralized Hosting & Synchronization:** Configure shared Git origin URL, integration branch, Team Sync Hub endpoint, live SSE synchronization (`/api/team/stream`), and inspect full Sync History.
- **SQLite Migration `002_team_collaboration.sql`:** Backward-compatible additive migration preserving 100% of existing `v1.0.0` user data on in-place upgrade.
- **GitHub Automation:** Added GitHub Pages deployment workflow, tagged GitHub Release `.exe` builder, issue/PR templates, and `publish-to-github.bat`.

### Fixed
- Prevented false self-overlap warnings when `activeMemberId` is omitted during initial workspace loading.
- Fixed bottom panel tab clipping at `1440x900` so `Output` and `Team Feed` stay visible without horizontal cut-off.
- Updated Windows desktop packaging notices, batch output labels, and docs to `1.1.0`.

## [1.0.0] - 2026-12-15

### Added
- Initial stable release of **GameDev AI Workspace** for Windows 11.
- Local Gemini CLI adapter with `READ` / `PROPOSE` / `EXECUTE` permission boundaries.
- Integrated Monaco Code Editor and side-by-side Diff Viewer with per-file and batch approvals.
- Unity project inspection and Unreal Engine preview adapter.
- Non-destructive Git checkpoints, branch/commit/safe-revert tooling, and standalone pre-change snapshot rollback.
- Local SQLite persistence (`001_initial_schema.sql`) and Windows 11 Electron NSIS + Portable `.exe` packaging.
