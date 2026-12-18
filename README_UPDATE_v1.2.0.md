# GameDev AI Workspace — v1.2.0 Release Notes (Deterministic Agent Execution Framework)

**v1.2.0** is an incremental, backward-compatible update on top of `v1.1.0` that introduces the **Deterministic Agent Execution Framework** while preserving 100% of existing projects, SQLite data, Gemini CLI sessions, Git history, Approval Gates, and Multi-Agent Team Collaboration features.

---

## What's New in v1.2.0

### 1. Three Configurable Execution Modes
- **Flexible Mode:** Allows routine non-destructive steps within granted permissions, logs every action, and requires approval for destructive or sensitive operations.
- **Controlled Mode:** Requires a validated structured execution plan and explicit approval before executing steps in sequence, pausing whenever an unapproved or sensitive step is reached.
- **Strict Deterministic Mode:** Pins the project state (Git commit + SHA-256 file fingerprint), records the model, prompt version, fixed random seed, available tools, dependencies, and runtime environment, locks the target file scope, blocks unplanned modifications and unauthorized tool calls, prevents silent retries, and verifies final project outcomes.
  > *Honest Determinism Note:* Strict Deterministic Mode significantly improves reproducibility and auditability at the execution layer, but cannot guarantee identical outputs from a probabilistic LLM or nondeterministic external tools.

### 2. Explicit Execution State Machine & Structured Task Specs
- Persisted lifecycle transitions in SQLite: `IDLE -> PLANNING -> VALIDATION -> AWAITING_APPROVAL -> EXECUTING -> VERIFYING -> COMPLETED` (plus `REJECTED`, `FAILED`, `CANCELLED`, `BLOCKED`, and `ROLLBACK_REQUIRED`).
- Backend-enforced validation of every task specification, RBAC permission, path boundary (`resolveWithinProject`), and idempotency key (preventing duplicate tool execution on retries).

### 3. Project Fingerprinting, Multi-Agent Locks, Verification, Safe Rollback & Replay
- **Drift Detection:** Detects unexpected external/teammate edits mid-execution and transitions safely to `BLOCKED` rather than overwriting newer changes.
- **Multi-Agent Consistency:** Integrates with Team file claims and task-level file locks to prevent concurrent conflicting agent modifications without silent auto-merges.
- **Post-Task Verification & Safe Rollback:** Validates expected outcomes and unexpected-change checks, records unified diffs, and rolls back only task-modified files while preserving unrelated user or newer teammate edits.
- **Crash Recovery & Audited Replay:** Automatically recovers interrupted tasks into `ROLLBACK_REQUIRED` on startup and supports safe replay while requiring renewed authorization for non-idempotent side-effect steps.

### 4. Backward-Compatible SQLite Migration `003`
- Additive `003_deterministic_execution.sql` migration upgrades existing `v1.0.0` and `v1.1.0` databases in-place without erasing or resetting any user data.

---

## Upgrading & Publishing to GitHub

1. **Upgrade on Windows 11:** Run `GameDev-AI-Workspace-Setup-1.2.0.exe` directly over `v1.0.0` or `v1.1.0`, or extract `GameDev-AI-Workspace-Windows11.zip` and double-click `build-windows-exe.bat`.
2. **Upload to GitHub:** Extract `GameDev-AI-Workspace-Windows11.zip` and double-click **`publish-to-github.bat`**. Pushing tag `v1.2.0` automatically triggers GitHub Actions to build and attach the Windows `.exe` installer, portable `.exe`, and `.zip` archive to your GitHub Release.
