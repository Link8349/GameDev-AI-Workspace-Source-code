# Changelog

All notable changes to **GameDev AI Workspace** are documented in this file.

## [1.2.1] - 2026-12-31

### Added
- **Windows 11 Auto-Updater & Release Pipeline:** Added `electron-updater` integration targeting GitHub Releases with NSIS differential `.blockmap` updates, manual approval gates for Download and Install, pre-update SQLite database backup, active-work safety checks, Portable release notifications, and automated `.github/workflows/release.yml` verification (`latest.yml`, SHA-512, `SHA256SUMS.txt`, and `RELEASE_NOTES.md`).
- **Git Remote Sync Guide:** Added Tutorial 15 covering Git remote configuration, pull/push, and conflict resolution in both the in-app Help workspace and `docs/USER_GUIDE.md`.

### Security
- **API Network & Authentication Hardening:** Bound the Express server to `127.0.0.1` by default (honoring `HOST` / Cloud Run `K_SERVICE`), rejected non-loopback state-changing requests missing an `Origin` header with `403`, required authentication on state-changing `/api/team/*`, `/api/execution/*`, `/api/art-direction/*`, `/api/animation/*`, and `/api/tokens/*` endpoints, made `GET /api/team/workspace/:projectId` strictly read-only, and added bounded SSE client limits.
- **Server-Derived RBAC Identity:** Derived team actor identity from the authenticated session (and trusted local identity in Electron main process) instead of trusting client-supplied `actorMemberId`.
- **Electron Window Navigation & IPC Origin Guards:** Added `will-navigate`, `will-redirect`, `will-attach-webview`, and `setWindowOpenHandler` allow-list guards on the Electron main window, and tightened `isTrustedRendererOrigin()` to match the exact resolved `dist/index.html` path.

### Fixed
- **CI Lockfile & Documentation Sync:** Synchronized `package-lock.json` (including `electron-updater` and database/auth packages) so `npm ci` passes cleanly across all workflows, aligned migration range documentation to `Migrations 001–013`, updated documentation completeness tests, and added `saved-versions/` and `*.sqlite*` to `.gitignore`.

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
