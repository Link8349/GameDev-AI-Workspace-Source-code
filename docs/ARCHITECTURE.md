# GameDev AI Workspace — Technical Architecture

## 1. Module Separation

| Directory | Responsibility |
| --- | --- |
| `shared/` | Cross-process TypeScript domain models (`types.ts`) and strict Zod IPC validation schemas (`ipcSchemas.ts`). |
| `electron/main/` | Privileged desktop lifecycle (`index.ts`) and Zod-validated IPC router (`ipcHandlers.ts`). |
| `electron/preload/` | Frozen `contextBridge` API (`gamedevBridge`) with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. |
| `backend/database/` | Real SQLite persistence (`node:sqlite` `DatabaseSync`) with versioned SQL migrations (`migrations/001_initial_schema.sql`) and 100% parameterized queries. |
| `backend/filesystem/` | Project-root path confinement, symlink escape checks, binary asset guards, SHA-256 external modification detection, and source search. |
| `backend/permissions/` | Strict `READ` / `PROPOSE` / `EXECUTE` state machine with SHA-256 payload integrity verification so tampered tool arguments cannot execute after approval. |
| `backend/history/` | Standalone pre-change file snapshots, full-task rollback, audited restore logging, and startup crash recovery for interrupted `in_progress` tasks. |
| `backend/git/` | Native Git CLI wrapper (`spawn('git', args, { shell: false })`) with non-destructive checkpoints, branch management, commits, and safe reverts. |
| `backend/agent/` | `GeminiAgentAdapter` abstraction, `LocalGeminiCliAdapter`, and budget-capped project context selector (`contextSelector.ts`). |
| `integrations/unity/` | First-priority Unity project detection/inspection and extensible `UnityEditorBridge` interface. |
| `integrations/unreal/` | Isolated Unreal Engine `.uproject`/C++/Content Browser architecture interfaces (zero coupling with Unity). |
| `src/` | React + TypeScript + Tailwind + bundled Monaco Editor frontend with transparent runtime switch (`window.gamedevBridge` vs clearly labeled `BrowserPreviewWorkspaceAdapter`). |

## 2. Gemini CLI Communication Strategy

- **No separate API keys**: Connects to the user's already-installed, already-authenticated local `gemini` CLI executable (`where gemini` / `%APPDATA%\npm\gemini.cmd`). Never stores OAuth credentials or API keys in SQLite.
- **Replaceable Adapter**: The UI and IPC layer talk exclusively to the `GeminiAgentAdapter` interface.
- **Transport**: Uses structured streaming JSON (`--output-format stream-json`) with persistent session resumption (`--resume <session_id>`) and structured event parsing, while keeping an ACP (Agent Communication Protocol) transport slot cleanly swappable without touching React components.
- **Safety Posture**: Strictly forbids `--yolo` or auto-approve flags. Gemini runs in `READ` / `PROPOSE` posture and every proposed mutation enters the approval queue.

## 3. Filesystem Permission Model

1. **READ**: Authorized project files inside `projectRoot` can be inspected without individual prompts. Protected paths (`.git/`, `Library/`) and symlink escapes outside `projectRoot` are blocked by `resolveWithinProject()`.
2. **PROPOSE**: Agent-proposed edits/creates/deletes/renames are converted into unified & side-by-side diffs with a SHA-256 hash of the canonical operation payload.
3. **EXECUTE**: Only explicitly approved operations whose execution payload matches the exact approved SHA-256 digest can write to disk. Binary game assets (`.fbx`, `.png`, `.uasset`, `.dll`, etc.) cannot be overwritten as text.

## 4. Git Checkpoint & Rollback Strategy

Before any approved task modifies files:
1. Inspect repository status (`git status --porcelain=v1`) to detect uncommitted user edits.
2. Run `git stash create` (creates a commit object representing the exact working tree + index **without modifying the working tree or index**) and pin it to `refs/gamedev-ai/checkpoints/<taskId>`.
3. Independently capture pre-change file content snapshots in SQLite (`file_snapshots`) so recovery works even if the project is not a Git repository.
4. Apply the approved file changes and record every step in `operations`.
5. Restoring a file or rolling back a task restores only the affected files (preserving unrelated user changes) and records the restoration itself in the activity log.

## 5. Implementation Milestone Record

- **Implemented & Unit-Tested (Phase 1 + Core Foundations for Phases 2–5)**:
  - Electron main/preload scaffold, Windows NSIS packaging config, Zod IPC validation.
  - SQLite 10-table migration schema (`projects`, `conversations`, `messages`, `agent_sessions`, `tasks`, `operations`, `approval_requests`, `file_snapshots`, `git_checkpoints`, `app_settings`).
  - Hardened filesystem boundary, external-edit conflict detection, binary asset guard, code search.
  - Permission manager with payload-hash verification and Monaco side-by-side Diff Approval UI.
  - Native Git CLI wrapper with non-destructive checkpoints, commits, branches, and safe revert.
  - Standalone pre-change snapshots, file/task rollback, crash recovery.
  - Unity project detector/inspector + isolated Unreal adapter skeleton.
  - `LocalGeminiCliAdapter` discovery, streaming JSON session runner, and cancellation.
- **Requires Verification on Local Windows Desktop Runtime**:
  - Live `LocalGeminiCliAdapter` spawning against your local Windows `gemini.cmd` installation and OAuth session.
  - Native Electron folder picker (`dialog.showOpenDialog`) and Windows Explorer launch (`shell.openPath`).
  - Phase 5 live Unity Editor IPC automation & Phase 6 Unreal Blueprint graph integration.
