# GameDev AI Workspace — Operational User Guide

**Documentation Version:** `v1.2.1`  
**Target Release Scope:** v1.2.1 (Windows 11 Auto-Updater & GitHub Releases Pipeline; Security Hardening; Native Unity CLI & Optional Unity Pipeline Integration; Complete Beginner Operational User Guide; Animation Art Studio with 2D Frame-by-Frame, Module B: 2D Skeletal Animation, and Module C: 3D Character Animation Active; Token Benchmark & Context Engineering Lab; Project Art Direction System; Hybrid Native Gemini + Orca Execution Architecture; Deterministic Execution Framework; Safe Git Worktrees; and Team Collaboration)

> **Truthfulness Policy:** This guide documents ONLY features that exist and operate in the current codebase. Every capability is explicitly labeled using one of four statuses:
> - **Available** — Implemented and functional in the current release.
> - **Available with limitations** — Functional, with explicit runtime or environment caveats noted below.
> - **Requires external configuration or credentials** — Requires user-installed external tools (such as `@google/gemini-cli`, standalone `unity` CLI, Unity Editor, Orca CLI, or local Git remotes) or server-side API credentials (`GEMINI_API_KEY`) not bundled with the app.
> - **Planned / Not yet implemented** — Scheduled for future approved implementation phases (Global Phase 7 or deferred releases); NOT functional yet.

---

## Table of Contents

1. [Feature Availability Matrix](#feature-availability-matrix)
2. [Chapter A — Getting Started](#chapter-a--getting-started)
3. [Chapter B — Main Workspace and Project Explorer](#chapter-b--main-workspace-and-project-explorer)
4. [Chapter C — Agent Execution and Deterministic Framework](#chapter-c--agent-execution-and-deterministic-framework)
5. [Chapter D — Team Workspace and Collaboration](#chapter-d--team-workspace-and-collaboration)
6. [Chapter E — Git and Version Control](#chapter-e--git-and-version-control)
7. [Chapter F — Project Art Direction System](#chapter-f--project-art-direction-system)
8. [Chapter G — Animation Art Studio](#chapter-g--animation-art-studio)
9. [Chapter H — Asset Production Recipes (Basic Version)](#chapter-h--asset-production-recipes-basic-version)
10. [Chapter I — Visual Consistency Validator](#chapter-i--visual-consistency-validator)
11. [Chapter J — Complete Asset Lineage and Version History](#chapter-j--complete-asset-lineage-and-version-history)
12. [Chapter K — Unity Integration](#chapter-k--unity-integration)
13. [Chapter L — Cloud Providers, Costs, and Security](#chapter-l--cloud-providers-costs-and-security)
14. [Chapter M — Token Benchmark & Context Engineering Lab](#chapter-m--token-benchmark--context-engineering-lab)
15. [Chapter N — Native Unity CLI & Optional Unity Pipeline](#chapter-n--native-unity-cli--optional-unity-pipeline)
16. [Chapter O — Help, Settings, Modals, Utilities & Status Indicators](#chapter-o--help-settings-modals-utilities--status-indicators)
17. [Practical Tutorials and End-to-End Workflows (Tutorials 1–15)](#practical-tutorials-and-end-to-end-workflows)
   - [Tutorial 1: Connecting a New Unity Project and Asking the Agent to Analyze It](#tutorial-1-connecting-a-new-unity-project-and-asking-the-agent-to-analyze-it)
   - [Tutorial 2: Asking the Agent to Implement a Gameplay Feature with Approval and Verification](#tutorial-2-asking-the-agent-to-implement-a-gameplay-feature-with-approval-and-verification)
   - [Tutorial 3: Reviewing an Execution Plan and Safely Approving File Modifications](#tutorial-3-reviewing-an-execution-plan-and-safely-approving-file-modifications)
   - [Tutorial 4: Recovering from an Unsuccessful Agent Operation](#tutorial-4-recovering-from-an-unsuccessful-agent-operation)
   - [Tutorial 5: Collaborating with Another Team Member on the Same Project](#tutorial-5-collaborating-with-another-team-member-on-the-same-project)
   - [Tutorial 6: Creating a Project Art Bible and Adding Character References](#tutorial-6-creating-a-project-art-bible-and-adding-character-references)
   - [Tutorial 7: Generating a Consistent 2D Character Animation Using the Art Direction System](#tutorial-7-generating-a-consistent-2d-character-animation-using-the-art-direction-system)
   - [Tutorial 8: Reviewing and Correcting a Generated Animation](#tutorial-8-reviewing-and-correcting-a-generated-animation)
   - [Tutorial 9: Exporting and Importing an Animation into Unity](#tutorial-9-exporting-and-importing-an-animation-into-unity)
   - [Tutorial 10: Tracking an Asset from Original Generation Through Processing, Approval, and Unity Import](#tutorial-10-tracking-an-asset-from-original-generation-through-processing-approval-and-unity-import)
   - [Tutorial 11: Reusing an Existing Recipe for a New Asset](#tutorial-11-reusing-an-existing-recipe-for-a-new-asset)
   - [Tutorial 12: Replaying a Previous Processing Workflow Without Repeating Cloud Generation](#tutorial-12-replaying-a-previous-processing-workflow-without-repeating-cloud-generation)
   - [Tutorial 13: Checking Unity CLI Diagnostics, Running Edit Mode Tests, and Safely Building a Unity Project](#tutorial-13-checking-unity-cli-diagnostics-running-edit-mode-tests-and-safely-building-a-unity-project)
   - [Tutorial 14: Complete Beginner Quickstart — First Launch to Safe Code Edit and Snapshot Recovery](#tutorial-14-complete-beginner-quickstart--first-launch-to-safe-code-edit-and-snapshot-recovery)
   - [Tutorial 15: Full Git Remote Sync, Selective Commits, and Conflict Resolution](#tutorial-15-full-git-remote-sync-selective-commits-and-conflict-resolution)
18. [Plain-English Beginner Glossary](#plain-english-beginner-glossary)
19. [Beginner Troubleshooting & Safe Recovery Playbook](#beginner-troubleshooting--safe-recovery-playbook)

---

## Feature Availability Matrix

| Subsystem / Feature | Status | Notes |
| --- | --- | --- |
| Project Explorer, File Editor & Code Search | **Available** | Real disk access on Electron Desktop; virtual project in Browser Preview. |
| Local Gemini CLI Integration (Native Agent Bridge) | **Requires external configuration or credentials** | Requires local `@google/gemini-cli` installation and Google sign-in on Desktop. |
| Unified Execution Provider Interface & Health Discovery | **Available** | Native Agent Bridge active with `FULL` approval enforcement; Orca CLI adapter inspects local Orca installation live. |
| Orca-managed Agent Execution (Orca CLI) | **Available with limitations** *(Requires external configuration or credentials)* | Requires local Orca Desktop & CLI (`>= 0.5.0`) or `GAMEDEV_ORCA_BIN`. Strictly blocks `--yolo`; remains fail-closed (`INSUFFICIENT` / `UNVERIFIED`) unless verified mutation interception hooks are reported. |
| Safe Provider Switching & External Change Detection | **Available** | Enforces One Task, One Active Execution Owner, stops active sessions, reconciles filesystem/Git state, increments attempt number, and invalidates prior approvals. |
| Deterministic Agent Execution Framework (Flexible / Controlled / Strict) | **Available** | Full state machine, plan hashing, RBAC, path boundary enforcement, verification, rollback, replay. |
| Managed Git Worktrees & Safe Removal | **Available with limitations** | Real Git worktrees run on Electron Desktop local Git repositories; dirty worktrees are protected from deletion. |
| Team Workspace, RBAC Roles, Shared Knowledge & File Claims | **Available** | Persisted in SQLite; personal chats and credentials remain strictly private. |
| Git Integration & Remote Sync (Fetch, Pull, Push, Conflicts, Checkpoints) | **Available with limitations** | Full remote sync (Connect Remote, automatic read-only Fetch, approval-gated selective Commit/Pull/Push/Abort Merge, pre-pull checkpoints, and Conflict Resolution) works on Desktop; remote auth uses workstation SSH/GCM credentials. |
| Live Agent Activity Card (Gemini Agent Tab) | **Available** | Displays real observed execution phases, elapsed timer, expandable steps, live streaming preview, Stop/Approval actions at the bottom of chat, then replaces with the final response + collapsible completed summary bar. |
| In-App Help & Documentation + Contextual Help Tooltips | **Available** | Searchable guide, Markdown export, Print/PDF, and contextual popovers. |
| Project Art Direction System (Chapter F) | **Available** | Versioned Project Art Bible (7 categories, 5 rule tiers), Reference Library & 8 explicit roles with SHA-256 hashing, Persistent Character Identity, 8 Production Profiles, Art Direction Compiler, Asset Production Contracts, Change Impact Analysis, and backend enforcement. |
| Asset Production Recipes — Basic System (Chapter H) | **Available** | Create, edit, version, save, and reuse Recipes bound to an Art Bible & Production Profile; reuse always compiles a new contract requiring explicit approval. |
| Animation Art Studio — 2D Frame-by-Frame (Chapter G) | **Available with limitations** | End-to-end 2D sprite animation workflow, local deterministic PNG processing, spritesheet packing, timeline player, frame revision, and operation replay. Real cloud image generation requires `GEMINI_API_KEY`; non-production local test fixture is clearly labeled `NON-PRODUCTION TEST FIXTURE`. |
| Animation Art Studio — 2D Skeletal Animation (Chapter G) | **Available with limitations** | End-to-end structured 2D skeletal rig & animation workflow: layered RGBA PNG character parts, acyclic bone hierarchy, joint constraints, interactive 2D Canvas player with toggleable bone/joint overlay, immutable keyframe & layer Z-order motion editor, and skeletal validation. Uses local deterministic rig authoring (`local_skeletal_2d_authoring`); raster-only cloud providers (`gemini_cloud_image`) are blocked from falsely producing skeletal rig data. |
| Animation Art Studio — 3D Character Animation (Chapter G) | **Available with limitations** | End-to-end deterministic 3D character animation workflow: Unity Humanoid (15-bone required map) and Generic (quadruped) 3D skeletons, Text-to-Motion presets, Root Motion (`in_place`, `apply_root_motion`, `bake_into_pose`), interactive Canvas 3D forward-kinematics orbit viewport, immutable 3D keyframe & root-motion revisions, and explicit skeleton retargeting compatibility checks (`local_motion_3d_authoring`, $0 cloud cost). Reference-Video-to-Motion and cloud Text-to-Motion (`planned_3d_motion_cloud`) remain `BLOCKED_BY_MISSING_CREDENTIALS`; native binary `.fbx` is **never** fabricated (`nativeFbxFabricated: false`). |
| Animation Art Studio — VFX & Environment Animation (Chapter G) | **Planned / Not yet implemented** | Represented in architecture and UI; backend returns `501 ANIMATION_TYPE_NOT_IMPLEMENTED`. Scheduled for Global Phase 7. |
| Visual Consistency Validator (Chapter I) | **Available** | Real on-disk RGBA PNG checks, 2D Skeletal topology/layer/keyframe checks, and 7 3D Character Animation checks (`char3d_structured_data_present`, `char3d_skeleton_topology_acyclic`, `char3d_unity_rig_and_humanoid_mapping`, `char3d_retargeting_compatibility`, `char3d_root_motion_consistency`, `char3d_export_format_truthfulness`, and `char3d_motion_naturalness_subjective`). Subjective checks remain `UNVERIFIED` requiring human review. |
| Complete Asset Lineage & Production History (Chapter J) | **Available** | Immutable lineage chain (`1.2.0-phase6`) across Art Bible, References, Profile, Recipe, Contract, Job, Processing Operations, Structured 2D Skeletal Rig & Clip data, Structured 3D Character Skeleton & Motion Clip data (`motion3dData` with `nativeFbxFabricated: false`), Validation Runs, Review, Unity Imports, Git Checkpoints, and Revision History; exportable as privacy-redacted JSON. |
| Unity Asset Importer — 2D Frame-by-Frame (Chapter K) | **Available** | Plans spritesheet, frames, TextureImporter `.meta` with Multiple slices, `_Clip.anim` YAML, and `_AnimationData.json`; enforces explicit human approval, overwrite confirmation, pre-import binary backups, Git checkpoint, 4-check post-import validation, and selective rollback. |
| Unity Asset Importer — 2D Skeletal Animation (Chapter K) | **Available with limitations** | Exports layered part PNGs + single-sprite `.png.meta`, `_SkeletalRig.json`, `_SkeletalClip.json`, `_SkeletalClip.anim` Unity YAML bone transform curves, `_Unity2DSkeletalSetup.json` declaring verified package `com.unity.2d.animation`, and `_preview_spritesheet.png`; enforces human approval, overwrite confirmation, pre-import backups, 4 post-import skeletal checks, and selective rollback. Never fabricates third-party Spine or Live2D compatibility. |
| Unity Asset Importer — 3D Character Animation (Chapter K) | **Available with limitations** | Exports `_Skeleton3D.json`, `_MotionClip3D.json`, `_Motion3D.anim` Unity YAML 3D bone curves (`localEulerAnglesRaw.x/y/z`, `m_LocalPosition`), `_Unity3DAvatarSetup.json` (Humanoid `animationType=3` / Generic `animationType=2`, `humanDescription` bone map, root motion settings, explicit FBX non-fabrication disclosure), and optional `_preview_turntable.png`; runs 4 post-import disk checks verifying zero `.fbx` files were fabricated, with human approval, overwrite protection, pre-import backups, and selective rollback. |
| Unity Asset Importer — VFX & Environment (Chapter K) | **Planned / Not yet implemented** | Scheduled for Global Phase 7. |
| Cloud Generation Providers, Cost Controls & Budgets (Chapter L) | **Available with limitations** *(Requires external configuration or credentials)* | Provider registry with `gemini_cloud_image` (`GEMINI_API_KEY` server-side only; raster visual only, `supportsStructuredSkeletalRig: false`, `supportsStructured3DMotion: false`), `local_skeletal_2d_authoring`, `local_motion_3d_authoring` ($0 cloud cost, `supportsStructured3DMotion: true`, `supportsReferenceVideoToMotion: false`, `supportsNativeFbxExport: false`), `local_test_fixture_2d`, `local_test_fixture_3d` (non-production fixtures), `planned_3d_motion_cloud` (`BLOCKED_BY_MISSING_CREDENTIALS`), per-job/project/user budget limits (`COST_LIMIT_REACHED`), idempotency deduplication, and local vs remote cancellation tracking. |
| Token Benchmark & Context Engineering Lab (Chapter M) | **Available with limitations** | Runs reproducible Benchmark Suites (A–H; Suite D Blender is explicitly Deferred), compares context-engineering strategies in the Context Engineering Lab, enforces token Governance & Budgets, exports JSON/Markdown reports, and distinguishes `Provider-Reported`, `Locally Estimated`, and `Workflow Proxy` provenance without fabricating provider metrics. |
| Native Unity CLI & Optional Unity Pipeline Integration (Chapter N) | **Available with limitations** *(Requires external configuration or credentials)* | Official standalone `unity` CLI detection (`GAMEDEV_UNITY_CLI_BIN` → `UNITY_CLI_PATH` → `PATH`), dynamic `--help` & per-subcommand capability probing, installed Editor & `ProjectVersion.txt` compatibility, main-process persisted RBAC approval authority (`Owner`/`Lead`/`Developer`; `Reviewer` rejected), local-only project profiles (`--no-cloud --bare` default vs `--no-cloud`), collision-checked Builds, Edit/Play Mode NUnit Tests, Optional Unity Pipeline (`com.unity.pipeline >= 0.8.0`, Unity 6.0+ / `6000.0+`, OS-verified `127.0.0.1` localhost-only, `unity auth` preflight, Agent Skill consent, pre-change `Packages/manifest.json` snapshot, `unity command script eval` permanently disabled), and 5 Gemini Agent Unity proposal presets. Requires user-installed `unity` CLI & Unity Editor on Windows 11 Desktop; Browser Preview honestly reports `Not Detected`. |
| Help, Settings, Modals, Utilities & Status Indicators (Chapter O) | **Available** | Beginner-friendly searchable manual (`v1.2.1`), category filters, Glossary, Troubleshooting Playbook, Contextual Help tooltips, Destructive Action confirmation modals (Cancel focused by default), Markdown export, and Print/PDF. |
| Desktop Auto-Updater (Windows 11) | **Available with limitations** | Full Windows 11 auto-update pipeline implemented: `electron-updater` service, Top Bar status indicator, Desktop Updates modal (`Top Bar → Updates`), approval-gated download progress, pre-install safety guards, pre-update SQLite backup, and GitHub Actions `v*` tag release workflow (`.github/workflows/release.yml` publishing NSIS Setup, `.blockmap`, `latest.yml`, Portable `.exe`, and `SHA256SUMS.txt`; see `docs/RELEASE_AND_AUTO_UPDATE.md`). Releases ship as `Unsigned QA Build` until Windows Authenticode secrets (`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`) are configured in GitHub Actions, and live Windows 11 installer verification requires a real `v*` tag release on Windows 11. |

---

## Chapter A — Getting Started

**Status:** Available

### A.1 Desktop Application vs Browser Preview
GameDev AI Workspace runs in two environments:
1. **Electron Desktop Application (Windows 11 / macOS / Linux)**: Full access to local Unity/Unreal directories on disk, local Git repositories, Git Worktrees, SQLite persistence in Electron `userData`, and your local `@google/gemini-cli` binary.
2. **Browser Preview (Express Hub)**: Interactive preview backed by the Express Hub (Cloud SQL PostgreSQL when configured, or local SQLite fallback `.data/gamedev-team-hub.sqlite`). File operations run inside a virtual project boundary whose custom registered projects, edits, Git branches, and conversations persist in browser `localStorage` across page reloads, while Deterministic Execution, Team Collaboration, Individual Accounts (Firebase Sign-In), Shared Project Mind, RBAC, and Approval enforcement run on the real backend.

To verify your runtime, look at the status button in the top-right corner of the **Top Bar** (`Electron Desktop` or `Browser Preview`). Click it anytime to view setup instructions or download the Windows 11 desktop package (`.zip`).

### A.2 Connecting the Local Gemini CLI (Native Agent Bridge)
**Status:** Requires external configuration or credentials

1. Install the official Gemini CLI globally:
   ```bash
   npm install -g @google/gemini-cli
   ```
2. Run `gemini` once in a terminal and sign in with your Google account.
3. Launch GameDev AI Workspace (Desktop) and open **Top Bar → Execution → Providers & Worktrees** or **Top Bar → Gemini Agent** to inspect live CLI detection, version, binary path, and active model.

> **Security Warning:** GameDev AI Workspace never launches Gemini with `--yolo` or any permission-bypass flag. All mutating file operations remain mediated by the Local Agent Bridge and explicit approval gates.

### A.3 Connecting & Configuring Orca (Hybrid Execution Modes)
**Status:** Available with limitations *(Requires external configuration or credentials)*

- **Native Agent Bridge (`native_gemini`) — Available**: Uses the existing Local Agent Bridge and `LocalGeminiCliAdapter` under the Deterministic Control Plane. Reports `approvalEnforcementLevel = FULL` and `executionTrustLevel = VERIFIED`.
- **Orca-managed Agent (`orca_gemini`) — Available with limitations**: Connects to an external Orca Desktop & CLI installation (`>= 0.5.0`) using official structured JSON commands (`orca status --json`, `orca agent installed --json`, `orca agent launch --agent gemini --permissions=manual --json`, `orca agent list/show/read/send --json`, `orca open --json`). Set `GAMEDEV_ORCA_BIN` if your `orca` executable is installed in a non-standard path.
- **Inspecting & Testing Orca**: Open **Top Bar → Execution → Providers & Worktrees** and scroll to **Orca Integration Settings & Diagnostics** to inspect CLI installation status, resolved executable path, version compatibility, runtime connection, Gemini agent availability, permission warnings, and use **Test Connection**, **Open Orca**, and **Recheck Capabilities**.

> **Fail-Closed Security Guarantee:** GameDev AI Workspace never launches Gemini through Orca with `--yolo` or any equivalent permission-bypass flag. Orca Manual permission mode alone is NOT proof of end-to-end mutation approval enforcement; unless verified mutation interception hooks are reported by the Orca runtime, Orca stays marked `INSUFFICIENT` / `UNVERIFIED` and is blocked from claiming Strict Deterministic completion. Native Agent Bridge remains the controlled execution provider, and unavailable choices never silently fall back to another provider.

### A.4 Registering a Unity or Unreal Project
1. Click **Register Project** in the top-right of the **Top Bar**.
2. In Electron Desktop, click **Browse Folder** and select the project root directory (for Unity, the folder containing `Assets/` and `ProjectSettings/`; for Unreal, the folder containing your `.uproject` file).
3. Confirm registration. The workspace detects engine type, engine version, and Git repository status automatically.

### A.5 Understanding the Main Workspace Layout
- **Top Bar**: Project breadcrumb, central navigation (`Editor`, `Gemini Agent`, `Execution`, `Art Direction`, `Approvals`, `Team`, `Help`), runtime indicator, and `Register Project`.
- **Left Sidebar**: `Explorer` (file tree + project-wide text search), `Projects`, `Git`, and `Team` quick switcher.
- **Center Workbench**: Active workspace view.
- **Right Inspector**: Pending approval queue, Gemini CLI status, active file details, and team file claims.
- **Bottom Panel**: `Activity`, `Recovery` (file snapshots & Git checkpoints), `Team Activity`, and `Output`.

---

## Chapter B — Main Workspace and Project Explorer

**Status:** Available

### B.1 Project Explorer & File Editor
- Expand folders in **Left Sidebar → Explorer** and click any source file (`.cs`, `.cpp`, `.h`, `.shader`, `.json`, `.md`, etc.) to open it in a tab in the **Code Editor**.
- Use the Explorer toolbar to create files/folders, rename/move entries, or delete entries (with confirmation).
- All filesystem operations enforce a strict project-root path boundary that blocks `../` path traversal and symlink escapes.
- Saving a file validates its expected SHA-256 hash so external disk edits are never silently clobbered.

### B.2 Gemini Agent Conversation, Live Activity & Project Context
- Switch to **Top Bar → Gemini Agent**.
- Attach specific scripts using the file selector chips or by clicking **Attach to Chat** from the Right Inspector while reading a file.
- The backend automatically combines your explicitly attached files, project metadata, recent activity summaries, pinned **Team Shared Knowledge**, active team file claims, and active **Execution Mode** into a structured prompt preamble.
- **Live Agent Activity Card (AI Studio-style)**: While a prompt is running, a live activity card appears directly at the bottom of the chat timeline displaying observed phases (`Preparing` → `Running` → `Using Tool` → `Streaming` → `Awaiting Approval`), a live elapsed timer, expandable step history, live streaming text preview, and a **Stop** button. When the turn finishes, the live card is replaced cleanly by the final assistant/system message with a collapsible completed-steps summary bar (`Completed in X.Xs · N steps`).

### B.3 How Approval Works Before Modifying Files
- Agent file proposals never write directly to disk without authorization.
- Staged changes appear in **Top Bar → Approvals** (and in the **Right Inspector** badge counter) with unified diffs showing exact before/after lines.
- Click **Approve** to capture a non-destructive Git checkpoint + SQLite pre-change snapshot and apply the edit, or **Reject** to discard the proposal and log the decision.

---

## Chapter C — Agent Execution and Deterministic Framework

**Status:** Available

Open **Top Bar → Execution** to access the Deterministic Agent Execution Framework.

### C.1 Execution Modes
Switch modes using the segmented control in the **Execution** header:
1. **Flexible Mode**: Routine non-destructive operations within granted RBAC permissions may proceed automatically while logging every action. Destructive or sensitive operations (`file_delete`, `shell_command`, `dependency_install`, `git_commit`, `git_branch`, `git_revert`, `config_change`) still require explicit user approval.
2. **Controlled Mode** *(Default)*: Requires a validated structured Execution Plan and explicit user approval before executing steps in order.
3. **Strict Deterministic Mode**: Pins base Git commit and SHA-256 project state fingerprint, records fixed random seed, prompt version, model, available tools, dependencies, and runtime, blocks unplanned edits and unauthorized tool calls, disallows silent retries, and requires a provider with `approvalEnforcementLevel = FULL` and `executionTrustLevel = VERIFIED`.

> **Determinism Honesty Notice:** Strict Deterministic Mode enforces explicit plans, pinned fingerprints, fixed seeds, locked file scopes, and verified tool execution. It improves reproducibility and auditability at the execution layer, but cannot guarantee identical outputs from a probabilistic LLM or nondeterministic external tools.

### C.2 Structured Task Contracts & Plan Validation
Click **New Structured Task** to stage a task contract containing:
- Task ID, Project ID, Agent ID, User ID, and assigned **Execution Provider** (immutable for that execution attempt).
- Base Git commit + SHA-256 Project State Fingerprint.
- Execution Mode, Fixed Seed, Prompt Version, Allowed/Restricted Operations, Target Files, Planned Steps, Required Approvals, Validation Criteria, and Expected Outcomes.

When you click **Validate & Stage Plan**, the backend verifies path boundaries, RBAC role permissions, target file scope, active execution locks, and team file claims before moving the task to `AWAITING_APPROVAL`.

### C.3 Execution State Machine
Valid lifecycle path:
`IDLE → PLANNING → VALIDATION → AWAITING_APPROVAL → EXECUTING → VERIFYING → COMPLETED`

Exception and safety states:
- `REJECTED` — Plan failed validation or was rejected by the user.
- `BLOCKED` — Blocked by concurrent agent lock, teammate file claim, external project drift after approval, or an unavailable mandatory verification tool.
- `VERIFICATION_FAILED` — A mandatory post-task verification check failed (cannot enter `COMPLETED`).
- `ROLLBACK_REQUIRED` — Execution error or unexpected file change detected; pre-change snapshots are preserved for rollback.
- `FAILED` / `CANCELLED` — Stopped cleanly with all locks released.

### C.4 Plan-Bound Approvals & External Drift Detection
- Approving a plan binds a cryptographic SHA-256 hash (`approvedPlanHash`) to the exact plan. Any post-approval modification invalidates approval immediately and forces fresh user sign-off.
- Before executing steps, the controller recomputes the live project fingerprint. If files changed externally after approval, the task pauses into `BLOCKED` and requires explicit revalidation (`Revalidate & Rebaseline` or `Cancel`).

### C.5 Verification, Operation Replay & Task Re-execution
- **Verification**: Runs file existence, expected SHA-256, content assertions, zero-unexpected-change checks, and configured command checks. Unavailable tools keep the task `BLOCKED`.
- **Operation Replay**: Deterministically replays recorded file steps when live workspace state matches the source task's baseline fingerprint. Blocks replay on state drift and requires renewed authorization for non-idempotent side effects.
- **Task Re-execution (Gemini)**: Creates a new attempt (`attemptNumber + 1`) with a fresh Execution Plan that always requires fresh user approval.

### C.6 Managed Git Worktrees
**Status:** Available with limitations (real Git worktree creation/removal requires Electron Desktop on a local Git repository)

Open **Execution → Providers & Worktrees** to:
- View all registered Execution Providers, their discovered capabilities (`VERIFIED`, `LIMITED`, `UNVERIFIED`, `UNSUPPORTED`), trust/enforcement levels, and click **Recheck Provider Health**.
- Inspect **Orca Integration Settings & Diagnostics**, run **Test Connection**, explicitly launch Orca Desktop via **Open Orca**, or click **Recheck Capabilities**.
- Inspect managed and unmanaged Git worktrees, branch names, dirty-state warnings, and conflicting team branch alerts.
- Create isolated per-task Git worktrees under `<parent>/.gamedev-worktrees/<project>/`.
- Safely remove clean worktrees. **Safe removal never uses `--force` and always refuses to remove the main repository or any worktree with uncommitted or untracked changes.**

### C.7 Safe Provider Switching, Launch Reliability & External Change Detection
**Status:** Available

- **One Task, One Active Execution Owner**: The backend rejects simultaneous execution of the same task across two providers and persists every provider session (`launchOperationId`, `providerSessionId`, `worktreeId`, `status`) in SQLite (`provider_sessions`).
- **Launch Idempotency**: If an Orca launch response is lost or interrupted, the provider reconciles active sessions by `launchOperationId` rather than starting a duplicate agent. A missing or unreadable session always reports `unknown` (`confirmed: false`), never `completed`.
- **External Change Detection**: In **Execution → Plan & Live Execution**, click **Check External Changes** to compare live files and Git status against the task's pinned baseline fingerprint. External changes are reported explicitly and **never** inherit prior approvals.
- **Safe Provider Switching**: Use the **Safe Provider Switching** bar on an active non-terminal task to switch providers safely. The controller pauses/inspects active sessions (blocking the switch if session state is `unknown` or unconfirmed), stops the previous agent, captures filesystem/Git state, reconciles external changes, increments `attemptNumber`, invalidates all prior approvals, records an entry in `provider_switch_audit`, and returns the task to `AWAITING_APPROVAL` for explicit fresh approval.

---

## Chapter D — Team Workspace and Collaboration

**Status:** Available

Open **Top Bar → Team** to manage collaborative multi-agent workflows:
- **Overview & Hosting**: Configure centralized Git remote metadata and inspect active conflict alerts.
- **Members & RBAC**: Manage team members (`owner`, `lead`, `developer`, `reviewer`) and their personal local agent identities. Backend enforcement ensures `reviewer` is strictly read-only and `developer` cannot run `dependency_install` or `git_revert`.
- **Shared Knowledge**: Publish and pin project architectural decisions, conventions, and engine rules. Pinned knowledge is injected into team members' Gemini CLI context while remaining separate from Git file synchronization.
- **File Claims**: Claim files before editing to warn teammates and block overlapping deterministic tasks.
- **Privacy Guarantee**: Shared project activity is visible to the team, while personal conversations, private prompts, and local Gemini credentials remain strictly private.

---

## Chapter E — Git and Version Control

**Status:** Available with limitations

Open **Left Sidebar → Git** to:
- Initialize a Git repository in an unversioned project folder.
- **Connect / Edit Remote (`origin`)**: Configure the remote URL (any embedded userinfo credentials are automatically stripped before display or logging).
- **Automatic Read-Only Status Checks (`Fetch`)**: Automatically runs non-mutating `git fetch` on project load, window focus (throttled), and every 2 minutes to display up-to-date `ahead · behind` counts in **Left Sidebar → Git** and **Bottom Panel → Git Status**.
- **Selective File Commits with Explicit Approval**: Select individual changed files via checkboxes, enter a commit message, click **Review & Commit**, and confirm in the **Approve Git Commit** modal.
- **Safe Pull with Pre-Pull Checkpoint**: Click **Pull** and confirm in **Approve Git Pull**. The backend captures a non-destructive pre-pull Git checkpoint (`refs/gamedev-ai/checkpoints/...`) before running `--ff-only` (falling back to a standard merge without discarding local edits).
- **Safe Push (Never Force-Pushes)**: Click **Push** and confirm in **Approve Git Push**. Push automatically configures upstream tracking (`-u`) for new branches, blocks pushing when behind remote, and never uses `--force`.
- **Conflict Resolution Workflow**: When a merge conflict occurs, inspect conflicted files in the red **Merge Conflicts** banner, click **Open** to resolve markers in Monaco Editor, click **Resolved** (verified free of `<<<<<<<` / `=======` / `>>>>>>>` markers before staging), or click **Abort Merge** (requires explicit approval).
- Create and switch branches safely, run **Safe Revert** (`git revert --no-edit`), and inspect **Git Checkpoints** alongside **File Recovery Snapshots** in **Bottom Panel → Recovery**.

> **Limitation:** Remote Git authentication (SSH keys / HTTPS credential helpers for GitHub/GitLab) is managed outside the app via your workstation's local Git configuration (**Requires external configuration or credentials**).

---

## Chapter F — Project Art Direction System

**Status:** Available

Open **Top Bar → Art Direction** to configure and enforce your game project's centralized artistic authority. Every asset production contract compiles against the project's approved Art Bible version, approved References, Character Identity profiles, and Production Profiles.

### F.1 Structured Project Art Bible (7 Required Categories)
In **Art Direction → Art Bible**, define structured fields and descriptive rules across all seven required categories:
1. **Global Art Direction**: Overall vision, art style, rendering style, visual identity, user-provided reference influences, atmosphere, visual complexity, and level of detail.
2. **Color and Lighting**: Primary/secondary palettes, accent colors, color restrictions, lighting rules, contrast, shadow behavior, and highlight conventions.
3. **Character Design**: Proportions, silhouette rules, head-to-body ratio, anatomy, clothing/equipment, facial design, materials, and distinctive features.
4. **Environment and Props**: Environment style, architectural language, scale conventions, perspective, material properties, surface details, props, and environmental lighting.
5. **Animation Direction**: Motion language, timing, weight, acceleration/deceleration, anticipation, follow-through, exaggeration, loop conventions, and character-specific motion rules.
6. **VFX Direction**: Effect shapes, color behavior, particle density, motion behavior, opacity, visual intensity, stylization, and duration.
7. **Technical Standards**: Preferred asset resolutions, texture standards, file formats, sprite conventions, Pixels Per Unit, pivot conventions, naming conventions, folder structure, and Unity import settings.

### F.2 Rule Classification & Mandatory Enforcement
Every structured rule in the Art Bible carries one of five classifications:
- **Mandatory Constraint** (`mandatory`): Enforced by the backend Art Direction Compiler. **Cannot be silently overridden** by an Agent, Recipe, or lower-level Production Profile.
- **Preferred Characteristic** (`preferred`): Applied by default; category profiles may specialize where permitted.
- **Optional Stylistic Guidance** (`optional`): Advisory guidance included when relevant.
- **Category-Specific Constraint** (`category`): Scoped to specific asset categories (e.g., `2d_animation`, `vfx`).
- **Technical Requirement** (`technical`): Resolution, format, alpha, pivot, and naming constraints.

### F.3 Art Bible Versioning & Change Impact Analysis
- Clicking **Save New Draft Version** creates an immutable draft version (`v1`, `v2`, ...) without disturbing the currently approved version.
- Clicking **Approve Version** promotes that draft to the active approved Art Bible, marks the previous approved version as `superseded`, automatically runs **Change Impact Analysis**, persists an **Impact Report** (visible under **Art Direction → Impact & Versions**), and marks any Asset Production Contracts bound to older Art Bible versions as `invalidated`.
- **Non-Destructive Rule:** Approving a new Art Bible version **never** silently regenerates, modifies, or overwrites previously approved assets or contracts. Earlier contract snapshots retain their original `artBibleVersion` and cryptographic hashes for auditability.
- **Security & RBAC:** Team members with role `reviewer` cannot create or approve Art Bible versions, and AI Agents (`actorType: agent`) are blocked by backend enforcement from approving their own Art Bible versions.

### F.4 Reference Asset Library & Explicit Roles
In **Art Direction → Reference Library**, register project visual references with:
- **Explicit Reference Role** (8 roles — references are never treated as interchangeable images): `Character Identity Reference`, `Art Style Reference`, `Color Reference`, `Composition Reference`, `Motion Reference`, `Material Reference`, `Environment Reference`, and `Shape & Silhouette Reference`.
- **Reference Kind**: Character Sheet, Character Turnaround, Character Pose, Environment, Prop, Color Palette, Material, Animation, VFX, UI, Approved Production Asset, or User-Provided Reference.
- **Collection Name, Relative Project Path & Optional Preview Image**: Uploads accept validated PNG/JPEG/WebP data URLs (`<= 1.5 MB`). Paths are strictly confined inside the project directory (blocking `../`, absolute paths, `.git/`, and `Library/`).
- **Cryptographic SHA-256 Hash**: Computed deterministically by the backend from reference content and pinned into every compiled Asset Production Contract.
- **Explicit Human Approval**: Only approved references are bound into approved production contracts; agents cannot self-approve references.

### F.5 Persistent Character Identity
In **Art Direction → Characters**, create a **Character Identity Profile** storing the character's name, description, front/side/back reference image IDs, style reference IDs, color palette, appearance attributes, clothing/equipment, proportions, and distinctive features.
- When compiling multiple animation contracts for the same character (e.g., `Idle`, `Walk`, `Run`, `Attack`, `Jump`, `Death`), select the same **Character Identity Profile** so the Art Direction Compiler automatically reuses the exact approved character attributes and reference SHA-256 hashes across every animation instead of re-inventing the character per clip.

### F.6 Project-Wide Asset Production Profiles (8 Categories)
In **Art Direction → Production Profiles**, manage versioned profiles for all 8 categories:
- `Character Production`, `Environment Production`, `Prop Production`, `2D Animation Production`, `2D Skeletal Production`, `3D Animation Production`, `VFX Production`, and `UI Art Production`.
- Each profile binds to an Art Bible version, reference set, technical requirements, generation requirements, processing rules, validation criteria, export requirements, and optional category-specific overrides.
- **Backend Override Protection:** Attempting to save a Production Profile that overrides a `mandatory` Art Bible rule is rejected immediately by the backend (`MANDATORY_RULE_OVERRIDE_FORBIDDEN`).

### F.7 Art Direction Compiler & Asset Production Contracts
In **Art Direction → Compiler & Contracts**, compile a deterministic, versioned **Asset Production Contract**:
1. Select an Asset Name, Asset Category, Asset Type, Target Directory (strictly confined inside the project), Production Profile, optional Character Identity Profile, optional Recipe, approved References, and a Target Provider Capability Spec.
2. Click **Compile Production Contract**. The backend **Art Direction Compiler** resolves:
   - The active approved Art Bible version and all applicable rules.
   - Mandatory constraints vs preferred/optional visual characteristics.
   - Character identity attributes and pinned reference IDs + SHA-256 hashes.
   - Structured prompt instructions, negative prompt instructions (when supported), provider parameters, expected output specifications, and validation criteria.
   - **Unsupported Requirements Detection**: Compares every mandatory constraint and required reference role against the target provider spec's actual declared capabilities.
3. **Mandatory Blocking Gate**: If a mandatory constraint is unsupported by the target provider spec, the contract enters `blocked` status (`blockingUnsupportedMandatory: true`). Standard approval is rejected by the backend unless an authorized human records an explicit **Authorized Alternative** justification note (`>= 5` characters).
4. **Truthfulness Notice**: In Global Phase 3, target provider capability profiles (`cloud_2d_image_standard`, `cloud_basic_prompt_only`, `cloud_3d_motion_spec`) are honestly marked **`UNCONFIGURED_CLOUD_SPEC`** with **`costEstimateStatus: unavailable`**. No live paid cloud generation jobs are submitted in Phase 3; cloud provider adapters and Animation Art Studio runtimes are scheduled for Global Phases 4–6.

---

## Chapter G — Animation Art Studio

**Status:** Available with limitations (2D Frame-by-Frame, 2D Skeletal, and 3D Character Animation active; VFX & Environment is **Planned / Not yet implemented**)

Open **Top Bar → Animation Studio** to manage animation projects, stage contract-bound 2D Frame-by-Frame, 2D Skeletal, and 3D Character Animation tasks, inspect timelines, bone hierarchies, and interactive 3D rigs, run pixel-level, skeletal, and 3D validation, review lineage, and export safely to Unity.

### G.1 Four Animation Categories & Real Availability
1. **2D Frame-by-Frame Animation (`2d_frame_by_frame`) — Available with limitations**:
   - Presets: `idle`, `walk`, `run`, `attack`, `jump`, `fall`, `hit`, `death`, `interaction`, `custom`.
   - Requires an approved **Asset Production Contract** compiled under the project's approved Art Bible.
   - Separates cloud generation (`gemini_cloud_image`, requiring `GEMINI_API_KEY`) from deterministic local RGBA PNG processing (resizing, optional chroma-key transparency cleanup, duplicate/corrupted frame detection, spritesheet packing, SHA-256 hashing, metadata JSON generation).
   - Includes a clearly badged **Non-Production Test Fixture (`local_test_fixture_2d`)** for verifying local processing, Visual Consistency Validation, Lineage, and Unity 2D Import without claiming real cloud AI generation.
2. **2D Skeletal Animation (`2d_skeletal`) — Available with limitations**:
   - Supports layered RGBA PNG character parts (`torso`, `head`, `arm_back`, `arm_front`, `leg_back`, `leg_front`, `weapon`), acyclic parent-child bone hierarchy, explicit joint rotation constraints (`minRotationDeg` / `maxRotationDeg`), structured rig metadata, animation clips, keyframes, and motion parameters.
   - **Truthful AI Visual vs Structured Rig Boundary:** Raster-only cloud providers (such as `gemini_cloud_image`) declare `supportsStructuredSkeletalRig: false` and are rejected by the backend (`400`) if selected for `2d_skeletal` — a generated raster image or video is **never** falsely represented as structured skeletal rig or animation data.
   - Uses **Local Deterministic 2D Skeletal Authoring (`local_skeletal_2d_authoring`)** ($0 cloud cost) to assemble palette-compliant layered part PNGs, structured bone hierarchies, and initial keyframe curves under the approved Art Bible and Contract, or `local_test_fixture_2d` (explicitly badged `NON_PRODUCTION_TEST_FIXTURE`) for testing skeletal defect detection (`bone_cycle_defect`, `orphan_bone_defect`, `corrupted_layer_defect`).
3. **3D Character Animation (`3d_character`) — Available with limitations**:
   - Supports deterministic **Text-to-Motion** presets (`idle`, `walk`, `run`, `attack`, `jump`, `fall`, `hit`, `death`, `interaction`, `custom`), **Unity Humanoid** (15 required Mecanim Humanoid bones + optional Chest/Neck/Shoulders/Toes) and **Unity Generic** (quadruped creature rig) skeletons, configurable **Duration**, **FPS**, and **Root Motion Mode** (`in_place`, `apply_root_motion`, `bake_into_pose`).
   - Uses **Local Deterministic 3D Motion Authoring (`local_motion_3d_authoring`)** ($0 cloud cost, `supportsStructured3DMotion: true`, `supportsReferenceVideoToMotion: false`, `supportsNativeFbxExport: false`) or the clearly badged **Non-Production 3D Test Fixture (`local_test_fixture_3d`)** for testing controlled 3D defect detection (`bone_cycle_defect`, `missing_humanoid_bones_defect`, `retargeting_mismatch_defect`, `root_motion_drift_defect`).
   - **Reference-Video-to-Motion & Cloud 3D Motion Disclosure:** Neither `local_motion_3d_authoring` nor `gemini_cloud_image` supports Reference-Video-to-Motion or cloud 3D motion generation; requests setting `referenceVideoPath3d` or selecting an unsupported provider are explicitly rejected by the backend with `400 CAPABILITY_UNSUPPORTED`. Cloud 3D motion (`planned_3d_motion_cloud`) remains honestly marked `BLOCKED_BY_MISSING_CREDENTIALS`.
   - **FBX Non-Fabrication Guarantee:** Native binary `.fbx` files are **never** fabricated (`nativeFbxFabricated: false`). Exported assets use verified Unity YAML `.anim` clips + structured `_Skeleton3D.json`, `_MotionClip3D.json`, and `_Unity3DAvatarSetup.json`.
4. **VFX & Environment Animation (`vfx_environment`) — Planned / Not yet implemented** *(Global Phase 7)*. Backend rejects execution requests with `501 ANIMATION_TYPE_NOT_IMPLEMENTED`.

### G.2 Review, Timeline Player, Frame Revision & Operation Replay (2D Frame-by-Frame)
In **Animation Studio → Review & Timeline**:
- **Interactive Frame Player**: Play/Pause, Next/Previous frame, Loop toggle, Zoom (`1x`–`4x`), Alpha Checkerboard toggle, and a **Preview-only FPS slider** (never modifies source metadata until you explicitly commit a processing replay).
- **Side-by-Side Comparison**: Select a second revision to compare frames, dimensions, FPS, Art Bible version, and Spritesheet SHA-256 hashes.
- **Frame-Level Revision**: Apply pixel offset or tint corrections to a single frame. Always creates a **new immutable revision** preserving earlier revisions and immutable raw outputs intact.
- **Operation Replay (Zero Cloud Cost)**: Re-run deterministic local PNG resizing, chroma-key background removal, FPS metadata updates, and spritesheet packing directly from preserved raw files without repeating cloud generation.

### G.3 2D Skeletal Preview, Bone Hierarchy, Layer Inspector & Motion Editor
When inspecting a `2d_skeletal` revision in **Animation Studio → Review & Timeline**:
1. **Interactive 2D Skeletal Canvas Player**: Renders sorted visible character layer PNGs transformed via real-time forward kinematics, with Play/Pause, Loop toggle, Alpha Checkerboard toggle, Zoom (`1x`–`4x`), continuous Time Scrubber (`0.00s` to `durationSec`), and a toggleable **Bones Overlay** showing bone segments, joint pins, and the currently selected bone highlight.
2. **Bone Hierarchy & Joint Limits Table**: Lists every bone (`boneId`, parent bone, length in pixels, joint rotation limits) and lets you click a bone to inspect and select it for keyframe editing.
3. **Character Layers Table**: Lists every layered PNG part (`layerId`, bound `boneId`, `zOrder`, `visible`, SHA-256) and lets you adjust Z-order or visibility in a new revision.
4. **Immutable Keyframe Motion Editor**: Edit `timeSec`, `rotationDeg`, `x`, `y`, `easing`, or layer Z-order/visibility, enter a Revision Note, and click **Save Immutable Skeletal Revision**. The backend builds a brand-new immutable revision (`rev 2`, `rev 3`, ...), re-renders the preview spritesheet deterministically, re-runs Skeletal Validation, and preserves earlier revisions and raw data untouched.

### G.4 3D Character Preview, Orbit Viewport, Keyframe Editor & Explicit Retargeting
When inspecting a `3d_character` revision in **Animation Studio → Review & Timeline**:
1. **Interactive 3D Forward-Kinematics Orbit Viewport**: Evaluates Unity intrinsic Z-X-Y (`R = Ry * Rx * Rz`, left-handed Y-up meters) forward kinematics on an interactive Canvas with mouse-drag Yaw/Pitch orbit, mouse-wheel and slider Zoom, **Reset View**, Y=0 ground grid, origin axes triad, root-motion XZ trajectory trail, depth-sorted 3D bone segments, clickable joints, and a live world-position HUD. Orbit/zoom controls are strictly preview-only and never mutate source files.
2. **3D Bone Hierarchy & Unity Humanoid Mapping Table**: Displays every bone (`boneId`, parent bone, Unity Humanoid slot, bone length in meters, and bind-pose local offset). Click any bone in the viewport or table to focus it in the keyframe editor.
3. **Immutable 3D Keyframe & Root-Motion Revision Editor**: Adjust `FPS`, `Loop Enabled`, `Root Motion Mode` (`in_place`, `apply_root_motion`, `bake_into_pose`), target bone `timeSec`, Euler rotation `(rotX, rotY, rotZ)`, optional root translation `(posX, posY, posZ)`, and `easing`, then click **Save Immutable 3D Revision**. Creates a brand-new immutable revision (`rev 2`, `rev 3`, ...), updates the orthographic turntable preview PNG, re-runs all 7 `char3d_*` validator checks, and preserves Revision 1 intact.
4. **Explicit 3D Motion Retargeting Compatibility Check**: Never assumes arbitrary generated 3D motion fits every skeleton. Choose a target rig (`Unity Humanoid` or `Unity Generic Quadruped`), enter a Retargeting Note, and click **Run Explicit Retargeting Check**. The backend evaluates required bone mappings and hierarchy paths explicitly, creating a new revision with a persisted `retargetingReport` (compatible vs incompatible, mapped/unmapped bones, and explicit warnings) and re-running validation.

---

## Chapter H — Asset Production Recipes (Basic Version)

**Status:** Available

Open **Art Direction → Recipes** to create repeatable, versioned production recipes that define **HOW** a category of asset is produced (separate from the Art Bible's **HOW THE PROJECT SHOULD LOOK** and the Contract's **HOW THIS SPECIFIC ASSET MUST BE PRODUCED**).

### H.1 Creating & Versioning a Recipe
1. Open **Top Bar → Art Direction → Recipes**.
2. Enter a Recipe Name (e.g., `2D Character Walk Cycle — 8 Frames`), Asset Category, Asset Type, linked Production Profile, supported provider specs, required capabilities, required reference roles, prompt/negative prompt templates, generation settings (frame count, FPS, resolution, loop), processing pipeline steps, validation criteria, and Unity export/import notes.
3. Click **Save Recipe** to create `v1`. Editing an existing Recipe and saving increments its version (`v2`, `v3`, ...) while preserving compatibility metadata.

### H.2 Reusing a Recipe Safely
- In **Art Direction → Compiler & Contracts**, pick any saved Recipe from the **Production Recipe** dropdown (or click **Use in Compiler** on a Recipe card).
- The compiler loads the Recipe's settings, templates, and pipeline steps alongside the current approved Art Bible version.
- **Mandatory Safety Rules:**
  - Reusing a Recipe always compiles a **new** Asset Production Contract in `awaiting_approval` (or `blocked`) state requiring fresh explicit human approval (and cost verification once cloud providers are configured).
  - Updating a Recipe to a newer version **never** silently modifies previously approved Asset Production Contracts or assets; earlier contracts remain immutably pinned to the exact `recipeVersion` used when they were compiled.

---

## Chapter I — Visual Consistency Validator

**Status:** Available

Open **Animation Studio → Consistency Validation** to run real on-disk pixel and structural checks against the bound Art Bible, Production Profile, and approved Reference PNGs.

### I.1 Check Categories & Evidence
- **Technical Consistency**: `tech_file_integrity`, `tech_resolution`, `tech_alpha_transparency`, `tech_frame_count`, `tech_spritesheet_integrity`, `tech_fps_metadata`, `tech_naming_convention`.
- **Visual Consistency**: `visual_color_palette` (measured RGB distance against approved Art Bible palette hex codes), `visual_silhouette_proportions` (Intersection-over-Union against approved reference PNG), plus subjective checks (`visual_lighting_mood_subjective`, `visual_artistic_style_nuance`).
- **Animation Consistency**: `anim_frame_alignment_ground` (ground-contact baseline drift in pixels across frames), `anim_scale_consistency` (bounding-box height variation), `anim_corrupted_or_missing_frames`, `anim_loop_continuity` (first-to-last frame transition check when looping is enabled).
- **2D Skeletal Consistency** *(for `2d_skeletal` assets)*: `skel_structured_data_present` (verifies structured `Skeletal2DRigRecord` and `Skeletal2DClipRecord` exist rather than raster-only images), `skel_rig_topology_acyclic` (detects bone cycles, orphan parent references, and missing root bone), `skel_layer_bindings_and_png` (verifies every layer binds to an existing bone and has a valid on-disk RGBA PNG), `skel_keyframe_bone_integrity` (verifies keyframe bone IDs exist and checks joint rotation constraints), `skel_unity_package_metadata` (verifies `com.unity.2d.animation` package compatibility), and `skel_motion_naturalness_subjective` (always `UNVERIFIED`, requiring human review).
- **3D Character Animation Consistency** *(for `3d_character` assets; 2D-sprite-only pixel checks are marked `NOT_APPLICABLE`)*:
  1. `char3d_structured_data_present` — Verifies structured `Character3DSkeletonRecord` and `Character3DMotionClipRecord` exist rather than raster-only previews.
  2. `char3d_skeleton_topology_acyclic` — Detects 3D bone cycles, orphan parent references, and missing root bone.
  3. `char3d_unity_rig_and_humanoid_mapping` — Verifies all 15 required Unity Mecanim Humanoid bones are mapped for `humanoid` rigs (or valid root hierarchy for `generic` rigs).
  4. `char3d_retargeting_compatibility` — Verifies explicit keyframe-to-skeleton bone mapping and retargeting compatibility report (hard-blocking unmapped bones or incompatible retargets).
  5. `char3d_root_motion_consistency` — Verifies root translation matches the configured `rootMotionMode` (`in_place` forbids horizontal XZ drift beyond tolerance; `apply_root_motion` / `bake_into_pose` enforce bounded Y-ground contact).
  6. `char3d_export_format_truthfulness` — Verifies `exportFormat` is honest and `nativeFbxFabricated === false` (zero fabricated binary `.fbx`).
  7. `char3d_motion_naturalness_subjective` — Always `UNVERIFIED` (`requiresHumanReview: true`); subjective 3D motion naturalness is never fabricated as `PASS`.

### I.2 Status Classifications & Approval Gate
- **PASS**: Deterministic measurement satisfied the rule.
- **WARNING**: Measurable deviation surfaced visibly to the human reviewer.
- **FAIL**: Mandatory technical, 2D skeletal topology, 3D skeleton/Humanoid/retargeting/root-motion, or Art Bible rule failed. Any critical `FAIL` sets `canApprove = false` and causes the backend to block human approval with `VALIDATION_REQUIRED_OR_BLOCKED`.
- **NOT_APPLICABLE**: Criterion does not apply to the current profile or animation type.
- **UNVERIFIED**: Subjective artistic or motion quality that cannot be reliably automated. Sets `requiresHumanReview = true` and is never fabricated as `PASS`.

---

## Chapter J — Complete Asset Lineage and Version History

**Status:** Available

Open **Animation Studio → Lineage & History** to inspect and export (`Export Manifest (.json)`, schema `1.2.0-phase6`) the complete immutable chain for any asset revision:
1. Project & Asset Version (`assetId`, `revisionNumber`, `parentVersionId`, `isTestFixture`).
2. Art Direction (`artBibleVersion`, `profileId`/`profileVersion`, `recipeId`/`recipeVersion`, `contractId`, `contractHash`, `referenceIds` & SHA-256 `referenceHashes`).
3. Generation (`animationTaskId`, `generationJobId`, `providerId`, `modelId`/`modelVersion`, `providerRequestId`, `provenanceSource`, estimated/actual cost, human approver, and raw output SHA-256 hashes).
4. Deterministic Processing Operations (tool name/version, input/output hashes, parameters, and `replayedFromOperationId` links).
5. Structured 2D Skeletal Data *(when applicable)*: `rigId`, `clipId`, `visualAssetSource`, `rigHash`, `clipHash`, bone count, layer count, keyframe count, and declared `requiredUnityPackages`.
6. Structured 3D Character Motion Data *(when applicable — `motion3dData`)*: `skeletonId`, `clipId`, `rigType` (`humanoid` / `generic`), `motionSource`, `exportFormat`, `nativeFbxFabricated` (always `false`), `rootMotionMode`, `retargetingCompatible`, `skeletonHash`, `clipHash`, bone count, keyframe count, duration, and FPS.
7. Validation Runs, Human Review/Approval records, Unity Imports (destination path, imported file hashes, post-import check status, Git checkpoint ref/commit hash), and full immutable Revision History.

> **Privacy Guarantee:** Private prompts, API credentials, and personal agent context are always redacted (`[REDACTED — private prompts are excluded from shared lineage manifests]`).

---

## Chapter K — Unity Integration

**Status:** Available (2D Frame-by-Frame); Available with limitations (2D Skeletal via `com.unity.2d.animation`, 3D Character via Unity Humanoid/Generic `.anim` + Avatar Setup JSON); VFX & Environment is **Planned / Not yet implemented**

Open **Animation Studio → Unity Export** to safely stage, approve, validate, and roll back 2D sprite, 2D skeletal, and 3D character imports into your Unity project:
1. Only **human-approved** asset revisions that passed mandatory validation can be planned.
2. **Plan Unity Import**: Validates destination path boundaries (rejecting `../` traversal), inspects every target file (`create` vs `overwrite`), configures import parameters (`Pixels Per Unit`, `FilterMode`, `FPS`, `LoopTime`, and for `3d_character`: `rigType`, `avatarAnimationType`, `rootMotionMode`, `exportFormat`, `retargetingCompatible`, `nativeFbxFabricated: false`), and discloses required Unity packages (`com.unity.2d.animation` for `2d_skeletal`; core Unity Animator/Avatar runtime for `3d_character`).
3. **Explicit Overwrite Protection & Pre-Import Backups**: Existing Unity files are never silently overwritten; you must explicitly check overwrite confirmation. Before writing, the importer stores binary backups and attempts a non-destructive Git checkpoint.
4. **Generated Unity Artifacts (2D Frame-by-Frame)**: Packed `_Spritesheet.png`, Unity `TextureImporter` `_Spritesheet.png.meta` with Multiple sprite slices, individual PNG frames, `_Clip.anim` Unity YAML AnimationClip, and `_AnimationData.json`.
5. **Generated Unity Artifacts (2D Skeletal — `com.unity.2d.animation`)**: Individual layered part PNGs in `Layers/` + single-sprite `.png.meta` files, `_SkeletalRig.json`, `_SkeletalClip.json`, `_SkeletalClip.anim` Unity YAML bone transform curves (`localEulerAnglesRaw.z`, `m_LocalPosition`), `_Unity2DSkeletalSetup.json` containing verified `com.unity.2d.animation` installation and setup instructions, and `_preview_spritesheet.png`. Third-party runtimes such as Spine or Live2D are **never** fabricated.
6. **Generated Unity Artifacts (3D Character — Humanoid `animationType=3` / Generic `animationType=2`)**: `_Skeleton3D.json` (hierarchy & bind pose), `_MotionClip3D.json` (structured keyframes, root motion & retargeting report), `_Motion3D.anim` (Unity YAML 3D bone Euler + root position curves with `nativeFbxFabricated=false`), `_Unity3DAvatarSetup.json` (Unity `ModelImporter` Avatar setup instructions, `humanDescription` bone map for Humanoid rigs, root motion settings, and explicit FBX non-fabrication disclosure), plus optional `_preview_turntable.png`. Native binary `.fbx` files are **never** fabricated.
7. **4-Check Post-Import Validation**: Verifies every written file's SHA-256 on disk, `.meta` / Avatar Setup JSON integrity, `.anim` clip YAML syntax (including 3D Euler/Position curves for `3d_character`), and — for `3d_character` — explicitly asserts that **zero `.fbx` files** were written and that `nativeFbxFabricated === false` before marking Unity-ready.
8. **Selective Rollback**: Restores pre-import backups for overwritten files, removes untouched newly created files, and **preserves** any file modified externally after import (by comparing live SHA-256).

---

## Chapter L — Cloud Providers, Costs, and Security

**Status:** Available with limitations *(Requires external configuration or credentials)*

Open **Animation Studio → Providers & Budgets** to inspect provider status and configure cost limits:
- **Gemini Cloud Image (`gemini_cloud_image`) — Requires external configuration or credentials**: Reads `GEMINI_API_KEY` exclusively on the server process (`process.env.GEMINI_API_KEY`). Never exposes keys in frontend bundles, SQLite, logs, or manifests. Reports `BLOCKED_BY_MISSING_CREDENTIALS` if unset. Explicitly declares `supportsStructuredSkeletalRig: false`, `supportsStructured3DMotion: false`, and `supportsReferenceVideoToMotion: false`.
- **Local Deterministic 2D Skeletal Authoring (`local_skeletal_2d_authoring`) — Available with limitations**: Deterministic local authoring engine (`$0` cloud cost, `supportsStructuredSkeletalRig: true`) for 2D skeletal rigs and keyframe clips.
- **Local Deterministic 3D Motion Authoring (`local_motion_3d_authoring`) — Available with limitations**: Deterministic local 3D character skeleton & motion authoring engine (`$0` cloud cost, `supportsStructured3DMotion: true`, `supportsReferenceVideoToMotion: false`, `supportsNativeFbxExport: false`).
- **Local 2D / 3D Test Fixtures (`local_test_fixture_2d`, `local_test_fixture_3d`) — Non-Production Test Fixtures**: Deterministic local renderers for 2D frame-by-frame, 2D skeletal, and 3D character defect verification (`bone_cycle_defect`, `missing_humanoid_bones_defect`, `retargeting_mismatch_defect`, `root_motion_drift_defect`). Explicitly badged `NON_PRODUCTION_TEST_FIXTURE`.
- **Planned Cloud 3D Motion Provider (`planned_3d_motion_cloud`) — Requires external configuration or credentials (`BLOCKED_BY_MISSING_CREDENTIALS`)**: Cloud AI Text-to-Motion, Reference-Video-to-Motion, and native binary `.fbx` export require a verified external 3D motion provider API and server-side credentials.
- **Planned VFX Cloud Provider (`planned_vfx_cloud`) — UNVERIFIED**: Disabled until Global Phase 7.
- **Cost Controls & Safety**: Configure Per-Job Limit, Project Budget Limit, optional User Quota, and Warning Threshold. Exceeding any limit blocks execution with `COST_LIMIT_REACHED`. Duplicate `idempotencyKey` requests are deduplicated. Cancellation explicitly distinguishes `local_cancelled` from `confirmed_remote_cancelled`. Agents and `reviewer` accounts are blocked by the backend from approving jobs, versions, or Unity imports.

---

## Chapter M — Token Benchmark & Context Engineering Lab

**Status:** Available with limitations

Open **Top Bar → Token Benchmark** to measure, compare, and govern context-window consumption across game-development workflows using honest telemetry provenance.

### M.1 Three Workspace Views
1. **Benchmark Suite**: Runs reproducible Suites A–H covering Unity C# gameplay, Unreal C++ systems, Art Direction, Animation Studio, Team Knowledge, and multi-file refactoring. Suite D (Blender) is explicitly marked **Deferred** until a real Blender adapter exists.
2. **Context Engineering Lab**: Evaluates context-shaping strategies (targeted file slices, pinned knowledge budgets, diff-only context, and summary compression), compares Baseline vs Optimized token deltas, and exports JSON or Markdown reports.
3. **Governance & Budgets**: Configures warning and hard-cap token limits per task and per project, inspects historical compliance runs, and flags budget breaches before uncontrolled context growth occurs.

### M.2 Telemetry Provenance Classifications
Every recorded token measurement explicitly declares its provenance:
- **Provider-Reported**: Exact token usage returned directly by an authenticated provider/CLI response.
- **Locally Estimated**: Deterministic local token count computed from exact prompt and attached-file payloads when live provider telemetry is unavailable (such as offline desktop runs or Browser Preview).
- **Workflow Proxy**: Deterministic artifact/step measurement used when provider billing telemetry does not apply.

> **Interpretation Warning:** Never compare `Locally Estimated` or `Workflow Proxy` baselines as though they were billed provider invoices. Export JSON or Markdown snapshots from the toolbar to track repeatable savings across changes.

---

## Chapter N — Native Unity CLI & Optional Unity Pipeline

**Status:** Available with limitations *(Requires external configuration or credentials — standalone `unity` CLI & Unity Editor on Windows 11 Desktop)*

Open **Top Bar → Execution → Unity CLI** (or use the **Unity Context Bar** in **Top Bar → Gemini Agent**) to inspect your Unity environment, validate project compatibility, run builds and Edit/Play Mode NUnit tests, and optionally control a running Unity 6.0+ Editor via `com.unity.pipeline >= 0.8.0`.

### N.1 What Is Unity CLI? (Unity CLI vs Unity Hub vs Unity Editor)
- **Unity Editor**: The full visual game engine window where you edit scenes and press Play.
- **Unity Hub**: The launcher app used to install Editor versions, platform build modules, and manage Unity licenses.
- **Official Standalone Unity CLI (`unity` — Experimental)**: Unity's official modern CLI used by GameDev AI Workspace for structured diagnostics, local project management, builds, tests, and optional Pipeline Editor commands.
- **Legacy Unity Hub CLI**: A separate, deprecated interface. GameDev AI Workspace does **not** build new workflows around the legacy Hub CLI.

> **Experimental Capability Notice:** Because Unity's official standalone `unity` CLI is experimental, GameDev AI Workspace inspects `unity --version`, top-level `unity --help`, and per-subcommand `--help` (`projects create`, `pipeline install`, `build`, `test`, `command`, `editors`), caching discovered capabilities by exact CLI executable and version.

### N.2 Before You Start (Installing & Executable Discovery Precedence)
GameDev AI Workspace never installs, updates, or authenticates Unity CLI automatically. Executable discovery follows this exact precedence order:
1. `GAMEDEV_UNITY_CLI_BIN` *(preferred Workspace-specific override pointing to `unity.exe` / `unity`)*
2. `UNITY_CLI_PATH` *(backward-compatible legacy fallback)*
3. System `PATH`
4. Official standalone and Unity Hub-managed installation directories

Confirm your installation in PowerShell:
```bash
unity --version
unity --help
unity editors list --format json
unity auth status --format json
```
- `discoverEditors` tries `unity editors list --format json` and automatically falls back to `unity editors --format json` and `unity editors` on CLI releases without a `list` subcommand.
- In **Browser Preview**, Unity CLI is honestly reported as **Not Detected** because web browsers cannot run local Windows executables (virtual `ProjectSettings/ProjectVersion.txt` and `Packages/manifest.json` files remain inspectable).
- Authentication and licensing are shown as **safe summaries only** — Bearer tokens, JWTs, Pipeline tokens, license serials, and sensitive `UNITY_*` / `GAMEDEV_*` environment dumps are scrubbed from logs and diagnostics.

### N.3 Step-by-Step: Diagnostics, Local Projects, Builds & NUnit Tests
1. **Diagnostics**: Open **Top Bar → Execution → Unity CLI** and click **Refresh Unity Diagnostics**. Review CLI detection, version, resolved executable path, Unity Hub status, installed Editors & modules, `ProjectSettings/ProjectVersion.txt` compatibility, and safe Auth/License summaries.
2. **Safe Editor Opening**: Never silently upgrades a project to a mismatched Editor version. Verify the green `Compatible` badge before clicking **Open in Unity Editor** (`unity open <projectPath>`).
3. **Local-Only Project Creation (`--no-cloud --bare` vs `--no-cloud`)**: Click **New Local Unity Project** and pick a safe empty directory (OS/system directories, the Workspace install folder, symlinks, existing Unity/Git repositories, and unconfirmed non-empty folders are blocked fail-closed):
   - **Minimal Local (default)**: passes `--no-cloud --bare` (when `--bare` is supported by the installed CLI) so no Unity Cloud project is created and extra Pipeline packages are not scaffolded automatically:
     ```bash
     unity projects create MyGame --path C:\Dev\MyGame --no-cloud --bare
     ```
   - **Unity-Prepared Local**: passes `--no-cloud` without `--bare` and discloses that Unity may include Pipeline tooling.
4. **Editor & Module Installation**: Click **Install Editor / Modules** (`unity install <version> -m <module>`, e.g., `windows-il2cpp` for `StandaloneWindows64` or `linux-il2cpp` for `StandaloneLinux64`). External installations cannot be rolled back by workspace file snapshots.
5. **Collision-Checked Builds**: Pick a Build Target (e.g., `StandaloneWindows64` or `StandaloneLinux64`), enter an explicit Output Path inside your workspace, confirm overwrite if existing build output files would be replaced, and click **Run Unity Build**:
   ```bash
   unity build --project C:\Dev\MyGame --target StandaloneWindows64 --output C:\Dev\MyGame\Builds\Win64\Game.exe
   ```
   C# compiler errors (`Assets/...(line,col): error CS...`) are separated from warnings with full raw logs preserved.
6. **Edit Mode & Play Mode Tests**: Click **Run Edit Mode Tests** (fast logic tests) or **Run Play Mode Tests** (runtime scene tests):
   ```bash
   unity test run --project C:\Dev\MyGame --mode editmode --format json
   ```
   NUnit XML/JSON results display exact Passed / Failed / Skipped / Inconclusive counts, stack traces, and source paths. **If Unity crashes, times out, or is cancelled before finishing NUnit execution, the run is marked Failed/Incomplete — never Passed.**

### N.4 Main-Process Approval Authority, RBAC & IPC Security
- **No Renderer Approval Authority**: Consequential Unity actions are staged and persisted in SQLite (`approval_requests`) by the Electron main process (`UnityApprovalAuthority`), bound to exact executable, arguments, and live project state (`ProjectVersion.txt` + `Packages/manifest.json`). Renderer-supplied `approvalGranted`, `approvedBy`, or `explicitCodeExecutionApproved` fields are rejected by `.strict()` Zod IPC schemas.
- **One-Time Atomic Consumption & Expiry**: Approvals expire after 5 minutes, fail closed if arguments or project files drift, and are atomically consumed prior to spawning the CLI process.
- **Main-Process RBAC**: Only team members with role `Owner`, `Lead`, or `Developer` can approve Unity operations. `Reviewer` is read-only and rejected by the main process (`RBAC_REVIEWER_READ_ONLY`). AI Agents cannot self-approve (`AGENT_SELF_APPROVAL_BLOCKED`).
- **IPC Sender & Job Ownership**: All 16 `unity:*` IPC channels validate the sender `webContents`, top-level `mainFrame`, and trusted origin. **Cancel Job** verifies project-to-job ownership (`JOB_OWNERSHIP_MISMATCH` on cross-project attempts).

### N.5 Optional Unity Pipeline (`com.unity.pipeline >= 0.8.0`) — Unity 6.0+ Only
Unity Pipeline (`com.unity.pipeline`) is an **optional** advanced package for sending structured commands (**Recompile Scripts** and **Invoke Pipeline Command**) to a compatible **running Unity 6.0+ (`6000.0+`) Editor**. Basic Unity CLI diagnostics, builds, and batch tests work without it.
- **Strict `0.8.0+` Version Floor**: `com.unity.pipeline` MUST be `0.8.0` or later. Earlier versions (`< 0.8.0`), prereleases below `0.8.0`, git URLs, or unknown versions may listen on all network interfaces and are **blocked fail-closed** (`PIPELINE_VERSION_UNSAFE`).
- **Independent OS Localhost Verification (`127.0.0.1`)**: GameDev AI Workspace verifies listening sockets independently at the OS level (`netstat` / `ss`). If no Editor instance is connected or loopback-only binding cannot be verified (`UNVERIFIED`), `localhostOnlyVerified` is `false` and Pipeline execution is disabled. Any non-loopback `--bind`, `-b`, `--host`, `--listen`, `--endpoint`, or `--url` override is rejected.
- **Authentication Preflight (`unity auth login`)**: Clicking **Install com.unity.pipeline** checks that Unity CLI is authenticated (`UNITY_AUTH_REQUIRED`). Sign in externally via `unity auth login` before approving installation.
- **Agent Skill Side-Effect Disclosure & Separate Consent**: `unity pipeline install` can install Unity Agent Skills — into project-scoped directories on **Unity CLI 1.4.0+**, or into user-global `~/.agents/skills` on **pre-1.4.0 CLI**. GameDev AI Workspace passes `--no-skills` when supported, or blocks installation (`UNAPPROVED_AGENT_SKILL_SIDE_EFFECT`) unless you check the separate **Agent Skill installation consent** box during approval. A pre-change Recovery Snapshot of `Packages/manifest.json` is captured before installation.
- **Production Build Rule**: Never enable the Pipeline runtime server in production Player builds.
- **`unity command script eval` Permanently Disabled & Limitations**: `unity command script eval` is **permanently disabled** across all Workspace execution interfaces, generic execution, and approval paths. Note that blocking `eval` does NOT eliminate C# execution risk when editing `.cs` files — Unity compiles and runs Editor scripts (`Assets/Editor/**/*.cs`) on domain reload. Therefore `Assets/Editor/**/*.cs` modifications always require explicit human approval (never auto-authorized in Flexible Mode), and `.cs` edits disclose compilation/snapshot limitations.

### N.6 Privileged Editor-Connected Agents, Gemini CLI & Orca Boundaries
An AI Agent with live Unity Editor or shell access is a **privileged operator** running with your OS user permissions; hiding MCP tools or UI controls alone is never sufficient security.
- **Five Implemented Gemini Agent Unity Proposal Presets**: When a Unity project is active in **Top Bar → Gemini Agent**, the **Unity Context Bar** lets you click **Propose Unity Action** to stage one of exactly five presets: **Run Edit Mode Tests**, **Recompile Scripts**, **Build Windows x64**, **Open Unity Editor**, or **Install Pipeline (6.0+)**. Every proposal requires explicit human approval through the main-process `UnityApprovalAuthority`. In Browser Preview (or when standalone `unity` CLI is not detected), these 5 presets are safely disabled with inline desktop setup guidance.
- **Gemini CLI Shell Restriction Boundary**: GameDev AI Workspace never reads or mutates `~/.gemini/settings.json`. Unless an isolated settings file with shell execution disabled is explicitly configured via `GAMEDEV_GEMINI_ISOLATED_SETTINGS`, `shellRestrictionVerified` remains `false` (fail-closed) and autonomous Pipeline-connected Agent execution stays disallowed.
- **Orca Trust Boundary**: Orca CLI lacks verified Unity approval/mutation interception hooks, so Unity CLI and Unity Pipeline execution via Orca is explicitly denied (`ORCA_UNITY_EXECUTION_FORBIDDEN`).
- **Generic Execution & `command_test`**: Generic tool execution and `command_test` verification reject raw shell interpreters (`sh`, `bash`, `cmd.exe`, `powershell`, `pwsh`), `--yolo`, non-localhost bind flags, and `unity command script eval`. Flexible Mode never auto-authorizes tasks with `command_test` or `Assets/Editor/**/*.cs` edits.

### N.7 Process Safety, Unverified Modes & Rollback Honesty
- All Unity CLI commands run with `shell: false`, validated executable paths, structured argument arrays, command allowlisting, shell metacharacter rejection, project-path boundary enforcement, secret redaction, timeout/cancellation, and child-process cleanup.
- File changes such as `Packages/manifest.json` are backed by pre-change snapshots in **Bottom Panel → Recovery**. External Editor/module installations and external build artifacts cannot be automatically rolled back by file snapshots; this limitation is always disclosed before approval.
- Automated tests verify security boundaries with deterministic local fixtures; real Windows 11 Unity 6.0+ CLI/Editor runs require user verification on a Windows 11 workstation with Unity installed.

---

## Chapter O — Help, Settings, Modals, Utilities & Status Indicators

**Status:** Available

### O.1 Help & Documentation Controls
- **Search Bar**: Filters all Chapters (A–O), Tutorials (1–15), Glossary entries, and Troubleshooting tips live.
- **Category Filter Tabs & Quick-Jump Buttons**: Jump directly to **5-Min Quickstart**, **Git Sync Guide (Tutorial 15)**, **Unity CLI Guide (Chapter N)**, **Glossary**, or **Troubleshooting**.
- **Contextual Help (`?`) Buttons**: Inline popovers across Execution, Unity CLI, Art Direction, and Animation Studio with direct links into the matching chapter.
- **Export `.md` & Print / PDF**: Export the complete `v1.2.1` manual to Markdown or save as PDF.

### O.2 Modals & Dialogs Reference
1. **Register Local Game Project** (`Top Bar → Register Project`): Registers a local disk folder (Desktop) or virtual project (Browser Preview, persisted in `localStorage` across reloads) with Unity, Unreal, or Custom engine selection. Inputs and errors reset cleanly on reopen.
2. **Text Prompt Modal**: Creates files, folders, renames, or Git branches; inputs reset on reopen, duplicate submissions are locked, and `Escape` cancels safely.
3. **Confirm File Deletion Modal**: Requires confirmation before deleting any file from Explorer, locks against duplicate clicks, displays inline errors on failure, and records the deletion in Activity Log.
4. **Confirm Destructive Action Modal**: Protects Snapshot Restore, Task Rollback, and Git Safe Revert. **Cancel is focused by default**, `Escape` or outside click cancels safely, affected files and warnings are displayed, and a single-execution lock blocks accidental double-clicks.
5. **Git Sync Approval Modal** (`Left Sidebar → Git`): Guards mutating Git actions (**Commit**, **Pull**, **Push**, and **Abort Merge**) with branch/remote/file summaries, pre-pull checkpoint disclosure, and explicit human confirmation.
6. **Desktop Updates Modal** (`Top Bar → Updates`): Displays current version, distribution, signing status (`Authenticode Signed` vs `Unsigned QA Build`), sanitized release notes, manual **Check for Updates**, explicit-approval **Download Update** progress, **Pre-Install Safety Guards** (pausing immediate restart when unsaved tabs, active agent/execution/Unity jobs, or active Git merge conflicts exist), optional pre-update SQLite backup, and **Restart & Install** / **Install on Quit** controls.
7. **Desktop Runtime & Windows 11 Download Modal** (`Top Bar → Desktop/Preview`): Displays current runtime, automatic SQLite schema upgrade coverage (`Migrations 001–013, 13 migrations`), and Windows 11 package download in Browser Preview.

### O.3 Status Badges, Shortcuts & Language Support
- **Top Bar Counters**: Blue `(N)` on `Execution` = active tasks; Amber `(N)` on `Approvals` = pending operations; Amber `(N)` on `Team` = conflict alerts.
- **Approval Badges**: `pending`, `applied`, `rejected`, `restored` (single-file snapshot restored), and `reverted` (undone via task rollback).
- **Right Inspector SHA-256 Digest**: Genuine 64-character cryptographic hash computed with Node crypto on Desktop and Web Crypto API in Browser Preview.
- **Keyboard Shortcuts**: `Ctrl+S` / `Cmd+S` saves the active Monaco editor file with SHA-256 conflict checks; `Escape` closes modals/menus safely.
- **Persian / RTL & Mixed Language**: Automatically aligns RTL paragraphs while isolating file paths, code, and commands left-to-right.

---

## Practical Tutorials and End-to-End Workflows

> **Note:** Tutorials 1–15 cover all verified workflows implemented through v1.2.1 (Project Setup, Deterministic Execution, Approvals, Recovery, Team Collaboration, Art Direction, 2D/Skeletal/3D Animation Studio, Unity Export, Asset Lineage, Recipes, Local Operation Replay, Native Unity CLI & Pipeline, 5-Minute Beginner Quickstart, and Full Git Remote Sync & Conflict Resolution). VFX & Environment Animation remains **Planned / Not yet implemented** for Global Phase 7.

### Tutorial 1: Connecting a New Unity Project and Asking the Agent to Analyze It

**Prerequisites**
- GameDev AI Workspace running (Electron Desktop for local Unity projects on disk, or Browser Preview for the built-in Unity sample).
- For live Gemini analysis on Desktop: `@google/gemini-cli` installed and signed in.

**Exact Navigation Steps**
1. Click **Register Project** in the top-right corner of the **Top Bar**.
2. Choose your Unity project root folder (containing `Assets/` and `ProjectSettings/`) and click **Register**.
3. Open **Left Sidebar → Explorer**, expand `Assets/Scripts`, and click a C# script (e.g., `PlayerMovementController.cs`).
4. In the **Right Inspector**, click **Attach to Chat**. The workspace switches to **Top Bar → Gemini Agent** with that file attached.
5. Enter the prompt: `Analyze this movement script for FixedUpdate determinism issues and list risks before making edits.` Click **Send**.

**Expected Results**
- Project appears in the Top Bar breadcrumb with its Unity version and Git branch.
- The agent returns a technical analysis referencing the attached file without altering any project files.

**Important Warnings**
- Do not point Register Project at a nested `Assets/` subfolder; select the project root so `ProjectSettings/ProjectVersion.txt` and `Packages/manifest.json` are detected.

**Common Mistakes & Resolutions**
- *Agent lacks file context*: Confirm the target file chip appears in the Context bar above the prompt input.
- *Gemini CLI not detected*: Run `gemini --version` in your OS terminal and restart the Desktop app.

**Success Checklist**
- [ ] Unity project registered and visible in Left Sidebar → Projects.
- [ ] C# script opened cleanly in Editor.
- [ ] Agent produced an analysis without modifying files on disk.

---

### Tutorial 2: Asking the Agent to Implement a Gameplay Feature with Approval and Verification

**Prerequisites**
- An active project is open.
- Active team member role is `Owner`, `Lead`, or `Developer`.

**Exact Navigation Steps**
1. Click **Execution** in the **Top Bar**.
2. Select **Strict Deterministic** (or **Controlled Mode**) in the Execution Mode toggle.
3. Click **New Structured Task**.
4. Confirm **Execution Provider** is `Native Agent Bridge (Local Gemini CLI)` (note that `Orca-managed Agent` is disabled/fail-closed).
5. Enter an objective (e.g., `Add deterministic dash cooldown tuning script`), keep Fixed Seed `1337`, pick Operation Type `file_create`, set Target File Path `Assets/Scripts/Movement/DashTuningConfig.cs`, and provide the C# content.
6. Click **Validate & Stage Plan**. Confirm the task enters `AWAITING_APPROVAL`.
7. Review the Planned Steps and click **Approve Plan**. Confirm the task enters `EXECUTING`.
8. Click **Execute Approved Steps**.

**Expected Results**
- Backend writes the approved file, captures a pre-change snapshot, runs verification checks (existence, SHA-256 match, zero unexpected changes), and transitions the task to `COMPLETED`.
- Normalized provider events (`TASK_CREATED`, `PROVIDER_SELECTED`, `PLAN_GENERATED`, `APPROVAL_REQUESTED`, `APPROVAL_GRANTED`, `VERIFICATION_STARTED`, `VERIFICATION_PASSED`) are recorded.

**Important Warnings & Approval Points**
- Any step marked as a sensitive operation (`config_change`, `file_delete`, `shell_command`, etc.) requires ticking its explicit extra-approval checkbox before execution is allowed.

**Common Mistakes & Resolutions**
- *Task transitions to `BLOCKED`*: Check whether another task holds an active lock or a teammate claimed the target file, or whether files changed on disk after approval.

**Success Checklist**
- [ ] Task reached `COMPLETED`.
- [ ] **Verification & Diffs** shows all checks passed with matching SHA-256.
- [ ] Created file appears in **Left Sidebar → Explorer**.

---

### Tutorial 3: Reviewing an Execution Plan and Safely Approving File Modifications

**Prerequisites**
- A staged task is in `AWAITING_APPROVAL` (in **Execution**) or an approval batch is pending (in **Approvals**).

**Exact Navigation Steps**
1. In **Execution → Plan & Live Execution**, verify the Provider badge shows `native_gemini`, `approvalEnforcementLevel: FULL`, and `executionTrustLevel: VERIFIED`.
2. Inspect the pinned **Base Git Commit** and **Project State Fingerprint**.
3. Review every step's **Operation Type**, **Tool Name**, and **Target File Path**.
4. For chat-staged edits, open **Top Bar → Approvals** and inspect the unified diff line-by-line.
5. Click **Approve Plan** (or **Approve** on an individual operation) only if all paths and contents are safe; otherwise click **Reject**.

**Important Warnings**
- Revising an already-approved plan invalidates `approvedPlanHash` immediately and resets the task to `AWAITING_APPROVAL`.

**Common Mistakes & Resolutions**
- *Reviewer unable to approve*: Switch active team member to a `Developer`, `Lead`, or `Owner` (Reviewers are read-only by backend RBAC).

**Success Checklist**
- [ ] Confirmed all target paths stay inside the project directory.
- [ ] Reviewed diffs and sensitive-operation flags.
- [ ] Logged approval or rejection appears in **Bottom Panel → Activity**.

---

### Tutorial 4: Recovering from an Unsuccessful Agent Operation

**Prerequisites**
- A previously executed task exists in **Execution → Execution History** (or a file snapshot exists in **Bottom Panel → Recovery**).

**Exact Navigation Steps**
1. Open **Top Bar → Execution** and select the task from **Execution History**.
2. Open **Verification & Diffs** to inspect the exact snapshots and diffs created by the task.
3. Click **Rollback Task**.
4. Inspect the rollback summary banner showing which files were restored and whether any externally edited files were safely preserved.
5. (Optional) To restore a single file from any earlier operation, open **Bottom Panel → Recovery → File Snapshots** and click **Restore**.

**Expected Results**
- Files created by the task are removed; files modified by the task revert to their pre-task content.
- Files modified by you or a teammate *after* the task executed are left untouched and reported explicitly.

**Common Mistakes & Resolutions**
- *Expecting rollback to erase later manual work*: External edits are protected by SHA-256 comparison; compare diffs manually if you want to discard later personal edits.

**Success Checklist**
- [ ] Unwanted agent changes reverted cleanly.
- [ ] Unrelated manual edits preserved.
- [ ] Recovery event logged in Activity and Provider Events.

---

### Tutorial 5: Collaborating with Another Team Member on the Same Project

**Prerequisites**
- An active project is open in GameDev AI Workspace.

**Exact Navigation Steps**
1. Click **Team** in the **Top Bar**.
2. In **Team → Members**, add a teammate with an explicit RBAC role (`Lead`, `Developer`, or `Reviewer`) and personal agent name.
3. Open **Team → Shared Knowledge**, create an architectural rule (e.g., `All player scripts use deterministic FixedUpdate`), and click **Pin**.
4. Open a shared file in **Editor** and click **Claim File** in the **Right Inspector**.
5. Attempt to stage an Execution task targeting that same file from a different member/agent: verify the backend transitions the task to `BLOCKED` with a conflict warning instead of overwriting.
6. On Electron Desktop with Git, open **Execution → Providers & Worktrees** to create isolated per-branch worktrees for concurrent tasks.

**Important Warnings**
- Shared knowledge sync is separate from Git file synchronization.
- Never share local Gemini credentials between team members; each developer uses their own local Gemini CLI session.

**Common Mistakes & Resolutions**
- *Forgetting to release file claims*: Release claims from the **Right Inspector** or **Team → Overview** once your commit is merged.

**Success Checklist**
- [ ] Teammate added with appropriate RBAC role.
- [ ] Shared knowledge entry pinned for team context.
- [ ] Concurrent file conflict detected and blocked safely.

---

### Tutorial 6: Creating a Project Art Bible and Adding Character References

**Prerequisites**
- An active project is open in GameDev AI Workspace.
- Active team member role is `Owner`, `Lead`, or `Developer` (`Reviewer` is read-only).

**Exact Navigation Steps**
1. Click **Art Direction** in the **Top Bar**.
2. On the **Art Bible** sub-tab, review or customize the 7 structured categories (`Global Art Direction`, `Color & Lighting`, `Character Design`, `Environment & Props`, `Animation Direction`, `VFX Direction`, `Technical Standards`) and the structured rule list (including `mandatory` constraints such as `transparent_background` and `palette_adherence`).
3. Click **Save New Draft Version**. Verify `v1` appears in the **Version History** list on the right with status `draft`.
4. Click **Approve Version** on `v1`. Verify the header badge updates to `Approved Art Bible: v1`.
5. Switch to the **Reference Library** sub-tab.
6. Enter a Title (e.g., `Warden Kael — Front Turnaround`), choose Role `Character Identity Reference`, Kind `Character Turnaround`, enter a project-relative path (e.g., `Assets/Art/References/WardenKael_Front.png`), optionally attach a PNG/JPEG/WebP preview image (`<= 1.5 MB`), and click **Register Reference**.
7. Click **Approve** on the newly registered reference card. Note its recorded deterministic SHA-256 hash.
8. Switch to the **Characters** sub-tab, enter the Character Name (`Warden Kael`), link your approved front/side/back references, fill in proportions/clothing/palette/distinctive features, and click **Save Character Profile**.

**Expected Results**
- Art Bible `v1` is approved and persisted in SQLite (`art_bibles`, `art_bible_versions`).
- Your character reference is approved with an explicit `character_identity` role and verified SHA-256 hash (`reference_assets`).
- Persistent Character Identity (`Warden Kael`) is ready to be reused consistently across Idle, Walk, Run, Attack, Jump, and Death contracts.

**Important Warnings & Approval Points**
- Compiling a production contract before approving an Art Bible version is blocked by the backend (`NO_APPROVED_ART_BIBLE`).
- Reference paths outside the project root (such as `../secret.png` or absolute OS paths) are rejected by backend path confinement.
- Updating the Art Bible to `v2` later will automatically generate a Change Impact Report and invalidate contracts compiled against `v1` without modifying any existing files on disk.

**Common Mistakes & Resolutions**
- *Reference does not appear in Character selector*: Confirm you clicked **Approve** on the reference in **Reference Library** (unapproved draft references are not eligible for approved production contracts).
- *Cannot approve as Reviewer*: Switch the active team member to `Owner`, `Lead`, or `Developer`.

**Success Checklist**
- [ ] Art Bible `v1` saved and explicitly approved.
- [ ] Character turnaround reference registered with `Character Identity Reference` role, SHA-256 hash, and `approved` status.
- [ ] Persistent Character Identity profile saved and linked to approved references.

---

### Tutorial 7: Generating a Consistent 2D Character Animation Using the Art Direction System

**Prerequisites**
- An approved Project Art Bible (`v1+`), an approved 2D Reference PNG, and an **approved Asset Production Contract** exist (see Tutorials 6 and 11).
- Active team member role is `Owner`, `Lead`, or `Developer`.
- For real cloud generation, `GEMINI_API_KEY` must be configured in the server environment; otherwise use the clearly labeled `local_test_fixture_2d` non-production test fixture to verify the pipeline.

**Exact Navigation Steps**
1. Click **Animation Studio** in the **Top Bar** and stay on **Dashboard**.
2. Under **Create Animation Project**, enter a name (e.g., `Hero 2D Locomotion`), set Unity Target Directory `Assets/Art/Animations/Hero`, and click **Create Animation Project**.
3. Switch to **Create & Jobs**. Select your Animation Project and your **Approved Art Direction Contract**.
4. Confirm Animation Category is `2D Frame-by-Frame (Available with limitations)`, `2D Skeletal Animation (Available with limitations)`, or `3D Character Animation (Available with limitations)` (note that `VFX & Environment` remains disabled as `Planned / Not yet implemented`).
5. Choose Preset `WALK`, set Frames `6`, FPS `12`, Width/Height `64x64`, Loop enabled, Per-Job Cost Limit `$1.00`, select your provider, and click **Stage Animation Task**.
6. In the **Generation Job Queue**, inspect the staged job (`AWAITING_APPROVAL`), check its cost estimate and provider badge, and click **Approve & Execute**.

**Expected Results**
- The job runs through local RGBA PNG processing (raw outputs stored immutably, packed spritesheet + metadata JSON hashed) and triggers automatic Visual Consistency Validation, creating Revision 1 in `pending_review`.

**Important Warnings & Approval Points**
- No paid cloud request executes when staging a task; explicit human approval is enforced by the backend.
- If `gemini_cloud_image` is selected without `GEMINI_API_KEY`, the job cleanly reports `BLOCKED` (`PROVIDER_CREDENTIALS_MISSING`) rather than silently falling back to a mock.

**Common Mistakes & Resolutions**
- *No contracts in dropdown*: Approve a compiled contract under **Art Direction → Compiler & Contracts** first.
- *Approval rejected for Reviewer role*: Switch to a `Developer`, `Lead`, or `Owner` member.

**Success Checklist**
- [ ] Animation Project created and linked to Unity target folder.
- [ ] Task bound to approved Art Direction Contract and explicitly approved by a human.
- [ ] Revision 1 processed with spritesheet SHA-256 and initial validation run recorded.

---

### Tutorial 8: Reviewing and Correcting a Generated Animation

**Prerequisites**
- At least one processed animation revision exists (see Tutorial 7).

**Exact Navigation Steps**
1. Open **Animation Studio → Consistency Validation**, select Revision 1, and click **Run Visual Consistency Validation**.
2. Inspect the evidence table: check `PASS`, `WARNING`, `FAIL`, and note that subjective lighting/style criteria are honestly marked `UNVERIFIED` (`requiresHumanReview: true`).
3. Switch to **Review & Timeline**. Use **Play/Pause**, **Prev/Next Frame**, **Zoom (`1x`–`4x`)**, **Alpha Grid**, and the **Preview-only FPS slider** to inspect each frame.
4. Click a frame in the Frame Timeline Strip that needs a vertical alignment nudge. In **Frame-Level Revision**, enter `Offset Y: -2`, enter an adjustment note, and click **Create New Frame Revision**.
5. Select the new Revision 2, pick Revision 1 in **Compare With** for side-by-side comparison, confirm Validation shows `canApprove: true`, enter a reviewer note, and click **Approve Version**.

**Expected Results**
- Revision 2 is created immutably alongside Revision 1 (never overwriting Revision 1 or raw provider outputs).
- Revision 2 is marked `approved` only after validation passes all critical checks and human review completes.

**Important Warnings & Approval Points**
- Any critical technical defect (such as corrupted frames or missing alpha when required) sets `canApprove = false` and disables approval until corrected.

**Common Mistakes & Resolutions**
- *Preview FPS did not change exported metadata*: The Preview FPS slider is intentionally preview-only; use **Operation Replay** to commit a new FPS into metadata.

**Success Checklist**
- [ ] Evidence-backed validation results reviewed (including `UNVERIFIED` human checks).
- [ ] Frame-level revision created Revision 2 without altering Revision 1.
- [ ] Side-by-side comparison verified and Revision 2 explicitly approved.

---

### Tutorial 9: Exporting and Importing an Animation into Unity

**Prerequisites**
- An animation revision has status `approved` (see Tutorial 8).

**Exact Navigation Steps**
1. Open **Animation Studio → Unity 2D Export**.
2. Select your approved revision, confirm Destination Directory `Assets/Art/Animations/Hero`, set `Pixels Per Unit: 32`, `Filter Mode: Point`, `Clip FPS: 12`, `Loop Time` enabled, and click **Plan Unity 2D Import**.
3. Inspect the staged import card in **Unity 2D Import History & Rollback**: verify every proposed file (`create` vs `overwrite`), sprite slice count, and Unity import settings.
4. If overwriting existing Unity files, check the explicit overwrite confirmation box. Click **Approve & Execute Import**.
5. Inspect the **Post-Import Validation** panel confirming all 4 disk checks passed (`PASSED (Unity-Ready)`).
6. To test safe recovery, click **Selective Rollback Import** and verify the rollback summary reports restored original files, deleted new files, and preserved external edits.

**Expected Results**
- Unity project receives `_Spritesheet.png`, `_Spritesheet.png.meta` (`SpriteMode: Multiple` with per-frame slices), individual PNG frames, `_Clip.anim` YAML, and `_AnimationData.json`, backed by pre-import binary backups and a non-destructive Git checkpoint.

**Important Warnings & Approval Points**
- Path traversal destinations (e.g., `../outside`) and unconfirmed overwrites are rejected by the backend.

**Common Mistakes & Resolutions**
- *Revision not listed in export dropdown*: Approve the revision in **Review & Timeline** first.

**Success Checklist**
- [ ] Unity import plan inspected and explicitly approved.
- [ ] All 4 post-import validation checks passed on disk.
- [ ] Pre-import backup and selective rollback verified.

---

### Tutorial 10: Tracking an Asset from Original Generation Through Processing, Approval, and Unity Import

**Prerequisites**
- An approved and Unity-imported animation revision exists (see Tutorials 7–9).

**Exact Navigation Steps**
1. Open **Animation Studio → Lineage & History**.
2. Select Revision 2 from the **Inspect Revision Lineage** dropdown.
3. Verify all connected lineage sections: Art Bible version, Reference IDs & SHA-256 hashes, Profile/Recipe/Contract IDs & hash, Provider/Model/Job provenance, Processing Operations, Validation Runs, Human Review/Approval, Unity Import files & Git checkpoint hash, and Revision History linking back to Revision 1.
4. Switch the selector to Revision 1 and verify Revision 1's original lineage remained intact after Revision 2 was created.
5. Click **Export Manifest (.json)** to download the complete privacy-redacted JSON manifest.

**Expected Results**
- Complete traceable production history across multiple revisions with zero leaked API keys or private prompts.

**Important Warnings & Approval Points**
- Always verify the privacy notice confirms private prompts and credentials are redacted before sharing manifests with external collaborators.

**Common Mistakes & Resolutions**
- *Git commit hash shows `no-git`*: Initialize Git in **Left Sidebar → Git** so Unity imports capture a real non-destructive Git checkpoint ref and commit hash.

**Success Checklist**
- [ ] Both Revision 1 and Revision 2 lineage chains verified intact.
- [ ] Unity import path, file hashes, and Git checkpoint ref visible.
- [ ] Exported JSON manifest verified clean of secrets and private prompts.

---

### Tutorial 11: Reusing an Existing Recipe for a New Asset

**Prerequisites**
- An approved Project Art Bible (`v1` or newer) exists (see Tutorial 6).
- At least one **Production Profile** (e.g., `2D Animation Production`) and one approved **Reference Asset** exist.
- Active team member role is `Owner`, `Lead`, or `Developer`.

**Exact Navigation Steps**
1. Open **Top Bar → Art Direction → Recipes**.
2. Create a reusable Recipe (e.g., Name `2D Character Walk Cycle — 8 Frames`, Category `2D Animation Production`, Asset Type `2d_frame_by_frame`, Linked Profile `2D Animation Production`, Required Roles `character_identity`, Frame Count `8`, FPS `12`, Loop enabled, Prompt Template `{{character_name}} {{action}} cycle preserving silhouette and palette`) and click **Save Recipe**. Verify `v1` is saved.
3. Click **Use in Compiler** on the Recipe card (or switch to **Compiler & Contracts** and select the Recipe in the **Production Recipe** dropdown).
4. Enter a new Asset Name (e.g., `WardenKael_Walk_v1`), select Character `Warden Kael`, select Target Provider Spec `Standard 2D Cloud Image/Sprite Spec (Unconfigured)`, confirm the target directory (`Assets/Art/Animations/WardenKael`), and click **Compile Production Contract**.
5. Inspect the compiled instruction package: verify it lists the exact `Art Bible Version`, `Recipe Version`, `Mandatory Constraints`, `Reference IDs & SHA-256 Hashes`, `Prompt Instructions`, and `Cost Estimate: unavailable (UNCONFIGURED_CLOUD_SPEC)`.
6. Click **Approve Contract** to record explicit human approval for this specific contract.
7. Return to **Recipes**, edit the Recipe (e.g., change FPS to `15`) and click **Save Recipe** to create `v2`. Compile a second asset (`WardenKael_Run_v1`) reusing Recipe `v2`.

**Expected Results**
- `WardenKael_Walk_v1` remains immutably bound to `recipeVersion: 1` and keeps its approved record untouched.
- `WardenKael_Run_v1` is compiled with `recipeVersion: 2` and starts in `awaiting_approval` — reusing a Recipe never auto-approves a new asset or transfers approval from an earlier contract.

**Important Warnings & Approval Points**
- If you select a target provider spec that lacks a mandatory Art Bible capability (for example, `Basic Prompt-Only Cloud Spec` when `transparent_background` is mandatory), the compiler sets the contract to `blocked` and refuses standard approval unless an explicit human **Authorized Alternative** note is recorded.
- Paid cloud generation requires configured provider credentials and explicit human job approval.

**Common Mistakes & Resolutions**
- *Contract blocked after selecting a basic provider spec*: Switch to a provider spec that declares the required mandatory capabilities, or record an explicit authorized alternative if intentionally proceeding with a fallback workflow.
- *Attempted to override a mandatory Art Bible rule in a profile or contract*: Mandatory rules cannot be overridden; revise and approve a new Art Bible version if the project-wide rule genuinely changed.

**Success Checklist**
- [ ] Recipe saved (`v1`) and reused to compile a new Asset Production Contract.
- [ ] Compiled contract verified to include Art Bible rules, mandatory constraints, and reference SHA-256 hashes.
- [ ] Updating the Recipe to `v2` preserved the earlier contract's `v1` record unchanged and required fresh approval for the new contract.

---

### Tutorial 12: Replaying a Previous Processing Workflow Without Repeating Cloud Generation

**Prerequisites**
- Any processed animation revision exists with preserved immutable raw outputs on disk.

**Exact Navigation Steps**
1. Open **Animation Studio → Review & Timeline** and select your source revision.
2. Scroll to **Operation Replay (No Cloud Re-Generation)**.
3. Enter updated local processing parameters (e.g., Width `96`, Height `96`, FPS `15`, optional chroma-key background hex `#00FF00`).
4. Click **Replay Local Processing Pipeline**.
5. Open **Lineage & History** for the newly created revision and inspect Section 3 (**Deterministic Processing Operations**).

**Expected Results**
- A new immutable revision is created with `96x96` frames at `15 FPS` and re-packed spritesheet.
- Processing operation records link `replayedFromOperationId` to the original operation, original raw files stay unchanged, and **zero** new cloud generation jobs or charges are created.

**Important Warnings & Approval Points**
- Replayed revisions start in `pending_review` and automatically trigger fresh Visual Consistency Validation before they can be approved or imported into Unity.

**Common Mistakes & Resolutions**
- *Expected replay to invoke cloud AI*: Operation Replay is strictly deterministic local processing from preserved raw outputs; to run a new cloud generation, stage and approve a new task in **Create & Jobs**.

**Success Checklist**
- [ ] New revision produced locally with updated dimensions/FPS.
- [ ] `replayedFromOperationId` recorded in Lineage & History.
- [ ] Generation Job count and cloud cost remained unchanged ($0 additional cloud cost).

---

### Tutorial 13: Checking Unity CLI Diagnostics, Running Edit Mode Tests, and Safely Building a Unity Project

**Prerequisites**
- A Unity project is registered and active (containing `Assets/` and `ProjectSettings/ProjectVersion.txt`).
- For real local Unity execution: Windows 11 Electron Desktop with standalone `unity` CLI and a matching Unity Editor installed. *(In Browser Preview, Unity CLI honestly reports `Not Detected` while virtual project metadata remains inspectable.)*

**Exact Navigation Steps**
1. Click **Execution** in the **Top Bar** and open the **Unity CLI** tab.
2. Click **Refresh Unity Diagnostics** and confirm CLI status (`Detected` + version), Installed Editors, `ProjectVersion.txt` compatibility, and Safe Auth/License Summary.
3. In **Unity Test Runner**, click **Run Edit Mode Tests** (or **Run Play Mode Tests**) and approve the main-process staged request. Inspect Passed / Failed / Skipped / Inconclusive NUnit counts and source file links.
4. In **Unity Build Workflow**, pick a build target (e.g., `StandaloneWindows64`), enter a clean Output Path (e.g., `Builds/Windows64/Game.exe`), confirm overwrite protection if files already exist there, and click **Run Unity Build**.
5. Switch to **Top Bar → Gemini Agent**, inspect the **Unity Context Bar**, click **Propose Unity Action**, stage one of the five presets (such as **Run Edit Mode Tests**), verify its permission category and command preview, and click **Approve & Execute** (or **Reject** to cancel).

**Expected Results**
- Diagnostics match your installed Unity CLI version via dynamic `unity --help` and per-subcommand `--help` inspection.
- Edit Mode tests report honest NUnit counts; crashed or cancelled runs are never marked passed.
- Build artifacts write cleanly without silently overwriting prior builds.
- Gemini Agent proposals execute ONLY after explicit main-process human approval (`Owner`/`Lead`/`Developer`; `Reviewer` rejected).

**Success Checklist**
- [ ] Unity CLI diagnostics and `ProjectVersion.txt` compatibility inspected.
- [ ] Edit Mode NUnit test report and raw logs reviewed.
- [ ] Build executed with overwrite protection respected.
- [ ] Gemini Agent Unity proposal explicitly approved or rejected by a human.

---

### Tutorial 14: Complete Beginner Quickstart — First Launch to Safe Code Edit and Snapshot Recovery

**Prerequisites**
- GameDev AI Workspace open in either **Electron Desktop** or **Browser Preview**.

**Exact Navigation Steps**
1. Look at the runtime button in the top-right corner of the **Top Bar** (`Electron Desktop` or `Browser Preview`).
2. In **Left Sidebar → Explorer**, open `Assets/Scripts/PlayerMovementController.cs` and inspect its genuine 64-character SHA-256 digest in **Right Inspector → File Info**.
3. Add a harmless comment line (`// Checked in Beginner Quickstart`) and press `Ctrl+S` (or `Cmd+S` on macOS). Confirm the unsaved dot disappears.
4. Open **Top Bar → Approvals**, click **Diff** on a pending proposal to inspect green added and red removed lines, then click **Approve**.
5. Open **Bottom Panel → Recovery** to view the automatic pre-change snapshot captured before the edit applied.
6. Click **Restore File**, review the Destructive Action modal (Cancel is focused by default), and confirm. Open **Top Bar → Approvals** to see the operation badge updated honestly to `restored`.

**Success Checklist**
- [ ] Opened and saved a file using `Ctrl+S` / `Cmd+S`.
- [ ] Reviewed a unified diff before clicking Approve.
- [ ] Restored a file from **Bottom Panel → Recovery** and verified synchronized `restored` status.

---

### Tutorial 15: Full Git Remote Sync, Selective Commits, and Conflict Resolution

**Status:** Available with limitations *(Requires external configuration or credentials for real remotes on Desktop)*

**What This Feature Does**
The **Git Remote Sync** workflow in **Left Sidebar → Git** keeps your local game project synchronized with a remote repository (GitHub, GitLab, or Bitbucket) while enforcing the workspace's approval and recovery safeguards:
- **Automatic Read-Only Fetch**: Checks remote tracking status on project open, window focus, and every 2 minutes to refresh `↑ ahead · ↓ behind` counts without changing local files.
- **Selective File Commits**: Lets you check or uncheck individual changed files (`M`, `A`, `D`, `?`) before opening **Review & Commit**.
- **Explicit Approval Gates**: **Commit**, **Pull**, **Push**, and **Abort Merge** always pause inside the **Git Sync Approval Modal** before mutating your repository or remote.
- **Pre-Pull Safety Checkpoint**: Automatically records a non-destructive Git checkpoint (`refs/gamedev-ai/checkpoints/...`) before running `git pull`.
- **Safe Push & Guided Conflict Resolution**: Never uses `--force`, blocks pushing while behind remote, opens conflicted files directly in the Code Editor, verifies `<<<<<<<` / `=======` / `>>>>>>>` markers are cleared before staging **Resolved**, and offers approval-gated **Abort Merge**.

**Prerequisites**
- **Electron Desktop**: Git installed on your workstation (`git --version` works in PowerShell or Terminal).
- **Remote Authentication**: SSH keys or Git Credential Manager configured on your machine for your remote host (Git runs non-interactively with `GIT_TERMINAL_PROMPT=0`; embedded URL credentials are automatically redacted before display or logging).
- **Initialized Repository**: Folder initialized with Git (or click **Initialize Git Repository** in **Left Sidebar → Git**).
- **Browser Preview**: Includes an interactive simulated `origin` repository (Fetch, Pull, Push, and Merge Conflict flows) persisted in `localStorage` for safe practice.

**Exact Navigation Steps — Daily Remote Sync**
1. Open **Left Sidebar → Git**. Click **Initialize Git Repository** if Git is not initialized yet.
2. In the **Remote Sync** card, click **Connect Remote** (or **Edit**), enter `origin` and your repository HTTPS/SSH URL, and save.
3. Click **Fetch** (or wait for the automatic read-only check) and inspect the `↑ ahead · ↓ behind` counters.
4. In **Changed Files**, select only the files you want to include in this commit, enter a clear commit message, click **Review & Commit**, and confirm in the **Git Sync Approval Modal**.
5. If `↓ behind > 0`, click **Pull** and confirm in the approval modal. Confirm the pre-pull checkpoint is logged in **Bottom Panel → Recovery / Output**.
6. Once `↓ behind = 0` and `↑ ahead > 0`, click **Push** and confirm in the approval modal (upstream tracking `-u` is configured automatically on first push).

**Exact Navigation Steps — Resolving Merge Conflicts**
1. When a Pull reports conflicting edits, locate the **Merge Conflicts** banner in **Left Sidebar → Git**.
2. Click **Open** next to each conflicted file to jump directly to it in the **Code Editor**.
3. Keep the intended code, delete all `<<<<<<<`, `=======`, and `>>>>>>>` marker lines, and save with `Ctrl+S` (or `Cmd+S`).
4. Click **Resolved** next to the file in **Left Sidebar → Git** (the workspace validates zero conflict markers remain on disk before staging it).
5. After all conflicts are resolved, approve **Review & Commit** to finish the merge — or click **Abort Merge** and confirm in the approval modal to cancel cleanly back to your pre-pull state.

**Common Issues & Resolutions**
- *`Review & Commit` disabled*: Select at least one changed file and enter a non-empty commit message.
- *`Push` blocked while behind remote*: Run **Pull** first (creating an automatic pre-pull checkpoint), resolve any conflicts, then push.
- *`Resolved` rejected ("Conflict markers still present")*: Delete remaining `<<<<<<<` / `=======` / `>>>>>>>` lines, save the file with `Ctrl+S`, and click **Resolved** again.
- *Authentication / SSH error during Fetch, Pull, or Push*: Authenticate once in PowerShell/Terminal via Git Credential Manager or verify your SSH key (`ssh -T git@github.com`), then retry.
- *Pull blocked by uncommitted local files*: Commit your local changes first so incoming remote commits cannot overwrite unsaved edits.

**Success Checklist**
- [ ] Remote `origin` configured with sanitized URL displayed.
- [ ] Read-only Fetch refreshed `ahead · behind` counts without altering local files.
- [ ] Selective commit approved via the Git Sync Approval Modal.
- [ ] Pull recorded a pre-pull checkpoint and Push completed without `--force`.
- [ ] Merge conflict resolved with zero remaining markers or safely aborted.

---

## Plain-English Beginner Glossary

- **Project Root**: The top folder of your game project (for Unity, the folder directly containing `Assets/` and `ProjectSettings/`).
- **SHA-256 Digest / Fingerprint**: A unique 64-character digital seal of a file's exact contents used to detect unexpected edits before saving or executing plans.
- **Approval Gate**: A mandatory pause showing exact files, diffs, or Unity commands and waiting for a human click before execution.
- **Pre-Change Snapshot**: An automatic backup of a file captured before an approved AI edit or Unity package install (`Packages/manifest.json`), restorable from **Bottom Panel → Recovery**.
- **Git Checkpoint**: A non-destructive Git safety ref (`refs/gamedev-ai/checkpoints/<taskId>`) created without touching your working tree.
- **Git Worktree**: A separate folder checked out to a different branch for parallel tasks — isolates files, NOT security permissions.
- **RBAC Role**: Backend-enforced team permission level (`Owner`, `Lead`, `Developer`, or read-only `Reviewer`).
- **Native Agent Bridge vs Orca-managed Agent**: Native Agent Bridge runs local Gemini CLI with `FULL` approval enforcement; Orca-managed Agent connects to an optional external Orca CLI (`>= 0.5.0`) and stays fail-closed unless verified mutation hooks exist.
- **Standalone Unity CLI (`unity`)**: Unity's official experimental command-line executable (separate from legacy Unity Hub CLI and Unity Editor) used for diagnostics, `--no-cloud` local project creation, builds, and NUnit tests.
- **Unity Pipeline (`com.unity.pipeline`)**: An optional Unity 6.0+ (`6000.0+`) package enabling structured commands against a running Unity Editor over `127.0.0.1` localhost only.
- **Edit Mode vs Play Mode Tests**: Edit Mode checks C# logic quickly without entering Play Mode; Play Mode runs full Unity runtime scenes.
- **Telemetry Provenance**: Honest label (`Provider-Reported`, `Locally Estimated`, `Workflow Proxy`) explaining where a token benchmark number came from.

---

## Beginner Troubleshooting & Safe Recovery Playbook

| Symptom | Likely Cause | Safe Recovery Steps |
| --- | --- | --- |
| Top Bar shows `Browser Preview` and local folders/CLIs are unavailable | Running inside a browser instead of Electron Desktop | Click **Download PC (.zip)** or launch your installed Windows Desktop `.exe`. |
| Right Inspector shows Gemini CLI `Not Connected` | `@google/gemini-cli` not installed in PATH or not signed in | Run `npm install -g @google/gemini-cli`, run `gemini` once to sign in, confirm `gemini --version`, and restart Desktop. |
| Editor save reports a SHA-256 conflict | Another program (Unity/VS Code/Git) modified the file on disk | Copy your unsaved lines, reload the file, and re-apply cleanly so external edits are not overwritten. |
| Execution task enters `BLOCKED` | File drifted after approval, teammate claimed the file, or verification tool unavailable | Click **Check External Changes**, inspect diffs/claims, then click **Revalidate & Rebaseline** or **Cancel**. |
| Approve button disabled | Active role is read-only `Reviewer`, sensitive checkbox unchecked, or Validator `canApprove = false` | Switch to an authorized role, inspect sensitive warnings, or fix critical validation failures first. |
| Git `Review & Commit` disabled | No changed files selected or blank/whitespace commit message | Check at least one file in Changed Files and enter a clear non-empty commit message. |
| Git `Push` blocked while behind remote | Remote has newer commits (`↓ behind > 0`) and safe push never uses `--force` | Click **Pull** (records a pre-pull checkpoint), resolve any conflicts, and then click **Push**. |
| Git `Resolved` rejected on conflicted file | `<<<<<<<`, `=======`, or `>>>>>>>` conflict markers remain in the saved file | Open the file in Editor, remove all conflict markers, save (`Ctrl+S`), and click **Resolved** again (or click **Abort Merge**). |
| Git Fetch / Pull / Push auth or credential error | Non-interactive Git (`GIT_TERMINAL_PROMPT=0`) cannot prompt for passwords in background | Sign in once via Git Credential Manager or verify your SSH key (`ssh -T git@github.com`) in PowerShell/Terminal, then retry **Fetch**. |
| Unity CLI shows `Not Detected` | Official standalone `unity` CLI missing from PATH or Browser Preview active | Install standalone `unity` CLI on Windows 11, verify `unity --version` (or set `GAMEDEV_UNITY_CLI_BIN` preferred / `UNITY_CLI_PATH` fallback), and click **Refresh Unity Diagnostics**. |
| Unity Build stops with overwrite warning | Existing files detected at target output path | Pick a new output folder or explicitly confirm overwrite if you intend to replace the previous build. |
| Unity Test run ended early / Editor crashed | Compilation error, timeout, or Editor crash before NUnit completed | Inspect the preserved raw log and C# Compiler Diagnostics in **Execution → Unity CLI**; never treat an incomplete run as passed. |
| Unity Pipeline install or command blocked | Editor below Unity 6.0 (`6000.0`), `com.unity.pipeline < 0.8.0`, `unity auth` not signed in, Agent Skill consent missing, localhost socket `UNVERIFIED`, or role is `Reviewer` | Sign in via `unity auth login`, upgrade to `com.unity.pipeline >= 0.8.0`, verify localhost Editor connection, grant separate Agent Skill consent if desired, or restore `Packages/manifest.json` via **Bottom Panel → Recovery**. |

> **When NOT to Blindly Retry:** Never repeatedly retry a failed paid cloud generation job, Unity Editor/module installation, or Git conflict without first reading **Bottom Panel → Output** and **Activity Log**. Fix the root cause first so you do not waste cloud budget or corrupt build output folders.

